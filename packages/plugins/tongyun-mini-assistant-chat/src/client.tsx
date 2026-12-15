import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import * as React from 'react';
import { LogoMark } from 'workdsh-ui';
import { EMPTY_CATALOG, fetchPanelCatalog, type PanelCatalog } from './client/catalog.js';
import { ensureFloatingWorkspace, floatingWorkspaceId, installWorkspaceDeleteGuard } from './client/workspace-guard.js';
import { MINI_STYLES } from './client/styles.js';
import {
  PANEL_MODES, evaluateWebModeAvailability, isPanelMode, namedKeyFor, panelModeDefinition,
  readDefaultPanelMode, readWebModeConfig, sessionKeyFor, webSkillDraft, type PanelMode,
  type WebModeAvailability, type WebModeConfig,
} from './panel-mode.js';
import { ensureAssistantSessionWith, mainViewSessionId, type AssistantSessionPort, type AssistantSessionSnapshot } from './session.js';

export const name = 'workdsh-tongyun-mini-assistant-chat-client';
// conversation：读写会话输入框草稿；remote：按配置切换会话模型。
// 缺少注入时 cordis 会在属性访问处直接抛错，整段页面分析配置绑定会被中断。
export const inject = ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'conversation', 'remote'];

type SessionId = Awaited<ReturnType<ISessions['create']>>;
type SessionRef = ReturnType<ISessions['retain']>;

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    miniAssistant: unknown;
  }
}

declare global {
  interface Window {
    workdshMiniAssistant?: {
      surface?: string;
      closePanel?: () => void;
      openMainWindow?: (sessionId?: string) => void;
      onShown?: (callback: () => void) => () => void;
      getPanelPinned?: () => Promise<boolean>;
      setPanelPinned?: (pinned: boolean) => Promise<boolean>;
      setPanelMode?: (mode: string) => Promise<string>;
    };
    workdshShell?: {
      reportTaskCount?: (count: number) => void;
      getFloatingBallEnabled?: () => Promise<boolean>;
      setFloatingBallEnabled?: (enabled: boolean) => Promise<boolean>;
      onOpenSession?: (callback: (sessionId: string) => void) => () => void;
    };
  }
}

let sessionContext: Context | undefined;
let sessionQueue: Promise<void> = Promise.resolve();
let bindingGeneration = 0;
/** 每个模式各自保留的活动会话，切换模式时互不影响。 */
const activeSessions = new Map<PanelMode, SessionId>();

/* ------------------------------------------------------------------ 面板模式状态 */

interface PanelModeSnapshot {
  readonly mode: PanelMode;
  readonly webConfig: WebModeConfig;
  readonly catalog: PanelCatalog;
  readonly availability: WebModeAvailability;
}

function initialSnapshot(): PanelModeSnapshot {
  const webConfig = readWebModeConfig(window.localStorage);
  return {
    mode: readDefaultPanelMode(window.localStorage),
    webConfig,
    catalog: EMPTY_CATALOG,
    availability: evaluateWebModeAvailability(webConfig, EMPTY_CATALOG),
  };
}

let snapshot: PanelModeSnapshot = initialSnapshot();
const modeListeners = new Set<() => void>();

function publish(patch: Partial<PanelModeSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of modeListeners) listener();
}

function subscribeMode(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => { modeListeners.delete(listener); };
}

function usePanelSnapshot(): PanelModeSnapshot {
  return React.useSyncExternalStore(subscribeMode, () => snapshot);
}

/** 用 html 属性切换输入区形态，避免出现「切换后样式不生效」的中间态。 */
function applyModeAttribute(mode: PanelMode): void {
  document.documentElement.dataset.workdshPanelMode = mode;
  // 三种模式共用同一窗口但宽度不同，交给载体按模式调整尺寸。
  void window.workdshMiniAssistant?.setPanelMode?.(mode);
}

async function refreshCatalog(): Promise<void> {
  try {
    const catalog = await fetchPanelCatalog();
    publish({ catalog, availability: evaluateWebModeAvailability(snapshot.webConfig, catalog) });
  } catch (error) {
    const catalog: PanelCatalog = {
      ...snapshot.catalog,
      loaded: false,
      error: error instanceof Error ? error.message : '无法读取本地技能、专家与模型列表。',
    };
    publish({ catalog, availability: evaluateWebModeAvailability(snapshot.webConfig, catalog) });
  }
  // 目录晚于面板加载时补做一次页面分析会话绑定。
  if (snapshot.mode === 'web' && snapshot.availability.available && sessionContext !== undefined) {
    void applyWebModeBinding(sessionContext, 'web');
  }
}

/* ------------------------------------------------------------------ 会话 */

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function openAssistantSession(
  ctx: Context,
  sessions: ISessions,
  mode: PanelMode,
  sessionId: SessionId,
  fresh: boolean,
): Promise<boolean> {
  try {
    await sessions.using(sessionId, { source: 'miniAssistant' }, async (reference) => {
      await reference.ready;
    });
    activeSessions.set(mode, sessionId);
    ctx.uiWorkspace.openSession(sessionId);
    // 助理面板隐藏了权限选择器，新建会话时统一设为「工作区内修改」。
    if (mode === 'assistant' && fresh) void applyAssistantDefaults(sessions, sessionId);
    return true;
  } catch {
    return false;
  }
}

/** 助理面板：权限固定为工作区内修改（面板内不展示该选择器）。 */
async function applyAssistantDefaults(sessions: ISessions, sessionId: SessionId): Promise<void> {
  try {
    await sessions.using(sessionId, { source: 'miniAssistant' }, async (reference) => {
      await reference.ready;
      await reference.binding.session.command('/permission workspace-write');
    });
  } catch (error) {
    console.warn('[tongyun-mini-assistant] apply assistant defaults failed', error);
  }
}

/** 把真实会话控制器接到可测试的复用状态机上。 */
function assistantSessionPort(ctx: Context, sessions: ISessions, mode: PanelMode): AssistantSessionPort {
  const sessionKey = sessionKeyFor(mode);
  const namedKey = namedKeyFor(mode);
  return {
    title: panelModeDefinition(mode).sessionTitle,
    refresh: () => sessions.refresh(),
    snapshot: () => sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot,
    open: (sessionId, forceRename) => openAssistantSession(ctx, sessions, mode, sessionId as SessionId, forceRename),
    create: async () => {
      // 面板会话统一落在「悬浮球工作区」：先确保它存在，再按 id 取行。
      const workspacePort = ctx.workspaces as unknown as Parameters<typeof ensureFloatingWorkspace>[0];
      await ensureFloatingWorkspace(workspacePort).catch(() => undefined);
      const workspaces = ctx.workspaces;
      type WorkspaceRow = NonNullable<Awaited<ReturnType<typeof workspaces.initializeDefault>>>;
      const floatingId = floatingWorkspaceId();
      const rows = workspaces.list.getSnapshot().items as readonly WorkspaceRow[];
      let workspace: WorkspaceRow | undefined = floatingId === undefined
        ? undefined
        : rows.find(row => row.workspaceId === floatingId);
      workspace ??= rows[0];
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
    getStored: () => window.localStorage.getItem(sessionKey),
    setStored: (sessionId) => window.localStorage.setItem(sessionKey, sessionId),
    clearStored: () => window.localStorage.removeItem(sessionKey),
    // 已保存会话必须仍属于悬浮球工作区，否则重建，避免旧会话跑到默认工作区。
    isReusable: (sessionId) => {
      const floatingId = floatingWorkspaceId();
      if (floatingId === undefined) return true;
      const byId = sessions.list.getSnapshot().byId as Record<string, { workspaceId?: string } | undefined>;
      const workspaceId = byId[sessionId]?.workspaceId;
      // 摘要里可能没有工作区字段：只有明确知道它在别的工作区时才拒绝复用。
      return workspaceId === undefined || workspaceId === floatingId;
    },
    isNamed: () => window.localStorage.getItem(namedKey) === '1',
    clearNamed: () => window.localStorage.removeItem(namedKey),
    sleep: delay,
  };
}

/**
 * 面板窗口启动时官方工作台也会恢复/新建一条临时空白会话，可能在本插件
 * 打开会话之后才完成，把输入框切走。这里在随后几秒内持续核对主视图绑定，
 * 发现被覆盖就重新打开当前模式的会话，确保输入始终落在同一条会话。
 */
async function holdAssistantBinding(ctx: Context, sessions: ISessions, mode: PanelMode): Promise<void> {
  const generation = ++bindingGeneration;
  const expected = activeSessions.get(mode);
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

/** 页面分析会话切到默认专家：只在会话仍是空白时由 Host 接受，失败不阻断使用。 */
async function bindWebExpert(sessionId: string, expertId: string): Promise<void> {
  try {
    const response = await fetch('/api/workdsh-experts', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'switch-expert', payload: { sessionId, expertId } }),
    });
    const body = await response.json().catch(() => null) as { ok?: boolean; error?: { message?: string } } | null;
    if (body?.ok !== true) {
      console.warn('[tongyun-mini-assistant] bind expert failed', body?.error?.message ?? 'unknown');
    }
  } catch (error) {
    console.warn('[tongyun-mini-assistant] bind expert failed', error);
  }
}

/**
 * 把目录 key 还原成 Host 的 provider/model。
 * 自定义模型直接拆 key；市场模型装在 llm-pi-ai 的独立路由里，需要查详情拿到路由名与 modelCode。
 */
async function modelSelectionFor(key: string): Promise<{ provider: string, model: string } | undefined> {
  if (key.startsWith('custom:')) {
    const parts = key.split(':');
    const provider = parts[1];
    const model = parts.slice(2).join(':');
    if (provider === undefined || model === undefined || provider.length === 0 || model.length === 0) return undefined;
    return { provider, model };
  }
  if (!key.startsWith('market:')) return undefined;
  const id = key.slice('market:'.length);
  if (id.length === 0) return undefined;
  try {
    const response = await fetch('/api/workdsh-model-market', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'detail', payload: { id } }),
    });
    const body = await response.json().catch(() => null) as {
      ok?: boolean;
      value?: { installed?: boolean; route?: string; model?: { modelCode?: string } };
    } | null;
    if (body?.ok !== true || body.value?.installed !== true) return undefined;
    const route = body.value.route;
    const modelCode = body.value.model?.modelCode;
    if (typeof route !== 'string' || route.length === 0) return undefined;
    if (typeof modelCode !== 'string' || modelCode.length === 0) return undefined;
    return { provider: route, model: modelCode };
  } catch (error) {
    console.warn('[tongyun-mini-assistant] resolve market model failed', error);
    return undefined;
  }
}

/** 页面分析会话按配置切换模型；拿不到映射时保留当前模型，不阻断使用。 */
async function applyWebModel(ctx: Context, sessionId: string): Promise<void> {
  const target = await modelSelectionFor(snapshot.webConfig.modelKey);
  if (target === undefined) {
    console.warn('[tongyun-mini-assistant] web model skipped', snapshot.webConfig.modelKey);
    return;
  }
  const remote = (ctx as unknown as {
    remote?: { session?: { selectModel?: (request: unknown) => Promise<unknown> } };
  }).remote;
  try {
    await remote?.session?.selectModel?.({ sessionId, provider: target.provider, model: target.model });
    console.warn('[tongyun-mini-assistant] web model applied', target.provider, target.model);
  } catch (error) {
    console.warn('[tongyun-mini-assistant] select web model failed', error);
  }
}

/**
 * 把默认技能指令写进会话输入框。
 * 只在持有会话引用期间输入框才可寻址，因此整个写入过程包在 using 里；
 * 面板刚打开时输入框可能尚未挂载，按固定节奏重试；被清空时最多补写一次，
 * 用户已经写了内容则不再覆盖。
 */
async function prefillWebSkill(
  ctx: Context,
  sessions: ISessions,
  sessionId: SessionId,
  draft: string,
): Promise<void> {
  await sessions.using(sessionId, { source: 'miniAssistant' }, async (reference) => {
    await reference.ready.catch(() => undefined);
    let written = 0;
    for (let attempt = 0; attempt < 30; attempt++) {
      const current = (() => {
        try {
          const input = ctx.conversation.input.for(reference.binding.ctx);
          return { input, text: input.state.getSnapshot().draft };
        } catch (error) {
          console.warn('[tongyun-mini-assistant] web skill draft unresolved', error);
          return undefined;
        }
      })();
      if (current === undefined) {
        await delay(200);
        continue;
      }
      if (current.text.trim().length > 0) {
        console.warn('[tongyun-mini-assistant] web skill draft present', JSON.stringify(current.text));
        return;
      }
      if (written >= 2) {
        console.warn('[tongyun-mini-assistant] web skill draft lost after write');
        return;
      }
      current.input.setDraft(draft);
      written += 1;
      console.warn('[tongyun-mini-assistant] web skill draft written', JSON.stringify(draft));
      // 输入框重新挂载可能把草稿清空，等一下再核验一次。
      await delay(400);
    }
  });
}

/** 打开页面分析会话后按配置预填技能指令，并在需要时绑定默认专家。 */
async function applyWebModeBinding(ctx: Context, mode: PanelMode): Promise<void> {
  if (mode !== 'web') return;
  const sessionId = activeSessions.get('web');
  if (sessionId === undefined) return;
  const { webConfig, availability } = snapshot;
  if (!availability.available) {
    console.warn('[tongyun-mini-assistant] web binding skipped', availability.reasons.join(' | '));
    return;
  }
  const sessions = ctx.sessions as unknown as ISessions;
  // 技能预填与模型切换互不阻断：任一失败都只记录，不影响另一项。
  if (webConfig.approach === 'expert' && webConfig.expertId.length > 0) {
    void bindWebExpert(String(sessionId), webConfig.expertId);
  } else {
    const draft = webSkillDraft(webConfig);
    try {
      await prefillWebSkill(ctx, sessions, sessionId, draft);
    } catch (error) {
      console.warn('[tongyun-mini-assistant] prefill web skill draft failed', error);
    }
  }
  await applyWebModel(ctx, String(sessionId));
}

async function ensureModeSessionInner(ctx: Context, mode: PanelMode): Promise<void> {
  const sessions = ctx.sessions as unknown as ISessions;
  const ready = await ensureAssistantSessionWith(assistantSessionPort(ctx, sessions, mode));
  if (!ready) {
    console.warn('[tongyun-mini-assistant] unable to create or open the session for', mode);
    return;
  }
  void holdAssistantBinding(ctx, sessions, mode);
  void applyWebModeBinding(ctx, mode);
}

/** 切模式时串行执行，避免两条会话的打开请求互相切换主视图。 */
function ensureModeSession(ctx: Context, mode: PanelMode): Promise<void> {
  sessionContext = ctx;
  sessionQueue = sessionQueue
    .catch(() => undefined)
    .then(() => ensureModeSessionInner(ctx, mode));
  return sessionQueue;
}

function selectMode(ctx: Context, mode: PanelMode): void {
  if (!isPanelMode(mode)) return;
  if (mode === snapshot.mode) return;
  if (mode === 'web' && !snapshot.availability.available) return;
  publish({ mode });
  applyModeAttribute(mode);
  void ensureModeSession(ctx, mode);
}

/** 任务面板的新建会话：为当前模式另起一条、落到该模式的存储位并打开。 */
async function createModeSession(ctx: Context, mode: PanelMode): Promise<void> {
  const sessions = ctx.sessions as unknown as ISessions;
  const port = assistantSessionPort(ctx, sessions, mode);
  const created = await port.create();
  if (created === undefined) return;
  port.setStored(created);
  port.clearNamed();
  await port.open(created, true);
  void holdAssistantBinding(ctx, sessions, mode);
  // 新建的会话是空会话，正好按配置套用专家/技能与模型。
  void applyWebModeBinding(ctx, mode);
}

/* ------------------------------------------------------------------ 面板头部 */

function ModeIcon({ mode }: { readonly mode: PanelMode }): React.ReactElement {
  if (mode === 'assistant') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <path d="M2.5 4.5h11v7h-6l-3 2.2v-2.2h-2z" strokeLinejoin="round" />
      </svg>
    );
  }
  if (mode === 'task') {
    return (
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <rect x="2.5" y="2.5" width="11" height="11" rx="2.4" />
        <path d="M5.5 6h5M5.5 9h3.5" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <circle cx="8" cy="8" r="5.4" />
      <path d="M2.8 8h10.4M8 2.6c1.6 1.6 2.4 3.4 2.4 5.4S9.6 11.8 8 13.4C6.4 11.8 5.6 10 5.6 8S6.4 4.2 8 2.6Z" />
    </svg>
  );
}

function LayersIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="m8 2.4 5.4 2.8L8 8 2.6 5.2 8 2.4Z" strokeLinejoin="round" />
      <path d="m2.6 8.2 5.4 2.8 5.4-2.8" strokeLinejoin="round" />
    </svg>
  );
}

/** 左上角第二个图标：切换面板模式，各模式使用独立会话。 */
/** 顶部模式按钮直接展示当前模式，避免只有一个图标时难以理解。 */
const MODE_TRIGGER_LABEL: Readonly<Record<PanelMode, string>> = {
  assistant: '助理模式',
  task: '任务模式',
  web: '页面分析模式',
}

function ModeSwitcher({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const state = usePanelSnapshot();
  const [open, setOpen] = React.useState(false);
  const [anchor, setAnchor] = React.useState({ left: 8, top: 44 });
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const toggleRef = React.useRef<HTMLButtonElement | null>(null);
  React.useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent): void => {
      if (rootRef.current?.contains(event.target as Node) === true) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const current = panelModeDefinition(state.mode);
  return (
    <div className="tongyun-mini-mode" ref={rootRef}>
      <button
        className="tongyun-mini-collapse tongyun-mini-mode-toggle"
        ref={toggleRef}
        type="button"
        aria-label={`面板模式：${current.label}`}
        aria-expanded={open}
        data-active={open}
        onClick={() => {
          // 菜单用 fixed 定位，直接锚在按钮下方，避免被标题栏的裁剪区域切掉。
          const rect = toggleRef.current?.getBoundingClientRect();
          if (!open && rect !== undefined) setAnchor({ left: rect.left, top: rect.bottom + 6 });
          setOpen(value => !value);
        }}
      >
        <LayersIcon />
        <span className="tongyun-mini-mode-label">{MODE_TRIGGER_LABEL[state.mode]}</span>
      </button>
      {open ? (
        <div
          className="tongyun-mini-mode-menu"
          role="menu"
          style={{ left: anchor.left, top: anchor.top }}
        >
          <div className="tongyun-mini-mode-title">选择面板模式（各模式使用独立会话）</div>
          {PANEL_MODES.map((mode) => {
            const blocked = mode.value === 'web' && !state.availability.available;
            const active = mode.value === state.mode;
            return (
              <button
                key={mode.value}
                className="tongyun-mini-mode-item"
                type="button"
                role="menuitem"
                data-active={active}
                disabled={blocked}
                onClick={() => {
                  if (blocked) return;
                  setOpen(false);
                  selectMode(ctx, mode.value);
                }}
              >
                <span className="tongyun-mini-mode-glyph"><ModeIcon mode={mode.value} /></span>
                <span className="tongyun-mini-mode-body">
                  <span className="tongyun-mini-mode-name">
                    {mode.label}
                    {blocked ? <span className="tongyun-mini-mode-badge bad">不可用</span> : null}
                    {active && !blocked ? <span className="tongyun-mini-mode-badge">当前</span> : null}
                  </span>
                  <span className="tongyun-mini-mode-desc">{mode.description}</span>
                  {blocked ? <span className="tongyun-mini-mode-warn">{state.availability.reasons[0]}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function MiniHeader({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const state = usePanelSnapshot();
  const taskMode = state.mode === 'task';
  return (
    <div className="tongyun-mini-header">
      <div className="tongyun-mini-bar">
        <div className="tongyun-mini-group">
          <button
            className="tongyun-mini-collapse"
            type="button"
            aria-label="收起悬浮助手"
            onClick={() => window.workdshMiniAssistant?.closePanel?.()}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="3" width="11" height="10" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <path d="M5.2 8h5.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
            <span className="tongyun-mini-tooltip" role="tooltip">收起</span>
          </button>
          <PinnedToggle />
          {taskMode ? <TaskDrawerToggle ctx={ctx} /> : null}
          <ModeSwitcher ctx={ctx} />
        </div>
        <div className="tongyun-mini-brand">
          <LogoMark size={20} idPrefix="tongyun-mini-header" />
          <span>警务助手</span>
        </div>
        <div className="tongyun-mini-group">
          {/* 三个面板都要「新建会话」：在悬浮球工作区另起一条并立即打开。 */}
          <NewSessionButton ctx={ctx} />
          <button
            className="tongyun-mini-open-main"
            type="button"
            aria-label="打开主窗口"
            onClick={() => {
              const sessionId = activeSessions.get(state.mode) ?? window.localStorage.getItem(sessionKeyFor(state.mode)) ?? undefined;
              window.workdshMiniAssistant?.openMainWindow?.(sessionId === undefined ? undefined : String(sessionId));
            }}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="4.8" width="8.7" height="8.7" rx="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <path d="M8.6 3.4h4v4M12.4 3.6 7.7 8.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="tongyun-mini-tooltip" role="tooltip">打开主窗口</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** 任务面板的置顶开关；状态由载体持久化，默认置顶。 */
function PinnedToggle(): React.ReactElement | null {
  const bridge = window.workdshMiniAssistant;
  const [pinned, setPinned] = React.useState<boolean | undefined>(undefined);
  React.useEffect(() => {
    if (bridge?.getPanelPinned === undefined) return undefined;
    let alive = true;
    void bridge.getPanelPinned().then((value) => { if (alive) setPinned(value); }).catch(() => { /* 读不到就不显示按钮 */ });
    return () => { alive = false; };
  }, [bridge]);
  if (pinned === undefined || bridge?.setPanelPinned === undefined) return null;
  return (
    <button
      className="tongyun-mini-collapse tongyun-mini-pin"
      type="button"
      aria-label={pinned ? '取消置顶' : '置顶面板'}
      aria-pressed={pinned}
      data-active={pinned}
      onClick={() => {
        const next = !pinned;
        setPinned(next);
        void bridge.setPanelPinned?.(next).then(setPinned).catch(() => setPinned(pinned));
      }}
    >
      <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3">
        <path d="M9.6 2.4 13.6 6.4l-1.5.6-2.3 2.3.3 2.5-1 .9-4.4-4.4.9-1 2.5.3 2.3-2.3.6-1.5Z" strokeLinejoin="round" />
        <path d="M5.3 10.7 2.6 13.4" strokeLinecap="round" />
      </svg>
      <span className="tongyun-mini-tooltip" role="tooltip">{pinned ? '取消置顶' : '置顶'}</span>
    </button>
  );
}

/** 任务列表：把官方左侧工作区以覆盖抽屉形式展开，操作与主窗口完全一致。 */
function TaskDrawerToggle({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const openedAt = React.useRef<string | undefined>(undefined);
  const apply = (next: boolean): void => {
    setOpen(next);
    if (!next) {
      delete document.documentElement.dataset.workdshTaskDrawer;
      return;
    }
    document.documentElement.dataset.workdshTaskDrawer = 'open';
    // 面板窗口很窄时官方侧栏会以 56px 图标栏启动，抽屉里需要完整列表：先替用户展开一次。
    const column = document.querySelector('.pI_x6G_sidebarCol');
    if (column?.querySelector('.hHd-Xa_collapsed') != null) {
      column.querySelector<HTMLButtonElement>('.hHd-Xa_toggle')?.click();
    }
  };
  // 抽屉里的会话切换会改变主视图绑定：一旦切走就自动收起，模拟“选中后关闭”。
  React.useEffect(() => {
    if (!open) return undefined;
    const sessions = ctx.sessions as unknown as ISessions;
    const snapshotOf = (): ReturnType<typeof mainViewSessionId> =>
      mainViewSessionId(sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot);
    openedAt.current = snapshotOf();
    const off = sessions.list.subscribe(() => {
      if (snapshotOf() !== openedAt.current) apply(false);
    });
    // 用户点官方「收起侧边栏」时侧栏回到收起态，抽屉必须一起关闭，否则只剩一块空白面板。
    // 打开抽屉时可能刚由收起态展开，先等它真正展开后再监听，避免误关。
    const column = document.querySelector('.pI_x6G_sidebarCol');
    let sawExpanded = column?.querySelector('.hHd-Xa_collapsed') == null;
    const watchCollapsed = new MutationObserver(() => {
      if (column?.querySelector('.hHd-Xa_collapsed') != null) {
        if (sawExpanded) apply(false);
        return;
      }
      sawExpanded = true;
    });
    if (column !== null) watchCollapsed.observe(column, { subtree: true, attributes: true, attributeFilter: ['class'] });
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') apply(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      off();
      watchCollapsed.disconnect();
      document.removeEventListener('keydown', onKey);
    };
  }, [ctx, open]);
  React.useEffect(() => () => { delete document.documentElement.dataset.workdshTaskDrawer; }, []);
  return (
    <button
      className="tongyun-mini-collapse tongyun-mini-tasks"
      type="button"
      aria-label="任务列表"
      aria-expanded={open}
      data-active={open}
      onClick={() => apply(!open)}
    >
      <svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <rect x="2.4" y="2.6" width="11.2" height="10.8" rx="2.4" />
        <path d="M5.6 2.8v10.4" />
      </svg>
      <span className="tongyun-mini-tooltip" role="tooltip">任务列表</span>
    </button>
  );
}

/** 任务面板右上角的新建会话：为当前模式另起一条并立即打开。 */
function NewSessionButton({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const busy = React.useRef(false);
  return (
    <button
      className="tongyun-mini-collapse tongyun-mini-new-session"
      type="button"
      aria-label="新建会话"
      onClick={() => {
        if (busy.current) return;
        busy.current = true;
        void createModeSession(ctx, snapshot.mode).finally(() => { busy.current = false; });
      }}
    >
      <svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
        <rect x="2.5" y="3.2" width="11" height="9.6" rx="2.4" />
        <path d="M8 5.9v4.2M5.9 8h4.2" strokeLinecap="round" />
      </svg>
      <span className="tongyun-mini-tooltip" role="tooltip">新建会话</span>
    </button>
  );
}

/** 目录加载完成却没有任何模型时，三种面板都不可用。 */
function modelMissing(state: PanelModeSnapshot): boolean {
  return state.catalog.loaded && state.catalog.models.length === 0;
}

/** 页面分析模式在输入框上方展示默认配置；不可用时给出逐条原因。 */
function WebModeNotice(): React.ReactElement | null {
  const state = usePanelSnapshot();
  if (modelMissing(state)) {
    return (
      <div className="tongyun-mini-web-alert" role="alert">
        <div className="tongyun-mini-web-alert-title">当前面板不可用</div>
        <ul>
          <li>尚未配置任何可用模型</li>
          <li>请到「设置 → 模型管理」添加并启用模型后再使用</li>
        </ul>
      </div>
    );
  }
  if (state.mode !== 'web') return null;
  const { availability } = state;
  if (!availability.available) {
    return (
      <div className="tongyun-mini-web-alert" role="alert">
        <div className="tongyun-mini-web-alert-title">当前模式不可用</div>
        <ul>
          {availability.reasons.map(reason => <li key={reason}>{reason}</li>)}
        </ul>
      </div>
    );
  }
  // 技能、模型、能力三个标签只是重复展示配置，配置本身在「桌面悬浮球」里维护，这里不再重复。
  return null;
}

/* ------------------------------------------------------------------ 入口 */

export function apply(ctx: Context): void {
  // 工作区保护与窗口无关：主窗口负责右键菜单隐藏与删除拦截，面板窗口也要装同一套。
  const workspacePort = ctx.workspaces as unknown as Parameters<typeof ensureFloatingWorkspace>[0];
  ctx.effect(() => installWorkspaceDeleteGuard(workspacePort), 'workdsh.tongyun-mini.workspace-guard');
  void ensureFloatingWorkspace(workspacePort);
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
    return;
  }

  if (window.workdshMiniAssistant?.surface !== 'mini') return;

  document.documentElement.classList.add('workdsh-mini');
  applyModeAttribute(snapshot.mode);
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.workdsh = 'tongyun-mini-assistant';
    style.textContent = MINI_STYLES;
    document.head.append(style);
    return () => {
      style.remove();
      document.documentElement.classList.remove('workdsh-mini');
      delete document.documentElement.dataset.workdshPanelMode;
    };
  }, 'workdsh.tongyun-mini.styles');

  // 页面分析助手配置不可用时禁用发送：样式置灰 + 拦截回车/点击，避免无效请求。
  ctx.effect(() => {
    const root = document.documentElement;
    const sync = (): void => {
      if (snapshot.mode === 'web' && !snapshot.availability.available) root.dataset.workdshWebUnavailable = '1';
      else delete root.dataset.workdshWebUnavailable;
      // 没有可用模型时三种面板都禁用发送。
      if (modelMissing(snapshot)) root.dataset.workdshModelUnavailable = '1';
      else delete root.dataset.workdshModelUnavailable;
    };
    sync();
    const off = subscribeMode(sync);
    const blockSend = (event: KeyboardEvent): void => {
      if (root.dataset.workdshWebUnavailable !== '1' && root.dataset.workdshModelUnavailable !== '1') return;
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('keydown', blockSend, true);
    return () => {
      off();
      document.removeEventListener('keydown', blockSend, true);
      delete root.dataset.workdshWebUnavailable;
      delete root.dataset.workdshModelUnavailable;
    };
  }, 'workdsh.tongyun-mini.web-send-gate');

  // Single slots render the lowest priority, so shadow the official header instead of appending to it.
  ctx.slots.inject('conversation.header', () => ctx.slots.register(
    { name: 'conversation.header', priority: -1000 },
    () => <MiniHeader ctx={ctx} />));

  // 页面分析模式的默认配置与不可用原因显示在输入框上方，不占用消息区。
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'tongyun-mini-web-mode' },
    WebModeNotice));

  void refreshCatalog();
  void ensureModeSession(ctx, snapshot.mode);
  ctx.effect(() => {
    const off = window.workdshMiniAssistant?.onShown?.(() => {
      // 面板重新显示时按设置里的默认模式重置，并重新校验会话与配置。
      const next = readDefaultPanelMode(window.localStorage);
      publish({ webConfig: readWebModeConfig(window.localStorage) });
      void refreshCatalog();
      if (next !== snapshot.mode) {
        publish({ mode: next });
        applyModeAttribute(next);
        void ensureModeSession(ctx, next);
        return;
      }
      void ensureModeSession(sessionContext ?? ctx, snapshot.mode);
    });
    return () => off?.();
  }, 'workdsh.tongyun-mini.shown');
}
