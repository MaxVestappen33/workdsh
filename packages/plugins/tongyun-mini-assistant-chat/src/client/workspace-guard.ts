/**
 * 预置工作区保护：确保「悬浮球工作区」「技能工作区」「连接器工作区」存在，并禁止删除
 * 这些预置工作区与默认工作区。
 *
 * 目录固定为应用数据目录下的英文目录（路径由载体 IPC 提供，默认地址与悬浮球同源），
 * 列表显示名用中文。删除入口属于官方 UI，Host 侧没有「保留工作区」概念，因此这里做两层保护：
 * 1）包装 `workspaces.delete`：命中保留工作区直接拒绝，抛异常与官方失败结果同构；
 * 2）隐藏菜单项：右键菜单里的「删除工作区」对保留工作区不渲染。
 */

interface PresetWorkspaceSpec {
  readonly dir: string
  readonly title: string
  /** 旧版本预置的显示名：若仍在用则迁移为当前 title，已被用户手动改名的不动。 */
  readonly legacyTitles?: readonly string[]
  readonly idKey: string
  readonly titleAppliedKey: string
}

const PRESET_WORKSPACES: readonly PresetWorkspaceSpec[] = [
  {
    dir: 'floating-ball',
    title: '悬浮球工作区',
    idKey: 'workdsh.floating.workspaceId',
    titleAppliedKey: 'workdsh.floating.titleApplied',
  },
  {
    dir: 'skills-workspace',
    title: '技能工作区',
    idKey: 'workdsh.skills.workspaceId',
    titleAppliedKey: 'workdsh.skills.titleApplied',
  },
  {
    dir: 'mcp-workspace',
    title: '连接器工作区',
    legacyTitles: ['MCP工作区'],
    idKey: 'workdsh.mcp.workspaceId',
    titleAppliedKey: 'workdsh.mcp.titleApplied',
  },
]
const FLOATING_SPEC = PRESET_WORKSPACES[0]
const DEFAULT_ID_KEY = 'workdsh.default.workspaceId'
const DELETE_MENU_TEXT = '删除工作区'

interface WorkspaceRow {
  readonly workspaceId: string
  readonly path?: string
  readonly title?: string
  readonly label?: string
}

/**
 * 工作区命令层：`create` / `initializeDefault` / `rename` 直接返回 workspace 对象（失败抛异常），
 * 不是 `{ok, value}` 结果包，取值方式必须按此约定。
 */
interface WorkspacesPort {
  readonly list: { getSnapshot(): { readonly items: readonly WorkspaceRow[] } }
  initializeDefault(): Promise<WorkspaceRow | undefined>
  create(request: { readonly path: string }): Promise<WorkspaceRow>
  rename(workspaceId: string, title: string): Promise<WorkspaceRow>
  delete(workspaceId: string): Promise<unknown>
  /** 省略锚点时追加到末尾；旧版本运行时可能没有该命令。 */
  insertBefore?(workspaceId: string, beforeWorkspaceId?: string): Promise<unknown>
}

interface FloatingWorkspaceBridge {
  getFloatingWorkspaceDir?: () => Promise<string>
  getPresetWorkspaceDir?: (name: string) => Promise<string | undefined>
}

function bridge(): FloatingWorkspaceBridge | undefined {
  const window_ = window as unknown as {
    workdshShell?: FloatingWorkspaceBridge
    workdshMiniAssistant?: FloatingWorkspaceBridge
  }
  return window_.workdshShell ?? window_.workdshMiniAssistant
}

/** 该工作区是否为保留工作区（预置工作区或默认工作区）。 */
export function isProtectedWorkspace(workspaceId: string): boolean {
  if (workspaceId === window.localStorage.getItem(DEFAULT_ID_KEY)) return true;
  return PRESET_WORKSPACES.some(spec => workspaceId === window.localStorage.getItem(spec.idKey));
}

/** 悬浮球工作区 id；面板会话默认落在这个工作区里。 */
export function floatingWorkspaceId(): string | undefined {
  return window.localStorage.getItem(FLOATING_SPEC.idKey) ?? undefined
}

/** 由载体解析预置工作区目录；悬浮球保留旧 IPC 兜底以兼容旧版预加载。 */
async function presetWorkspaceDir(spec: PresetWorkspaceSpec): Promise<string | undefined> {
  const api = bridge();
  const fromPreset = await api?.getPresetWorkspaceDir?.(spec.dir).catch(() => undefined);
  if (fromPreset !== undefined && fromPreset.length > 0) return fromPreset;
  if (spec === FLOATING_SPEC) return api?.getFloatingWorkspaceDir?.().catch(() => undefined);
  return undefined;
}

/** 确保单个预置工作区存在；已存在时不覆盖用户的手动重命名。 */
async function ensurePreset(workspaces: WorkspacesPort, spec: PresetWorkspaceSpec): Promise<void> {
  const directory = await presetWorkspaceDir(spec);
  if (directory === undefined || directory.length === 0) return;

  const items = (): readonly WorkspaceRow[] => workspaces.list.getSnapshot().items;
  const existing = items().find(item => item.path === directory);
  if (existing !== undefined) {
    window.localStorage.setItem(spec.idKey, existing.workspaceId);
    await migratePresetTitle(workspaces, spec, existing);
    return;
  }
  // 列表尚未刷新（刚创建过、快照里还没出现）时不重复创建；但记录已失效（被删除）要继续重建。
  const storedId = window.localStorage.getItem(spec.idKey);
  if (storedId !== null && items().some(item => item.workspaceId === storedId)) return;
  window.localStorage.removeItem(spec.idKey);

  try {
    const workspace = await workspaces.create({ path: directory });
    if (workspace?.workspaceId === undefined) return;
    window.localStorage.setItem(spec.idKey, workspace.workspaceId);
    // 只有新建时才设置显示名：目录名保持英文，列表显示名用中文。
    await applyPresetTitle(workspaces, spec, workspace.workspaceId);
    // 新工作区默认排在最前，这里按顺序追加到末尾，使其落在「默认工作区」下方。
    await appendToEnd(workspaces, workspace.workspaceId);
  } catch (error) {
    console.warn('[tongyun-mini-assistant] ensure preset workspace failed', spec.dir, error);
  }
}

/** 旧版预置显示名迁移：仅当当前标题仍是旧预置名时改为新名，不覆盖用户手动重命名。 */
async function migratePresetTitle(
  workspaces: WorkspacesPort,
  spec: PresetWorkspaceSpec,
  existing: WorkspaceRow,
): Promise<void> {
  const legacy = spec.legacyTitles;
  if (legacy === undefined || legacy.length === 0) return;
  const current = (existing.title ?? existing.label ?? '').trim();
  if (!legacy.includes(current) || current === spec.title) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 400));
    try {
      await workspaces.rename(existing.workspaceId, spec.title);
      window.localStorage.setItem(spec.titleAppliedKey, '1');
      return;
    } catch (error) {
      console.warn('[tongyun-mini-assistant] migrate preset workspace title failed', spec.dir, error);
    }
  }
}

/**
 * 新建工作区后设置一次中文显示名。
 * 创建成功后立即改名可能早于 Host 落库，这里做返回校验与重试；成功后写一次性标记。
 */
async function applyPresetTitle(
  workspaces: WorkspacesPort,
  spec: PresetWorkspaceSpec,
  workspaceId: string,
): Promise<void> {
  if (window.localStorage.getItem(spec.titleAppliedKey) === '1') return;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 400));
    try {
      await workspaces.rename(workspaceId, spec.title);
      window.localStorage.setItem(spec.titleAppliedKey, '1');
      return;
    } catch (error) {
      console.warn('[tongyun-mini-assistant] rename preset workspace failed', spec.dir, error);
    }
  }
  console.warn(`[tongyun-mini-assistant] ${spec.title}改名未生效`, workspaceId);
}

/** 追加到列表末尾；Host 落库可能略慢于 create，做有限次重试。 */
async function appendToEnd(workspaces: WorkspacesPort, workspaceId: string): Promise<void> {
  if (workspaces.insertBefore === undefined) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 400));
    try {
      await workspaces.insertBefore(workspaceId);
      return;
    } catch (error) {
      console.warn('[tongyun-mini-assistant] reorder preset workspace failed', workspaceId, error);
    }
  }
}

/** 确保全部预置工作区存在，并记录默认工作区 id。拿不到路径或创建失败时只记录告警，不阻断面板使用。 */
export async function ensurePresetWorkspaces(workspaces: WorkspacesPort): Promise<void> {
  try {
    const initialized = await workspaces.initializeDefault();
    if (initialized?.workspaceId !== undefined) {
      window.localStorage.setItem(DEFAULT_ID_KEY, initialized.workspaceId);
    }
  } catch { /* 默认工作区可能已存在或 Host 未就绪，继续按列表兜底 */ }

  const items = (): readonly WorkspaceRow[] => workspaces.list.getSnapshot().items;
  if (window.localStorage.getItem(DEFAULT_ID_KEY) === null) {
    const first = items()[0];
    if (first !== undefined) window.localStorage.setItem(DEFAULT_ID_KEY, first.workspaceId);
  }

  for (const spec of PRESET_WORKSPACES) {
    await ensurePreset(workspaces, spec);
  }
}

let ensureQueue: Promise<void> = Promise.resolve();
/** 串行化入口：面板与主窗口都会触发，避免并发重复创建同一目录。 */
export function ensureFloatingWorkspace(workspaces: WorkspacesPort): Promise<void> {
  const next = ensureQueue.then(() => ensurePresetWorkspaces(workspaces));
  ensureQueue = next.catch(() => undefined);
  return next;
}

/**
 * 拦截保留工作区的删除，并在右键菜单里隐藏「删除工作区」。
 * @returns 清理函数（当前窗口卸载时调用）。
 */
export function installWorkspaceDeleteGuard(workspaces: WorkspacesPort): () => void {
  const original = workspaces.delete.bind(workspaces);
  workspaces.delete = async (workspaceId: string): Promise<unknown> => {
    if (isProtectedWorkspace(workspaceId)) {
      // 命令层失败以抛异常表达，这里保持一致，官方 UI 会走自己的失败提示。
      console.warn('[tongyun-mini-assistant] 保留工作区不可删除', workspaceId);
      throw new Error('该工作区为保留工作区，不允许删除。');
    }
    return original(workspaceId);
  };

  // 菜单是 portal 渲染的，靠触发点击时所在行的 data-row-key 判断目标工作区。
  let pendingRowKey: string | undefined;
  const rememberRow = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = target.closest('[data-row-key]');
    pendingRowKey = row?.getAttribute('data-row-key') ?? undefined;
  };
  const hideDeleteItem = (): void => {
    if (pendingRowKey === undefined || !pendingRowKey.startsWith('workspace:')) return;
    const workspaceId = pendingRowKey.slice('workspace:'.length);
    if (!isProtectedWorkspace(workspaceId)) return;
    for (const node of document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"]')) {
      if (node.dataset.workdshProtected === '1') continue;
      if (node.textContent?.trim() !== DELETE_MENU_TEXT) continue;
      node.dataset.workdshProtected = '1';
      node.style.display = 'none';
    }
  };
  const observer = new MutationObserver(hideDeleteItem);
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('pointerdown', rememberRow, true);

  return () => {
    observer.disconnect();
    document.removeEventListener('pointerdown', rememberRow, true);
    workspaces.delete = original;
  };
}
