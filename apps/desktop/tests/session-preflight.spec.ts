import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  HOST_STACK_SIZE_KB,
  LARGE_TABLE_RECORDS,
  MAX_PROJECTION_RECORDS,
  awaitTrashCleanup,
  hostNodeArguments,
  hostStackSizeKb,
  runSessionPreflight,
  sessionPreflightEnabled,
  sessionPreflightSummary,
} from '../src/session-preflight.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** 造一个最小的 dsh-home：只包含预检会看的两个目录。 */
function home(): string {
  const root = mkdtempSync(join(tmpdir(), 'workdsh-preflight-'))
  roots.push(root)
  mkdirSync(join(root, 'storages'), { recursive: true })
  mkdirSync(join(root, 'sessions'), { recursive: true })
  return root
}

const fill = (path: string, bytes: number): void => writeFileSync(path, Buffer.alloc(bytes, 0x78))
const fixedNow = (): Date => new Date('2026-11-16T00:00:00.000Z')

it('does nothing when the session state is ordinary', () => {
  const root = home()
  const domain = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(domain, { recursive: true })
  fill(join(domain, 'a.json'), 1024)
  mkdirSync(join(root, 'sessions', 'workspace', 'session-1'), { recursive: true })
  fill(join(root, 'sessions', 'workspace', 'session-1', 'session.v4.jsonl.zstd'), 2048)

  const result = runSessionPreflight(root, { now: fixedNow })
  expect(result.quarantined).toEqual([])
  expect(result.oversizedSessions).toEqual([])
  expect(result.error).toBeUndefined()
  // 日常启动不产生任何噪声。
  expect(sessionPreflightSummary(result)).toBeUndefined()
})

it('moves a pathological single projection record aside and keeps a restorable backup', () => {
  const root = home()
  const records = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(records, { recursive: true })
  fill(join(records, 'huge.json'), 4096)
  fill(join(records, 'small.json'), 16)

  const result = runSessionPreflight(root, { now: fixedNow, maxProjectionRecordBytes: 1024 })
  expect(result.quarantined).toHaveLength(1)
  expect(result.quarantined[0]!.path).toBe(join(records, 'huge.json'))
  expect(result.quarantined[0]!.bytes).toBe(4096)
  expect(result.quarantined[0]!.backupPath).toContain('huge.json.oversized-2026-11-16T00-00-00-000Z')
  // 只搬超大记录，正常会话缓存原样保留；留档文件仍在同一目录，可人工恢复。
  expect(readdirSync(records).sort()).toEqual(['huge.json.oversized-2026-11-16T00-00-00-000Z', 'small.json'])
  const summary = sessionPreflightSummary(result)
  expect(summary).toContain('投影缓存已搬开留档')
  expect(summary).toContain('0.0MB')
})

it('quarantines the whole projection domain once its total exceeds the budget', () => {
  const root = home()
  const domain = join(root, 'storages', 'session_projcache')
  mkdirSync(join(domain, 'sessions'), { recursive: true })
  fill(join(domain, 'sessions', 'a.json'), 2048)
  fill(join(domain, 'sessions', 'b.json'), 2048)

  const result = runSessionPreflight(root, { now: fixedNow, maxProjectionCacheBytes: 1024 })
  expect(result.quarantined).toHaveLength(1)
  expect(result.quarantined[0]!.path).toBe(domain)
  expect(result.quarantined[0]!.bytes).toBe(4096)
  expect(readdirSync(join(root, 'storages'))).toEqual(['session_projcache.oversized-2026-11-16T00-00-00-000Z'])
})

it('quarantines the legacy single-file projection cache at the upstream threshold', () => {
  const root = home()
  const legacy = join(root, 'storages', 'session_projcache.json')
  fill(legacy, 4096)

  const result = runSessionPreflight(root, { now: fixedNow, maxLegacyProjectionCacheBytes: 1024 })
  expect(result.quarantined).toHaveLength(1)
  expect(result.quarantined[0]!.path).toBe(legacy)
})

it('never touches data when relocation is disabled, but still reports oversized sessions', () => {
  const root = home()
  const records = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(records, { recursive: true })
  fill(join(records, 'huge.json'), 4096)
  const log = join(root, 'sessions', 'workspace', 'session-1', 'session.v4.jsonl.zstd')
  mkdirSync(join(root, 'sessions', 'workspace', 'session-1'), { recursive: true })
  fill(log, 4096)

  const result = runSessionPreflight(root, { now: fixedNow, relocate: false, maxProjectionRecordBytes: 1024, maxSessionLogBytes: 1024 })
  expect(result.quarantined).toEqual([])
  expect(readdirSync(records)).toEqual(['huge.json'])
  expect(result.oversizedSessions).toEqual([{ path: log, bytes: 4096 }])
  expect(sessionPreflightSummary(result)).toContain('超长会话日志 1 个')
})

it('returns an empty result instead of throwing when the home is unreadable', () => {
  const result = runSessionPreflight(join(tmpdir(), 'workdsh-preflight-missing-home'))
  expect(result.quarantined).toEqual([])
  expect(result.oversizedSessions).toEqual([])
  expect(result.error).toBeUndefined()
})

/**
 * 官方 per-record 投影缓存在启动时整表并发读取，条数过多会在 Windows 上耗尽句柄
 * 并让「官方 DSH 尚未就绪」超时。这里只保留最近活动的记录，其余搬开留档。
 */
it('keeps only the newest projection records and archives the rest', () => {
  const root = home()
  const records = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(records, { recursive: true })
  const base = new Date('2026-11-01T00:00:00.000Z')
  for (let index = 0; index < 6; index += 1) {
    const file = join(records, `session-${index}.json`)
    fill(file, 32)
    // index 越大越新：裁剪后应保留最新的 3 条。
    utimesSync(file, new Date(base.getTime() + index * 60_000), new Date(base.getTime() + index * 60_000))
  }

  const result = runSessionPreflight(root, { now: fixedNow, maxProjectionRecords: 3 })
  expect(result.trimmed).toEqual({ kept: 3, removed: 3, backups: 0 })
  const remaining = readdirSync(records).filter(name => name.endsWith('.json')).sort()
  expect(remaining).toEqual(['session-3.json', 'session-4.json', 'session-5.json'])
  // 被搬开的记录在域内留档，官方只读顶层，不会再被整表加载。
  const archived = readdirSync(records).find(name => name.startsWith('.trimmed-'))
  expect(archived).toBeDefined()
  expect(readdirSync(join(records, archived!)).sort()).toEqual(['session-0.json', 'session-1.json', 'session-2.json'])
  expect(sessionPreflightSummary(result)).toContain('保留最近 3 条、搬开留档 3 条')
})

it('drops invalid-record backups and clears the previous trim archive on the next start', () => {
  const root = home()
  const records = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(records, { recursive: true })
  fill(join(records, 'session-1.json'), 32)
  fill(join(records, 'session-1.json.bak.2026-11-20T00-00-00-000Z'), 32)
  const previous = join(records, '.trimmed-2026-11-20T00-00-00-000Z')
  mkdirSync(previous, { recursive: true })
  fill(join(previous, 'session-0.json'), 32)

  const result = runSessionPreflight(root, { now: fixedNow, maxProjectionRecords: 10 })
  expect(result.trimmed).toEqual({ kept: 1, removed: 0, backups: 1 })
  expect(readdirSync(records)).toEqual(['session-1.json'])
  // 条数没有超限，只是清了失效留档：不能叫「记录过多」。
  const summary = sessionPreflightSummary(result) ?? ''
  expect(summary).toContain('投影缓存失效留档已清理 1 个')
  expect(summary).not.toContain('记录过多')
})

it('does not trim projection records when relocation is disabled', () => {
  const root = home()
  const records = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(records, { recursive: true })
  for (let index = 0; index < 4; index += 1) fill(join(records, `session-${index}.json`), 32)

  const result = runSessionPreflight(root, { now: fixedNow, relocate: false, maxProjectionRecords: 1 })
  expect(result.trimmed).toBeUndefined()
  expect(readdirSync(records)).toHaveLength(4)
})

it('defaults the projection record budget to a startup-safe size', () => {
  expect(MAX_PROJECTION_RECORDS).toBeGreaterThanOrEqual(1000)
  expect(MAX_PROJECTION_RECORDS).toBeLessThanOrEqual(2048)
  const root = home()
  const records = join(root, 'storages', 'session_projcache', 'sessions')
  mkdirSync(records, { recursive: true })
  for (let index = 0; index < MAX_PROJECTION_RECORDS + 2; index += 1) fill(join(records, `session-${index}.json`), 16)
  expect(runSessionPreflight(root, { now: fixedNow }).trimmed?.removed).toBe(2)
  expect(statSync(records).isDirectory()).toBe(true)
}, 60_000)

it('reports session count and per-record table sizes when they enter the risk range', () => {
  const root = home()
  const session = join(root, 'sessions', '--workspace--', 'session-a')
  mkdirSync(session, { recursive: true })
  fill(join(session, 'session.v4.jsonl.zstd'), 32)
  const bindings = join(root, 'storages', 'workdsh_runtime_binding', 'sessions')
  mkdirSync(bindings, { recursive: true })
  for (let index = 0; index < LARGE_TABLE_RECORDS; index += 1) writeFileSync(join(bindings, `session-${index}.json`), '{}')

  const result = runSessionPreflight(root)
  expect(result.sessionCount).toBe(1)
  expect(result.storageTables[0]).toEqual({ table: 'workdsh_runtime_binding/sessions', records: LARGE_TABLE_RECORDS })
  const summary = sessionPreflightSummary(result) ?? ''
  expect(summary).toContain('存储记录较多：workdsh_runtime_binding/sessions=2000')
  // 单表超线时总量也超线：句柄压力按所有启动期整表加载的总和算。
  expect(summary).toContain('启动整表加载的存储记录共 2000 条')
  // 会话数没到风险区间时不产生噪声。
  expect(summary).not.toContain('历史会话')
})

it('reports the total table records even when every single table is under its own line', () => {
  const root = home()
  // 三张表各 700 条，单表都不超 2000，但总量 2100 超过启动预算 1800。
  for (const table of ['alpha/sessions', 'beta/sessions', 'gamma/sessions']) {
    const records = join(root, 'storages', table)
    mkdirSync(records, { recursive: true })
    for (let index = 0; index < 700; index += 1) writeFileSync(join(records, `session-${index}.json`), '{}')
  }

  const result = runSessionPreflight(root)
  expect(result.storageTables.every(entry => entry.records < LARGE_TABLE_RECORDS)).toBe(true)
  const summary = sessionPreflightSummary(result) ?? ''
  expect(summary).toContain('启动整表加载的存储记录共 2100 条')
  expect(summary).toContain('重点检查体积最大的 per-record 存储表')
  // 单表未超线时不报「存储记录较多」。
  expect(summary).not.toContain('存储记录较多')
})

it('keeps the session preflight opt-out and the host stack headroom explicit', () => {
  expect(sessionPreflightEnabled({})).toBe(true)
  expect(sessionPreflightEnabled({ WORKDSH_SESSION_PREFLIGHT: 'off' })).toBe(false)
  expect(sessionPreflightEnabled({ WORKDSH_SESSION_PREFLIGHT: ' OFF ' })).toBe(false)

  expect(hostStackSizeKb({})).toBe(HOST_STACK_SIZE_KB)
  expect(hostStackSizeKb({ WORKDSH_HOST_STACK_SIZE: '4096' })).toBe(4096)
  // 现场误配不能把栈压到启动即崩，也不能大到让 V8 直接失败。
  expect(hostStackSizeKb({ WORKDSH_HOST_STACK_SIZE: '8' })).toBe(512)
  expect(hostStackSizeKb({ WORKDSH_HOST_STACK_SIZE: '999999' })).toBe(8192)
  expect(hostStackSizeKb({ WORKDSH_HOST_STACK_SIZE: 'abc' })).toBe(HOST_STACK_SIZE_KB)

  // 栈参数必须在启动脚本之前：否则会被 launcher 当成自己的参数。
  expect(hostNodeArguments('/home/.workdsh-host.mjs', ['--no-open'], {})).toEqual([`--stack-size=${HOST_STACK_SIZE_KB}`, '/home/.workdsh-host.mjs', '--no-open'])
})

it('moves legacy audit domains into the trash on startup but keeps new shard domains', async () => {
  const root = home()
  const storages = join(root, 'storages')
  const legacy = ['workdsh_audit', 'workdsh_audit_202611', 'workdsh_audit_202612', 'workdsh_audit_months']
  const kept = ['workdsh_audit_202612_000', 'workdsh_audit_shards', 'session_projcache']
  for (const name of [...legacy, ...kept]) {
    mkdirSync(join(storages, name, 'events'), { recursive: true })
    writeFileSync(join(storages, name, 'events', 'a.json'), '{}')
  }

  const result = runSessionPreflight(root, { now: fixedNow })
  expect([...result.removedAuditDomains].sort()).toEqual([...legacy].sort())
  // 启动路径只做目录改名，原路径立刻消失；几十万个小文件的删除在后台进行。
  for (const name of legacy) expect(existsSync(join(storages, name))).toBe(false)
  for (const name of kept) expect(existsSync(join(storages, name, 'events', 'a.json'))).toBe(true)
  const trash = join(root, '.workdsh-trash')
  expect(readdirSync(trash).sort()).toEqual(legacy.map(name => `${name}-2026-11-16T00-00-00-000Z`).sort())
  expect(sessionPreflightSummary(result)).toContain('已移出 4 个旧审计域')
  // 后台删除完成后回收站被整体清掉。
  await awaitTrashCleanup()
  expect(existsSync(trash)).toBe(false)
})

it('resumes deleting the trash left by a previous startup', async () => {
  const root = home()
  const leftover = join(root, '.workdsh-trash', 'workdsh_audit_202611-2026-11-15T00-00-00-000Z', 'events')
  mkdirSync(leftover, { recursive: true })
  writeFileSync(join(leftover, 'a.json'), '{}')

  const result = runSessionPreflight(root, { now: fixedNow })
  expect(result.removedAuditDomains).toEqual([])
  // 本次没有新的旧审计域，但上一次没删完的残留仍会在后台继续删除。
  await awaitTrashCleanup()
  expect(existsSync(join(root, '.workdsh-trash'))).toBe(false)
})

it('never deletes audit domains when relocation is disabled', () => {
  const root = home()
  const storages = join(root, 'storages')
  mkdirSync(join(storages, 'workdsh_audit_202612', 'events'), { recursive: true })
  writeFileSync(join(storages, 'workdsh_audit_202612', 'events', 'a.json'), '{}')

  const result = runSessionPreflight(root, { now: fixedNow, relocate: false })
  expect(result.removedAuditDomains).toEqual([])
  expect(existsSync(join(storages, 'workdsh_audit_202612', 'events', 'a.json'))).toBe(true)
})
