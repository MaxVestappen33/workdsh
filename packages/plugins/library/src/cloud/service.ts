/**
 * 云端资料库 Host 服务。
 *
 * - 渲染层只提交官方动作地址；这里按 sessionId/seq/index 读取 `deliverables/presented`
 *   事件，再用官方 `workspaceFiles` 读取真实文件。
 * - 后台请求统一经 `workdshBackend`，裸 JWT 与后台地址不离开 Host。
 * - 已上传记录按账号（organizationId + principalId）持久化，重启后仍能恢复。
 * - 后台不可达时返回明确的未连接错误码，绝不伪造成功。
 */
import { createHash, randomUUID } from 'node:crypto'
import { basename, isAbsolute, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { ActorContext } from 'workdsh-contracts'
import {
  CLOUD_LIBRARY_ACCOUNT_PROVIDER, CLOUD_LIBRARY_CHUNK_BYTES, CLOUD_LIBRARY_DEFAULT_PATHS, CLOUD_PREVIEW_BYTES,
  CLOUD_RESOURCE_DEFAULT_PATHS, CLOUD_RESOURCE_SOURCE_CHAT, CLOUD_RESOURCE_SOURCE_LIBRARY, cloudMediaType,
  readCloudLibraryLimits,
  type CloudLibraryPaths, type CloudResourcePaths,
} from './limits.js'
import {
  cloudLibraryDomainSpec, cloudLibraryRecordKey, cloudLibraryStateKey, cloudLibraryUsedBytes, type CloudLibraryState,
} from './state.js'
import { isCloudDisconnected, mapCloudError, parsePresentedActionUrl, type CloudError } from './coordinates.js'
import { convertToMarkdown } from '../services/converters.js'
import {
  normalizeResourceSortField, normalizeResourceSortOrder, normalizeResourceSourceFilter, parseCloudResourceBatchDelete,
  parseCloudResourceCheck, parseCloudResourcePage, parseCloudResourceQuota, parseCloudResourceUrl,
} from './resources.js'
import type {
  CloudCancelValue, CloudJobStage, CloudJobState, CloudJobValue, CloudResourceBatchDeleteValue,
  CloudResourceCheckValue, CloudResourceListValue, CloudResourceQuotaValue, CloudResourceUploadValue,
  CloudStartValue, CloudStatusValue,
} from './contract.js'

export interface CloudLibraryServiceOptions {
  readonly paths?: Partial<CloudLibraryPaths>
  readonly resourcePaths?: Partial<CloudResourcePaths>
  /** 打包期特性开关：false 时整个云端资料库在 Host 侧关闭，默认 true 兼容未注入配置的环境。 */
  readonly enabled?: boolean
}

interface SessionQueryLike {
  readEvent(request: { sessionId: string; seq: number; before?: number; after?: number }, signal?: AbortSignal): Promise<{
    session: { cwd?: string }
    target: { type: string; data: unknown }
  }>
}

interface WorkspaceFileScopeLike {
  readonly roots: readonly {
    readonly host: { readonly kind: string }
    readonly rootDir: string
  }[]
}

interface WorkspaceFilesLike {
  scopeOf(sessionId: string, signal?: AbortSignal): Promise<WorkspaceFileScopeLike | undefined>
  stat(scope: WorkspaceFileScopeLike, location: { path: string }, signal: AbortSignal): Promise<{ absolutePath: string; version: string; bytes?: number }>
  readBytes(scope: WorkspaceFileScopeLike, location: { path: string }, options: { range?: { offset?: number; length?: number } }, signal: AbortSignal): Promise<{
    absolutePath: string; version: string; bytes?: number; offset: number; data: Uint8Array; eof: boolean
  }>
}

interface BackendChannelLike {
  available(): Promise<boolean>
  get<T = unknown>(path: string, query?: Readonly<Record<string, string | number | undefined>>, signal?: AbortSignal): Promise<T>
  post<T = unknown>(path: string, body?: unknown, query?: Readonly<Record<string, string | number | undefined>>, signal?: AbortSignal): Promise<T>
  postForm<T = unknown>(path: string, form: FormData, signal?: AbortSignal, timeoutMs?: number): Promise<T>
}

interface ResolvedTarget {
  readonly sessionId: string
  readonly scope: WorkspaceFileScopeLike
  readonly absolutePath: string
  readonly name: string
  readonly size: number
  readonly version: string
}

interface UploadJob {
  readonly jobId: string
  readonly ownerKey: string
  readonly controller: AbortController
  state: CloudJobState
  stage: CloudJobStage
  uploadedBytes: number
  totalBytes: number
  fileId?: string
  already?: boolean
  error?: CloudError
}

declare module '@deepseek-ai/cordis' { interface Context { workdshCloudLibrary: CloudLibraryService } }

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined

/** 批量接口只接受字符串 fileId 数组，去重并限制单次数量。 */
const cloudFileIds = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.flatMap(item => {
      if (typeof item === 'string' && item.trim()) return [item.trim()]
      const row = record(item)
      const id = text(row?.fileId) ?? text(row?.id)
      return id ? [id] : []
    }))].slice(0, 500)
  : []

/** 手动上传要允许 200MB 文件走完，默认 60 秒后台超时不够用。 */
const CLOUD_UPLOAD_TIMEOUT_MS = 10 * 60_000

/** 云端检索文本预览支持的格式：与本地资料库的轻量转换器对齐，不依赖 Office 插件。 */
const convertiblePreviewKind = (name: string): 'docx' | 'pptx' | 'xlsx' | 'csv' | undefined => {
  const dot = name.lastIndexOf('.')
  const extension = dot >= 0 ? name.slice(dot).toLowerCase() : ''
  return extension === '.docx' ? 'docx' : extension === '.pptx' ? 'pptx' : extension === '.xlsx' ? 'xlsx' : extension === '.csv' ? 'csv' : undefined
}

export class CloudLibraryService extends Service {
  static inject = ['storageDomain', 'workdshIdentity']
  private table?: KvTable<string, CloudLibraryState>
  private serial: Promise<unknown> = Promise.resolve()
  private readonly jobs = new Map<string, UploadJob>()
  private readonly paths: CloudLibraryPaths
  private readonly resourcePaths: CloudResourcePaths
  private readonly enabled: boolean
  /** 最近一次未连接原因，用于去重后写入 Host 日志。 */
  private disconnectedReason: string | undefined

  constructor(ctx: Context, options: CloudLibraryServiceOptions = {}) {
    super(ctx, 'workdshCloudLibrary')
    this.paths = { ...CLOUD_LIBRARY_DEFAULT_PATHS, ...options.paths }
    this.resourcePaths = { ...CLOUD_RESOURCE_DEFAULT_PATHS, ...options.resourcePaths }
    this.enabled = options.enabled ?? true
  }

  async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(cloudLibraryDomainSpec)
    this.table = domain.table('states')
    this.ctx.effect(() => () => domain.close(), 'workdshCloudLibrary.domainClose')
  }

  /** 当前是否账号登录模式；特性开关关闭、企业/本地身份均不开放云端资料库入口。 */
  accountEnabled(): boolean {
    if (!this.enabled) return false
    try { return this.ctx.workdshIdentity.profile().resolvedBy === CLOUD_LIBRARY_ACCOUNT_PROVIDER } catch { return false }
  }

  /** 后台绑定是否可用；未接入后台时界面显示「未连接」。 */
  async connected(): Promise<boolean> {
    const backend = this.backend()
    if (!backend) {
      this.reportDisconnected('workdshBackend 服务未注册（workdsh-provider-backend-channel 未加载）')
      return false
    }
    try {
      const available = await backend.available()
      if (!available) this.reportDisconnected('workdshBackend.available() 返回 false（后台绑定不可用）')
      else this.disconnectedReason = undefined
      return available
    } catch (error) {
      this.reportDisconnected(`workdshBackend.available() 抛错: ${error instanceof Error ? error.message : String(error ?? '')}`)
      return false
    }
  }

  /** 失败原因去重后写入 Host 原始输出日志（host-output），避免每次 status 重复刷屏。 */
  private reportDisconnected(reason: string): void {
    if (this.disconnectedReason === reason) return
    this.disconnectedReason = reason
    console.warn(`[workdsh-cloud-library] 未连接: ${reason}`)
  }

  async status(actor: ActorContext, actionUrl: unknown, signal?: AbortSignal): Promise<CloudStatusValue> {
    if (!this.accountEnabled()) return { enabled: false, connected: false, uploaded: false, already: false, overLimit: false, usedBytes: 0 }
    const connected = await this.connected()
    const state = await this.ensureState(actor, signal)
    const usedBytes = cloudLibraryUsedBytes(state)
    let target: ResolvedTarget
    try { target = await this.resolveTarget(actionUrl, signal) }
    catch (cause) {
      const error = mapCloudError(cause)
      if (error.code === 'cloud/internal') throw cause
      return { enabled: true, connected, uploaded: false, already: false, overLimit: false, usedBytes, error }
    }
    // 文件服务未上报大小时，用路径 + 版本回查一次，避免重启后丢失「已上传」状态。
    const record = state.records[cloudLibraryRecordKey(target.absolutePath, target.size, target.version)]
      ?? (target.size === 0
        ? Object.values(state.records).find((row) => row.absolutePath === target.absolutePath && row.version === target.version)
        : undefined)
    const limits = readCloudLibraryLimits()
    const overSingle = !record && target.size > limits.singleFileBytes
    const overTotal = !record && !overSingle && target.size > 0 && usedBytes + target.size > limits.userTotalBytes
    return {
      enabled: true,
      connected,
      uploaded: record !== undefined,
      already: record?.already ?? false,
      overLimit: overSingle || overTotal,
      ...(overSingle ? { limitReason: 'single' as const } : overTotal ? { limitReason: 'total' as const } : {}),
      usedBytes,
      file: { name: target.name, size: target.size || record?.size || 0, version: target.version },
      ...(record ? { record: { fileId: record.fileId, uploadedAt: record.uploadedAt } } : {}),
    }
  }

  /** 启动一次上传任务；真正读写与后台请求在后台任务里进行，进度由 job 轮询。 */
  async start(actor: ActorContext, actionUrl: unknown, signal?: AbortSignal): Promise<CloudStartValue> {
    this.assertAccountEnabled()
    const backend = this.backend()
    if (!backend || !(await this.connected())) throw new Error('cloud/backend-unavailable')
    const target = await this.resolveTarget(actionUrl, signal)
    const limits = readCloudLibraryLimits()
    if (target.size > limits.singleFileBytes) throw new Error('cloud/file-too-large')
    const state = await this.ensureState(actor, signal)
    if (planOverTotal(state, target.size, limits.userTotalBytes)) throw new Error('cloud/quota-exceeded')
    const job: UploadJob = {
      jobId: randomUUID(), ownerKey: this.actorKey(actor), controller: new AbortController(),
      state: 'running', stage: 'hashing', uploadedBytes: 0, totalBytes: target.size,
    }
    this.jobs.set(job.jobId, job)
    this.pruneJobs()
    void this.run(job, actor, target, backend)
    return { jobId: job.jobId }
  }

  job(actor: ActorContext, jobId: unknown): CloudJobValue {
    const job = this.requireJob(actor, jobId)
    return this.snapshot(job)
  }

  cancel(actor: ActorContext, jobId: unknown): CloudCancelValue {
    const job = this.requireJob(actor, jobId)
    if (job.state === 'running') {
      job.state = 'cancelled'
      job.controller.abort(new Error('cloud/cancelled'))
    }
    return { cancelled: true }
  }

  /**
   * 云端资料库列表。未登录账号或后台不可达时不抛错，而是返回 `connected: false`，
   * 让界面整块置灰并显示「未连接」；真正的接口失败才向上抛错。
   */
  async listResources(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<CloudResourceListValue> {
    const body = record(input) ?? {}
    const page = clampInteger(body.page, 1, 1, 100_000)
    const pageSize = clampInteger(body.pageSize, 20, 1, 100)
    const source = normalizeResourceSourceFilter(body.source)
    const keyword = text(body.query)
    const fileType = text(body.fileType)
    const startTime = text(body.startTime)
    const endTime = text(body.endTime)
    // 排序由后台完成：客户端只透传字段与方向，不再本地排序。
    const sortField = normalizeResourceSortField(body.sortField)
    const sortOrder = normalizeResourceSortOrder(body.sortOrder)
    const empty = (enabled: boolean): CloudResourceListValue => ({ enabled, connected: false, items: [], total: 0, page, pageSize })
    if (!this.accountEnabled()) return empty(false)
    const backend = this.backend()
    if (!backend || !(await this.connected())) return empty(true)
    const query: Record<string, string | number | undefined> = { pageNo: page, pageSize }
    if (keyword) query.keyword = keyword
    if (source !== 'all') query.source = source
    if (fileType) query.fileType = fileType
    if (startTime) query.startTime = startTime
    if (endTime) query.endTime = endTime
    if (sortField) query.sortField = sortField
    if (sortOrder) query.sortOrder = sortOrder
    let result: unknown
    try {
      result = await backend.get(this.resourcePaths.list, query, signal)
    } catch (cause) {
      // 网络不可达等价于「未连接」，交给界面整块置灰；其余后台拒绝仍按错误展示。
      if (isCloudDisconnected(cause)) return empty(true)
      throw cause
    }
    const parsed = parseCloudResourcePage(result)
    return { enabled: true, connected: true, items: parsed.items, total: parsed.total, page, pageSize }
  }

  /**
   * 手动上传一个本地文件到云端资料库。
   *
   * 渲染层把用户选中的文件原始字节与文件名交到这里；这里只复用后台单文件
   * `/client/upload`，按 `source=library` 记录（手动上传不是对话产物，不传 bizId）。
   */
  async uploadResource(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<CloudResourceUploadValue> {
    const body = record(input) ?? {}
    const rawName = text(body.name)
    const name = rawName ? basename(rawName) : ''
    if (!name || name === '.' || name === '..' || name.length > 512) throw new Error('cloud/invalid-request')
    const bytes = body.bytes
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw new Error('cloud/file-empty')
    if (bytes.byteLength > readCloudLibraryLimits().singleFileBytes) throw new Error('cloud/file-too-large')
    const backend = await this.requireBackend()
    const mimeType = text(body.mimeType) ?? cloudMediaType(name)
    const form = new FormData()
    form.append('file', new Blob([bytes as BlobPart], { type: mimeType }), name)
    form.append('source', CLOUD_RESOURCE_SOURCE_LIBRARY)
    form.append('displayName', name)
    form.append('clientSha256', createHash('sha256').update(bytes).digest('hex'))
    const completed = record(await backend.postForm(this.paths.upload, form, signal, CLOUD_UPLOAD_TIMEOUT_MS))
    const fileId = text(completed?.fileId) ?? text(completed?.id)
    if (!fileId) throw new Error('cloud/backend-response-invalid')
    return { fileId, already: completed?.already === true }
  }

  async renameResource(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<void> {
    const body = record(input) ?? {}
    const fileId = text(body.fileId)
    const name = text(body.name)
    if (!fileId || !name || name.length > 512) throw new Error('cloud/invalid-request')
    const backend = await this.requireBackend()
    await backend.post(this.resourcePaths.rename, { fileId, fileName: name }, undefined, signal)
  }

  async removeResource(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<void> {
    const fileId = text(record(input)?.fileId)
    if (!fileId) throw new Error('cloud/invalid-request')
    const backend = await this.requireBackend()
    await backend.post(this.resourcePaths.remove, { fileId }, undefined, signal)
    await this.forgetRecords(actor, [fileId])
  }

  async checkResources(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<CloudResourceCheckValue> {
    const fileIds = cloudFileIds(record(input)?.fileIds)
    if (fileIds.length === 0) return { missing: [] }
    const backend = await this.requireBackend()
    const result = await backend.post(this.resourcePaths.check, { fileIds }, undefined, signal)
    return parseCloudResourceCheck(result, fileIds)
  }

  async batchDeleteResources(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<CloudResourceBatchDeleteValue> {
    const fileIds = cloudFileIds(record(input)?.fileIds)
    if (fileIds.length === 0) throw new Error('cloud/invalid-request')
    const backend = await this.requireBackend()
    const result = await backend.post(this.resourcePaths.batchDelete, { fileIds }, undefined, signal)
    const parsed = parseCloudResourceBatchDelete(result, fileIds)
    const failed = new Set(parsed.failed.map(row => row.fileId))
    const removed = fileIds.filter(id => !failed.has(id))
    if (removed.length > 0) await this.forgetRecords(actor, removed)
    return parsed
  }

  /** 后台删除成功后同步移除本地记录，避免下次 status 仍按旧记录显示「已上传」。 */
  private async forgetRecords(actor: ActorContext, fileIds: readonly string[]): Promise<void> {
    const targets = new Set(fileIds)
    await this.enqueue(async () => {
      const state = await this.ensureState(actor)
      const rows = Object.entries(state.records).filter(([, row]) => !targets.has(row.fileId))
      if (rows.length === Object.keys(state.records).length) return
      await this.states().put(this.stateKey(actor), { ...state, records: Object.fromEntries(rows) })
    })
  }

  /** 只返回后台生成的短期签名地址；JWT 与后台地址仍留在 Host。 */
  async resourceDownloadUrl(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<string> {
    const fileId = text(record(input)?.fileId)
    if (!fileId) throw new Error('cloud/invalid-request')
    const backend = await this.requireBackend()
    const result = await backend.get(this.resourcePaths.presignedUrl, { fileId }, signal)
    const url = parseCloudResourceUrl(result)
    if (!url) throw new Error('cloud/backend-response-invalid')
    return url
  }

  /**
   * 在线预览：Host 用签名地址下载云端文件，只把不超过预览上限的字节交给渲染层。
   *
   * 渲染层不直接请求对象存储，签名地址、超时和大小限制都留在 Host；
   * 超过上限或下载失败时返回明确错误码，绝不返回截断内容冒充成功。
   */
  async readResourceOriginal(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<{ base64: string }> {
    const fileId = text(record(input)?.fileId)
    if (!fileId) throw new Error('cloud/invalid-request')
    const bytes = await this.downloadResourceBytes(actor, fileId, CLOUD_PREVIEW_BYTES, 'cloud/preview-too-large', signal)
    return { base64: Buffer.from(bytes).toString('base64') }
  }

  /**
   * 云端检索文本预览：复用本地资料库的轻量转换器，不需要安装 Office 插件。
   * 只返回检索文本和转换警告，图片、复杂排版不会包含在内。
   */
  async readResourceText(actor: ActorContext, input: unknown, signal?: AbortSignal): Promise<{ markdown: string; warnings: readonly string[] }> {
    const body = record(input)
    const fileId = text(body?.fileId)
    const name = text(body?.name)
    if (!fileId || !name) throw new Error('cloud/invalid-request')
    const kind = convertiblePreviewKind(name)
    if (!kind) throw new Error('cloud/unsupported-preview')
    const bytes = await this.downloadResourceBytes(actor, fileId, CLOUD_PREVIEW_BYTES, 'cloud/preview-too-large', signal)
    const converted = await convertToMarkdown(kind, bytes, signal)
    return { markdown: converted.markdown, warnings: converted.warnings }
  }

  /** 下载云端文件字节；预览与文本转换共用，大小限制和超限错误码由调用方决定。 */
  async downloadResourceBytes(actor: ActorContext, fileId: string, limitBytes: number, tooLargeCode: string, signal?: AbortSignal): Promise<Uint8Array> {
    const backend = await this.requireBackend()
    const result = await backend.get(this.resourcePaths.presignedUrl, { fileId }, signal)
    const url = parseCloudResourceUrl(result)
    if (!url) throw new Error('cloud/backend-response-invalid')
    let response: Response
    try {
      response = await fetch(url, { signal })
    } catch (cause) {
      if (signal?.aborted) throw cause
      throw new Error('cloud/backend-unreachable')
    }
    if (!response.ok) throw new Error(response.status === 404 ? 'cloud/resource-not-found' : 'cloud/backend-unreachable')
    const declared = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > limitBytes) throw new Error(tooLargeCode)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > limitBytes) throw new Error(tooLargeCode)
    return bytes
  }

  async resourceQuota(actor: ActorContext, signal?: AbortSignal): Promise<CloudResourceQuotaValue> {
    const empty = (enabled: boolean): CloudResourceQuotaValue => ({ enabled, connected: false, limitBytes: 0, usedBytes: 0 })
    if (!this.accountEnabled()) return empty(false)
    const backend = this.backend()
    if (!backend || !(await this.connected())) return empty(true)
    let result: unknown
    try {
      result = await backend.get(this.resourcePaths.quota, undefined, signal)
    } catch (cause) {
      if (isCloudDisconnected(cause)) return empty(true)
      throw cause
    }
    const quota = parseCloudResourceQuota(result)
    return {
      enabled: true,
      connected: true,
      limitBytes: quota.limitBytes || readCloudLibraryLimits().userTotalBytes,
      usedBytes: quota.usedBytes ?? 0,
    }
  }

  private async requireBackend(): Promise<BackendChannelLike> {
    this.assertAccountEnabled()
    const backend = this.backend()
    if (!backend || !(await this.connected())) throw new Error('cloud/backend-unavailable')
    return backend
  }

  /** 只对当前账号开放，并且要拿到可用的文件服务与后台通道。 */
  private assertAccountEnabled(): void {
    if (!this.accountEnabled()) throw new Error('cloud/disabled')
  }

  private backend(): BackendChannelLike | undefined {
    return this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined
  }

  private files(): WorkspaceFilesLike {
    const files = this.ctx.reflect.get('workspaceFiles') as WorkspaceFilesLike | undefined
    if (!files) throw new Error('cloud/not-ready')
    return files
  }

  private query(): SessionQueryLike {
    const query = this.ctx.reflect.get('sessionQuery') as SessionQueryLike | undefined
    if (!query) throw new Error('cloud/not-ready')
    return query
  }

  /** 从官方动作地址解析出真实文件：先读事件，再 stat 出绝对路径与版本。 */
  private async resolveTarget(actionUrl: unknown, signal?: AbortSignal): Promise<ResolvedTarget> {
    const coordinates = parsePresentedActionUrl(actionUrl)
    if (!coordinates) throw new Error('cloud/invalid-request')
    const query = this.query()
    const window = await query.readEvent(coordinates, signal)
    if (window.target.type !== 'deliverables/presented') throw new Error('cloud/file-not-found')
    const data = record(window.target.data)
    const files = Array.isArray(data?.files) ? data.files : []
    const entry = record(files[coordinates.index])
    const path = text(entry?.path)
    if (!path) throw new Error('cloud/file-not-found')
    const workspaceFiles = this.files()
    const scope = await workspaceFiles.scopeOf(coordinates.sessionId, signal)
    if (!scope) throw new Error('cloud/file-not-found')
    const locals = scope.roots.filter(root => root.host.kind === 'local')
    const local = locals[0]
    if (!local) throw new Error('cloud/not-ready')
    if (locals.length > 1 && !isAbsolute(path)) throw new Error('cloud/file-not-found')
    const stat = await workspaceFiles.stat(scope, { path: resolve(local.rootDir, path) }, signal ?? new AbortController().signal)
    return {
      sessionId: coordinates.sessionId, scope, absolutePath: stat.absolutePath,
      name: basename(stat.absolutePath), size: stat.bytes ?? 0, version: stat.version,
    }
  }

  private async run(job: UploadJob, actor: ActorContext, target: ResolvedTarget, backend: BackendChannelLike): Promise<void> {
    const signal = job.controller.signal
    try {
      // 后台当前只有单文件上传：先整份读取并算 sha256，再一次性提交 multipart。
      const payload = await this.readTarget(target, signal)
      job.totalBytes = payload.bytes.byteLength
      // 配额可能在任务排队期间被其他上传改变，这里以最新状态再判一次。
      const current = await this.ensureState(actor, signal)
      if (planOverTotal(current, payload.bytes.byteLength, readCloudLibraryLimits().userTotalBytes)) throw new Error('cloud/quota-exceeded')
      job.stage = 'uploading'
      const form = new FormData()
      form.append('file', new Blob([payload.bytes as BlobPart], { type: cloudMediaType(target.name) }), target.name)
      form.append('source', CLOUD_RESOURCE_SOURCE_CHAT)
      form.append('bizId', target.sessionId)
      form.append('displayName', target.name)
      form.append('clientSha256', payload.sha256)
      const completed = record(await backend.postForm(this.paths.upload, form, signal))
      const fileId = text(completed?.fileId) ?? text(completed?.id)
      if (!fileId) throw new Error('cloud/backend-response-invalid')
      await this.remember(actor, target, { sha256: payload.sha256, bytes: payload.bytes.byteLength }, fileId, false)
      job.state = 'done'; job.stage = 'completing'; job.fileId = fileId; job.already = false
      job.uploadedBytes = payload.bytes.byteLength
    } catch (cause) {
      if (job.state === 'cancelled' || signal.aborted) {
        job.state = 'cancelled'
      } else {
        job.state = 'failed'
        job.error = mapCloudError(cause)
      }
    }
  }

  /** 整份读取并计算 sha256；文件变化或超过单文件上限立即失败，不做半成品上传。 */
  private async readTarget(target: ResolvedTarget, signal: AbortSignal): Promise<{ bytes: Uint8Array; sha256: string }> {
    const files = this.files()
    const hash = createHash('sha256')
    const limit = readCloudLibraryLimits().singleFileBytes
    const parts: Uint8Array[] = []
    let offset = 0
    for (;;) {
      signal.throwIfAborted()
      const chunk = await files.readBytes(target.scope, { path: target.absolutePath }, { range: { offset, length: CLOUD_LIBRARY_CHUNK_BYTES } }, signal)
      if (chunk.version !== target.version) throw new Error('cloud/file-changed')
      if (!chunk.data.byteLength) {
        if (chunk.eof) break
        throw new Error('cloud/file-changed')
      }
      offset += chunk.data.byteLength
      if (offset > limit) throw new Error('cloud/file-too-large')
      hash.update(chunk.data)
      parts.push(chunk.data)
      if (chunk.eof) break
    }
    if (offset === 0) throw new Error('cloud/file-empty')
    const bytes = new Uint8Array(offset)
    let cursor = 0
    for (const part of parts) { bytes.set(part, cursor); cursor += part.byteLength }
    return { bytes, sha256: hash.digest('hex') }
  }

  private async remember(actor: ActorContext, target: ResolvedTarget, digest: { sha256: string; bytes: number }, fileId: string, already: boolean): Promise<void> {
    await this.enqueue(async () => {
      const state = await this.ensureState(actor)
      const key = cloudLibraryRecordKey(target.absolutePath, digest.bytes, target.version)
      const next: CloudLibraryState = {
        ...state,
        records: {
          ...state.records,
          [key]: {
            name: target.name, absolutePath: target.absolutePath, size: digest.bytes, version: target.version,
            sha256: digest.sha256, fileId, uploadedAt: new Date().toISOString(), already,
          },
        },
      }
      await this.states().put(this.stateKey(actor), next)
    })
  }

  private snapshot(job: UploadJob): CloudJobValue {
    const progress = job.totalBytes <= 0 ? 0 : Math.min(1, job.uploadedBytes / job.totalBytes)
    return {
      jobId: job.jobId, state: job.state, stage: job.stage, progress,
      uploadedBytes: job.uploadedBytes, totalBytes: job.totalBytes,
      ...(job.fileId === undefined ? {} : { fileId: job.fileId }),
      ...(job.already === undefined ? {} : { already: job.already }),
      ...(job.error === undefined ? {} : { error: job.error }),
    }
  }

  private requireJob(actor: ActorContext, jobId: unknown): UploadJob {
    const id = text(jobId)
    const job = id ? this.jobs.get(id) : undefined
    if (!job || job.ownerKey !== this.actorKey(actor)) throw new Error('cloud/job-not-found')
    return job
  }

  private pruneJobs(): void {
    if (this.jobs.size <= 50) return
    for (const [id, job] of this.jobs) {
      if (job.state !== 'running') this.jobs.delete(id)
      if (this.jobs.size <= 25) break
    }
  }

  private async ensureState(actor: ActorContext, signal?: AbortSignal): Promise<CloudLibraryState> {
    signal?.throwIfAborted()
    this.validateActor(actor)
    const key = this.stateKey(actor)
    const current = this.states().get(key)
    if (current) {
      if (current.organizationId !== actor.organizationId || current.principalId !== actor.principalId) throw new Error('cloud/disabled')
      return current
    }
    const state: CloudLibraryState = { schemaVersion: 1, organizationId: actor.organizationId, principalId: actor.principalId, records: {} }
    await this.states().put(key, state)
    return state
  }

  private validateActor(actor: ActorContext): void {
    if (!actor.organizationId?.trim() || !actor.principalId?.trim() || !actor.requestId?.trim() || !actor.resolvedBy?.trim()) throw new Error('cloud/invalid-request')
  }

  private stateKey(actor: ActorContext): string { return cloudLibraryStateKey(actor.organizationId, actor.principalId) }
  private actorKey(actor: ActorContext): string { return this.stateKey(actor) }
  private states(): KvTable<string, CloudLibraryState> {
    if (!this.table) throw new Error('cloud/not-ready')
    return this.table
  }
  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.serial.then(run, run)
    this.serial = next.catch(() => undefined)
    return next
  }
}

function planOverTotal(state: CloudLibraryState, size: number, totalBytes: number): boolean {
  return size > 0 && cloudLibraryUsedBytes(state) + size > totalBytes
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.floor(parsed)))
}
