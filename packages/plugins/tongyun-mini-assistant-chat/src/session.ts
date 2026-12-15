/**
 * 「悬浮球会话」的复用状态机：只依赖注入的端口，便于直接做行为测试。
 * 规则：优先复用已保存会话，其次按标题找回，都没有才新建；删除后自动重建。
 */

export const ASSISTANT_SESSION_TITLE = '悬浮球会话'

export interface AssistantSessionRow {
  readonly title?: string
  readonly displayTitle?: string
  readonly workspaceId?: string
  readonly retainedBy?: { readonly mainView?: number }
}

export interface AssistantSessionSnapshot {
  readonly phase?: string
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, AssistantSessionRow | undefined>>
}

export interface AssistantSessionPort {
  /** 该模式固定使用的会话标题；缺省为旧的悬浮球会话名。 */
  readonly title?: string
  /** 重新拉取 Host 侧会话列表；预热期失败属于正常情况。 */
  refresh(): Promise<void>
  snapshot(): AssistantSessionSnapshot
  /** 打开会话；fresh 表示刚新建，用于写入该面板的默认设置。 */
  open(sessionId: string, fresh: boolean): Promise<boolean>
  /** 已保存会话是否仍可复用（例如是否仍在本面板的工作区里）。 */
  isReusable?(sessionId: string): boolean
  /** 创建工作区内的新会话；没有可用工作区或创建失败时返回 undefined。 */
  create(): Promise<string | undefined>
  getStored(): string | null
  setStored(sessionId: string): void
  clearStored(): void
  /** 该会话是否由本插件命名过（自动标题可能随后覆盖标题）。 */
  isNamed(): boolean
  clearNamed(): void
  sleep(milliseconds: number): Promise<void>
}

export function findAssistantSession(
  snapshot: AssistantSessionSnapshot,
  title = ASSISTANT_SESSION_TITLE,
): string | undefined {
  for (const id of snapshot.ids) {
    const row = snapshot.byId[id]
    if (row?.title === title || row?.displayTitle === title) return id
  }
  return undefined
}

/** 标题与固定名称不一致时需要重新写入，避免自动标题覆盖后无法按名称找回。 */
export function assistantTitleMismatch(
  snapshot: AssistantSessionSnapshot,
  sessionId: string,
  title = ASSISTANT_SESSION_TITLE,
): boolean {
  return snapshot.byId[sessionId]?.title !== title
}

/**
 * 可安全复用的已保存会话：标题仍是固定名称，或此前由本插件命名过
 * （自动标题可能覆盖固定名称，这类会话需要补写标题）。
 * 其它情况视为遗留/他人的普通会话，不复用也不改名。
 */
export function isAdoptableStoredSession(
  snapshot: AssistantSessionSnapshot,
  sessionId: string,
  named: boolean,
  title = ASSISTANT_SESSION_TITLE,
): boolean {
  if (snapshot.byId[sessionId] === undefined) return false
  return named || !assistantTitleMismatch(snapshot, sessionId, title)
}

/** 当前主视图绑定的会话；用于发现启动恢复竞态把输入框切到了别的会话。 */
export function mainViewSessionId(snapshot: AssistantSessionSnapshot): string | undefined {
  for (const id of snapshot.ids) {
    if ((snapshot.byId[id]?.retainedBy?.mainView ?? 0) > 0) return id
  }
  return undefined
}

/**
 * 依次尝试复用已保存会话，没有可复用的才新建；失败只返回 false，不向上抛错。
 * 复用只认 sessionId，不依赖标题：标题完全交给 Host 自动命名。
 * @param port - 会话、存储与时钟的注入端口。
 * @param attempts - 最大尝试次数，默认 60 次（每次间隔由 port.sleep 决定）。
 */
export async function ensureAssistantSessionWith(
  port: AssistantSessionPort,
  attempts = 60,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      await port.refresh()
    } catch { /* Host 仍在预热，按原节奏继续重试 */ }
    const snapshot = port.snapshot();
    const stored = port.getStored();
    if (stored !== null && snapshot.byId[stored] !== undefined) {
      const reusable = port.isReusable?.(stored) ?? true;
      if (reusable && await port.open(stored, false)) return true;
      // 会话已失效或不在悬浮球工作区：丢弃记录后重建。
      port.clearStored();
      port.clearNamed();
    }
    if (snapshot.phase === 'ready') {
      let created: string | undefined;
      try {
        created = await port.create();
      } catch {
        created = undefined;
      }
      if (created !== undefined) {
        port.setStored(created);
        port.clearNamed();
        if (await port.open(created, true)) return true;
      }
    }
    await port.sleep(200);
  }
  return false;
}
