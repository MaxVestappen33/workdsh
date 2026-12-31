import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';
import type { SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import * as React from 'react';
import { LogoMark } from 'workdsh-ui';
import { EMPTY_CATALOG, fetchPanelCatalog, findCatalogModelBySelection, type PanelCatalog } from './client/catalog.js';
import { ensureFloatingWorkspace, floatingWorkspaceId, installWorkspaceDeleteGuard } from './client/workspace-guard.js';
import { MINI_STYLES } from './client/styles.js';
import { SinglePathEditProjectDialog, setSessionRefresher, syncWorkspaceSessionDirectories } from './client/single-path-edit-dialog.js';
import {
  PANEL_MODES, evaluateWebModeAvailability, isPanelMode, namedKeyFor, panelModeDefinition,
  readDefaultPanelMode, readWebModeConfig, sessionKeyFor, type PanelMode,
  type WebModeAvailability, type WebModeConfig,
} from './panel-mode.js';
import { WEB_MODE_INTRO, composeWebTaskPrompt } from './web-task.js';
import { ensureAssistantSessionWith, mainViewSessionId, type AssistantSessionPort, type AssistantSessionSnapshot } from './session.js';

export const name = 'workdsh-tongyun-mini-assistant-chat-client';
// conversation：读写会话输入框草稿；remote：按配置切换会话模型。
// 缺少注入时 cordis 会在属性访问处直接抛错，整段页面分析配置绑定会被中断。
export const inject = ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'conversation', 'remote', 'remote.session'];

type SessionId = Awaited<ReturnType<ISessions['create']>>;
type SessionRef = ReturnType<ISessions['retain']>;

/** 载体返回的自动截图结果：成功时带 PNG base64，失败时可能带候选窗口供界面提示。 */
type PanelCaptureOutcome =
  | {
    readonly ok: true;
    readonly result: {
      readonly png: string;
      readonly width: number;
      readonly height: number;
      readonly window: { readonly id: string; readonly title: string; readonly app?: string };
    };
  }
  | {
    readonly ok: false;
    readonly error: string;
    readonly candidates?: readonly { readonly id: string; readonly title: string; readonly app?: string }[];
  };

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
      capturePage?: () => Promise<PanelCaptureOutcome>;
      registerPageAnalysisSession?: (sessionId: string) => Promise<boolean>;
    };
    workdshShell?: {
      reportTaskCount?: (count: number) => void;
      getFloatingBallEnabled?: () => Promise<boolean>;
      setFloatingBallEnabled?: (enabled: boolean) => Promise<boolean>;
      onOpenSession?: (callback: (sessionId: string) => void) => () => void;
      onWorkspaceAddressApply?: (callback: (rows: Array<{ workspaceId: string, workspacePath: string, name?: string }>) => void) => () => void;
      reportWorkspaceAddressApply?: (result: { ok: boolean, error?: string }) => Promise<void>;
    };
  }
}

let sessionContext: Context | undefined;
let sessionQueue: Promise<void> = Promise.resolve();
let bindingGeneration = 0;
/** 启动恢复竞态只在渲染进程首次加载时出现一次，之后的重开与切模式不再抢占绑定。 */
let bindingHeld = false;
/** 用户主动切换工作区/会话的时刻；启动绑定据此让路，避免把用户刚切过去的会话拉回原会话。 */
let userNavigationAt = 0;
/** 用户最近一次自己选中的会话：启动绑定即使完成得更晚，也要把主视图还给用户的选择。 */
let lastUserSessionId: string | undefined;
/** 每个模式各自保留的活动会话，切换模式时互不影响。 */
const activeSessions = new Map<PanelMode, SessionId>();

/* ------------------------------------------------------------------ 面板模式状态 */

/** 页面分析会话当前生效的模型：多模态结论查不到时为 undefined，此时不提示。 */
interface WebModelState {
  readonly sessionId: string;
  readonly provider: string;
  readonly model: string;
  readonly multimodal: boolean | undefined;
}

interface PanelModeSnapshot {
  readonly mode: PanelMode;
  readonly webConfig: WebModeConfig;
  readonly catalog: PanelCatalog;
  readonly availability: WebModeAvailability;
  /** 页面分析会话当前生效的模型，用于提示「当前模型不支持图片输入」。 */
  readonly webModel: WebModelState | undefined;
  /** 页面分析正在截取当前窗口并组装消息：界面给出「正在处理」反馈，避免按回车后像卡住。 */
  readonly preparing: boolean;
  /** 页面分析会话正在执行多步任务（含工具调用）。 */
  readonly webRunning: boolean;
}

function initialSnapshot(): PanelModeSnapshot {
  const webConfig = readWebModeConfig(window.localStorage);
  return {
    mode: readDefaultPanelMode(window.localStorage),
    webConfig,
    catalog: EMPTY_CATALOG,
    availability: evaluateWebModeAvailability(webConfig, EMPTY_CATALOG, undefined),
    webModel: undefined,
    preparing: false,
    webRunning: false,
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
    publish({ catalog, availability: evaluateWebModeAvailability(snapshot.webConfig, catalog, snapshot.webModel) });
  } catch (error) {
    const catalog: PanelCatalog = {
      ...snapshot.catalog,
      loaded: false,
      error: error instanceof Error ? error.message : '无法读取本地技能、专家与模型列表。',
    };
    publish({ catalog, availability: evaluateWebModeAvailability(snapshot.webConfig, catalog, snapshot.webModel) });
  }
  // 目录晚于面板加载时补做一次页面分析会话绑定（含模型下发与提示刷新）。
  if (snapshot.mode === 'web' && snapshot.availability.available && sessionContext !== undefined) {
    void applyWebModeBinding(sessionContext, 'web');
    return;
  }
  if (sessionContext !== undefined) syncWebSelection(sessionContext);
}

/* ------------------------------------------------------------------ 页面分析会话的模型 */

/** 会话模型选择的投影值只关心 provider 与 model；投影结构见官方 modelSelection。 */
interface ModelSelectionLike {
  readonly provider: string;
  readonly model: string;
}

/**
 * 从投影快照里取当前生效的模型：`next` 是尚未被请求消费的选择，
 * `lastUsed` 是上一次真正用过的模型，两者都为空说明会话还在用宿主默认模型。
 */
function selectionOfProjection(value: unknown): ModelSelectionLike | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const row = value as { readonly lastUsed?: unknown; readonly next?: unknown };
  for (const candidate of [row.next, row.lastUsed]) {
    if (typeof candidate !== 'object' || candidate === null) continue
    const record = candidate as Record<string, unknown>;
    const provider = typeof record.provider === 'string' ? record.provider : '';
    const model = typeof record.model === 'string' ? record.model : '';
    if (provider.length > 0 && model.length > 0) {
      return { provider, model };
    }
  }
  return undefined
}

/** 读取会话当前生效的模型；会话未绑定或投影还没就绪时返回 undefined。 */
function currentSessionSelection(sessions: ISessions, sessionId: string): ModelSelectionLike | undefined {
  try {
    const binding = sessions.binding(sessionId as SessionId);
    const face = binding?.session.projections.faceOf('modelSelection');
    return selectionOfProjection(face?.getSnapshot());
  } catch {
    return undefined
  }
}

/** 页面分析会话 id：优先用当前绑定，其次用持久化的会话键。 */
function webSessionId(): string | undefined {
  const active = activeSessions.get('web');
  if (active !== undefined) return String(active);
  const stored = window.localStorage.getItem(sessionKeyFor('web'));
  return stored === null || stored.length === 0 ? undefined : stored;
}

function publishWebModel(next: WebModelState | undefined): void {
  const current = snapshot.webModel;
  if (current === next) return;
  if (current !== undefined && next !== undefined
    && current.sessionId === next.sessionId
    && current.provider === next.provider
    && current.model === next.model
    && current.multimodal === next.multimodal) {
    return;
  }
  // 可用性跟着会话实际模型联动：在面板里换成多模态模型后，警告框要立刻消失。
  publish({
    webModel: next,
    availability: evaluateWebModeAvailability(snapshot.webConfig, snapshot.catalog, next),
  });
}

function publishWebModelOf(selection: ModelSelectionLike | undefined, sessionId: string): void {
  if (selection === undefined) {
    publishWebModel(undefined);
    return;
  }
  const entry = findCatalogModelBySelection(snapshot.catalog.capabilities, selection.provider, selection.model);
  publishWebModel({
    sessionId,
    provider: selection.provider,
    model: selection.model,
    multimodal: entry?.multimodal,
  });
}

/** 已订阅的模型投影：会话切换时换一条，避免重复订阅。 */
let webSelectionWatch: { readonly sessionId: string; readonly off: () => void } | undefined;

/** 订阅页面分析会话的模型投影：用户在模型选择器里手动换模型时提示立刻跟上。 */
function watchWebSelection(sessions: ISessions, sessionId: string): void {
  if (webSelectionWatch?.sessionId === sessionId) return;
  webSelectionWatch?.off();
  webSelectionWatch = undefined;
  try {
    const face = sessions.binding(sessionId as SessionId)?.session.projections.faceOf('modelSelection');
    if (face === undefined) return;
    const sync = (): void => publishWebModelOf(selectionOfProjection(face.getSnapshot()), sessionId);
    sync();
    webSelectionWatch = { sessionId, off: () => face.subscribe(sync) };
  } catch {
    // 绑定尚未就绪：下一次同步时重新装。
  }
}

function clearWebSelectionWatch(): void {
  webSelectionWatch?.off();
  webSelectionWatch = undefined;
}

/** 订阅页面分析会话的运行状态：用于展示「执行中」与停止按钮。 */
let webRunningWatch: { readonly sessionId: string; readonly off: () => void } | undefined;

function publishWebRunning(running: boolean): void {
  if (snapshot.webRunning === running) return;
  publish({ webRunning: running });
}

function watchWebRunning(sessions: ISessions, sessionId: string): void {
  if (webRunningWatch?.sessionId === sessionId) return;
  webRunningWatch?.off();
  webRunningWatch = undefined;
  try {
    const session = sessions.binding(sessionId as SessionId)?.session as unknown as {
      getSnapshot?: () => { readonly running?: boolean };
      subscribe?: (listener: () => void) => () => void;
    } | undefined;
    if (session?.getSnapshot === undefined || session.subscribe === undefined) return;
    const sync = (): void => publishWebRunning(session.getSnapshot?.().running === true);
    sync();
    webRunningWatch = { sessionId, off: session.subscribe(sync) };
  } catch {
    // 绑定尚未就绪：下一次同步时重新装。
  }
}

function clearWebRunningWatch(): void {
  webRunningWatch?.off();
  webRunningWatch = undefined;
  publishWebRunning(false);
}

/** 把「当前会话在用什么模型」同步进快照；非页面分析模式一律清空提示。 */
function syncWebSelection(ctx: Context): void {
  if (snapshot.mode !== 'web') {
    clearWebSelectionWatch();
    clearWebRunningWatch();
    publishWebModel(undefined);
    return;
  }
  const sessionId = webSessionId();
  if (sessionId === undefined) {
    clearWebSelectionWatch();
    clearWebRunningWatch();
    publishWebModel(undefined);
    return;
  }
  const sessions = ctx.sessions as unknown as ISessions;
  publishWebModelOf(currentSessionSelection(sessions, sessionId), sessionId);
  watchWebSelection(sessions, sessionId);
  watchWebRunning(sessions, sessionId);
}

/**
 * 设置页可能与面板窗口并存：每次下发前重新读一次存储，
 * 避免用模块初始化时的旧配置（用户在设置里改了模型不必重开面板）。
 */
function refreshWebConfig(): WebModeConfig {
  const config = readWebModeConfig(window.localStorage);
  const current = snapshot.webConfig;
  if (config.modelKey !== current.modelKey
    || config.modelLabel !== current.modelLabel
    || config.skillName !== current.skillName) {
    publish({ webConfig: config, availability: evaluateWebModeAvailability(config, snapshot.catalog, snapshot.webModel) });
  }
  return config;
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
    // 页面分析会话先登记，Host 侧据此只对该会话开放观察/操作工具。
    if (mode === 'web') {
      const registration = window.workdshMiniAssistant?.registerPageAnalysisSession?.(String(sessionId));
      if (registration !== undefined) await registration.catch(() => undefined);
    }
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
        const created = String(await sessions.create({ workspaceId: workspace.workspaceId, cwd: workspace.path }));
        if (mode === 'web') {
          const registration = window.workdshMiniAssistant?.registerPageAnalysisSession?.(created);
          if (registration !== undefined) await registration.catch(() => undefined);
        }
        return created;
      } catch {
        // Workspace or Session controller may not be ready yet.
        return undefined;
      }
    },
    getStored: () => window.localStorage.getItem(sessionKey),
    setStored: (sessionId) => window.localStorage.setItem(sessionKey, sessionId),
    clearStored: () => window.localStorage.removeItem(sessionKey),
    // 任务面板支持切换工作区：已保存会话可以落在任意工作区，只有会话本身不存在时才重建；
    // 助理与页面分析模式仍固定用悬浮球工作区，会话跑到别处时丢弃并重建。
    ...(mode === 'task' ? {} : {
      isReusable: (sessionId: string): boolean => {
        const floatingId = floatingWorkspaceId();
        if (floatingId === undefined) return true;
        const byId = sessions.list.getSnapshot().byId as Record<string, { workspaceId?: string } | undefined>;
        const workspaceId = byId[sessionId]?.workspaceId;
        // 摘要里可能没有工作区字段：只有明确知道它在别的工作区时才拒绝复用。
        return workspaceId === undefined || workspaceId === floatingId;
      },
    }),
    isNamed: () => window.localStorage.getItem(namedKey) === '1',
    clearNamed: () => window.localStorage.removeItem(namedKey),
    sleep: delay,
  };
}

/**
 * 面板窗口启动时官方工作台也会恢复/新建一条临时空白会话，可能在本插件
 * 打开会话之后才完成，把输入框切走。这里在随后几秒内持续核对主视图绑定，
 * 发现被覆盖就重新打开当前模式的会话，确保输入始终落在同一条会话。
 *
 * 抢占只服务于「渲染进程首次加载」这一次；并且一旦用户自己切了工作区或会话就立刻让路，
 * 否则用户在头几秒内第一次切换工作区会被立刻拉回原会话（看起来像“第一次切不过去”）。
 */
async function holdAssistantBinding(ctx: Context, sessions: ISessions, mode: PanelMode): Promise<void> {
  // 任何一次重新绑定都作废上一次的抢占任务（例如刚切了面板模式或新建了会话）。
  const generation = ++bindingGeneration;
  if (bindingHeld) return;
  const expected = activeSessions.get(mode);
  if (expected === undefined) return;
  bindingHeld = true;
  const checkpoints = [250, 500, 750, 1000, 1500, 2000];
  let rebound = false;
  for (const wait of checkpoints) {
    await delay(wait);
    if (generation !== bindingGeneration) return;
    // 用户已经自己导航（切工作区、点任务列表里的会话）：以用户的会话为准，不再抢回固定会话。
    if (userNavigationAt > 0) return;
    // 绑定刚建立时模型投影可能还没就绪：顺带补一次页面分析的模型提示。
    if (mode === 'web') syncWebSelection(ctx);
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
 * 跟随用户在面板里的导航。
 * 任务面板现在允许切换工作区：用户点工作区选择器或任务列表里的会话后，
 * 官方导航会新建/切到另一条会话，这里把当前主视图会话记到本模式，
 * 让「打开主窗口」和下次重开面板都定位到同一条会话。
 */
const PANEL_NAVIGATION_TARGETS = [
  '.pXSMma_workspace', // 空白会话里的工作区选择器
  '.wSkVaW_heroWorkspaceRow',
  '.uV2eYG_cardWorkspaceTrigger', // 已开始对话时的会话工作区选择
  '.pI_x6G_sidebarCol', // 任务列表抽屉里的官方工作区/会话列表
  '[data-row-key]', // 工作区行与会话行
].join(',');

function watchPanelNavigation(ctx: Context): () => void {
  const sessions = ctx.sessions as unknown as ISessions;
  const current = (): string | undefined =>
    mainViewSessionId(sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot);
  let last = current();
  const onClick = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(PANEL_NAVIGATION_TARGETS) === null) return;
    userNavigationAt = Date.now();
  };
  document.addEventListener('click', onClick, true);
  const off = sessions.list.subscribe(() => {
    const next = current();
    if (next === last) return;
    last = next;
    if (next === undefined) return;
    // 启动恢复竞态还没结束：此时的主视图变化由 holdAssistantBinding 负责，不改写记录。
    if (userNavigationAt === 0) return;
    // 只有任务面板开放了工作区选择；助理/页面分析各自固定会话，不做跟随。
    const mode = snapshot.mode;
    if (mode !== 'task') return;
    if (String(activeSessions.get(mode) ?? '') === next) return;
    activeSessions.set(mode, next as SessionId);
    window.localStorage.setItem(sessionKeyFor(mode), next);
    lastUserSessionId = next;
  });
  return () => {
    document.removeEventListener('click', onClick, true);
    off();
  };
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
const WEB_MODEL_RETRY_DELAYS: readonly number[] = [0, 800, 2000];
/** 已经成功下发过的目标：投影读不到时用它兜底，避免同一目标重复下发。 */
const webModelApplied = new Map<string, string>();
/** 同一会话正在下发的目标：并发触发时复用同一个 Promise，不再发第二次请求。 */
const webModelInflight = new Map<string, Promise<void>>();
/** 解析或下发失败只提示一次，避免每次绑定都刷同一条警告。 */
const webModelWarned = new Set<string>();

function warnOnce(key: string, message: string, detail?: unknown): void {
  if (webModelWarned.has(key)) return;
  webModelWarned.add(key);
  console.warn(message, detail);
}

type SelectModelRemote = { readonly selectModel?: (request: unknown) => Promise<unknown> };

/**
 * 页面分析会话按配置切换模型。
 * - 已经是目标模型时直接跳过，不重复下发；
 * - 宿主路由与模型可能还没就绪：失败按退避重试，仍失败只保留当前模型并提示一次；
 * - 未配置模型或解析不出 provider/model 时保持现状，不刷错误。
 */
async function applyWebModel(ctx: Context, sessionId: string): Promise<void> {
  const config = refreshWebConfig();
  if (config.modelKey.length === 0) {
    syncWebSelection(ctx);
    return;
  }
  const running = webModelInflight.get(sessionId);
  if (running !== undefined) {
    await running;
    return;
  }
  const task = runApplyWebModel(ctx, sessionId, config.modelKey)
    .finally(() => { webModelInflight.delete(sessionId); });
  webModelInflight.set(sessionId, task);
  await task;
}

async function runApplyWebModel(ctx: Context, sessionId: string, modelKey: string): Promise<void> {
  const target = await modelSelectionFor(modelKey);
  if (target === undefined) {
    warnOnce(`resolve:${sessionId}:${modelKey}`, '[tongyun-mini-assistant] web model skipped', modelKey);
    syncWebSelection(ctx);
    return;
  }
  const targetKey = `${target.provider}\u0000${target.model}`;
  const sessions = ctx.sessions as unknown as ISessions;
  const current = currentSessionSelection(sessions, sessionId);
  // 投影读不到时用上次成功下发的结果兜底，避免重复 RPC。
  if (current === undefined && webModelApplied.get(sessionId) === targetKey) {
    syncWebSelection(ctx);
    return;
  }
  if (current?.provider === target.provider && current.model === target.model) {
    webModelApplied.set(sessionId, targetKey);
    syncWebSelection(ctx);
    return;
  }
  const remote = (ctx as unknown as { remote?: { session?: SelectModelRemote } }).remote;
  const selectModel = remote?.session?.selectModel;
  if (selectModel === undefined) {
    warnOnce(`remote:${sessionId}`, '[tongyun-mini-assistant] web model selector unavailable');
    syncWebSelection(ctx);
    return;
  }
  for (const wait of WEB_MODEL_RETRY_DELAYS) {
    if (wait > 0) await delay(wait);
    let outcome: unknown;
    try {
      outcome = await selectModel({ sessionId, provider: target.provider, model: target.model });
    } catch (error) {
      warnOnce(`select:${sessionId}:${targetKey}`, '[tongyun-mini-assistant] select web model failed', error);
      continue;
    }
    // 远端以 RemoteResult 收敛失败，不抛异常：必须自己判定，否则会把失败当成成功。
    const boxed = outcome !== null && typeof outcome === 'object'
      ? outcome as { ok?: unknown; error?: { message?: unknown } }
      : undefined;
    if (boxed?.ok === false) {
      warnOnce(`select:${sessionId}:${targetKey}`, '[tongyun-mini-assistant] web model rejected',
        typeof boxed.error?.message === 'string' ? boxed.error.message : targetKey);
      continue;
    }
    if (boxed?.ok !== true) {
      // 没有明确成功（例如该会话不允许切换模型）：重试没有意义。
      warnOnce(`select:${sessionId}:unavailable`, '[tongyun-mini-assistant] web model selection unavailable', sessionId);
      break;
    }
    webModelApplied.set(sessionId, targetKey);
    syncWebSelection(ctx);
    console.warn('[tongyun-mini-assistant] web model applied', target.provider, target.model);
    return;
  }
  // 重试仍失败：保留当前模型，提示已经打过一次，这里只刷新界面状态。
  syncWebSelection(ctx);
}

/** base64 PNG → 浏览器文件：官方附件入口只认 File，图片会随消息一起发给模型。 */
function pngFile(png: string, title: string): File {
  const binary = atob(png);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const safe = title.replace(/[\\/:*?"<>|]/gu, '_').slice(0, 40);
  return new File([bytes], `页面截图-${safe === '' ? 'window' : safe}.png`, { type: 'image/png' });
}

/** 公开的 conversation 门面只暴露发送与取消，附件登记在服务实现上，这里按结构取用。 */
interface DraftAttachmentCreator {
  readonly createDrafts?: (sessionId: unknown, files: readonly File[]) => readonly { readonly id: unknown }[];
}

/**
 * 客户端自动截图：由载体截取窗口栈顶那屏，挂到当前草稿上。
 * 只在用户真正要发送时才调用——这样每次分析拿到的都是发送那一刻的屏幕，也避免无意义截图。
 */
async function attachAutoScreenshot(
  ctx: Context,
  sessionId: SessionId,
  input: SessionInput,
): Promise<boolean> {
  const bridge = window.workdshMiniAssistant;
  if (bridge?.capturePage === undefined) return false;
  try {
    const captured = await bridge.capturePage();
    if (captured?.ok !== true) {
      console.warn('[tongyun-mini-assistant] auto capture skipped', captured?.error);
      return false;
    }
    const creator = ctx.conversation as unknown as DraftAttachmentCreator;
    if (creator.createDrafts === undefined) return false;
    const drafts = creator.createDrafts(sessionId, [pngFile(captured.result.png, captured.result.window.title)]);
    const ids = drafts.map(draft => draft.id) as unknown as Parameters<SessionInput['addAttachments']>[0];
    if (ids.length === 0) return false;
    const attached = input.addAttachments(ids);
    console.warn('[tongyun-mini-assistant] auto capture attached', captured.result.window.title, captured.result.width, captured.result.height, attached);
    return attached;
  } catch (error) {
    console.warn('[tongyun-mini-assistant] auto capture failed', error);
    return false;
  }
}

/** 会话是否已经发过第一个问题：首轮才截屏、才带技能，追问沿用首轮结果。 */
const WEB_STARTED_PREFIX = 'workdsh.tongyun-mini.webStarted.';

function webStartedKey(sessionId: string): string {
  return `${WEB_STARTED_PREFIX}${sessionId}`;
}

function webSessionStarted(sessionId: string): boolean {
  return window.localStorage.getItem(webStartedKey(sessionId)) === '1';
}

function markWebSessionStarted(sessionId: string): void {
  window.localStorage.setItem(webStartedKey(sessionId), '1');
}

/**
 * 页面分析模式的发送流程。
 * 首轮：按草稿组装消息并截取当前窗口作为附件；
 * 追问：只发用户这句话，不重复截图、不重复带技能命令（沿用首轮已注入的技能上下文）。
 */
async function submitWebTask(ctx: Context): Promise<void> {
  const sessionId = activeSessions.get('web');
  if (sessionId === undefined) return;
  const sessions = ctx.sessions as unknown as ISessions;
  const firstTurn = !webSessionStarted(sessionId);
  publish({ preparing: firstTurn });
  try {
    await sessions.using(sessionId, { source: 'miniAssistant' }, async (reference) => {
      await reference.ready.catch(() => undefined);
      const input = ctx.conversation.input.for(reference.binding.ctx);
      const state = input.state.getSnapshot();
      if (state.phase !== 'plain') return;
      const text = state.draft;
      // 追问没有截图也不能凭空分析：输入框为空时什么都不发。
      if (!firstTurn && text.trim().length === 0 && state.attachmentIds.length === 0) return;
      const hasAttachment = state.attachmentIds.length > 0;
      if (firstTurn && !hasAttachment) await attachAutoScreenshot(ctx, sessionId, input);
      input.setDraft(composeWebTaskPrompt(snapshot.webConfig, text, firstTurn));
      input.submit();
      markWebSessionStarted(sessionId);
      // 开始对话后说明卡片自动收起，只有新建会话才重新出现。
      dismissWebIntro();
    });
  } finally {
    publish({ preparing: false });
  }
}

/** 已经为哪些页面分析会话预填过技能命令：避免刷新目录时反复把用户清掉的草稿写回去。 */
const seededSkillSessions = new Set<string>();

/**
 * 初始化与新建会话时把配置的「分析技能」带进输入框。
 * 预填的是官方命令令牌（`/技能名`），发送时由官方输入区按命令执行，
 * 用户也能直接看到当前会话用的是什么技能；草稿非空时一律不覆盖。
 */
async function seedWebSkillDraft(ctx: Context, sessionId: string): Promise<void> {
  const { skillName } = refreshWebConfig();
  if (skillName.length === 0 || seededSkillSessions.has(sessionId)) return;
  // 已经在对话中的会话不再补技能：技能只属于首轮，追问时不该出现。
  if (webSessionStarted(sessionId)) return;
  seededSkillSessions.add(sessionId);
  const sessions = ctx.sessions as unknown as ISessions;
  try {
    await sessions.using(sessionId as SessionId, { source: 'miniAssistant' }, async (reference) => {
      await reference.ready.catch(() => undefined);
      const input = ctx.conversation.input.for(reference.binding.ctx);
      const state = input.state.getSnapshot();
      if (state.phase !== 'plain') return;
      if (state.draft.trim().length > 0 || state.attachmentIds.length > 0) return;
      // 带一个结尾空格：等价于用户敲完命令后按空格，输入区会结束补全并把令牌收成技能，
      // 不再停在「需要点一下补全项」的状态。
      input.setDraft(`/${skillName} `);
      console.warn('[tongyun-mini-assistant] web skill seeded', skillName);
    });
  } catch (error) {
    console.warn('[tongyun-mini-assistant] seed web skill failed', error);
  }
}

/**
 * 打开页面分析会话后切换模型并带出配置的技能。输入框只放一个技能命令，
 * 固定指令在发送那一刻才拼进消息（见 submitWebTask）。
 */
async function applyWebModeBinding(ctx: Context, mode: PanelMode): Promise<void> {
  if (mode !== 'web') return;
  // 先按存储刷新配置与「当前模型」提示：即使配置不可用，也要能提示图片输入风险。
  refreshWebConfig();
  syncWebSelection(ctx);
  const sessionId = webSessionId();
  if (sessionId === undefined) return;
  const { availability } = snapshot;
  if (!availability.available) {
    // 未配置模型属于常见状态：同一原因只提示一次，避免每次绑定都刷屏。
    warnOnce(`binding:${availability.reasons.join(' | ')}`, '[tongyun-mini-assistant] web binding skipped',
      availability.reasons.join(' | '));
    return;
  }
  await applyWebModel(ctx, sessionId);
  await seedWebSkillDraft(ctx, sessionId);
}

async function ensureModeSessionInner(ctx: Context, mode: PanelMode): Promise<void> {
  const sessions = ctx.sessions as unknown as ISessions;
  // 只有渲染进程首次加载时的绑定会和官方恢复竞态；之后的切模式/重开面板不需要这种纠正。
  const startupBind = !bindingHeld;
  const ready = await ensureAssistantSessionWith(assistantSessionPort(ctx, sessions, mode));
  if (!ready) {
    console.warn('[tongyun-mini-assistant] unable to create or open the session for', mode);
    return;
  }
  // 用户在绑定过程中自己切了工作区或会话：绑定即使后完成，也要把主视图还给用户的选择。
  if (startupBind && userNavigationAt > 0 && lastUserSessionId !== undefined && mode === 'task') {
    const current = mainViewSessionId(sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot);
    if (current !== lastUserSessionId) {
      console.warn('[tongyun-mini-assistant] keep user navigation', lastUserSessionId);
      activeSessions.set(mode, lastUserSessionId as SessionId);
      window.localStorage.setItem(sessionKeyFor(mode), lastUserSessionId);
      ctx.uiWorkspace.openSession(lastUserSessionId as SessionId);
    }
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
  // 切走时清掉图片输入提示，切入时先按现有会话给出提示（下发在会话绑定后完成）。
  syncWebSelection(ctx);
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

/* ------------------------------------------------------------------ 顶部图标 */

/** 工具条图标统一 24 栅格、18px 视觉盒：描边 1.9、圆头圆角，避免各图标粗细不一。 */
function StrokeIcon({ children }: { readonly children: React.ReactNode }): React.ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** 收起：圆角方框 + 减号。 */
function CollapseIcon(): React.ReactElement {
  return (
    <StrokeIcon>
      <rect x="3" y="3" width="18" height="18" rx="4.5" />
      <path d="M8 12h8" />
    </StrokeIcon>
  );
}

/** 任务列表：点线列表。 */
function TasksIcon(): React.ReactElement {
  return (
    <StrokeIcon>
      <path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" />
      <path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" />
    </StrokeIcon>
  );
}

/** 新建任务：气泡 + 加号。 */
function NewTaskIcon(): React.ReactElement {
  return (
    <StrokeIcon>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M8 11h8" />
      <path d="M12 7v8" />
    </StrokeIcon>
  );
}

/** 打开主窗口：大窗口 + 左上箭头 + 右下小窗口。 */
function OpenMainIcon(): React.ReactElement {
  return (
    <StrokeIcon>
      <path d="M17.4 12.2V7.2a2.8 2.8 0 0 0-2.8-2.8H6.2a2.8 2.8 0 0 0-2.8 2.8v6.4a2.8 2.8 0 0 0 2.8 2.8h5.8" />
      <path d="M11.4 11.7 7.1 7.4" />
      <path d="M7.1 10.5V7.4h3.1" />
      <rect x="12" y="12.2" width="8.4" height="7.2" rx="2.2" />
    </StrokeIcon>
  );
}

/** 图钉轮廓（Phosphor push-pin）：未置顶用线框，置顶后旋转摆正并实心填充。 */
const PIN_OUTLINE =
  'M235.32,81.37,174.63,20.69a16,16,0,0,0-22.63,0L98.37,74.49c-10.66-3.34-35-7.37-60.4,13.14a16,16,0,0,0-1.29,23.78L85,159.71,42.34,202.34a8,8,0,0,0,11.32,11.32L96.29,171l48.29,48.29A16,16,0,0,0,155.9,224c.38,0,.75,0,1.13,0a15.93,15.93,0,0,0,11.64-6.33c19.64-26.1,17.75-47.32,13.19-60L235.33,104A16,16,0,0,0,235.32,81.37ZM224,92.69h0l-57.27,57.46a8,8,0,0,0-1.49,9.22c9.46,18.93-1.8,38.59-9.34,48.62L48,100.08c12.08-9.74,23.64-12.31,32.48-12.31A40.13,40.13,0,0,1,96.81,91a8,8,0,0,0,9.25-1.51L163.32,32,224,92.68Z';
const PIN_SOLID =
  'M235.33,104l-53.47,53.65c4.56,12.67,6.45,33.89-13.19,60A15.93,15.93,0,0,1,157,224c-.38,0-.75,0-1.13,0a16,16,0,0,1-11.32-4.69L96.29,171,53.66,213.66a8,8,0,0,1-11.32-11.32L85,159.71l-48.3-48.3A16,16,0,0,1,38,87.63c25.42-20.51,49.75-16.48,60.4-13.14L152,20.7a16,16,0,0,1,22.63,0l60.69,60.68A16,16,0,0,1,235.33,104Z';

function PinIcon({ pinned }: { readonly pinned: boolean }): React.ReactElement {
  return (
    <svg viewBox="0 0 256 256" width="18" height="18" fill="currentColor" aria-hidden="true">
      {pinned ? (
        <g transform="translate(128 128) rotate(-45) scale(.92) translate(-135 -122)">
          <path d={PIN_SOLID} />
        </g>
      ) : (
        <g transform="translate(128 128) scale(.923) translate(-128 -128)">
          <path d={PIN_OUTLINE} />
        </g>
      )}
    </svg>
  );
}

/** 菜单选中勾选。 */
function CheckIcon(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12.4 9.2 18.6 21 6.8" />
    </svg>
  );
}

/** 三种面板模式的语义图标：助理=气泡、任务=任务卡、页面分析=地球。 */
function ModeIcon({ mode }: { readonly mode: PanelMode }): React.ReactElement {
  if (mode === 'assistant') {
    return (
      <StrokeIcon>
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </StrokeIcon>
    );
  }
  if (mode === 'task') {
    return (
      <StrokeIcon>
        <path d="M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5" />
        <path d="m9 11 3 3L22 4" />
      </StrokeIcon>
    );
  }
  return (
    <StrokeIcon>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a13 13 0 0 0 0 18 13 13 0 0 0 0-18" />
      <path d="M3 12h18" />
    </StrokeIcon>
  );
}

/** 左上角第二个图标：切换面板模式，各模式使用独立会话。 */
/** 顶部模式按钮直接展示当前模式，避免只有一个图标时难以理解。 */
const MODE_TRIGGER_LABEL: Readonly<Record<PanelMode, string>> = {
  assistant: '助理模式',
  task: '任务模式',
  web: '页面分析',
}

function ModeSwitcher({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const state = usePanelSnapshot();
  const [open, setOpen] = React.useState(false);
  const [anchor, setAnchor] = React.useState({ left: 8, top: 44 });
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const toggleRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  /** 菜单宽度上限 286，窗口更窄时按窗口宽度收缩。 */
  const menuWidth = React.useCallback((): number => Math.min(286, window.innerWidth - 16), []);
  React.useLayoutEffect(() => {
    if (!open) return;
    // 菜单渲染后按实际高度判断是否需要向上翻转，避免底部被窗口裁掉。
    const menu = menuRef.current;
    const toggle = toggleRef.current;
    if (menu === null || toggle === null) return;
    const rect = toggle.getBoundingClientRect();
    const margin = 8;
    const height = menu.offsetHeight;
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - margin
      ? Math.max(margin, rect.top - height - 6)
      : below;
    setAnchor(current => (current.top === top ? current : { ...current, top }));
  }, [open]);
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
        className="tongyun-mini-mode-toggle"
        ref={toggleRef}
        type="button"
        aria-label={`面板模式：${current.label}`}
        aria-expanded={open}
        data-open={open}
        onClick={() => {
          // 菜单用 fixed 定位，直接锚在按钮下方，避免被标题栏的裁剪区域切掉。
          const rect = toggleRef.current?.getBoundingClientRect();
          if (!open && rect !== undefined) {
            // 胶囊在右侧，按窗口宽度把左边界收进可视区，否则右侧内容会被裁掉。
            const margin = 8;
            const width = menuWidth();
            const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
            setAnchor({ left, top: rect.bottom + 6 });
          }
          setOpen(value => !value);
        }}
      >
        <span className="tongyun-mini-mode-icon"><ModeIcon mode={state.mode} /></span>
        <span className="tongyun-mini-mode-label">{MODE_TRIGGER_LABEL[state.mode]}</span>
        <svg className="tongyun-mini-mode-chev" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9.5 6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <div
          className="tongyun-mini-mode-menu"
          ref={menuRef}
          role="menu"
          style={{ left: anchor.left, top: anchor.top }}
        >
          <div className="tongyun-mini-mode-head">
            <span>选择面板模式</span>
            <span className="tongyun-mini-mode-hint">独立会话</span>
          </div>
          {PANEL_MODES.map((mode) => {
            const blocked = mode.value === 'web' && !state.availability.available;
            const active = mode.value === state.mode;
            return (
              <button
                key={mode.value}
                className="tongyun-mini-mode-item"
                type="button"
                role="menuitemradio"
                aria-checked={active}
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
                <span className="tongyun-mini-mode-check" aria-hidden="true"><CheckIcon /></span>
              </button>
            );
          })}
          <div className="tongyun-mini-mode-foot">切换模式不会中断其它面板已有的会话</div>
        </div>
      ) : null}
    </div>
  );
}

function MiniHeader({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const state = usePanelSnapshot();
  const taskMode = state.mode === 'task';
  return (
    <div
      className="tongyun-mini-header"
      data-workdsh-mini-header=""
      onKeyDown={(event) => {
        // 头部按钮不响应回车/空格激活，避免输入消息回车时误触「收起」关闭窗口。
        if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement) event.preventDefault();
      }}
    >
      <div className="tongyun-mini-bar">
        <div className="tongyun-mini-group">
          <button
            className="tongyun-mini-icon-btn"
            type="button"
            aria-label="收起悬浮助手"
            onClick={() => window.workdshMiniAssistant?.closePanel?.()}
          >
            <CollapseIcon />
            <span className="tongyun-mini-tooltip" role="tooltip">收起</span>
          </button>
          <PinnedToggle />
          {/* 任务列表只服务任务面板，其它面板不展示入口。 */}
          {taskMode ? <TaskDrawerToggle ctx={ctx} /> : null}
        </div>
        <div className="tongyun-mini-brand">
          <LogoMark size={20} idPrefix="tongyun-mini-header" />
          <span>警务助手</span>
        </div>
        <div className="tongyun-mini-group tongyun-mini-group-right">
          <ModeSwitcher ctx={ctx} />
          {/* 三个面板都要「新建会话」：在悬浮球工作区另起一条并立即打开。 */}
          <NewSessionButton ctx={ctx} />
          <button
            className="tongyun-mini-icon-btn tongyun-mini-open-main"
            type="button"
            aria-label="打开主窗口"
            onClick={() => {
              // 用户可能刚在面板里切过工作区：优先定位当前主视图会话，
              // 再退回本模式记录的会话，避免主窗口打开旧会话或空白会话。
              const sessions = ctx.sessions as unknown as ISessions;
              const current = mainViewSessionId(sessions.list.getSnapshot() as unknown as AssistantSessionSnapshot);
              const sessionId = current
                ?? activeSessions.get(state.mode)
                ?? window.localStorage.getItem(sessionKeyFor(state.mode))
                ?? undefined;
              window.workdshMiniAssistant?.openMainWindow?.(sessionId === undefined ? undefined : String(sessionId));
            }}
          >
            <OpenMainIcon />
            <span className="tongyun-mini-tooltip" role="tooltip">打开主窗口</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** 任务面板的置顶开关；状态由载体持久化，默认不置顶。 */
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
      className="tongyun-mini-icon-btn tongyun-mini-pin"
      type="button"
      aria-label={pinned ? '取消置顶' : '恢复置顶'}
      aria-pressed={pinned}
      data-active={pinned}
      onClick={() => {
        const next = !pinned;
        setPinned(next);
        void bridge.setPanelPinned?.(next).then(setPinned).catch(() => setPinned(pinned));
      }}
    >
      <PinIcon pinned={pinned} />
      <span className="tongyun-mini-tooltip" role="tooltip">{pinned ? '取消置顶' : '恢复置顶'}</span>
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
    const column = document.querySelector<HTMLElement>('.pI_x6G_sidebarCol');
    // 窄窗抽屉模式下官方会给侧栏列加 inert，导致覆盖层里的所有按钮都无法点击（点击穿透到会话区）。
    column?.removeAttribute('inert');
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
    const column = document.querySelector<HTMLElement>('.pI_x6G_sidebarCol');
    let sawExpanded = column?.querySelector('.hHd-Xa_collapsed') == null;
    const watchCollapsed = new MutationObserver(() => {
      if (column?.querySelector('.hHd-Xa_collapsed') != null) {
        if (sawExpanded) apply(false);
        return;
      }
      sawExpanded = true;
    });
    if (column !== null) watchCollapsed.observe(column, { subtree: true, attributes: true, attributeFilter: ['class'] });
    // 官方 AppFrame 在窄窗抽屉收起态会给侧栏列加 inert，覆盖层虽然可见但整块不可点击，
    // 点击会穿透到后面的会话区；抽屉打开期间移除并持续监听，避免官方重渲染重新加上。
    const watchInert = new MutationObserver(() => {
      if (column?.hasAttribute('inert') === true) column.removeAttribute('inert');
    });
    column?.removeAttribute('inert');
    if (column !== null) watchInert.observe(column, { attributes: true, attributeFilter: ['inert'] });
    // 面板里官方侧栏始终处于收起态（data-sidebar-collapsed），点击抽屉右上角官方自带的
    // 收起按钮只会切换官方抽屉状态，不会改变我们通过 dataset 控制的覆盖层，表现为点了没反应。
    // 这里在文档捕获阶段拦截该按钮并把抽屉收起，确保不被官方内部事件先消费，
    // 同时避免官方进入 drawerOpen（会给主内容加 inert）。
    const onDocumentClick = (event: Event): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-sidebar-toggle]') === null) return;
      event.preventDefault();
      event.stopPropagation();
      apply(false);
    };
    document.addEventListener('click', onDocumentClick, true);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') apply(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      off();
      watchCollapsed.disconnect();
      watchInert.disconnect();
      document.removeEventListener('click', onDocumentClick, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [ctx, open]);
  React.useEffect(() => () => { delete document.documentElement.dataset.workdshTaskDrawer; }, []);
  return (
    <button
      className="tongyun-mini-icon-btn tongyun-mini-tasks"
      type="button"
      aria-label="任务列表"
      aria-expanded={open}
      data-active={open}
      onClick={() => apply(!open)}
    >
      <TasksIcon />
      <span className="tongyun-mini-tooltip" role="tooltip">任务列表</span>
    </button>
  );
}

/** 任务面板右上角的新建会话：为当前模式另起一条并立即打开。 */
function NewSessionButton({ ctx }: { readonly ctx: Context }): React.ReactElement {
  const busy = React.useRef(false);
  return (
    <button
      className="tongyun-mini-icon-btn tongyun-mini-new-session"
      type="button"
      aria-label="新建任务"
      onClick={() => {
        if (busy.current) return;
        busy.current = true;
        void createModeSession(ctx, snapshot.mode).finally(() => { busy.current = false; });
      }}
    >
      <NewTaskIcon />
      <span className="tongyun-mini-tooltip" role="tooltip">新建任务</span>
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
  // 配置的模型可能没能下发（宿主未就绪、模型下线等）：当前会话实际在用文本模型时必须提示。
  if (state.webModel?.multimodal === false) {
    return (
      <div className="tongyun-mini-web-alert" role="alert">
        <div className="tongyun-mini-web-alert-title">当前模型不支持图片输入</div>
        <ul>
          <li>当前模型不支持图片输入，页面分析可能失败，请切换到多模态模型</li>
        </ul>
      </div>
    );
  }
  // 技能、模型、能力三个标签只是重复展示配置，配置本身在「桌面悬浮球」里维护，这里不再重复。
  return null;
}

/** 页面分析模式的能力说明：初始化时显示，一直保留到用户点关闭为止（按会话记住）。 */
const WEB_INTRO_DISMISS_PREFIX = 'workdsh.tongyun-mini.webIntroDismissed.';

function webIntroKey(): string | undefined {
  const sessionId = activeSessions.get('web') ?? window.localStorage.getItem(sessionKeyFor('web'));
  return sessionId === undefined || sessionId === null
    ? undefined
    : `${WEB_INTRO_DISMISS_PREFIX}${String(sessionId)}`;
}

/** 发送前的准备反馈：截取当前窗口需要几百毫秒，用一条明确提示代替「静默停顿」。 */
function WebPreparing(): React.ReactElement | null {
  const state = usePanelSnapshot();
  if (state.mode !== 'web' || !state.preparing) return null;
  return (
    <div className="tongyun-mini-web-preparing" role="status" aria-live="polite">
      <span className="tongyun-mini-web-preparing-dot" aria-hidden="true" />
      正在截取当前页面，马上开始分析…
    </div>
  );
}

/** 页面分析执行中提示与停止按钮：多步操作时让用户知道仍在执行并可随时中止。 */
function WebRunningBar({ ctx }: { readonly ctx: Context }): React.ReactElement | null {
  const state = usePanelSnapshot();
  if (state.mode !== 'web' || !state.webRunning) return null;
  return (
    <div className="tongyun-mini-web-running" role="status" aria-live="polite">
      <span className="tongyun-mini-web-preparing-dot" aria-hidden="true" />
      <span className="tongyun-mini-web-running-text">页面分析执行中…</span>
      <button
        className="tongyun-mini-web-running-stop"
        type="button"
        onClick={() => { void cancelWebTask(ctx); }}
      >
        停止
      </button>
    </div>
  );
}

/** 中止页面分析会话当前轮次。 */
async function cancelWebTask(ctx: Context): Promise<void> {
  const sessionId = webSessionId();
  if (sessionId === undefined) return;
  const sessions = ctx.sessions as unknown as ISessions;
  try {
    await sessions.using(sessionId as SessionId, { source: 'miniAssistant' }, async (reference) => {
      const session = reference.binding.session as unknown as { cancel?: () => Promise<unknown> };
      await session.cancel?.();
    });
  } catch (error) {
    console.warn('[tongyun-mini-assistant] cancel web task failed', error);
  }
}

/** 收起当前会话的说明卡片：只写会话级标记，新建会话会重新出现。 */
function dismissWebIntro(): void {
  const key = webIntroKey();
  if (key !== undefined) window.localStorage.setItem(key, '1');
  // 通知一次订阅者，让输入框上方的说明立即消失。
  publish({});
}

function WebModeIntro(): React.ReactElement | null {
  const state = usePanelSnapshot();
  // 关闭状态直接读存储：开始对话时由 dismissWebIntro 写入并触发重渲染。
  const key = webIntroKey();
  const dismissed = key !== undefined && window.localStorage.getItem(key) === '1';
  // 说明卡片只是操作提示，不必等本地技能/模型目录读完：pending 期间也先显示，
  // 只有目录读完且确实不可用（下方有单独的不可用提示）时才让位。
  if (state.mode !== 'web') return null;
  if (!state.availability.available && !state.availability.pending) return null;
  if (dismissed) return null;
  return (
    <div className="tongyun-mini-web-intro" role="note">
      <div className="tongyun-mini-web-intro-body">
        {WEB_MODE_INTRO.lines.map(line => (
          <div className="tongyun-mini-web-intro-text" key={line}>{line}</div>
        ))}
      </div>
      <button
        className="tongyun-mini-web-intro-close"
        type="button"
        aria-label="关闭说明"
        onClick={dismissWebIntro}
      >
        <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="m3 3 6 6M9 3l-6 6" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}

/**
 * 用单路径版本遮蔽官方「编辑工作区」弹窗（shell.overlay 的 workspace.edit-project 座位）。
 * 未改动任何官方文件，复用官方注入面与 saveProject；卸载插件即恢复官方弹窗。
 */
function installSinglePathEditDialog(ctx: Context): void {
  const SEAT = 'shell.overlay';
  const ID = 'workspace.edit-project';
  let dispose: (() => void) | undefined;
  const take = (): void => {
    if (dispose) return;
    const original = ctx.slots.entriesOfSlot(SEAT as never)
      .find(entry => entry.options.id === ID && typeof entry.inject === 'function');
    if (!original?.inject) return;
    const sessions = ctx.sessions as unknown as { refresh?: () => Promise<void> };
    setSessionRefresher(() => sessions.refresh?.() ?? Promise.resolve());
    dispose = ctx.slots.register(
      { name: SEAT, id: ID, priority: -10, inject: original.inject, locale: original.locale } as never,
      SinglePathEditProjectDialog as never,
    );
  };
  ctx.effect(() => {
    const stop = ctx.slots.subscribe(SEAT as never, take);
    take();
    return () => {
      stop();
      dispose?.();
      dispose = undefined;
      setSessionRefresher(undefined);
    };
  }, 'workdsh.tongyun-mini.single-path-edit-dialog');
}

/* ------------------------------------------------------------------ 入口 */

export function apply(ctx: Context): void {
  installSinglePathEditDialog(ctx);
  // 工作区保护与窗口无关：主窗口负责右键菜单隐藏与删除拦截，面板窗口也要装同一套。
  const workspacePort = ctx.workspaces as unknown as Parameters<typeof ensureFloatingWorkspace>[0];
  ctx.effect(() => installWorkspaceDeleteGuard(workspacePort), 'workdsh.tongyun-mini.workspace-guard');
  void ensureFloatingWorkspace(workspacePort);
  const taskShell = window.workdshShell;
  const onWorkspaceAddressApply = taskShell?.onWorkspaceAddressApply;
  const reportWorkspaceAddressApply = taskShell?.reportWorkspaceAddressApply;
  if (onWorkspaceAddressApply !== undefined) {
    // 主窗口：地址/名称设置弹窗保存后，经由官方 updateEnvironment / rename 更新运行中的 Host 内存与落盘，
    // 再通过官方 workingDirectory.set 把该工作区下既有会话的工作目录一并迁移。
    ctx.effect(() => onWorkspaceAddressApply(async (rows) => {
      try {
        const workspaces = ctx.workspaces as unknown as {
          list: { getSnapshot(): { items: readonly { workspaceId: string, title: string, defaultEnvironmentId: string, sessionIds: readonly string[] }[] } }
          environments: { getSnapshot(): readonly { environmentId: string, resources: readonly { kind: string, path: string }[] }[] }
          updateEnvironment(environmentId: string, resources: readonly { kind: string, path: string }[]): Promise<unknown>
          rename(workspaceId: string, title: string): Promise<unknown>
        };
        const items = workspaces.list.getSnapshot().items;
        const environments = workspaces.environments.getSnapshot();
        const sessionUpdates: Array<{ sessionId: string, cwd: string }> = [];
        for (const row of rows) {
          const target = items.find(item => item.workspaceId === row.workspaceId);
          if (target === undefined) continue;
          const current = environments.find(env => env.environmentId === target.defaultEnvironmentId);
          const resources = current?.resources?.length
            ? current.resources.map((resource, index) => index === 0 ? { kind: 'dir', path: row.workspacePath } : resource)
            : [{ kind: 'dir', path: row.workspacePath }];
          await workspaces.updateEnvironment(target.defaultEnvironmentId, resources);
          const nextName = typeof row.name === 'string' ? row.name.trim() : '';
          if (nextName !== '' && nextName !== target.title) {
            await workspaces.rename(target.workspaceId, nextName);
          }
          for (const sessionId of target.sessionIds) sessionUpdates.push({ sessionId, cwd: row.workspacePath });
        }
        await syncWorkspaceSessionDirectories(sessionUpdates);
        const sessions = ctx.sessions as unknown as { refresh?: () => Promise<void> };
        await sessions.refresh?.();
        await reportWorkspaceAddressApply?.({ ok: true });
      } catch (error) {
        await reportWorkspaceAddressApply?.({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }), 'workdsh.tongyun-mini.workspace-address-apply');
  }
  if (taskShell?.reportTaskCount !== undefined) {
    // Main workbench window: relay the running-session count to the floating ball.
    const sessions = ctx.sessions as unknown as ISessions;
    // 列表快照里可能还没有刚创建/在面板里创建的会话，status 事件先到的运行态不能被列表覆盖掉。
    const runningIds = new Set<string>();
    const statusSeen = new Set<string>();
    let lastCount = -1;
    const report = () => {
      const count = runningIds.size;
      if (count === lastCount) return;
      lastCount = count;
      taskShell.reportTaskCount?.(count);
    };
    const syncFromList = () => {
      const byId = sessions.list.getSnapshot().byId as Record<string, { running?: boolean } | undefined>;
      const listed = new Set<string>();
      for (const [id, item] of Object.entries(byId)) {
        if (item === undefined) continue;
        listed.add(id);
        if (statusSeen.has(id)) continue;
        if (item.running === true) runningIds.add(id);
        else runningIds.delete(id);
      }
      for (const id of [...runningIds]) {
        if (!listed.has(id) && !statusSeen.has(id)) runningIds.delete(id);
      }
      report();
    };
    syncFromList();
    ctx.effect(() => {
      type RemoteEvents = { $on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | void };
      const remote = ctx.remote as unknown as RemoteEvents | undefined;
      const offStatus = remote?.$on?.('api-session/status', (sessionId, running) => {
        if (typeof sessionId !== 'string') return;
        statusSeen.add(sessionId);
        if (running === true) runningIds.add(sessionId);
        else runningIds.delete(sessionId);
        report();
      });
      const offRemoved = remote?.$on?.('api-session/removed', (sessionId) => {
        if (typeof sessionId !== 'string') return;
        statusSeen.delete(sessionId);
        runningIds.delete(sessionId);
        report();
      });
      const offList = sessions.list.subscribe(syncFromList);
      return () => {
        offList();
        if (typeof offStatus === 'function') offStatus();
        if (typeof offRemoved === 'function') offRemoved();
      };
    }, 'workdsh.tongyun-mini.task-count');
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

  // 页面分析模式：输入框只显示一行短句，真正的固定指令与当前屏幕截图在发送这一刻才补齐。
  // 在捕获阶段截住回车与发送按钮，先按草稿内容拼消息、截一张图，再走官方提交。
  ctx.effect(() => {
    let busy = false;
    let lastAccepted = 0;
    const isSendButton = (button: Element | null): boolean => {
      const label = button?.getAttribute('aria-label') ?? '';
      return /发送|send/iu.test(label) && !/停止|stop/iu.test(label);
    };
    const intercept = (event: Event): void => {
      if (snapshot.mode !== 'web' || !snapshot.availability.available) return;
      // 准备期间重复点发送没有意义，直接吞掉。
      event.preventDefault();
      event.stopPropagation();
      const now = Date.now();
      if (busy || now - lastAccepted < 1500) return;
      lastAccepted = now;
      busy = true;
      void submitWebTask(ctx)
        .catch((error) => { console.warn('[tongyun-mini-assistant] web submit failed', error); })
        .finally(() => { busy = false; });
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      intercept(event);
    };
    const onClick = (event: MouseEvent): void => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      if (!isSendButton(button)) return;
      intercept(event);
    };
    // 空草稿时官方发送按钮是禁用态、不会派发点击事件，所以按坐标命中判断。
    const onPointerDown = (event: PointerEvent): void => {
      if (snapshot.mode !== 'web') return;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const button = hit instanceof Element ? hit.closest('button') : null;
      if (!isSendButton(button)) return;
      intercept(event);
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, 'workdsh.tongyun-mini.web-submit');

  // Single slots render the lowest priority, so shadow the official header instead of appending to it.
  ctx.slots.inject('conversation.header', () => ctx.slots.register(
    { name: 'conversation.header', priority: -1000 },
    () => <MiniHeader ctx={ctx} />));

  // 页面分析模式的能力说明与不可用原因都显示在输入框上方，不占用消息区。
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register(
    { name: 'conversation.input.dock', id: 'tongyun-mini-web-mode' },
    () => <><WebModeNotice /><WebModeIntro /><WebPreparing /><WebRunningBar ctx={ctx} /></>));

  // 跟随用户在面板里的工作区/会话导航：记录到当前模式，供重开面板与「打开主窗口」使用。
  ctx.effect(() => watchPanelNavigation(ctx), 'workdsh.tongyun-mini.panel-navigation');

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
