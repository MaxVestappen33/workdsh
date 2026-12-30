/** Main-process account authentication. The opaque bearer token never enters a renderer. */
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { ServerConfig } from './app-config.ts'

/** The signed-in account profile surfaced to the DSH provider and authority. */
export interface AccountUser {
  userId: string
  username: string
  displayName: string
  avatar?: string
  phone?: string
  organizationId: string
  organizationName: string
  role: string
}

/** Encrypted payload written to disk. */
export interface AccountSession {
  token: string
  user: AccountUser
  /** The raw userInfo delivered by the login response (kept whole for later permission use). */
  rawUserInfo: Record<string, unknown>
  /** 登录时后台返回：是否展示云端资料库上传按钮（false 隐藏，true 展示）。 */
  showUploadButton: boolean
}

const SESSION_FILENAME = 'account-session.bin'
/** 本机加密密钥（macOS 路径用）：32 字节，随会话一起放在 userData 下，权限 0600。 */
const KEY_FILENAME = '.account-key'
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,160}$/u.test(value)

// The account service returns user identity inside result.userInfo with an `id` field.
// Derive a stable principal/organization identity for DSH-side resolution.
export function accountUser(baseUrl: string, userInfo: Record<string, unknown>): AccountUser {
  const id = userInfo.id
  const username = userInfo.username
  const realname = userInfo.realname ?? username
  if (typeof id !== 'string' || !identifier(id) || typeof username !== 'string' || !identifier(username) ||
      typeof realname !== 'string' || !realname || realname.length > 256) throw new Error('登录响应缺少有效的用户信息')
  const displayName = String(realname)
  const organizationId = typeof userInfo.orgCode === 'string' && identifier(userInfo.orgCode) ? userInfo.orgCode : 'personal'
  const organizationName = typeof userInfo.orgCodeTxt === 'string' && userInfo.orgCodeTxt ? userInfo.orgCodeTxt : webHost(baseUrl)
  return {
    userId: id, username, displayName,
    ...(typeof userInfo.avatar === 'string' && userInfo.avatar ? { avatar: userInfo.avatar } : {}),
    ...(typeof userInfo.phone === 'string' && userInfo.phone ? { phone: userInfo.phone } : {}),
    organizationId: organizationId as string,
    organizationName,
    role: 'member',
  }
}

function webHost(baseUrl: string): string {
  try { return new URL(baseUrl).hostname } catch { return baseUrl }
}

/** 稳定序列化：键排序后序列化，避免字段顺序差异被误判为“内容变化”。 */
function stableJson(value: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(value).sort().map(key => [key, value[key]] as const))
}

/** 会话校验 + 用户信息刷新的结果分类。 */
export type AccountSyncOutcome =
  | { outcome: 'ok', changed: boolean }
  | { outcome: 'unauthorized', message: string }
  | { outcome: 'retry', message: string }

function accountOrigin(baseUrl: string): string {
  const url = new URL(baseUrl.startsWith('http') ? baseUrl : `http://${baseUrl}`)
  if (url.search || url.hash || url.username || url.password) throw new Error('账号服务地址无效')
  return baseUrl
}

export class AccountLogin {
  readonly config: ServerConfig
  readonly origin: string
  readonly token: string
  /** 可刷新快照：登录后由 syncProfile() 更新，凭证（token/config）保持不可变。 */
  #user: AccountUser
  #rawUserInfo: Record<string, unknown>
  #showUploadButton: boolean
  #fetch: typeof fetch
  #lifetime = new AbortController()

  private constructor(config: ServerConfig, token: string, user: AccountUser, rawUserInfo: Record<string, unknown>, showUploadButton: boolean, request: typeof fetch) {
    this.config = Object.freeze({ ...config })
    this.origin = accountOrigin(config.baseUrl)
    this.token = token
    this.#user = Object.freeze({ ...user })
    this.#rawUserInfo = Object.freeze({ ...rawUserInfo })
    this.#showUploadButton = showUploadButton
    this.#fetch = request
  }

  get user(): AccountUser { return this.#user }
  get rawUserInfo(): Record<string, unknown> { return this.#rawUserInfo }
  /** 登录时后台返回的云端资料库上传按钮展示开关。 */
  get showUploadButton(): boolean { return this.#showUploadButton }

  /** 原子替换可刷新的账号信息快照（token 凭证保持不变）。 */
  private replaceSnapshot(user: AccountUser, rawUserInfo: Record<string, unknown>): void {
    this.#user = Object.freeze({ ...user })
    this.#rawUserInfo = Object.freeze({ ...rawUserInfo })
  }

  static async login(config: ServerConfig, username: string, password: string, request: typeof fetch = fetch): Promise<AccountLogin> {
    const origin = accountOrigin(config.baseUrl)
    if (!username || !password || username.length > 254 || password.length > 512) throw new Error('请输入账号和密码')
    const response = await request(`${origin}${config.loginPath}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    }).catch(() => { throw new Error('无法连接账号服务，请检查地址和网络') })
    if (!response.ok) throw new Error(response.status === 401 ? '账号或密码不正确' : `账号服务响应异常 (${response.status})`)
    const data: unknown = await response.json()
    const body = data as { code?: unknown, message?: unknown, result?: { token?: unknown, userInfo?: unknown, showUploadButton?: unknown }, ok?: boolean }
    const ok = body?.code === 200 || body?.ok === true
    if (!ok) {
      const message = typeof body?.message === 'string' && body.message ? body.message : '登录被拒绝'
      throw new Error(message)
    }
    const result = body.result
    if (!result || typeof result.token !== 'string' || !result.token || !result.userInfo || typeof result.userInfo !== 'object' || Array.isArray(result.userInfo)) {
      throw new Error('账号服务登录响应无效')
    }
    const user = accountUser(origin, result.userInfo as Record<string, unknown>)
    // 后台配置 ytsj.resource-library.show-upload-button；缺失或非 true 时按关闭处理（fail closed）。
    const showUploadButton = result.showUploadButton === true
    return new AccountLogin(config, result.token, user, result.userInfo as Record<string, unknown>, showUploadButton, request)
  }

  /**
   * 会话有效性校验 + 用户信息（基本信息/权限）刷新，两者合并为同一个请求。
   * 分类严格按「先 HTTP 状态，再 code，401 优先」：
   * - 200 且 code=200 → ok（快照按需更新，changed 指示内容是否真的变了）
   * - HTTP 401 或 code=401 → unauthorized（仅此才登出）
   * - 其余（网络错/超时/5xx/非 200、401 的 code/非法回包）→ retry（容忍并退避）
   */
  async syncProfile(): Promise<AccountSyncOutcome> {
    let response: Response
    try {
      response = await this.#fetch(`${this.origin}${this.config.mePath}`, {
        method: 'GET', headers: { 'X-Access-Token': this.token }, redirect: 'error',
        signal: AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(10_000)]),
      })
    } catch {
      return { outcome: 'retry', message: '无法连接账号服务' }
    }
    let body: { code?: unknown, message?: unknown, result?: unknown }
    try {
      body = await response.json() as { code?: unknown, message?: unknown, result?: unknown }
    } catch {
      // 非 JSON 响应（如网关错误页）：只有 HTTP 401 判定失效，其余容忍。
      return response.status === 401
        ? { outcome: 'unauthorized', message: '登录已失效，请重新登录。' }
        : { outcome: 'retry', message: `账号服务响应异常 (${response.status})` }
    }
    const message = typeof body.message === 'string' && body.message ? body.message : undefined
    if (response.status === 401 || body.code === 401) {
      return { outcome: 'unauthorized', message: message ?? '登录已失效，请重新登录。' }
    }
    if (response.status !== 200 || body.code !== 200 || !body.result || typeof body.result !== 'object' || Array.isArray(body.result)) {
      return { outcome: 'retry', message: message ?? `账号服务响应异常 (${response.status})` }
    }
    const raw = body.result as Record<string, unknown>
    let refreshed: AccountUser
    try {
      refreshed = accountUser(this.origin, raw)
    } catch {
      // 回包缺少有效用户信息属于后台数据问题，不登出。
      return { outcome: 'retry', message: '账号服务返回的用户信息无效' }
    }
    // 用户 id 变化意味着 token 已指向别的账号，视为登录失效，避免静默切换身份。
    if (refreshed.userId !== this.#user.userId) {
      return { outcome: 'unauthorized', message: '登录账号已变更，请重新登录。' }
    }
    // organizationId（orgCode）无法热更新：保持登录时归属，避免破坏运行中工作区的身份绑定。
    const merged: AccountUser = {
      ...refreshed,
      organizationId: this.#user.organizationId,
      organizationName: refreshed.organizationName || this.#user.organizationName,
    }
    const changed = merged.displayName !== this.#user.displayName || merged.avatar !== this.#user.avatar ||
      merged.phone !== this.#user.phone || merged.organizationName !== this.#user.organizationName ||
      stableJson(raw) !== stableJson(this.#rawUserInfo)
    if (changed) this.replaceSnapshot(merged, raw)
    return { outcome: 'ok', changed }
  }

  /** POST the stored token to the configured logout endpoint. */
  async logout(): Promise<boolean> {
    try {
      const response = await this.#fetch(`${this.origin}${this.config.logoutPath}`, {
        method: 'POST', headers: { 'X-Access-Token': this.token }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      })
      return response.ok || response.status === 401
    } catch { return false }
  }

  seal(): AccountSession {
    return { token: this.token, user: { ...this.user }, rawUserInfo: { ...this.rawUserInfo }, showUploadButton: this.#showUploadButton }
  }

  /** Restore a prior login from its decrypted store. */
  static restore(config: ServerConfig, user: AccountUser, token: string, rawUserInfo: Record<string, unknown>, showUploadButton = false, request: typeof fetch = fetch): AccountLogin {
    return new AccountLogin(config, token, user, rawUserInfo, showUploadButton, request)
  }

  cancelRequests(): void { this.#lifetime.abort() }
}

export interface AccountAuthority {
  url: string
  key: string
  close(): Promise<void>
}

/**
 * 会话封包：记录本次用了哪种加密，读回时据此选择解密方式。
 * `os` 走系统级加密（Windows DPAPI / Linux 密钥环），`file` 走本机密钥文件。
 */
interface SealedSession {
  readonly v: 2
  readonly method: 'os' | 'file'
  readonly payload: string
}

/**
 * macOS 上不用 Electron safeStorage：它走钥匙串条目「<AppName> Safe Storage」，
 * 条目属于别的签名时读取会向用户弹授权框；而用 `security` CLI 重建的条目又因 macOS 的
 * 分区(partition)限制被应用本身拒绝（EACCES），两条路都无法做到“无感保存”。
 * 因此 macOS 一律使用本机密钥文件：32 字节随机密钥 + AES-256-GCM，密钥文件权限 0600。
 * 安全边界仍是“只有本机当前用户可解密”，但登录与记住登录全程不再有任何系统弹窗。
 * 其他平台继续使用系统级加密（Windows DPAPI、Linux 密钥环），它们本来就是静默的。
 */
function useSystemEncryption(): boolean {
  if (process.platform === 'darwin') return false
  return typeof safeStorage?.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()
}

function keyFilePath(userData: string): string {
  return join(userData, KEY_FILENAME)
}

function readKeyFile(userData: string): Buffer | undefined {
  const file = keyFilePath(userData)
  if (!existsSync(file)) return undefined
  const value = readFileSync(file)
  return value.length === 32 ? value : undefined
}

/** 加密用的本机密钥：首次写入时生成，之后复用。 */
function requireKeyFile(userData: string): Buffer {
  const existing = readKeyFile(userData)
  if (existing) return existing
  const created = randomBytes(32)
  mkdirSync(userData, { recursive: true })
  writeFileSync(keyFilePath(userData), created, { mode: 0o600 })
  return created
}

function sealSession(userData: string, text: string): SealedSession {
  if (useSystemEncryption()) {
    return { v: 2, method: 'os', payload: safeStorage.encryptString(text).toString('base64') }
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', requireKeyFile(userData), iv)
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return { v: 2, method: 'file', payload: Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64') }
}

function openSession(userData: string, sealed: SealedSession): string {
  const raw = Buffer.from(sealed.payload, 'base64')
  if (sealed.method === 'os') {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('decrypt-unavailable')
    return safeStorage.decryptString(raw)
  }
  const key = readKeyFile(userData)
  if (!key || raw.length <= 28) throw new Error('bad-session')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

/** Persist/recover the encrypted account session. No keychain dialog on any platform. */
export class AccountStore {
  private readonly file: string
  private readonly userData: string
  constructor(userData: string) {
    this.userData = userData
    this.file = join(userData, SESSION_FILENAME)
  }

  write(session: AccountSession): void {
    mkdirSync(this.userData, { recursive: true })
    writeFileSync(this.file, JSON.stringify(sealSession(this.userData, JSON.stringify(session))), { mode: 0o600 })
  }

  read(): { session: AccountSession, user: AccountUser, token: string } | undefined {
    if (!existsSync(this.file)) return undefined
    try {
      const envelope = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<SealedSession>
      if (envelope?.v !== 2 || (envelope.method !== 'os' && envelope.method !== 'file') || typeof envelope.payload !== 'string') throw new Error('bad-session')
      const parsed = JSON.parse(openSession(this.userData, envelope as SealedSession)) as Partial<AccountSession>
      if (typeof parsed.token !== 'string' || !parsed.token || !parsed.user || typeof parsed.user !== 'object') throw new Error('bad-session')
      const user = parsed.user as AccountUser
      if (typeof user.userId !== 'string' || typeof user.username !== 'string' || typeof user.displayName !== 'string') throw new Error('bad-user')
      const token = parsed.token
      const rawUserInfo = (parsed.rawUserInfo && typeof parsed.rawUserInfo === 'object') ? parsed.rawUserInfo as Record<string, unknown> : {}
      const showUploadButton = parsed.showUploadButton === true
      return { session: { token, user, rawUserInfo, showUploadButton }, user, token }
    } catch {
      // 解不开就丢弃旧会话，让用户重新登录；不把加密失败升级成启动失败。
      this.clear()
      return undefined
    }
  }

  clear(): void { rmSync(this.file, { force: true }) }
}

/** Restore a previous login purely from its store (already decrypted). */
export function restoreAccountLogin(config: ServerConfig, user: AccountUser, token: string, rawUserInfo: Record<string, unknown>, showUploadButton = false): AccountLogin {
  return AccountLogin.restore(config, user, token, rawUserInfo, showUploadButton, fetch)
}

/**
 * A capability-protected loopback bridge for the DSH account provider. It answers
 * identity queries, the read-only business-backend binding, the side-effecting
 * session-invalidation notice and logout; the bearer token stays in this main
 * process and is only handed out while the session is live.
 *
 * `onUnauthorized` is optional: Main uses it to run the same session-invalidation
 * finish as the sync loop (提示 + 退回登录页) when a member request was rejected by the backend.
 */
export async function startAccountAuthority(login: AccountLogin, onLogout: () => void, onUnauthorized?: () => void): Promise<AccountAuthority> {
  const key = randomBytes(32).toString('hex')
  const expected = Buffer.from(`Bearer ${key}`)
  let closing = false
  /** 失效通知幂等：并发/多次 401 只做一次收尾，避免重复弹窗与重复切换。 */
  let unauthorizedNotified = false
  const server: Server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const reject = (status: number, message: string): void => { if (res.destroyed) return; res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: message })) }
    if (closing) { reject(401, 'Desktop is signing out'); return }
    const supplied = Buffer.from(req.headers.authorization ?? '')
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { reject(401, 'Desktop authentication required'); return }
    if (req.headers.origin) { reject(403, 'Browser requests are not admitted'); return }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/auth/logout' && req.method === 'POST' && !url.search) {
      closing = true; login.cancelRequests()
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"local":true}')
      res.once('finish', () => { setTimeout(onLogout, 100) }); return
    }
    if (url.pathname === '/auth/me' && req.method === 'GET' && !url.search) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ...login.user, principalId: login.user.userId, backendUrl: login.origin, mustChangePassword: false, desktop: true }))
      return
    }
    // 「刷新缓存」专用：立即回源后台重新校验会话并刷新用户信息快照。
    // `/auth/me` 只返回这份内存快照、不产生任何后台请求，所以渲染层想拿到后台刚改的
    // 姓名/头像，必须先走这里；否则只能等 syncIntervalSeconds 的周期同步。
    if (url.pathname === '/auth/refresh' && req.method === 'POST' && !url.search) {
      const result = await login.syncProfile()
      if (result.outcome === 'unauthorized') {
        // 与轮询一致：只在后台明确失效时收尾（提示 + 退回登录页），且只做一次。
        reject(401, result.message)
        if (!unauthorizedNotified) { unauthorizedNotified = true; setImmediate(() => onUnauthorized?.()) }
        return
      }
      if (result.outcome !== 'ok') { reject(503, result.message); return }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, changed: result.changed }))
      return
    }
    // 只读的业务后台绑定：登录 JWT 只在 Main 内存里按需取用，绝不下发给渲染层，也不落盘。
    // 会话是否有效由后台判定（后台以 Redis 白名单为准，可在 token 字符串不变的前提下持续续期），
    // 本地不再按 JWT exp 拒绝，避免把仍在线的会话提前踢下线。
    if (url.pathname === '/auth/backend-binding' && req.method === 'GET' && !url.search) {
      if (req.headers['content-length'] !== undefined || req.headers['transfer-encoding'] !== undefined) { reject(400, 'Desktop read-only operation accepts no request body'); return }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ url: login.origin, authorization: login.token }))
      return
    }
    // 有副作用的成员失效通知（**非只读**）：后台把某次成员身份的请求判定为未授权时，由持有
    // authorityKey 的本机调用方通知 Main。与只读的 /auth/backend-binding 不同，本路由会触发
    // 一次与轮询相同的收尾（弹「账号登录已失效」并退回登录页），因此沿用同一套能力校验、
    // 同样拒绝带 Origin 的浏览器请求，并额外保证幂等：重复通知只收尾一次。
    if (url.pathname === '/auth/backend-unauthorized' && req.method === 'POST' && !url.search) {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"accepted":true}')
      if (!unauthorizedNotified) { unauthorizedNotified = true; setImmediate(() => onUnauthorized?.()) }
      return
    }
    reject(404, 'Unknown Desktop operation')
  })
  server.requestTimeout = 15_000; server.headersTimeout = 10_000
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Desktop account authority did not start')
  return { url: `http://127.0.0.1:${address.port}`, key, close: async () => { closing = true; login.cancelRequests(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}