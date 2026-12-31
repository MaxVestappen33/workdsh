/**
 * 对话产物卡片动作：覆盖官方 open-in-app 的分体按钮，在「更多打开方式」菜单里
 * 追加「上架申请」项；仅当产物是技能包（.zip）或 SKILL.md 时回显该项。
 * 点击后跳转到「专家 · 技能 · 连接器」的技能面板并打开上架申请弹窗。
 */
import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  IconChevronDownOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconRightUpOutlineRegular,
  IconUploadOutlineRegular,
  Menu,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives';
import type { SkillManagementClient } from './management.js';

export interface DeliverableListingActionProps {
  readonly actionUrl?: string;
  readonly available?: boolean;
  readonly pending?: boolean;
  readonly onAction?: (action: 'open' | 'reveal', application?: string) => Promise<unknown> | unknown;
  readonly management: SkillManagementClient;
  /** 跳转到技能面板并请求打开该产物的上架申请弹窗。 */
  readonly openDeliverableListing?: (actionUrl: string) => void;
}

interface NativeApplication {
  readonly id: string;
  readonly name: string;
  readonly default: boolean;
  readonly icon: string | null;
}

interface DeliverableInfo {
  readonly name: string;
  readonly eligible: boolean;
}

const infoCache = new Map<string, Promise<DeliverableInfo | null>>();

/** 与官方 open-in-app 的解析口径一致：只接受带合法字段的原生应用列表。 */
function parseApplications(value: unknown): readonly NativeApplication[] {
  if (!Array.isArray(value)) throw new Error('invalid native application list');
  const applications: NativeApplication[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') throw new Error('invalid native application entry');
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id
      || typeof row.name !== 'string'
      || typeof row.default !== 'boolean'
      || !(row.icon === null || (typeof row.icon === 'string' && /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(row.icon)))) {
      throw new Error('invalid native application entry');
    }
    applications.push({ id: row.id, name: row.name, default: row.default, icon: row.icon as string | null });
  }
  return applications;
}

const deliverableActionCss = `
.wd-skill-dlv-anchor{flex:none;align-self:center;display:inline-flex}
.wd-skill-dlv-split{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);height:24px;font-family:var(--dsw-font-family);align-items:stretch;display:inline-flex;overflow:hidden;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l4);border:0}
.wd-skill-dlv-main,.wd-skill-dlv-chevron{color:var(--dsw-alias-label-primary);white-space:nowrap;cursor:pointer;background:0 0;border:0;justify-content:center;align-items:center;font-size:11px;line-height:16px;display:inline-flex}
.wd-skill-dlv-main{gap:4px;min-width:24px;padding:3px 5px}
.wd-skill-dlv-chevron{border-left:.5px solid var(--dsw-alias-border-l4);min-width:24px;color:var(--dsw-alias-label-secondary);padding:3px 4px 3px 3px}
.wd-skill-dlv-main:focus-visible,.wd-skill-dlv-chevron:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}
@media (hover:hover){.wd-skill-dlv-main:hover:not(:disabled),.wd-skill-dlv-chevron:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.wd-skill-dlv-main:disabled,.wd-skill-dlv-chevron:disabled{cursor:default}
.wd-skill-dlv-appIcon{object-fit:contain}
.wd-skill-dlv-skeleton{border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-interactive-bg-hover);flex:none;display:inline-block;width:13px;height:13px}
`;

function ApplicationIcon({ source, size = 14 }: { readonly source: string | null; readonly size?: number }) {
  const [failed, setFailed] = useState(false);
  if (source === null || failed) return <IconRightUpOutlineRegular size={size} />;
  return <img src={source} width={size} height={size} className="wd-skill-dlv-appIcon" alt="" draggable={false} onError={() => setFailed(true)} />;
}

export function DeliverableListingAction({ actionUrl, available, pending, onAction, management, openDeliverableListing }: DeliverableListingActionProps) {
  const url = typeof actionUrl === 'string' && actionUrl ? actionUrl : undefined;
  const enabled = available === true && url !== undefined;
  const [apps, setApps] = useState<readonly NativeApplication[]>([]);
  const [appsLoading, setAppsLoading] = useState(true);
  const [appsFailed, setAppsFailed] = useState(false);
  const [info, setInfo] = useState<DeliverableInfo | undefined>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const generation = useRef(0);

  const loadApps = useCallback(async (initial: boolean) => {
    if (!url || !enabled) return;
    const current = ++generation.current;
    if (initial) setAppsLoading(true);
    try {
      const response = await fetch(url, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('failed');
      const next = parseApplications(await response.json());
      if (current !== generation.current) return;
      setApps(next);
      setAppsFailed(false);
    } catch {
      if (current !== generation.current) return;
      setAppsFailed(true);
      if (initial) setApps([]);
    } finally {
      if (current === generation.current) setAppsLoading(false);
    }
  }, [url, enabled]);

  useEffect(() => {
    if (!enabled) return;
    void loadApps(true);
    return () => { generation.current += 1; };
  }, [enabled, loadApps]);

  useEffect(() => {
    if (!url || !enabled) return;
    let cancelled = false;
    let task = infoCache.get(url);
    if (!task) {
      task = management.deliverableInfo(url)
        .then(value => ({ name: value.name, eligible: value.eligible }))
        .catch(() => null);
      infoCache.set(url, task);
      void task.then(result => { if (result === null) infoCache.delete(url); });
    }
    void task.then(result => { if (!cancelled && result) setInfo(result); });
    return () => { cancelled = true; };
  }, [url, enabled, management]);

  const openListing = () => {
    setMenuOpen(false);
    if (url) openDeliverableListing?.(url);
  };

  const run = useCallback((action: 'open' | 'reveal', application?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    void Promise.resolve(onAction?.(action, application))
      .catch(() => undefined)
      .finally(() => { inFlight.current = false; setBusy(false); });
  }, [onAction]);

  if (!enabled || !url) return null;

  const eligible = info?.eligible === true;
  const preferred = apps.find(app => app.default) ?? apps[0];
  const disabled = busy || pending === true || appsLoading;
  const revealDefault = preferred === undefined && !appsLoading;
  const hasMenu = appsLoading || appsFailed || apps.length > 0 || eligible;
  const primaryLabel = preferred === undefined ? '显示文件位置' : `用 ${preferred.name} 打开`;

  const onMenuSelect = (id: string) => {
    if (id === 'skill-listing') { openListing(); return; }
    if (id === 'reveal') { setMenuOpen(false); run('reveal'); return; }
    if (id.startsWith('app:')) { setMenuOpen(false); run('open', id.slice(4)); return; }
    if (id === 'default') { setMenuOpen(false); run('open'); }
  };

  const primary = () => {
    if (disabled) return;
    if (revealDefault) { run('reveal'); return; }
    if (preferred !== undefined && !preferred.default) { run('open', preferred.id); return; }
    run('open');
  };

  const items: MenuEntry[] = [
    ...apps.map(app => ({
      id: `app:${app.id}`,
      icon: <ApplicationIcon source={app.icon} />,
      label: app.id === preferred?.id ? `${app.name}（默认）` : app.name,
    })),
    ...(appsFailed ? [{ id: 'unavailable', label: '无法获取应用列表', disabled: true }] : []),
  ];
  const footer: MenuEntry[] = [
    ...(eligible ? [{ id: 'skill-listing', icon: <IconUploadOutlineRegular />, label: '上架申请' }] : []),
    {
      id: 'reveal',
      icon: <IconFolderOpenOutlineRegular />,
      label: revealDefault ? '显示文件位置（默认）' : '显示文件位置',
    },
  ];

  const icon = appsLoading && preferred === undefined
    ? <span className="wd-skill-dlv-skeleton" aria-hidden="true" />
    : revealDefault
      ? <IconFolderOpenOutlineRegular size={13} />
      : <ApplicationIcon source={preferred?.icon ?? null} size={13} />;

  return <>
    <style>{deliverableActionCss}</style>
    <Menu
      className="wd-skill-dlv-anchor"
      open={menuOpen && !disabled && hasMenu}
      autoFocus
      portal
      dense
      align="end"
      onClose={() => setMenuOpen(false)}
      items={items}
      footer={footer}
      onSelect={onMenuSelect}
      anchor={<div className="wd-skill-dlv-split" data-open-target="file" data-size="compact" data-open-path="" data-state={disabled ? 'busy' : 'idle'}>
        <button
          type="button"
          className="wd-skill-dlv-main"
          disabled={disabled}
          aria-label={primaryLabel}
          onClick={primary}
        >{icon}</button>
        {hasMenu ? <button
          type="button"
          className="wd-skill-dlv-chevron"
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={menuOpen && !disabled}
          aria-label="更多打开方式"
          onClick={() => { if (!menuOpen) void loadApps(false); setMenuOpen(value => !value); }}
        ><IconChevronDownOutlineRegular size={10} /></button> : null}
      </div>}
    />
  </>;
}
