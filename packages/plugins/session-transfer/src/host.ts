/**
 * DSH 运行时桥接层。
 *
 * 插件只用官方公开服务（ctx.get）与公开 npm 包 exports。官方包通过「变量
 * specifier + 动态 import」加载，避免插件对官方内部 .d.ts 产生编译期绑定，
 * 也让 DSH 升级时无需改插件代码（版本一律从 catalog.currentVersion 读取）。
 */

import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import { ERR, TransferError } from './constants.js'

// ---------------------------------------------------------------------------
// Host Context（只声明本插件实际用到的一面，缺失时给明确错误）
// ---------------------------------------------------------------------------

export interface HostContext {
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: readonly ('GET' | 'HEAD' | 'POST')[]
        requestBody: 'buffered' | 'streaming'
        fetch: (request: Request) => Promise<Response>
      }): () => void | Promise<void>
    }
  }
  effect(callback: () => () => void | Promise<void>, label?: string): void
  provide(name: string, value: unknown): void
  get(service: string): unknown
  logger?: { warn(message: string): void }
}

// ---------------------------------------------------------------------------
// 官方服务的最小接口
// ---------------------------------------------------------------------------

export interface SessionHeaderLike {
  version: number
  id: string
  createdAt: number
  cwd?: string
  parentSession?: string
  isSeeded: boolean
  origin?: 'subagent'
  delegationDepth?: number
  agentPreset?: string
}

export interface SessionSnapshotLike {
  readonly header: SessionHeaderLike
  readonly formatStatus?: 'current' | 'migration-required'
  readonly revision?: number
  readonly eventCount?: number
  readonly sizeBytes?: number
}

export interface SessionHandleLike {
  readonly header: SessionHeaderLike
  readonly inheritedEventCount?: number
  read(offset?: number, length?: number, options?: { signal?: AbortSignal }): Promise<{ events: readonly Record<string, unknown>[] }>
  append(events: readonly Record<string, unknown>[], options?: { signal?: AbortSignal }): Promise<void>
  flush(options?: { signal?: AbortSignal }): Promise<void>
  close(): Promise<void>
}

export interface PersistenceLike {
  list(options?: { signal?: AbortSignal }): Promise<readonly SessionSnapshotLike[]>
  stat(id: string, options?: { signal?: AbortSignal }): Promise<SessionSnapshotLike | undefined>
  open(id: string, access: 'read' | 'write', options?: { signal?: AbortSignal }): Promise<SessionHandleLike>
  create(header: SessionHeaderLike, options?: { inheritedEventCount?: number; signal?: AbortSignal }): Promise<SessionHandleLike>
  flush(): Promise<void>
}

export interface WorkspaceLike {
  readonly id: string
  readonly path: string
  readonly title: string
  attachSession(sessionId: string): Promise<void>
}

export interface RegistryLike {
  get(id: string): WorkspaceLike | undefined
  list(): readonly WorkspaceLike[]
  resolveByPath(path: string): Promise<WorkspaceLike | undefined>
  create(path: string, title?: string): Promise<WorkspaceLike>
  delete(id: string): Promise<boolean>
  readonly archivedSessionIds: readonly string[]
  archiveSession(id: string, options?: { stopActivity?: boolean }): Promise<void>
  unarchiveSession(id: string): Promise<void>
  pinSession(id: string): Promise<void>
  unpinSession(id: string): Promise<void>
}

export interface IdentityLike {
  resolve(evidence?: unknown, signal?: AbortSignal): Promise<{
    principalId: string
    organizationId: string
    requestId: string
  }>
}

export interface AuditLike {
  append(event: Record<string, unknown>): Promise<void>
  flush(): Promise<void>
}

export interface AccessLike {
  bindSession(
    actor: { principalId: string; organizationId: string; requestId: string },
    request: { sessionId: string; workspaceId: string },
    signal?: AbortSignal,
  ): Promise<unknown>
  /** 只读查看已有归属；用于跳过同一主体的历史绑定（旧绑定不能被替换）。 */
  sessionOwner?(sessionId: string):
    | { organizationId: string; ownerPrincipalId: string; workspaceId?: string }
    | undefined
}

export interface SessionsLike {
  get(id: string): unknown
  flush(session: unknown, signal?: AbortSignal): Promise<void>
  refresh?(): Promise<void>
}

export interface AttachmentRefLike {
  attachmentId: string
  mediaType?: string
  bytes?: number
  width?: number
  height?: number
  name?: string
}

export interface AttachmentsLike {
  imageHostPath(ref: AttachmentRefLike): string | undefined
  fileHostPath(ref: AttachmentRefLike): string | undefined
  saveImage(input: unknown): Promise<AttachmentRefLike>
  saveFileStream(input: unknown): Promise<AttachmentRefLike>
}

export interface Services {
  persistence: PersistenceLike
  registry: RegistryLike
  identity: IdentityLike
  audit?: AuditLike
  access?: AccessLike
  sessions?: SessionsLike
  attachments?: AttachmentsLike
  facts: SessionFactsReader
}

/** 会话列表所需的投影事实（官方 session/title 与 sessionListMetadata 的只读视图）。 */
export interface SessionFacts {
  /** 标题；无投影数据时为 null，由调用方兜底 */
  readonly title: string | null
  /** 空会话（创建后从未开始 turn）；未知时为 null */
  readonly blank: boolean | null
}

export interface SessionProjectionBlockLike {
  readonly values?: Readonly<Record<string, unknown>>
}

export interface SessionFactsReader {
  read(header: SessionHeaderLike, liveSession: unknown): SessionFacts
}

/**
 * 从官方投影服务读标题与空会话标记，不读会话日志。
 * 已打开会话走实时投影，冷会话走持久化投影缓存；缺失时返回未知。
 */
export function sessionFactsReader(ctx: HostContext): SessionFactsReader {
  return {
    read(header, liveSession) {
      try {
        let block: SessionProjectionBlockLike | undefined
        if (liveSession !== undefined && liveSession !== null) {
          const live = ctx.get('sessionProjections') as
            { cachedSnapshot?(session: unknown): SessionProjectionBlockLike | undefined } | undefined
          block = live?.cachedSnapshot?.(liveSession)
        } else {
          const cache = ctx.get('sessionProjectionCache') as
            | {
              cachedSnapshot?(meta: unknown): SessionProjectionBlockLike | undefined
              cachedPredecessorTitle?(meta: unknown): SessionProjectionBlockLike | undefined
            }
            | undefined
          block = cache?.cachedSnapshot?.(header) ?? cache?.cachedPredecessorTitle?.(header)
        }
        const values = block?.values
        if (values === undefined) return { title: null, blank: null }
        const rawTitle = values.title
        const title = typeof rawTitle === 'string' && rawTitle.trim() !== '' ? rawTitle.trim() : null
        const metadata = values.sessionListMetadata
        const blank = typeof metadata === 'object' && metadata !== null
          && typeof (metadata as Record<string, unknown>).blank === 'boolean'
          ? (metadata as Record<string, unknown>).blank as boolean
          : null
        return { title, blank }
      } catch {
        return { title: null, blank: null }
      }
    },
  }
}

/**
 * DSH 0.4.0 moved a Workspace's directory from the registry entity to its
 * default environment. Keep the rest of this plugin on the 0.3-style
 * `workspace.path` view by deriving the canonical main directory.
 */
export function presentWorkspaceRegistry(raw: RegistryLike): RegistryLike {
  const environments = (raw as unknown as { environments?: { mainDirectory?(id: string): string } }).environments
  if (typeof environments?.mainDirectory !== 'function') return raw
  const decorate = (workspace: WorkspaceLike): WorkspaceLike => {
    if (typeof (workspace as unknown as { path?: unknown }).path === 'string') return workspace
    const environmentId = (workspace as unknown as { defaultEnvironmentId?: string }).defaultEnvironmentId
    const path = environmentId === undefined ? undefined : environments.mainDirectory!(environmentId)
    if (typeof path !== 'string') throw new TransferError(ERR.unavailable, '工作区主目录信息不可用，请稍后重试。')
    return new Proxy(workspace, {
      get(target, property, receiver) {
        if (property === 'path') return path
        const value = Reflect.get(target, property, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
  return new Proxy(raw, {
    get(target, property, receiver) {
      if (property === 'get') return (id: string) => { const found = target.get(id); return found === undefined ? undefined : decorate(found) }
      if (property === 'list') return () => target.list().map(decorate)
      if (property === 'resolveByPath') return async (path: string) => { const found = await target.resolveByPath(path); return found === undefined ? undefined : decorate(found) }
      if (property === 'create') return async (path: string, title?: string) => decorate(await target.create(path, title))
      const value = Reflect.get(target, property, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}


/** 装配本插件需要的服务；persistence / registry / identity 为必需。 */
export function services(ctx: HostContext): Services {
  const persistence = ctx.get('sessionPersistence') as PersistenceLike | undefined
  const rawRegistry = ctx.get('workspaceRegistry') as RegistryLike | undefined
  const registry = rawRegistry === undefined ? undefined : presentWorkspaceRegistry(rawRegistry)
  const identity = ctx.get('workdshIdentity') as IdentityLike | undefined
  if (persistence === undefined || registry === undefined || identity === undefined) {
    throw new TransferError(ERR.unavailable, '会话服务尚未就绪，请稍后重试。')
  }
  return {
    persistence,
    registry,
    identity,
    audit: ctx.get('workdshAudit') as AuditLike | undefined,
    access: ctx.get('workdshAccess') as AccessLike | undefined,
    sessions: ctx.get('sessions') as SessionsLike | undefined,
    attachments: ctx.get('attachments') as AttachmentsLike | undefined,
    facts: sessionFactsReader(ctx),
  }
}

/** 登录前置；失败返回 401 语义。 */
export async function requireActor(identity: IdentityLike, signal?: AbortSignal): Promise<{
  principalId: string
  organizationId: string
  requestId: string
}> {
  try {
    return await identity.resolve(undefined, signal)
  } catch {
    throw new TransferError(ERR.unauthenticated, '请先完成登录。')
  }
}

// ---------------------------------------------------------------------------
// 官方 npm 包（动态加载，不静态 import 类型）
// ---------------------------------------------------------------------------

export interface CatalogLike {
  readonly currentVersion: number
  readHeader(headerValue: unknown): {
    readonly status: 'current' | 'migration-required' | 'unsupported' | 'malformed'
    readonly storedVersion?: number
    readonly targetVersion: number
    readonly header?: Record<string, unknown>
    readonly reason?: string
  }
  createRestore(headerValue: unknown, options: {
    recovery: 'strict' | 'recoverable'
    validation: 'transformed' | 'current'
  }): {
    readonly header: Record<string, unknown>
    decodeRow(rowValue: unknown): void
    finish(): {
      header: Record<string, unknown>
      inheritedEventCount: number
      events: readonly Record<string, unknown>[]
    }
  }
}

export interface LogExportLike {
  readSessionLogText(persistence: unknown, id: string, signal?: AbortSignal): Promise<string | undefined>
  serializeSessionLog(header: unknown, events: readonly unknown[]): string
  flushLiveSessionLog(deps: unknown, id: string, signal?: AbortSignal): Promise<void>
  sessionLogExportDeps(ctx: unknown): Record<string, unknown>
}

const CATALOG_SPECIFIER = '@deepseek-ai/dsh-session-format-catalog'
const LOG_EXPORT_SPECIFIER = '@deepseek-ai/dsh-session-log-export'

/** 加载官方格式目录；失败抛 transfer/unavailable。 */
export async function loadCatalog(): Promise<CatalogLike> {
  try {
    const mod = (await import(CATALOG_SPECIFIER)) as { sessionFormatCatalog?: CatalogLike }
    if (mod.sessionFormatCatalog === undefined) throw new Error('sessionFormatCatalog missing')
    return mod.sessionFormatCatalog
  } catch (error) {
    throw new TransferError(ERR.unavailable, `会话格式目录不可用：${messageOf(error)}`)
  }
}

/** 加载官方会话日志导出工具；这是公开 npm 包 exports。 */
export async function loadLogExport(): Promise<LogExportLike> {
  try {
    return (await import(LOG_EXPORT_SPECIFIER)) as unknown as LogExportLike
  } catch (error) {
    throw new TransferError(ERR.unavailable, `会话日志读取能力不可用：${messageOf(error)}`)
  }
}

/** 读取锁定 DSH 版本（仅写入 manifest 作来源记录）。 */
export function dshVersion(): string {
  try {
    const require = createRequire(import.meta.url)
    const manifest = require('@deepseek-ai/dsh-session/package.json') as { version?: string }
    return manifest.version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

/** 统一 JSON 响应（no-store）。 */
export const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export const failure = (status: number, code: string, message: string, details?: unknown): Response =>
  json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, status)

/** 把任意异常转成可展示的 { status, code, message }。 */
export function toFailure(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof TransferError) {
    const status = error.code === ERR.unauthenticated ? 401
      : error.code === ERR.unavailable ? 503
      : error.code === ERR.invalidRequest ? 400
      : error.code === ERR.unsupportedSchema || error.code === ERR.versionUnsupported ? 422
      : 400
    return { status, code: error.code, message: error.message }
  }
  return { status: 500, code: ERR.failed, message: `操作失败：${messageOf(error)}` }
}

export function warn(ctx: HostContext, message: string): void {
  try {
    ctx.logger?.warn(message)
  } catch {
    // 日志失败不影响主流程。
  }
}
