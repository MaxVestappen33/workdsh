/**
 * 「悬浮球会话」的复用状态机：只依赖注入的端口，便于直接做行为测试。
 * 规则：优先复用已保存会话，其次按标题找回，都没有才新建；删除后自动重建。
 */

export const ASSISTANT_SESSION_TITLE = '悬浮球会话'

export interface AssistantSessionRow {
  readonly title?: string
  readonly displayTitle?: string
  readonly retainedBy?: { readonly mainView?: number }
}

export interface AssistantSessionSnapshot {
  readonly phase?: string
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, AssistantSessionRow | undefined>>
}

export interface AssistantSessionPort {
  /** 重新拉取 Host 侧会话列表；预热期失败属于正常情况。 */
  refresh(): Promise<void>
  snapshot(): AssistantSessionSnapshot
  /** 打开会话；forceRename 用于新建后写入固定标题。 */
  open(sessionId: string, forceRename: boolean): Promise<boolean>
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

export function findAssistantSession(snapshot: AssistantSessionSnapshot): string | undefined {
  for (const id of snapshot.ids) {
    const row = snapshot.byId[id]
    if (row?.title === ASSISTANT_SESSION_TITLE || row?.displayTitle === ASSISTANT_SESSION_TITLE) return id
  }
  return undefined
}

/** 标题与固定名称不一致时需要重新写入，避免自动标题覆盖后无法按名称找回。 */
export function assistantTitleMismatch(
  snapshot: AssistantSessionSnapshot,
  sessionId: string,
): boolean {
  return snapshot.byId[sessionId]?.title !== ASSISTANT_SESSION_TITLE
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
): boolean {
  if (snapshot.byId[sessionId] === undefined) return false
  return named || !assistantTitleMismatch(snapshot, sessionId)
}

/** 当前主视图绑定的会话；用于发现启动恢复竞态把输入框切到了别的会话。 */
export function mainViewSessionId(snapshot: AssistantSessionSnapshot): string | undefined {
  for (const id of snapshot.ids) {
    if ((snapshot.byId[id]?.retainedBy?.mainView ?? 0) > 0) return id
  }
  return undefined
}

/**
 * 依次尝试复用、按标题找回、新建；失败只返回 false，不向上抛错。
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
    const snapshot = port.snapshot()
    const stored = port.getStored()
    if (stored !== null && snapshot.byId[stored] !== undefined) {
      if (isAdoptableStoredSession(snapshot, stored, port.isNamed())) {
        // 自动标题可能覆盖固定名称，打开前按当前标题决定是否补写一次。
        if (await port.open(stored, assistantTitleMismatch(snapshot, stored))) return true
        // 会话引用已失效：清掉旧记录，继续按标题找回或重建。
        port.clearStored()
        port.clearNamed()
      } else {
        // 遗留或他人的普通会话：不改名抢占，清掉记录后新建独立的悬浮球会话。
        port.clearStored()
        port.clearNamed()
      }
    }
    if (snapshot.phase === 'ready') {
      const titled = findAssistantSession(snapshot)
      if (titled !== undefined) {
        port.setStored(titled)
        if (await port.open(titled, false)) return true
        port.clearStored()
      }
      let created: string | undefined
      try {
        created = await port.create()
      } catch {
        created = undefined
      }
      if (created !== undefined) {
        port.setStored(created)
        port.clearNamed()
        if (await port.open(created, true)) return true
      }
    }
    await port.sleep(200)
  }
  return false
}
