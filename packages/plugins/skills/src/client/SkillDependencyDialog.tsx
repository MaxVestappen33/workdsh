import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { TongyunConfirmModal, type TongyunConfirmButton } from 'workdsh-ui';
import type { SkillDependencyPlan, SkillMarketInstallResult, SkillMcpDependency, SkillMcpInstallResult } from '../market.js';

/** 确认弹窗的三个阶段：计划确认、安装中、安装结果。 */
type Phase = 'plan' | 'installing' | 'result';

export interface SkillDependencyDialogProps {
  /** 非空时展示；技能条目本身已由父组件确定。 */
  plan?: SkillDependencyPlan;
  /** 计划查询失败时仍允许一键安装，此时没有可展示的依赖清单。 */
  fallbackSkill?: { readonly id: string; readonly title: string; readonly slug: string; readonly version?: string };
  installing: boolean;
  /** 依赖计划查询中：按钮显示检查态，取消仍可用。 */
  preparing?: boolean;
  result?: SkillMarketInstallResult;
  error?: string;
  onClose: () => void;
  onConfirm: () => void;
  /** 部分失败/后台安装中时重新执行依赖编排；技能本体已存在，不会重复下载。 */
  onRetry?: () => void;
  onOpenConnectors?: () => void;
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

function dependencyState(dependency: SkillMcpDependency | SkillMcpInstallResult): string {
  return dependency.state === 'installed' ? 'installed' : dependency.state;
}

function ConnectorGlyph() {
  return <span className="skill-dependency-icon" aria-hidden="true">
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

export function SkillDependencyDialog({ plan, fallbackSkill, installing, preparing = false, result, error, onClose, onConfirm, onRetry, onOpenConnectors }: SkillDependencyDialogProps) {
  const [phase, setPhase] = useState<Phase>('plan');
  const skill = plan?.skill ?? fallbackSkill;
  const dependencies = useMemo(() => {
    if (result?.dependencies) return result.dependencies;
    // 安装请求是整体返回的：等待期间把计划中的待装项显示为“安装中”，提供即时反馈。
    if (installing) {
      return (plan?.dependencies ?? []).map(item => item.state === 'new' ? { ...item, state: 'installing' as const } : item);
    }
    return plan?.dependencies ?? [];
  }, [result, plan, installing]);

  useEffect(() => {
    if (installing) setPhase('installing');
    else if (result) setPhase('result');
    else setPhase('plan');
  }, [installing, result]);

  // 关闭后重新打开同一技能时，父组件会更换 plan 对象；没有结果时仍应回到确认阶段。
  useEffect(() => { if (!result) setPhase('plan'); }, [plan, result]);

  const counts = useMemo(() => {
    return dependencies.reduce((summary, item) => {
      const state = dependencyState(item);
      if (state === 'new') summary.toInstall += 1;
      if (state === 'existing' || state === 'installed') summary.ready += 1;
      if (state === 'unauthorized' || state === 'unresolved' || state === 'failed') summary.unavailable += 1;
      if (state === 'installing') summary.installing += 1;
      return summary;
    }, { toInstall: 0, ready: 0, unavailable: 0, installing: 0 });
  }, [dependencies]);

  if (!skill) return null;
  const title = phase === 'installing'
    ? `正在安装「${skill.title}」`
    : phase === 'result'
      ? counts.unavailable
        ? '技能已安装，部分连接器未完成'
        : counts.installing ? '技能已安装，连接器正在后台安装' : '技能及关联依赖已处理完成'
      : `安装「${skill.title}」技能`;
  const subtitle = phase === 'installing'
    ? '将依次安装技能和关联连接器，请稍候。'
    : phase === 'result'
      ? counts.unavailable
        ? '主技能和可安装的连接器已处理，未完成项不会自动恢复。'
        : counts.installing
          ? `「${skill.title}」已安装，部分连接器正在后台安装，可稍后查看。`
          : `「${skill.title}」已安装，可在本地技能中查看。`
      : dependencies.length
        ? `该技能关联 ${dependencies.length} 个 MCP 连接器，请确认是否一并安装。`
        : error
          ? '依赖清单暂时不可用，仍可继续安装技能；正式安装时会再次尝试处理关联连接器。'
          : '未发现关联 MCP 连接器，确认后将安装技能本体。';

  const retryable = Boolean(result && (counts.unavailable > 0 || counts.installing > 0) && onRetry);
  const buttons: TongyunConfirmButton[] = phase === 'result'
    ? [
      ...(onOpenConnectors ? [{ text: '查看连接器', tone: 'secondary' as const, onClick: onOpenConnectors }] : []),
      ...(retryable ? [{ text: '重试关联安装', tone: 'secondary' as const, onClick: onRetry }] : []),
      { text: '完成', tone: 'primary' as const, onClick: onClose },
    ]
    : [
      { text: '取消', tone: 'secondary', disabled: installing, onClick: onClose },
      {
        text: installing ? '正在安装…' : preparing ? '正在检查依赖…' : counts.toInstall ? '继续安装' : '安装技能',
        tone: 'primary', loading: installing || preparing, disabled: installing || preparing, onClick: onConfirm,
      },
    ];

  const footerSummary = installing
    ? '安装过程中请勿关闭窗口'
    : phase === 'result'
      ? counts.unavailable ? '可稍后在连接器管理中重新处理' : '技能：已安装 · 连接器：已就绪或已复用'
      : counts.toInstall
        ? `将新增 ${counts.toInstall} 项，复用 ${counts.ready} 项`
        : dependencies.length ? '关联连接器均已安装或暂不可用' : '未发现关联 MCP 连接器';

  return <TongyunConfirmModal
    open
    label="技能安装依赖确认"
    title={title}
    subtitle={subtitle}
    width={576}
    onClose={() => { if (!installing) onClose(); }}
    maskClosable={!installing}
    keyboard={!installing}
    buttons={buttons}
  >
    <div className="skill-dependency-dialog">
      <div className="skill-install-summary">
        <span className="skill-install-mark" aria-hidden="true">{skill.title.slice(0, 1)}</span>
        <div className="skill-install-copy">
          <div className="skill-install-name"><strong>{skill.title}</strong><span>技能本体</span></div>
          <code>{skill.slug}</code>
        </div>
        {skill.version ? <span className="skill-install-version">{skill.version}</span> : null}
      </div>

      {dependencies.length ? <section className="skill-dependency-section" aria-labelledby="skill-dependency-title">
        <div className="skill-dependency-heading">
          <strong id="skill-dependency-title">关联 MCP 连接器</strong>
          <span>{phase === 'result' ? `成功 ${counts.ready} 项 · 未完成 ${counts.unavailable} 项` : `共 ${dependencies.length} 项`}</span>
        </div>
        <div className="skill-dependency-list">
          {dependencies.map(item => {
            const state = dependencyState(item);
            const unavailable = state === 'unauthorized' || state === 'unresolved' || state === 'failed';
            return <div key={item.originId} className={`skill-dependency-row${state === 'unauthorized' ? ' is-warning' : unavailable ? ' is-error' : ''}`}>
              <div className="skill-dependency-main">
                <ConnectorGlyph />
                <div className="skill-dependency-copy">
                  <div className="skill-dependency-name"><strong>{item.title}</strong>{item.serverName ? <code>{item.serverName}</code> : null}</div>
                  {'description' in item && item.description ? <p>{item.description}</p> : null}
                  {item.message && (state === 'unauthorized' || state === 'unresolved' || state === 'failed' || state === 'installing')
                    ? <p className={`skill-dependency-message${state === 'unauthorized' ? ' warning' : unavailable ? ' error' : ''}`}>{item.message}</p>
                    : null}
                </div>
              </div>
              <span className={`skill-dependency-status ${state}`}>{statusText[state] ?? state}</span>
            </div>;
          })}
        </div>
      </section> : null}

      {error ? <div className="skill-dependency-alert error" role="alert"><WarningGlyph error /><span>{error}</span></div> : null}
      {!error && phase === 'plan' && counts.unavailable ? <div className="skill-dependency-alert">
        <WarningGlyph />
        <span>{counts.unavailable} 个关联连接器暂不可安装。你仍可继续安装技能和其余连接器，之后在连接器管理中处理。</span>
      </div> : null}
      {!error && phase === 'result' && counts.unavailable ? <div className="skill-dependency-alert error" role="alert">
        <WarningGlyph error />
        <span>{counts.unavailable} 个连接器未完成安装。你可以先使用技能本身；若专家或会话需要这些连接器，请处理授权后重试。</span>
      </div> : null}

      {phase !== 'installing' ? <div className="skill-dependency-note">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
        <span>已安装的连接器将自动复用。</span>
      </div> : null}
      <span className="skill-dependency-footer-summary">{footerSummary}</span>
    </div>
  </TongyunConfirmModal>;
}

export const skillDependencyDialogCss = `
.skill-dependency-dialog { color: var(--dsw-alias-label-secondary, #4e5969); }
.skill-dependency-dialog *, .skill-dependency-dialog *::before { box-sizing: border-box; }
.skill-install-summary { display: flex; align-items: center; gap: 12px; padding: 13px 14px; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 11px; background: var(--dsw-alias-bg-layer-2, #f6f7f8); }
.skill-install-mark { display: grid; place-items: center; width: 42px; height: 42px; flex: none; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 11px; background: var(--dsw-alias-bg-layer-1, #fff); color: var(--dsw-alias-label-primary, #171a21); font-size: 17px; font-weight: 650; }
.skill-install-copy { min-width: 0; flex: 1; }
.skill-install-name { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.skill-install-name strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 14px; font-weight: 600; }
.skill-install-name span { padding: 0 6px; border: 1px solid var(--dsw-alias-border-secondary, #d8dce2); border-radius: 4px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 10px; line-height: 17px; }
.skill-install-copy code { display: block; margin-top: 1px; overflow: hidden; color: var(--dsw-alias-label-tertiary, #86909c); font: 11px/18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.skill-install-version { flex: none; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11px; font-variant-numeric: tabular-nums; }
.skill-dependency-section { margin-top: 18px; }
.skill-dependency-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 9px; }
.skill-dependency-heading strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 13px; font-weight: 600; }
.skill-dependency-heading span { color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; }
.skill-dependency-list { overflow: hidden; border: 1px solid var(--dsw-alias-border-primary, #e5e6eb); border-radius: 11px; }
.skill-dependency-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 12px; padding: 13px 14px; background: var(--dsw-alias-bg-layer-1, #fff); }
.skill-dependency-row + .skill-dependency-row { border-top: 1px solid var(--dsw-alias-border-primary, #eef0f2); }
.skill-dependency-row.is-warning { background: color-mix(in srgb, #fff6e7 55%, var(--dsw-alias-bg-layer-1, #fff)); }
.skill-dependency-row.is-error { background: color-mix(in srgb, #fff0ee 48%, var(--dsw-alias-bg-layer-1, #fff)); }
.skill-dependency-main { display: flex; align-items: flex-start; gap: 11px; min-width: 0; }
.skill-dependency-icon { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border: 1px solid var(--dsw-alias-border-primary, #e2e7ef); border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f5f8fc); color: var(--dsw-alias-label-secondary, #475467); }
.skill-dependency-icon svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.skill-dependency-copy { min-width: 0; }
.skill-dependency-name { display: flex; align-items: baseline; flex-wrap: wrap; gap: 7px; min-width: 0; }
.skill-dependency-name strong { color: var(--dsw-alias-label-primary, #171a21); font-size: 13px; font-weight: 600; }
.skill-dependency-name code { overflow: hidden; color: var(--dsw-alias-label-tertiary, #86909c); font: 10.5px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; text-overflow: ellipsis; white-space: nowrap; }
.skill-dependency-copy > p { margin: 2px 0 0; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; line-height: 18px; }
.skill-dependency-copy > p.skill-dependency-message { margin-top: 5px; font-size: 11px; line-height: 17px; }
.skill-dependency-message.warning { color: #a15c07; }
.skill-dependency-message.error { color: #c4322b; }
.skill-dependency-status { display: inline-flex; align-items: center; gap: 5px; min-height: 22px; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 550; line-height: 20px; white-space: nowrap; }
.skill-dependency-status::before { content: ""; width: 5px; height: 5px; flex: none; border-radius: 50%; background: currentColor; }
.skill-dependency-status.new, .skill-dependency-status.installing { background: #eff6ff; color: #175cd3; }
.skill-dependency-status.existing, .skill-dependency-status.installed { background: #eaf7f1; color: #087a55; }
.skill-dependency-status.unauthorized { background: #fff6e7; color: #a15c07; }
.skill-dependency-status.unresolved, .skill-dependency-status.failed { background: #fff0ee; color: #c4322b; }
.skill-dependency-status.installing::before { width: 10px; height: 10px; border: 1.5px solid currentColor; border-right-color: transparent; background: transparent; animation: skill-dependency-spin .7s linear infinite; }
.skill-dependency-alert { display: flex; align-items: flex-start; gap: 8px; margin-top: 12px; padding: 10px 12px; border: 1px solid #f1d9b5; border-radius: 9px; background: #fff6e7; color: #a15c07; font-size: 11.5px; line-height: 19px; }
.skill-dependency-alert.error { border-color: #f2ccc8; background: #fff0ee; color: #c4322b; }
.skill-dependency-alert svg, .skill-dependency-note svg { width: 15px; height: 15px; flex: none; margin-top: 2px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.skill-dependency-note { display: flex; align-items: flex-start; gap: 8px; margin: 14px 0 2px; padding: 10px 12px; border-radius: 9px; background: var(--dsw-alias-bg-layer-2, #f6f7f8); color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; line-height: 19px; }
.skill-dependency-footer-summary { display: block; margin-top: 12px; color: var(--dsw-alias-label-tertiary, #86909c); font-size: 11.5px; }
@keyframes skill-dependency-spin { to { transform: rotate(360deg); } }
@media (max-width: 680px) {
  .skill-install-version { display: none; }
  .skill-dependency-row { gap: 8px; padding: 12px; }
  .skill-dependency-name code { flex-basis: 100%; }
}
@media (prefers-reduced-motion: reduce) { .skill-dependency-status.installing::before { animation: none; } }
`;
