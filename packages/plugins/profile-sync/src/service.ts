/**
 * 用户画像云端同步 Host 服务。
 *
 * - 上传：fs.watch 官方运行时的 USER.md（目录级监听以兼容「临时文件 + rename」写入），
 *   去抖后按 sha256 去重，经 workdshBackend.postForm 上传 multipart。
 * - 下载：账号登录（服务初始化及手动触发）后按登录名拉取云端 USER.md；后台从 JWT 取
 *   登录名，客户端不传用户标识。覆盖本地时必须同步改写 memories.json 的 user 条目，
 *   否则官方运行时会用本地数据源重新投影、冲掉覆盖结果。
 * - 所有后台请求经 workdshBackend，裸 JWT 与后台地址不离开 Host；渲染层不接触 MinIO。
 * - 后台不可达、未登录、云端无副本时不动本地画像，fail closed。
 */
import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import {
  INITIAL_PULL_DELAY_MS, PROFILE_MAX_BYTES, PROFILE_SYNC_ACCOUNT_PROVIDER,
  PROFILE_SYNC_DEFAULT_PATHS, PULL_MAX_ATTEMPTS, PULL_RETRY_MS, USER_MARKDOWN_FILE,
  type ProfileSyncOptions, type ProfileSyncPaths, WATCH_DEBOUNCE_MS,
} from './constants.js'
import {
  ProfileSyncRequestError, parseDownloadResult,
  type DownloadResult, type ProfileSyncError,
} from './contract.js'
import {
  applyDownloadedProfile, readUserMarkdown, resolveRuntimePaths, runtimeReady, safeBackendPath, sha256,
  type RuntimePaths,
} from './paths.js'

interface BackendChannelLike {
  available(): Promise<boolean>
  get<T = unknown>(path: string, query?: unknown, signal?: AbortSignal): Promise<T>
  postForm<T = unknown>(path: string, form: FormData, signal?: AbortSignal, timeoutMs?: number): Promise<T>
}

interface IdentityProfileLike { readonly resolvedBy?: string }
interface IdentityLike { profile(): IdentityProfileLike }

declare module '@deepseek-ai/cordis' { interface Context { workdshProfileSync: ProfileSyncService } }

export interface ProfileSyncStatus {
  readonly enabled: boolean
  readonly connected: boolean
  readonly ready: boolean
  readonly userMd: string
  /** 最近一次成功上传或下载落地的画像 sha256；内容未变不重复同步。 */
  readonly syncedSha256?: string
  readonly lastSyncedAt?: string
  readonly lastError?: { code: ProfileSyncError; message: string }
}

/** 后台表单超时放宽到 2 分钟；用户画像很小，主要是给慢网留余量。 */
const UPLOAD_TIMEOUT_MS = 2 * 60_000

export class ProfileSyncService extends Service {
  static inject: string[] = []

  private readonly paths: ProfileSyncPaths
  private readonly runtime: RuntimePaths
  private readonly disableAutoPull: boolean
  private watcher?: FSWatcher
  private debounce?: ReturnType<typeof setTimeout>
  private retry?: ReturnType<typeof setTimeout>
  private serial: Promise<unknown> = Promise.resolve()
  private syncedSha256?: string
  private lastSyncedAt?: string
  private lastError?: { code: ProfileSyncError; message: string }

  constructor(ctx: Context, options: ProfileSyncOptions = {}) {
    super(ctx, 'workdshProfileSync')
    this.paths = { ...PROFILE_SYNC_DEFAULT_PATHS, ...options.paths }
    this.runtime = resolveRuntimePaths(options)
    this.disableAutoPull = options.disableAutoPull === true
  }

  async [Service.init](): Promise<void> {
    this.startWatch()
    if (!this.disableAutoPull) {
      const timer = setTimeout(() => void this.pull(), INITIAL_PULL_DELAY_MS)
      timer.unref?.()
      this.ctx.effect(() => () => clearTimeout(timer), 'workdsh.profileSync.initialPull')
    }
    this.ctx.effect(() => () => this.close(), 'workdsh.profileSync.dispose')
  }

  /** 渲染层/测试可查询状态；不含后台地址、令牌或对象键。 */
  async status(): Promise<ProfileSyncStatus> {
    return {
      enabled: this.accountEnabled(),
      connected: await this.connected(),
      ready: runtimeReady(this.runtime),
      userMd: this.runtime.userMd,
      ...(this.syncedSha256 === undefined ? {} : { syncedSha256: this.syncedSha256 }),
      ...(this.lastSyncedAt === undefined ? {} : { lastSyncedAt: this.lastSyncedAt }),
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  /** 手动触发一次下载覆盖（登录入口、UI 触发或测试）。 */
  async pull(): Promise<ProfileSyncStatus> {
    await this.enqueue(async () => {
      await this.runPull()
    })
    return this.status()
  }

  /** 手动触发一次上传（交付给渲染层做「立即同步」入口）。 */
  async push(): Promise<ProfileSyncStatus> {
    await this.enqueue(async () => {
      await this.runPush(true)
    })
    return this.status()
  }

  private accountEnabled(): boolean {
    try {
      const identity = this.ctx.reflect.get('workdshIdentity') as IdentityLike | undefined
      return identity?.profile().resolvedBy === PROFILE_SYNC_ACCOUNT_PROVIDER
    } catch {
      return false
    }
  }

  private backend(): BackendChannelLike | undefined {
    return this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined
  }

  private async connected(): Promise<boolean> {
    const backend = this.backend()
    if (!backend) return false
    try { return await backend.available() } catch { return false }
  }

  private requireBackend(): BackendChannelLike {
    if (!this.accountEnabled()) throw new ProfileSyncRequestError('profile-sync/disabled', '当前不是账号登录模式，未启用用户画像同步。')
    const backend = this.backend()
    if (!backend) throw new ProfileSyncRequestError('profile-sync/backend-unavailable', '当前环境未接入业务后台。')
    return backend
  }

  /** 串行化本地文件写与后台请求，避免 fs.watch 触发的重入与官方运行时交错写。 */
  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.serial.then(run, run)
    this.serial = next.catch(() => undefined)
    return next
  }

  private startWatch(): void {
    try {
      // 目录级监听：官方用临时文件 + rename 写 USER.md，监听文件本身会丢 inode。
      // 目录可能尚未由官方运行时创建，先建好再监听，否则 Windows 上 watch 抛错后再也不上传。
      const directory = dirname(this.runtime.userMd)
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      this.watcher = watch(directory, (_event, filename) => {
        if (typeof filename !== 'string') return
        if (basename(filename) !== USER_MARKDOWN_FILE) return
        // Windows 下 filename 一般是相对目录名，兼容偶发的绝对路径回调。
        const changed = resolve(directory, basename(filename))
        if (changed !== resolve(this.runtime.userMd)) return
        this.schedulePush()
      })
      // 不能让目录监听把进程钉住：Loader / packaged-host smoke 必须 headless-safe。
      this.watcher.unref?.()
    } catch {
      // 目录不存在或平台不支持监听时静默降级：登录下载与手动上传仍可用。
      this.watcher = undefined
    }
  }

  private schedulePush(): void {
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = undefined
      void this.enqueue(() => this.runPush(false)).catch(() => undefined)
    }, WATCH_DEBOUNCE_MS)
    this.debounce.unref?.()
  }

  /** 上传当前 USER.md。manual=true 时允许空文件报错，否则空内容静默跳过。 */
  private async runPush(manual: boolean): Promise<void> {
    try {
      if (!this.accountEnabled() || !runtimeReady(this.runtime)) return
      if (!(await this.connected())) return
      const bytes = await readUserMarkdown(this.runtime.userMd)
      if (!bytes || bytes.byteLength === 0) {
        if (manual) throw new ProfileSyncRequestError('profile-sync/invalid-content', '本地暂无用户画像，无法上传。')
        return
      }
      if (bytes.byteLength > PROFILE_MAX_BYTES)
        throw new ProfileSyncRequestError('profile-sync/too-large', '用户画像超过上传上限，未同步。')
      const digest = sha256(bytes)
      if (digest === this.syncedSha256) return

      const upload = safeBackendPath(this.paths.upload)
      if (!upload) throw new ProfileSyncRequestError('profile-sync/invalid-request', '用户画像上传路径配置无效。')
      const form = new FormData()
      form.append('file', new Blob([bytes as BlobPart], { type: 'text/markdown' }), 'USER.md')
      form.append('displayName', 'USER.md')
      form.append('clientSha256', digest)

      const backend = this.requireBackend()
      await backend.postForm(upload, form, undefined, UPLOAD_TIMEOUT_MS)
      // 以本地字节摘要作为去重标记；后台若对内容做了归一化，用它的 sha256 会导致每次都重传。
      this.markSynced(digest)
    } catch (cause) {
      this.recordError(cause)
      // 后台瞬时不可达时有限次退避重试，避免一次抖动导致本次画像永久漏传。
      if (!manual) this.scheduleRetry(() => this.enqueue(() => this.runPush(false)))
    }
  }

  /** 下载云端画像并覆盖本地；404 表示云端无副本，保留本地且不算失败。 */
  private async runPull(): Promise<void> {
    let attempt = 0
    for (;;) {
      attempt += 1
      try {
        if (!this.accountEnabled() || !(await this.connected())) {
          if (attempt < PULL_MAX_ATTEMPTS) { await this.wait(PULL_RETRY_MS); continue }
          return
        }
        const download = safeBackendPath(this.paths.download)
        if (!download) throw new ProfileSyncRequestError('profile-sync/invalid-request', '用户画像下载路径配置无效。')
        const backend = this.requireBackend()
        let result: DownloadResult
        try {
          result = parseDownloadResult(await backend.get(download))
        } catch (cause) {
          if (cause instanceof ProfileSyncRequestError && cause.code === 'profile-sync/not-found') {
            this.lastError = undefined
            return
          }
          throw cause
        }
        if (!runtimeReady(this.runtime)) return
        const applied = await applyDownloadedProfile(this.runtime, result.content)
        if (!applied) return
        // 覆盖完成后立即记为已同步，阻止本次写入经由 fs.watch 反向上传。
        this.markSynced(applied.sha256)
        return
      } catch (cause) {
        this.recordError(cause)
        if (attempt >= PULL_MAX_ATTEMPTS) return
        await this.wait(PULL_RETRY_MS)
      }
    }
  }

  private markSynced(digest: string): void {
    this.syncedSha256 = digest
    this.lastSyncedAt = new Date().toISOString()
    this.lastError = undefined
  }

  private recordError(cause: unknown): void {
    if (cause instanceof ProfileSyncRequestError) this.lastError = { code: cause.code, message: cause.message }
    else this.lastError = { code: 'profile-sync/response-invalid', message: '用户画像同步失败。' }
  }

  private scheduleRetry(run: () => Promise<unknown>): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = setTimeout(() => {
      this.retry = undefined
      void run().catch(() => undefined)
    }, PULL_RETRY_MS)
    this.retry.unref?.()
  }

  private wait(ms: number): Promise<void> {
    return new Promise(resolve => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
    })
  }

  private close(): void {
    if (this.debounce) clearTimeout(this.debounce)
    if (this.retry) clearTimeout(this.retry)
    try { this.watcher?.close() } catch { /* 已关闭 */ }
    this.watcher = undefined
  }
}
