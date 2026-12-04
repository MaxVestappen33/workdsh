import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, type Dirent } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

/**
 * 启动前的会话状态预检。
 *
 * 现场问题：Windows 上长时间使用后，官方 Host 在恢复会话时抛
 * `RangeError: Maximum call stack size exceeded`（cordis 代理 set 陷阱自递归，
 * 见 runtime-diagnostics/runtimeCrashHint），而官方把任何 unhandledRejection 当致命
 * 错误直接退出。这里在拉起 Host 之前做四件互不破坏数据的事：
 *
 * 1. 给 Host 多留一点栈余量（`--stack-size`）：恢复折算是深度优先的，
 *    V8 默认约 984KB，2MB 不改变语义，只在极深链时才用得上。
 * 2. 搬开“病态”的会话投影缓存（`storages/session_projcache*`）：它是可重建的缓存，
 *    超过体积预算就改名留档，官方会按会话日志重新折叠，避免单个超大缓存把启动拖垮。
 * 3. 投影缓存的**记录数**同样要限：官方 per-record 域打开一次就用 `Promise.all`
 *    并发读取整张表（一个会话一条文档）。历史会话累积到上万条时，Windows 上会先把
 *    进程句柄耗尽（`EMFILE: too many open files`），同时把启动拖到一分半以上——表现
 *    就是过场页一直等、最后报「官方 DSH 尚未就绪」。这里只保留最近活动的若干条
 *    （可重建的派生缓存），其余搬进域内子目录留档，官方读取不到即可。
 * 4. 只告警不改动：超过阈值的会话日志（`sessions/<工作区>/<会话>/session.*.jsonl.zstd`）
 *    原样保留并记一行现场，下次崩溃时能直接把“这台机器上有个几百 MB 的会话”对上号。
 * 5. 清理旧版审计域（`workdsh_audit*` 旧格式）：本地审计写入已默认关闭、没有读取方，
 *    历史文件既不会被加载也占磁盘。这些目录动辄几十万个小文件，同步递归删除会把主进程
 *    堵死（窗口“未响应”、Host 推迟拉起），所以启动时只做一次目录改名搬进回收站，
 *    真正的删除在后台异步执行，下次启动继续处理残留。只清理旧格式域名，保留新分片域，
 *    将来若重新打开审计写入也不会被误删。
 *
 * 除审计域外的动作都失败关闭：任何异常只记一行，绝不阻断启动，绝不删除用户数据。
 */

/** 投影缓存单条记录上限（超过这条记录一次折叠就会吃掉大量内存与栈）。 */
export const MAX_PROJECTION_RECORD_BYTES = 32 * 1024 * 1024
/** 投影缓存整个域的预算（按记录存放时的总量）。 */
export const MAX_PROJECTION_CACHE_BYTES = 256 * 1024 * 1024
/**
 * 投影缓存记录条数上限（一个会话一条文档）。
 *
 * 官方 per-record 域在打开时一次性 `Promise.all` 读取整张表，条数越多启动越慢，
 * 超过进程句柄上限就直接 EMFILE（见文件头第 3 条）。只保留最近活动的记录：
 * 被搬开的记录属于可重建的派生缓存，用户点开会话时官方会按日志重新折叠。
 *
 * 上限按 Windows 约 2048 的进程句柄预算留余量：启动期整表并发加载的还有审计当月、
 * 连接器选择等 per-record 表，投影缓存只应占大头（1024），其余留给别的表与运行基线。
 */
export const MAX_PROJECTION_RECORDS = 1024
/** 旧版单文件投影缓存的上限，与官方 Desktop 既有阈值一致。 */
export const MAX_LEGACY_PROJECTION_CACHE_BYTES = 128 * 1024 * 1024
/** 会话日志告警阈值：超过就记一行现场（不改动文件）。 */
export const MAX_SESSION_LOG_BYTES = 128 * 1024 * 1024
/** Host 栈上限默认值（KB）：V8 默认约 984，翻倍只增加深链余量。 */
export const HOST_STACK_SIZE_KB = 2048

const STORAGE_DIR = 'storages'
const SESSIONS_DIR = 'sessions'
const PROJECTION_DOMAIN = 'session_projcache'
const PROJECTION_RECORDS_DIR = 'sessions'
const LEGACY_PROJECTION_FILE = 'session_projcache.json'
/** 裁剪后的记录搬进域内子目录：官方只读顶层 `*.json`，留档不影响再次启动。 */
const TRIMMED_PREFIX = '.trimmed-'
/** 官方 `backup-and-skip` 产生的失效记录留档：`<key>.json.bak.<stamp>`。 */
const INVALID_RECORD_BACKUP = /\.json\.bak\./u
/** 单次预检最多枚举的目录项：异常目录不至于把启动拖住。 */
const MAX_WALK_ENTRIES = 20_000
/**
 * 旧版审计域：无后缀单表域 `workdsh_audit`、按月域 `workdsh_audit_<YYYYMM>`、
 * 旧月份索引 `workdsh_audit_months`。这些域是 11/20 之前及按月分域版本留下的，
 * 记录数无上限、现场已达几十万条，且当前审计写入默认关闭、没有任何读取方。
 *
 * 只匹配旧格式：新分片域形如 `workdsh_audit_202612_000`（末尾还有三位序号），
 * 新索引域为 `workdsh_audit_shards`，两者都不该被删，以便将来重新启用审计写入。
 */
const LEGACY_AUDIT_DOMAIN = /^workdsh_audit(?:_months|_\d{6})?$/u
/**
 * 旧审计域回收站（`home/.workdsh-trash`）。
 *
 * 改名只是元数据操作，几十万个文件也是毫秒级；放到 `storages/` 之外，
 * 官方存储层枚举域时也不会看到这批待删目录。
 */
const TRASH_DIR = '.workdsh-trash'

/**
 * 把旧版审计域改名搬进回收站。
 *
 * 递归删除几十万个小文件是同步逐项遍历，放在启动路径上会把 Electron 主进程堵死：
 * 窗口收不到系统消息（显示“未响应”），Host 也被推迟拉起。这里只做目录改名，
 * 真正的删除交给 `scheduleTrashCleanup` 在后台异步执行；改名失败（被占用等）
 * 只记一行，下次启动再试，绝不退回同步递归删除。
 */
function moveLegacyAuditDomains(
  home: string,
  storages: string,
  now: () => Date,
  result: { removedAuditDomains: string[], error?: string },
): void {
  let entries: Dirent[]
  try { entries = readdirSync(storages, { withFileTypes: true }) } catch { return }
  const trash = join(home, TRASH_DIR)
  let trashReady = false
  for (const entry of entries) {
    if (!entry.isDirectory() || !LEGACY_AUDIT_DOMAIN.test(entry.name)) continue
    try {
      if (!trashReady) { mkdirSync(trash, { recursive: true }); trashReady = true }
      renameSync(join(storages, entry.name), join(trash, `${entry.name}-${stamp(now)}`))
      result.removedAuditDomains.push(entry.name)
    } catch (error) {
      result.error = `旧审计域搬移失败：${entry.name}（${error instanceof Error ? error.message : String(error)}）`
    }
  }
}

/** 后台回收站清理任务：同一时刻只保留一轮，避免启动重试时并发删除同一批目录。 */
let trashCleanup: Promise<void> | undefined

/**
 * 后台删除回收站里的旧审计域。删除走异步 I/O，不阻塞事件循环，启动路径从不等待；
 * 最多两轮覆盖本轮开始前后搬入的子项，删不掉的留到下次启动继续。
 */
function scheduleTrashCleanup(home: string): void {
  if (trashCleanup !== undefined) return
  const trash = join(home, TRASH_DIR)
  let exists = true
  try { readdirSync(trash) } catch { exists = false }
  if (!exists) return
  trashCleanup = (async () => {
    for (let pass = 0; pass < 2; pass += 1) {
      let names: string[]
      try { names = readdirSync(trash) } catch { return }
      if (names.length === 0) break
      for (const name of names) {
        try { await rm(join(trash, name), { recursive: true, force: true, maxRetries: 1, retryDelay: 200 }) } catch { /* 被占用就留到下次启动 */ }
      }
    }
    try { if (readdirSync(trash).length === 0) rmSync(trash, { recursive: true, force: true }) } catch { /* 空目录清理失败无影响 */ }
  })().catch(() => undefined).finally(() => { trashCleanup = undefined })
}

/** 等待后台回收站清理结束（测试与退出前可用；生产启动路径从不等待）。 */
export function awaitTrashCleanup(): Promise<void> {
  return trashCleanup ?? Promise.resolve()
}

export interface QuarantinedCache {
  /** 被搬开的位置（原路径）。 */
  readonly path: string
  /** 搬开前的大小。 */
  readonly bytes: number
  /** 留档后的路径，可用于人工恢复。 */
  readonly backupPath: string
}

export interface OversizedSessionLog {
  readonly path: string
  readonly bytes: number
}

/** 投影缓存条数裁剪结果：只保留最近活动的记录，其余搬开留档。 */
export interface TrimmedProjectionRecords {
  /** 保留的记录条数。 */
  readonly kept: number
  /** 搬开留档的记录条数。 */
  readonly removed: number
  /** 顺手清掉的失效记录留档（`*.json.bak.*`，官方判定为坏缓存后的产物）。 */
  readonly backups: number
}

export interface StorageTableRecords {
  /** `<域>/<表>`，例如 `session_projcache/sessions`。 */
  readonly table: string
  readonly records: number
}

export interface SessionPreflightResult {
  /** 已搬开的投影缓存（缓存可重建，原文件被改名留档而不是删除）。 */
  readonly quarantined: readonly QuarantinedCache[]
  /** 已移入回收站、等待后台删除的旧版审计域目录名（本地审计已默认关闭且无读取方）。 */
  readonly removedAuditDomains: readonly string[]
  /** 投影缓存条数裁剪结果；未触发裁剪时不存在。 */
  readonly trimmed?: TrimmedProjectionRecords
  /** 超过阈值的会话日志，只作为现场线索上报。 */
  readonly oversizedSessions: readonly OversizedSessionLog[]
  /** 历史会话目录数：官方启动时会逐个读会话头，数量直接决定启动耗时。 */
  readonly sessionCount: number
  /** 各 per-record 存储表的记录数：官方整表并发读取，任何一张逼近上限都会 EMFILE。 */
  readonly storageTables: readonly StorageTableRecords[]
  /** 预检本身的异常（不影响启动）。 */
  readonly error?: string
}

export interface SessionPreflightOptions {
  readonly now?: () => Date
  readonly maxProjectionRecordBytes?: number
  readonly maxProjectionCacheBytes?: number
  readonly maxProjectionRecords?: number
  readonly maxLegacyProjectionCacheBytes?: number
  readonly maxSessionLogBytes?: number
  /** `false` 时只检测不搬（支持现场临时关掉自动搬移）。 */
  readonly relocate?: boolean
}

const stamp = (now: () => Date): string => now().toISOString().replace(/[:.]/gu, '-')

/** 目录/文件大小；拿不到元信息时按 0 计，不参与判断。 */
function sizeOf(path: string): number {
  try {
    const stats = lstatSync(path)
    if (!stats.isDirectory()) return stats.size
    let total = 0
    let seen = 0
    const pending = [path]
    while (pending.length > 0 && seen < MAX_WALK_ENTRIES) {
      const current = pending.pop()!
      let entries: string[]
      try { entries = readdirSync(current) } catch { continue }
      for (const name of entries) {
        seen += 1
        if (seen > MAX_WALK_ENTRIES) break
        const child = join(current, name)
        try {
          const childStats = lstatSync(child)
          if (childStats.isDirectory()) pending.push(child)
          else total += childStats.size
        } catch { /* 拿不到元信息的项不计 */ }
      }
    }
    return total
  } catch { return 0 }
}

/** 改名留档；跨设备等改名失败时记错误并放弃（不做复制+删除，避免半成品）。 */
function quarantine(path: string, bytes: number, now: () => Date, result: { quarantined: QuarantinedCache[], error?: string }): void {
  const backupPath = `${path}.oversized-${stamp(now)}`
  try {
    renameSync(path, backupPath)
    result.quarantined.push({ path, bytes, backupPath })
  } catch (error) {
    result.error = `投影缓存搬移失败：${path}（${error instanceof Error ? error.message : String(error)}）`
  }
}

/** 单个投影缓存记录超限：只搬这两类“病态”记录，不动正常会话的缓存。 */
function quarantineOversizedRecords(recordsDir: string, maxBytes: number, now: () => Date, result: { quarantined: QuarantinedCache[], error?: string }): void {
  let names: string[]
  try { names = readdirSync(recordsDir) } catch { return }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const path = join(recordsDir, name)
    const bytes = sizeOf(path)
    if (bytes <= maxBytes) continue
    quarantine(path, bytes, now, result)
  }
}

/**
 * 投影缓存记录数封顶：只保留最近活动的 `/limit` 条，其余搬进同一个子目录留档。
 *
 * 记录是按会话写的派生缓存（`<会话 id>.json`），官方读取时虽然只读顶层 `*.json`，
 * 但会一次性并发打开整张表；条数不封顶时启动耗时会随历史会话线性增长，最终在
 * Windows 上耗尽句柄（EMFILE）导致工作区/身份插件起不来。这里按修改时间保留最近的
 * 记录，被搬开的会话下次点开时官方会重新折叠并写回，不丢会话本身的数据。
 */
function trimProjectionRecords(
  recordsDir: string,
  limit: number,
  now: () => Date,
  result: { trimmed?: TrimmedProjectionRecords, error?: string },
): void {
  let entries: Dirent[]
  try { entries = readdirSync(recordsDir, { withFileTypes: true }) } catch { return }
  // 上一次裁剪的留档只保留一个启动周期：再次启动时删掉，避免磁盘无限增长。
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(TRIMMED_PREFIX)) continue
    try { rmSync(join(recordsDir, entry.name), { recursive: true, force: true }) } catch { /* 留档清理失败不影响启动 */ }
  }
  const documents: { path: string, mtimeMs: number }[] = []
  let backups = 0
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const path = join(recordsDir, entry.name)
    // 官方判定为坏缓存后的留档：不在读取路径上，直接清掉，避免与正常记录一起堆积。
    if (INVALID_RECORD_BACKUP.test(entry.name)) {
      try { rmSync(path, { force: true }); backups += 1 } catch { /* 单个失败跳过 */ }
      continue
    }
    if (!entry.name.endsWith('.json')) continue
    try { documents.push({ path, mtimeMs: statSync(path).mtimeMs }) } catch { /* 并发删除等，忽略 */ }
  }
  if (documents.length <= limit && backups === 0) return
  let removed = 0
  if (documents.length > limit) {
    documents.sort((left, right) => right.mtimeMs - left.mtimeMs)
    const archive = join(recordsDir, `${TRIMMED_PREFIX}${stamp(now)}`)
    try { mkdirSync(archive, { recursive: true }) } catch (error) {
      result.error = `投影缓存留档目录创建失败：${error instanceof Error ? error.message : String(error)}`
      return
    }
    for (const document of documents.slice(limit)) {
      try { renameSync(document.path, join(archive, basename(document.path))); removed += 1 } catch { /* 单个失败跳过 */ }
    }
  }
  result.trimmed = { kept: documents.length - removed, removed, backups }
}

/** 只统计顶层记录文档的大小：留档子目录不参与加载，也不该把总量预算推过线。 */
function recordsBytes(recordsDir: string): number {
  let names: string[]
  try { names = readdirSync(recordsDir) } catch { return 0 }
  let total = 0
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const stats = statSync(join(recordsDir, name))
      if (stats.isFile()) total += stats.size
    } catch { /* 拿不到元信息就跳过 */ }
  }
  return total
}

/** 会话日志：只枚举 `sessions/<工作区>/<会话>/` 两层，同时给出会话总数与超大日志现场。 */
function inspectSessionLogs(home: string, maxBytes: number): { count: number, oversized: OversizedSessionLog[] } {
  const root = join(home, SESSIONS_DIR)
  const oversized: OversizedSessionLog[] = []
  let count = 0
  let workspaces: string[]
  try { workspaces = readdirSync(root) } catch { return { count, oversized } }
  for (const workspace of workspaces) {
    const workspaceDir = join(root, workspace)
    let sessions: string[]
    try { sessions = readdirSync(workspaceDir) } catch { continue }
    count += sessions.length
    for (const session of sessions) {
      const sessionDir = join(workspaceDir, session)
      let files: string[]
      try { files = readdirSync(sessionDir) } catch { continue }
      for (const file of files) {
        if (!file.startsWith('session.') || file.endsWith('.lock')) continue
        const path = join(sessionDir, file)
        try {
          const stats = lstatSync(path)
          if (stats.isFile() && stats.size > maxBytes) oversized.push({ path, bytes: stats.size })
        } catch { /* 拿不到元信息就跳过 */ }
      }
    }
  }
  return { count, oversized: oversized.sort((left, right) => right.bytes - left.bytes).slice(0, 5) }
}

/**
 * 统计各 per-record 表的记录数。官方打开域时一次并发读完整个表，
 * 记录数就是句柄风险；这里只读目录、不碰内容，用来在日志里留下现场基线。
 */
function countStorageTables(home: string): StorageTableRecords[] {
  const storages = join(home, STORAGE_DIR)
  let domains: Dirent[]
  try { domains = readdirSync(storages, { withFileTypes: true }) } catch { return [] }
  const tables: StorageTableRecords[] = []
  for (const domain of domains) {
    if (!domain.isDirectory()) continue
    const domainDir = join(storages, domain.name)
    let entries: Dirent[]
    try { entries = readdirSync(domainDir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      let names: string[]
      try { names = readdirSync(join(domainDir, entry.name)) } catch { continue }
      const records = names.filter(name => name.endsWith('.json')).length
      if (records > 0) tables.push({ table: `${domain.name}/${entry.name}`, records })
    }
  }
  return tables.sort((left, right) => right.records - left.records)
}

/**
 * 执行启动前预检。绝不抛错：返回值里 `error` 只用于记一行诊断，
 * 调用方照常拉起 Host。
 */
export function runSessionPreflight(home: string, options: SessionPreflightOptions = {}): SessionPreflightResult {
  const now = options.now ?? (() => new Date())
  const relocate = options.relocate ?? true
  const result: { quarantined: QuarantinedCache[], removedAuditDomains: string[], trimmed?: TrimmedProjectionRecords, error?: string } = { quarantined: [], removedAuditDomains: [] }
  try {
    const storages = join(home, STORAGE_DIR)
    if (relocate) {
      // 旧审计域里是几十万条 per-record 小文件，既不会被读取也占磁盘；先改名搬进
      // 回收站（毫秒级、不同步递归删除），再统计，这样预检报告里的记录数就是清理后的真实规模。
      // 回收站由后台异步删除，启动路径不等待。
      moveLegacyAuditDomains(home, storages, now, result)
      scheduleTrashCleanup(home)
      const legacy = join(storages, LEGACY_PROJECTION_FILE)
      const legacyBytes = sizeOf(legacy)
      if (legacyBytes > (options.maxLegacyProjectionCacheBytes ?? MAX_LEGACY_PROJECTION_CACHE_BYTES)) quarantine(legacy, legacyBytes, now, result)

      const domain = join(storages, PROJECTION_DOMAIN)
      if (existsSync(domain)) {
        const recordsDir = join(domain, PROJECTION_RECORDS_DIR)
        quarantineOversizedRecords(recordsDir, options.maxProjectionRecordBytes ?? MAX_PROJECTION_RECORD_BYTES, now, result)
        trimProjectionRecords(recordsDir, options.maxProjectionRecords ?? MAX_PROJECTION_RECORDS, now, result)
        // 先按条数封顶再算总量：留档子目录不参与加载，也不计入预算。
        const domainBytes = recordsBytes(recordsDir)
        if (domainBytes > (options.maxProjectionCacheBytes ?? MAX_PROJECTION_CACHE_BYTES)) quarantine(domain, domainBytes, now, result)
      }
    }
    const sessions = inspectSessionLogs(home, options.maxSessionLogBytes ?? MAX_SESSION_LOG_BYTES)
    return {
      quarantined: result.quarantined,
      removedAuditDomains: result.removedAuditDomains,
      ...(result.trimmed === undefined ? {} : { trimmed: result.trimmed }),
      oversizedSessions: sessions.oversized,
      sessionCount: sessions.count,
      storageTables: countStorageTables(home),
      ...(result.error === undefined ? {} : { error: result.error }),
    }
  } catch (error) {
    return {
      quarantined: result.quarantined,
      removedAuditDomains: result.removedAuditDomains,
      oversizedSessions: [],
      sessionCount: 0,
      storageTables: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

const mib = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)}MB`

/** 会话数超过这个量级后，官方启动时的逐个会话头扫描就会明显拖慢启动。 */
export const LARGE_SESSION_COUNT = 2000
/** 单张 per-record 表超过这个条数后，整表并发读就有句柄风险，必须在日志里留基线。 */
export const LARGE_TABLE_RECORDS = 2000
/** 启动期整表加载的 per-record 记录总量超过该预算就有 Windows 句柄耗尽风险，必须留现场。 */
export const STARTUP_TABLE_RECORD_BUDGET = 1800

/** 一行现场摘要；没有需要说明的情况时返回 undefined，日常启动不产生噪声。 */
export function sessionPreflightSummary(result: SessionPreflightResult): string | undefined {
  const parts: string[] = []
  if (result.removedAuditDomains.length > 0) {
    parts.push(`已移出 ${result.removedAuditDomains.length} 个旧审计域（${result.removedAuditDomains.join('、')}）：本地审计写入默认关闭、无读取方，已转入后台删除以释放磁盘`)
  }
  for (const item of result.quarantined) parts.push(`投影缓存已搬开留档 ${item.path}（${mib(item.bytes)} → ${item.backupPath}）`)
  const trimmed = result.trimmed
  if (trimmed !== undefined && trimmed.removed > 0) {
    parts.push(`投影缓存记录过多（保留最近 ${trimmed.kept} 条、搬开留档 ${trimmed.removed} 条${trimmed.backups > 0 ? `，清理失效留档 ${trimmed.backups} 个` : ''}；被搬开的会话点开后会重新生成标题）`)
  } else if (trimmed !== undefined && trimmed.backups > 0) {
    // 条数未超限、只是清了官方 backup-and-skip 的失效留档：不叫「记录过多」。
    parts.push(`投影缓存失效留档已清理 ${trimmed.backups} 个`)
  }
  if (result.oversizedSessions.length > 0) {
    const biggest = result.oversizedSessions[0]!
    parts.push(`超长会话日志 ${result.oversizedSessions.length} 个，最大 ${mib(biggest.bytes)}：${biggest.path}`)
  }
  // 数量本身是启动耗时的直接来源：官方启动时会逐个读会话头，任何 per-record 表都整表并发读。
  // 只在规模进入风险区间时记一笔，日常启动不产生噪声。
  if (result.sessionCount >= LARGE_SESSION_COUNT) {
    parts.push(`历史会话 ${result.sessionCount} 个（启动时要逐个读会话头，数量越大启动越慢）`)
  }
  const largeTables = result.storageTables.filter(table => table.records >= LARGE_TABLE_RECORDS)
  if (largeTables.length > 0) {
    parts.push(`存储记录较多：${largeTables.map(table => `${table.table}=${table.records}`).join('、')}`)
  }
  // 句柄压力是所有启动期整表加载的「总和」，单表没超线时总量也可能超线。
  const totalTableRecords = result.storageTables.reduce((total, table) => total + table.records, 0)
  if (totalTableRecords >= STARTUP_TABLE_RECORD_BUDGET) {
    parts.push(`启动整表加载的存储记录共 ${totalTableRecords} 条（超过 ${STARTUP_TABLE_RECORD_BUDGET} 的安全预算，Windows 上有句柄耗尽风险，重点检查体积最大的 per-record 存储表；会话日志本身不占句柄）`)
  }
  if (result.error !== undefined) parts.push(`会话预检未完成：${result.error}`)
  return parts.length === 0 ? undefined : parts.join('；')
}

/** 现场开关：`WORKDSH_SESSION_PREFLIGHT=off` 只检测不搬。 */
export function sessionPreflightEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WORKDSH_SESSION_PREFLIGHT?.trim().toLowerCase() !== 'off'
}

/** Host 栈上限（KB）：`WORKDSH_HOST_STACK_SIZE` 可覆盖，限制在 512–8192 之间避免启动即崩。 */
export function hostStackSizeKb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.WORKDSH_HOST_STACK_SIZE ?? '')
  if (!Number.isFinite(raw) || raw <= 0) return HOST_STACK_SIZE_KB
  return Math.min(8192, Math.max(512, Math.round(raw)))
}

/**
 * Host 进程的 node 参数。栈参数必须排在启动脚本之前才会被 node 自己消费，
 * 官方 launcher 仍按 `process.argv.slice(2)` 拿到原来的 `--no-open`。
 */
export function hostNodeArguments(launcher: string, extra: readonly string[] = ['--no-open'], env: NodeJS.ProcessEnv = process.env): string[] {
  return [`--stack-size=${hostStackSizeKb(env)}`, launcher, ...extra]
}
