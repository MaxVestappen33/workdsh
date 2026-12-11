import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives';
import * as React from 'react';
import { LogoMark } from 'workdsh-ui';
import { MINI_STYLES } from './client/styles.js';
import { ASSISTANT_SESSION_TITLE, ensureAssistantSessionWith, mainViewSessionId, type AssistantSessionPort, type AssistantSessionSnapshot } from './session.js';

export const name = 'workdsh-tongyun-mini-assistant-chat-client';
export const inject = ['slots', 'sessions', 'workspaces', 'uiWorkspace'];

type SessionId = Awaited<ReturnType<ISessions['create']>>;
type SessionRef = ReturnType<ISessions['retain']>;

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    miniAssistant: unknown;
  }
}

const SESSION_KEY = 'workdsh.tongyun-mini.sessionId';
const SESSION_NAMED_KEY = 'workdsh.tongyun-mini.named';
let activeAssistantSessionId: SessionId | undefined;
let ensurePromise: Promise<void> | undefined;
let bindingGeneration = 0;

declare global {
  interface Window {
    workdshMiniAssistant?: {
      surface?: string;
      closePanel?: () => void;
      openMainWindow?: (sessionId?: string) => void;
      onShown?: (callback: () => void) => () => void;
    };
    workdshShell?: {
      reportTaskCount?: (count: number) => void;
      getFloatingBallEnabled?: () => Promise<boolean>;
      setFloatingBallEnabled?: (enabled: boolean) => Promise<boolean>;
      onOpenSession?: (callback: (sessionId: string) => void) => () => void;
    };
  }
}

function MiniHeader(): React.ReactElement {
  return (
    <div className="tongyun-mini-header">
      <button
        className="tongyun-mini-collapse"
        type="button"
        aria-label="收起悬浮助手"
        onClick={() => window.workdshMiniAssistant?.closePanel?.()}
      >
        <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
          <rect x="2.5" y="3" width="11" height="10" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M5.2 8h5.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
        <span className="tongyun-mini-tooltip" role="tooltip">收起</span>
      </button>
      <div className="tongyun-mini-brand">
        <LogoMark size={26} idPrefix="tongyun-mini-header" />
        <span>警务助手</span>
      </div>
      <button
        className="tongyun-mini-open-main"
        type="button"
        aria-label="打开主窗口"
        onClick={() => {
          const sessionId = activeAssistantSessionId ?? window.localStorage.getItem(SESSION_KEY) ?? undefined;
          window.workdshMiniAssistant?.openMainWindow?.(sessionId === undefined ? undefined : String(sessionId));
        }}
      >
        <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
          <rect x="2.5" y="4.8" width="8.7" height="8.7" rx="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8.6 3.4h4v4M12.4 3.6 7.7 8.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="tongyun-mini-tooltip" role="tooltip">打开主窗口</span>
      </button>
    </div>
  );
}

/** 与官方通用设置行保持一致的外距、字号与分隔线。 */
const SETTINGS_ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '24px',
  padding: '16px 0',
  borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
};
const SETTINGS_TITLE_STYLE: React.CSSProperties = {
  fontSize: '14px',
  lineHeight: '20px',
  color: 'var(--dsw-alias-label-primary)',
};
const SETTINGS_DESCRIPTION_STYLE: React.CSSProperties = {
  fontSize: '12px',
  lineHeight: '18px',
  marginTop: '4px',
  color: 'var(--dsw-alias-label-secondary)',
};

/** 「通用设置」里的悬浮球开关；状态与显隐由载体主进程持有。 */
function FloatingBallSettingsRow(): React.ReactElement | null {
  const shell = window.workdshShell;
  const [enabled, setEnabled] = React.useState<boolean | undefined>(undefined);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (shell?.getFloatingBallEnabled === undefined) return;
    let alive = true;
    void shell.getFloatingBallEnabled()
      .then((value) => { if (alive) setEnabled(value); })
      .catch(() => { /* 读取失败时不出开关，避免展示错误状态 */ });
    return () => { alive = false; };
  }, [shell]);
  if (enabled === undefined || shell?.setFloatingBallEnabled === undefined) return null;
  return (
    <div style={SETTINGS_ROW_STYLE}>
      <div>
        <div style={SETTINGS_TITLE_STYLE}>悬浮球</div>
        <div style={SETTINGS_DESCRIPTION_STYLE}>开启后显示悬浮球，可随时打开悬浮助手面板</div>
      </div>
      <Switch
        checked={enabled}
        disabled={busy}
        label="悬浮球"
        onChange={(next) => {
          setBusy(true);
          setEnabled(next);
          void shell.setFloatingBallEnabled?.(next)
            .then((value) => setEnabled(value))
            .catch(() => setEnabled(!next))
            .finally(() => setBusy(false));
        }}
      />
    </div>
  );
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function renameAssistantSession(reference: SessionRef, force: boolean): Promise<void> {
  if (!force && window.localStorage.getItem(SESSION_NAMED_KEY) === '1') return;
  try {
    const result = await reference.binding.session.rename(ASSISTANT_SESSION_TITLE);
    // 只有 Host 接受改名才记录已命名，失败时下次打开会重试补写。
    if (result.ok) window.localStorage.setItem(SESSION_NAMED_KEY, '1');
  } catch (error) {
    // 改名失败不影响会话使用，保留原标题继续。
    console.warn('[tongyun-mini-assistant] rename session failed', error);
  }
}

async function openAssistantSession(
  ctx: Context,
  sessions: ISessions,
  sessionId: SessionId,
  forceRename: boolean,
): Promise<boolean> {
  try {
    await sessions.using(sessionId, { source: 'miniAssistant' }, async (reference) => {
      await reference.ready;
      await renameAssistantSession(reference, forceRename);
    });
    activeAssistantSessionId = sessionId;
    ctx.uiWorkspace.openSession(sessionId);
    return true;
  } catch {
    return false;
  }
}

/** 把真实会话控制器接到可测试的复用状态机上。 */
function assistantSessionPort(ctx: Context, sessions: ISessions): AssistantSessionPort {
  return {
    refresh: () => sessions.refresh(),
    snapshot: () => sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot,
    open: (sessionId, forceRename) => openAssistantSession(ctx, sessions, sessionId as SessionId, forceRename),
    create: async () => {
      // 面板窗口的工作区列表可能仍在加载；为空时补一次默认工作区初始化，
      // 避免面板首屏停在「请选择工作区」。
      const workspaces = ctx.workspaces;
      type WorkspaceRow = NonNullable<Awaited<ReturnType<typeof workspaces.initializeDefault>>>;
      let workspace: WorkspaceRow | undefined = workspaces.list.getSnapshot().items[0];
      if (workspace === undefined) {
        try {
          workspace = await workspaces.initializeDefault();
        } catch {
          return undefined;
        }
      }
      if (workspace === undefined) return undefined;
      try {
        return String(await sessions.create({ workspaceId: workspace.workspaceId, cwd: workspace.path }));
      } catch {
        // Workspace or Session controller may not be ready yet.
        return undefined;
      }
    },
    getStored: () => window.localStorage.getItem(SESSION_KEY),
    setStored: (sessionId) => window.localStorage.setItem(SESSION_KEY, sessionId),
    clearStored: () => window.localStorage.removeItem(SESSION_KEY),
    isNamed: () => window.localStorage.getItem(SESSION_NAMED_KEY) === '1',
    clearNamed: () => window.localStorage.removeItem(SESSION_NAMED_KEY),
    sleep: delay,
  };
}

/**
 * 面板窗口启动时官方工作台也会恢复/新建一条临时空白会话，可能在本插件
 * 打开会话之后才完成，把输入框切走。这里在随后几秒内持续核对主视图绑定，
 * 发现被覆盖就重新打开悬浮球会话，确保输入始终落在同一条会话。
 */
async function holdAssistantBinding(ctx: Context, sessions: ISessions): Promise<void> {
  const generation = ++bindingGeneration;
  const expected = activeAssistantSessionId;
  if (expected === undefined) return;
  const checkpoints = [250, 500, 750, 1000, 1500, 2000];
  let rebound = false;
  for (const wait of checkpoints) {
    await delay(wait);
    if (generation !== bindingGeneration) return;
    const snapshot = sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot;
    if (mainViewSessionId(snapshot) === expected) continue;
    if (!rebound) {
      rebound = true;
      console.warn('[tongyun-mini-assistant] rebind assistant session', expected);
    }
    ctx.uiWorkspace.openSession(expected as SessionId);
  }
}

/**
 * Reuse the single “悬浮球会话” Session. When it is missing (for example the
 * user deleted it), create a fresh one instead of surfacing an error.
 */
async function ensureAssistantSessionInner(ctx: Context): Promise<void> {
  const sessions = ctx.sessions as unknown as ISessions;
  const ready = await ensureAssistantSessionWith(assistantSessionPort(ctx, sessions));
  if (!ready) {
    console.warn('[tongyun-mini-assistant] unable to create or open the assistant session');
    return;
  }
  void holdAssistantBinding(ctx, sessions);
}

async function ensureAssistantSession(ctx: Context): Promise<void> {
  if (ensurePromise !== undefined) return ensurePromise;
  ensurePromise = ensureAssistantSessionInner(ctx).finally(() => {
    ensurePromise = undefined;
  });
  return ensurePromise;
}

export function apply(ctx: Context): void {
  const taskShell = window.workdshShell;
  if (taskShell?.reportTaskCount !== undefined) {
    // Main workbench window: relay the running-session count to the floating ball.
    const sessions = ctx.sessions as unknown as ISessions;
    let lastCount = -1;
    const report = () => {
      const byId = sessions.list.getSnapshot().byId as Record<string, { running?: boolean } | undefined>;
      const count = Object.values(byId).filter(item => item?.running === true).length;
      if (count === lastCount) return;
      lastCount = count;
      taskShell.reportTaskCount?.(count);
    };
    report();
    ctx.effect(() => sessions.list.subscribe(report), 'workdsh.tongyun-mini.task-count');
    ctx.effect(() => {
      const off = taskShell.onOpenSession?.((sessionId) => {
        const sessions = ctx.sessions as unknown as ISessions;
        let opened = false;
        const open = (): void => {
          if (opened) return;
          const present = sessions.list.getSnapshot().byId[sessionId as SessionId] !== undefined;
          if (present) {
            opened = true;
            console.warn('[tongyun-mini-assistant] open main session', sessionId);
            ctx.uiWorkspace.openSession(sessionId as SessionId);
          }
        };
        open();
        void sessions.refresh().then(() => {
          open();
          if (!opened) console.warn('[tongyun-mini-assistant] main session missing', sessionId);
        }).catch((error: unknown) => {
          console.warn('[tongyun-mini-assistant] session refresh failed', error);
        });
      });
      return () => off?.();
    }, 'workdsh.tongyun-mini.open-session');
    // 「通用设置」中的悬浮球开关：排在官方「字号大小」(11) 与「工作步骤展示」(12) 之间。
    ctx.slots.inject('settings.general.item', () => ctx.slots.register(
      { name: 'settings.general.item', id: 'tongyun-floating-ball', order: 11.5 },
      FloatingBallSettingsRow));
    return;
  }

  if (window.workdshMiniAssistant?.surface !== 'mini') return;

  document.documentElement.classList.add('workdsh-mini');
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.workdsh = 'tongyun-mini-assistant';
    style.textContent = MINI_STYLES;
    document.head.append(style);
    return () => {
      style.remove();
      document.documentElement.classList.remove('workdsh-mini');
    };
  }, 'workdsh.tongyun-mini.styles');

  // Single slots render the lowest priority, so shadow the official header instead of appending to it.
  ctx.slots.inject('conversation.header', () => ctx.slots.register(
    { name: 'conversation.header', priority: -1000 }, MiniHeader));

  void ensureAssistantSession(ctx);
  ctx.effect(() => {
    const off = window.workdshMiniAssistant?.onShown?.(() => {
      // 面板重新显示时重新校验会话，用户删除“悬浮球会话”后会自动补建。
      void ensureAssistantSession(ctx);
    });
    return () => off?.();
  }, 'workdsh.tongyun-mini.shown');
}
