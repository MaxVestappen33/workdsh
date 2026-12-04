import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { TongyunConfirmModal, type TongyunConfirmButton } from 'workdsh-ui';
import type {
  ExpertConnectorDependency,
  ExpertDependencyPlan,
  ExpertDependencyState,
  ExpertSkillDependency,
  InstallReceipt,
} from '../shared.js';

/** 确认弹窗的三个阶段：计划确认、安装中、安装结果。与技能依赖弹窗保持一致。 */
type Phase = 'plan' | 'installing' | 'result';

export interface ExpertDependencyDialogProps {
  /** 非空时展示；专家条目本身由父组件确定。 */
  plan: ExpertDependencyPlan;
  installing: boolean;
  result?: InstallReceipt;
  error?: string;
  onClose: () => void;
  onConfirm: () => void;
  /** 部分失败时重新执行依赖编排；已成功的项会复用。 */
  onRetry?: () => void;
}

const statusText: Record<string, string> = {
  new: '将安装',
  existing: '已安装',
  installing: '安装中',
  installed: '已安装',
  unauthorized: '未授权',
  unresolved: '无法解析',
  failed: '安装失败',
};

function statusOf(state: ExpertDependencyState): string {
  return statusText[state] ?? state;
}

/** 安装中把待装项显示为“安装中”，提供即时反馈。 */
function pendingState(state: ExpertDependencyState): ExpertDependencyState {
  return state === 'new' ? 'installing' : state;
}

function SkillGlyph() {
  return <span className="expert-dependency-icon skill" aria-hidden="true">
    <svg viewBox="0 0 24 24"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5z" /><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H19" /><path d="M8 7h7M8 10.5h5" /></svg>
  </span>;
}

function ConnectorGlyph() {
  return <span className="expert-dependency-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24"><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><rect x="4" y="7" width="16" height="13" rx="2" /><path d="M9 12h6M12 9v6" /></svg>
  </span>;
}

function WarningGlyph({ error = false }: { error?: boolean }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">
    {error
      ? <><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16h.01" /></>
      : <><path d="M12 8v5M12 16h.01" /><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z" /></>}
  </svg>;
}

function StatusPill({ state, small = false }: { state: ExpertDependencyState; small?: boolean }) {
  return <span className={`expert-dependency-status ${state}${small ? ' sm' : ''}`}>{statusOf(state)}</span>;
}

function isUnavailable(state: ExpertDependencyState): boolean {
  return state === 'unauthorized' || state === 'unresolved' || state === 'failed';
}

export function ExpertDependencyDialog({ plan, installing, result, error, onClose, onConfirm, onRetry }: ExpertDependencyDialogProps) {
  const [phase, setPhase] = useState<Phase>('plan');

  useEffect(() => {
    if (installing) setPhase('installing');
    else if (result) setPhase('result');
    else setPhase('plan');
  }, [installing, result]);

  // 关闭后重新打开同一专家时，父组件会更换 plan 对象；没有结果时回到确认阶段。
  useEffect(() => { if (!result) setPhase('plan'); }, [plan, result]);

  const dependencies = result?.dependencies;
  const skills: readonly ExpertSkillDependency[] = useMemo(() => {
    if (dependencies) return dependencies.skills;
    return installing
      ? plan.skills.map(skill => ({ ...skill, state: pendingState(skill.state), connectors: skill.connectors.map(item => ({ ...item, state: pendingState(item.state) })) }))
      : plan.skills;
  }, [dependencies, plan, installing]);
  const connectors: readonly ExpertConnectorDependency[] = useMemo(() => {
    if (dependencies) return dependencies.connectors;
    return installing ? plan.connectors.map(item => ({ ...item, state: pendingState(item.state) })) : plan.connectors;
  }, [dependencies, plan, installing]);

  const directConnectors = useMemo(() => connectors.filter(item => item.direct), [connectors]);
  const viaCount = connectors.length - directConnectors.length;

  const counts = useMemo(() => {
    const summary = { toInstall: 0, ready: 0, unavailable: 0, installing: 0 };
    const collect = (state: ExpertDependencyState) => {
      if (state === 'new') summary.toInstall += 1;
      else if (state === 'existing' || state === 'installed') summary.ready += 1;
      else if (state === 'installing') summary.installing += 1;
      else if (isUnavailable(state)) summary.unavailable += 1;
    };
    for (const skill of skills) collect(skill.state);
    for (const connector of connectors) collect(connector.state);
    return summary;
  }, [skills, connectors]);

  const title = phase === 'installing'
    ? `正在安装「${plan.expert.title}」`
    : phase === 'result'
      ? counts.unavailable ? '专家已安装，部分依赖未完成' : '专家及关联依赖已处理完成'
      : `安装「${plan.expert.title}」专家`;

  const subtitle = phase === 'installing'
    ? '将依次安装关联技能、连接器和专家本体，请稍候。'
    : phase === 'result'
      ? counts.unavailable
        ? '专家本体和可安装项已处理，未完成项不会自动恢复。'
        : `「${plan.expert.title}」已安装，可在本地专家中查看。`
      : plan.skills.length || connectors.length
        ? `该专家关联 ${plan.skills.length} 个技能和 ${connectors.length} 个 MCP 连接器，请确认是否一并安装。`
        : '未发现关联技能或连接器，确认后将安装专家本体。';

  const retryable = Boolean(result && (counts.unavailable > 0 || counts.installing > 0) && onRetry);
  const buttons: TongyunConfirmButton[] = phase === 'result'
    ? [
      ...(retryable ? [{ text: '重试关联安装', tone: 'secondary' as const, onClick: onRetry }] : []),
      { text: '完成', tone: 'primary' as const, onClick: onClose },
    ]
    : [
      { text: '取消', tone: 'secondary', disabled: installing, onClick: onClose },
      {
        text: installing ? '正在安装…' : counts.toInstall ? '继续安装' : '安装专家',
        tone: 'primary', loading: installing, disabled: installing, onClick: onConfirm,
      },
    ];

  const footerSummary = installing
    ? '安装过程中请勿关闭窗口'
    : phase === 'result'
      ? `技能：成功 ${skills.filter(item => item.state === 'installed' || item.state === 'existing').length} 项 · 未完成 ${skills.filter(item => isUnavailable(item.state)).length} 项 ｜ 连接器：成功 ${connectors.filter(item => item.state === 'installed' || item.state === 'existing').length} 项 · 未完成 ${connectors.filter(item => isUnavailable(item.state)).length} 项`
      : counts.toInstall
        ? `将新增 ${counts.toInstall} 项，复用 ${counts.ready} 项`
        : '关联技能和连接器均已安装或暂不可用';

  return <TongyunConfirmModal
    open
    label="专家安装依赖确认"
    title={title}
    subtitle={subtitle}
    width={640}
    onClose={() => { if (!installing) onClose(); }}
    maskClosable={!installing}
    keyboard={!installing}
    buttons={buttons}
  >
    <div className="expert-dependency-dialog">
      <div className="expert-install-summary">
        <span className="expert-install-mark" aria-hidden="true">{plan.expert.title.trim().charAt(0) || '专'}</span>
        <div className="expert-install-copy">
          <div className="expert-install-name"><strong>{plan.expert.title}</strong><span>专家</span></div>
          <code>{plan.expert.remoteId}</code>
        </div>
        {plan.expert.version ? <span className="expert-install-version">{plan.expert.version}</span> : null}
      </div>

      {(plan.skills.length || connectors.length) ? <div className="expert-composition" aria-label="依赖构成">
        <span className="expert-composition-chip"><i className="dot skill" />关联技能 <b>{plan.skills.length}</b> 项</span>
        <span className="expert-composition-chip"><i className="dot" />连接器 <b>{connectors.length}</b> 项</span>
        <span className="expert-composition-chip"><i className="dot" />直接关联 <b>{directConnectors.length}</b></span>
        <span className="expert-composition-chip"><i className="dot via" />随技能带入 <b>{viaCount}</b></span>
      </div> : null}

      {plan.skills.length ? <section className="expert-dependency-section" aria-labelledby="expert-skill-title">
        <div className="expert-dependency-heading">
          <strong id="expert-skill-title">关联技能</strong>
          <span>共 {plan.skills.length} 项</span>
        </div>
        <p className="expert-dependency-hint">技能会随专家一并安装；每个技能下方列出它自己关联的连接器。</p>
        <div className="expert-skill-list">
          {skills.map(skill => {
            const unavailable = isUnavailable(skill.state);
            return <div key={skill.skillId} className={`expert-skill-row${skill.state === 'unauthorized' ? ' is-warning' : unavailable ? ' is-error' : ''}`}>
              <div className="expert-skill-head">
                <SkillGlyph />
                <div className="expert-skill-copy">
                  <div className="expert-skill-name"><strong>{skill.title}</strong>{skill.slug ? <code>{skill.slug}</code> : null}</div>
                  <div className="expert-skill-meta">
                    {skill.version ? <span>{skill.version}</span> : null}
                    <span className="expert-dependency-tag via">技能</span>
                  </div>
                </div>
                <StatusPill state={skill.state} />
              </div>
              <div className="expert-skill-connectors">
                {skill.connectors.length ? <>
                  <p className="expert-skill-connectors-title">该技能关联 {skill.connectors.length} 个连接器</p>
                  {skill.connectors.map(item => <div key={item.originId} className="expert-connector-mini">
                    <div className="expert-connector-mini-name">
                      <strong>{item.title}</strong>
                      {item.serverName ? <code>{item.serverName}</code> : null}
                      <span className="expert-dependency-tag via">随技能带入</span>
                    </div>
                    <StatusPill state={item.state} small />
                  </div>)}
                </> : <p className="expert-skill-connectors-title">该技能未关联连接器。</p>}
              </div>
            </div>;
          })}
        </div>
      </section> : null}

      {directConnectors.length ? <section className="expert-dependency-section" aria-labelledby="expert-direct-title">
        <div className="expert-dependency-heading">
          <strong id="expert-direct-title">专家直接关联的连接器</strong>
          <span>共 {directConnectors.length} 项</span>
        </div>
        <p className="expert-dependency-hint">不依赖技能，安装专家时直接安装。</p>
        <div className="expert-dependency-list">
          {directConnectors.map(item => {
            const unavailable = isUnavailable(item.state);
            return <div key={item.originId} className={`expert-dependency-row${item.state === 'unauthorized' ? ' is-warning' : unavailable ? ' is-error' : ''}`}>
              <div className="expert-dependency-main">
                <ConnectorGlyph />
                <div className="expert-dependency-copy">
                  <div className="expert-dependency-name"><strong>{item.title}</strong>{item.serverName ? <code>{item.serverName}</code> : null}</div>
                  {item.description ? <p>{item.description}</p> : null}
                  {item.message && isUnavailable(item.state) ? <p className={`expert-dependency-message${item.state === 'unauthorized' ? ' warning' : ' error'}`}>{item.message}</p> : null}
                  <div className="expert-dependency-tags">
                    <span className="expert-dependency-tag direct">直接关联</span>
                    {item.viaSkills.map(name => <span key={name} className="expert-dependency-tag merged">同时被技能「{name}」引用</span>)}
                  </div>
                </div>
              </div>
              <StatusPill state={item.state} />
            </div>;
          })}
        </div>
      </section> : null}

      {error ? <div className="expert-dependency-alert error" role="alert"><WarningGlyph error /><span>{error}</span></div> : null}
      {!error && plan.warning && phase === 'plan' ? <div className="expert-dependency-alert" role="status"><WarningGlyph /><span>{plan.warning}</span></div> : null}
      {!error && phase === 'plan' && counts.unavailable ? <div className="expert-dependency-alert">
        <WarningGlyph />
        <span>{counts.unavailable} 项关联依赖暂不可用。你仍可继续安装专家和其余依赖，之后在对应管理中处理。</span>
      </div> : null}
      {!error && phase === 'result' && counts.unavailable ? <div className="expert-dependency-alert error" role="alert">
        <WarningGlyph error />
        <span>{counts.unavailable} 项依赖未完成安装。你可以先使用专家本身；需要时请处理授权或网络后重试。</span>
      </div> : null}

      {phase !== 'installing' ? <div className="expert-dependency-note">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
        <span>已安装的技能和连接器将自动复用。</span>
      </div> : null}
      <span className="expert-dependency-footer-summary">{footerSummary}</span>
    </div>
  </TongyunConfirmModal>;
}

export const expertDependencyDialogCss = `
.expert-dependency-dialog { color: var(--dsw-alias-label-secondary, #4e5969); }
.expert-dependency-dialog *, .expert-dependency-dialog *::before { box-sizing: border-box; }
.expert-install-summary { display: flex; align-items: center; gap: 12px; padding: 13px 14px; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 11px; background: var(--dsw-alias-bg-layer-2, #f6f7f8); }
.expert-install-mark { display: grid; place-items: center; width: 42px; height: 42px; flex: none; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 11px; background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #171a21); font-size: 17px; font-weight: 650; }
.expert-install-copy { min-width: 0; flex: 1; }
.expert-install-name { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.expert-install-name strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 14px; font-weight: 600; }
.expert-install-name span { padding: 0 6px; border: 1px solid var(--dsw-alias-border-secondary, #d8dce2); border-radius: 4px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 10px; line-height: 17px; }
.expert-install-copy code { display: block; margin-top: 1px; overflow: hidden; color: var(--dsw-alias-label-tertiary, #86909c); font: 11px/18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.expert-install-version { flex: none; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11px; font-variant-numeric: tabular-nums; }
.expert-composition { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.expert-composition-chip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 999px; background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-secondary, #4e5969); font-size: 11.5px; }
.expert-composition-chip b { color: var(--dsw-alias-label-primary, #171a21); font-weight: 650; font-variant-numeric: tabular-nums; }
.expert-composition-chip .dot { width: 6px; height: 6px; border-radius: 50%; background: #175cd3; }
.expert-composition-chip .dot.skill { background: #475467; }
.expert-composition-chip .dot.via { background: #5925dc; }
.expert-dependency-section { margin-top: 18px; }
.expert-dependency-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
.expert-dependency-heading strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 13px; font-weight: 600; }
.expert-dependency-heading span { color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; }
.expert-dependency-hint { margin: 0 0 9px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11px; line-height: 17px; }
.expert-dependency-tag { display: inline-flex; align-items: center; padding: 0 6px; border: 1px solid; border-radius: 4px; font-size: 10px; line-height: 17px; white-space: nowrap; }
.expert-dependency-tag.via { border-color: #d9ccff; background: #f4f0ff; color: #5925dc; }
.expert-dependency-tag.direct { border-color: #d8dce2; background: #f8f9fb; color: #475467; }
.expert-dependency-tag.merged { border-color: #f1d9b5; background: #fff6e7; color: #a15c07; }
.expert-skill-list, .expert-dependency-list { overflow: hidden; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 11px; }
.expert-skill-row { padding: 13px 14px; background: var(--dsw-alias-bg-layer-1, #fff); }
.expert-skill-row + .expert-skill-row { border-top: 1px solid #eef0f2; }
.expert-skill-row.is-warning { background: color-mix(in srgb, #fff6e7 55%, var(--dsw-alias-bg-layer-1, #fff)); }
.expert-skill-row.is-error { background: color-mix(in srgb, #fff0ee 48%, var(--dsw-alias-bg-layer-1, #fff)); }
.expert-skill-head { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; align-items: start; gap: 11px; }
.expert-dependency-icon { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border: 1px solid #e2e7ef; border-radius: 8px; background: #f5f8fc; color: #475467; }
.expert-dependency-icon.skill { border-color: #e4def7; background: #f4f0ff; color: #5925dc; }
.expert-dependency-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.expert-skill-copy { min-width: 0; }
.expert-skill-name { display: flex; align-items: baseline; flex-wrap: wrap; gap: 7px; min-width: 0; }
.expert-skill-name strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 13px; font-weight: 600; }
.expert-skill-name code { overflow: hidden; color: var(--dsw-alias-label-tertiary, #86909c); font: 10.5px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.expert-skill-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 3px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11px; }
.expert-skill-connectors { margin: 10px 0 0 43px; padding-left: 12px; border-left: 2px solid #ecebf5; }
.expert-skill-connectors-title { margin: 0 0 6px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 10.5px; line-height: 16px; }
.expert-connector-mini { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 3px 0; }
.expert-connector-mini-name { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; color: var(--dsw-alias-label-secondary, #4e5969); font-size: 11.5px; }
.expert-connector-mini-name strong { font-weight: 550; }
.expert-connector-mini-name code { overflow: hidden; color: var(--dsw-alias-label-tertiary, #86909c); font: 10px/15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.expert-dependency-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 12px; padding: 13px 14px; background: var(--dsw-alias-bg-layer-1, #fff); }
.expert-dependency-row + .expert-dependency-row { border-top: 1px solid #eef0f2; }
.expert-dependency-row.is-warning { background: color-mix(in srgb, #fff6e7 55%, var(--dsw-alias-bg-layer-1, #fff)); }
.expert-dependency-row.is-error { background: color-mix(in srgb, #fff0ee 48%, var(--dsw-alias-bg-layer-1, #fff)); }
.expert-dependency-main { display: flex; align-items: flex-start; gap: 11px; min-width: 0; }
.expert-dependency-copy { min-width: 0; }
.expert-dependency-name { display: flex; align-items: baseline; flex-wrap: wrap; gap: 7px; min-width: 0; }
.expert-dependency-name strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 13px; font-weight: 600; }
.expert-dependency-name code { overflow: hidden; color: var(--dsw-alias-label-tertiary, #86909c); font: 10.5px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.expert-dependency-copy > p { margin: 2px 0 0; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; line-height: 18px; }
.expert-dependency-copy > p.expert-dependency-message { margin-top: 5px; font-size: 11px; line-height: 17px; }
.expert-dependency-message.warning { color: #a15c07; }
.expert-dependency-message.error { color: #c4322b; }
.expert-dependency-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
.expert-dependency-status { display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 550; line-height: 20px; white-space: nowrap; }
.expert-dependency-status::before { content: ""; width: 5px; height: 5px; flex: none; border-radius: 50%; background: currentColor; }
.expert-dependency-status.sm { min-height: 19px; padding: 0 7px; font-size: 10.5px; line-height: 17px; }
.expert-dependency-status.new, .expert-dependency-status.installing { background: #eff6ff; color: #175cd3; }
.expert-dependency-status.existing, .expert-dependency-status.installed { background: #eaf7f1; color: #087a55; }
.expert-dependency-status.unauthorized { background: #fff6e7; color: #a15c07; }
.expert-dependency-status.unresolved, .expert-dependency-status.failed { background: #fff0ee; color: #c4322b; }
.expert-dependency-status.installing::before { width: 10px; height: 10px; border: 1.5px solid currentColor; border-right-color: transparent; background: transparent; animation: expert-dependency-spin .7s linear infinite; }
.expert-dependency-alert { display: flex; align-items: flex-start; gap: 8px; margin-top: 12px; padding: 10px 12px; border: 1px solid #f1d9b5; border-radius: 9px; background: #fff6e7; color: #a15c07; font-size: 11.5px; line-height: 19px; }
.expert-dependency-alert.error { border-color: #f2ccc8; background: #fff0ee; color: #c4322b; }
.expert-dependency-alert svg, .expert-dependency-note svg { width: 15px; height: 15px; flex: none; margin-top: 2px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.expert-dependency-note { display: flex; align-items: flex-start; gap: 8px; margin: 14px 0 2px; padding: 10px 12px; border-radius: 9px; background: var(--dsw-alias-bg-layer-2, #f6f7f8); color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; line-height: 19px; }
.expert-dependency-footer-summary { display: block; margin-top: 12px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; }
@keyframes expert-dependency-spin { to { transform: rotate(360deg); } }
`;
