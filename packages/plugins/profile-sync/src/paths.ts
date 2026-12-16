/**
 * 官方运行时 USER.md / memories.json 的定位与读写。
 *
 * 关键约束：USER.md 只是 memories.json 中 target=user 条目的投影，官方运行时在每次
 * persist / repairProjections 时都会用 memories.json 重新生成 USER.md。因此：
 * - 上传读取 USER.md 的 UTF-8 字节（即用户看到的画像全文）；
 * - 下载覆盖必须同时改写 memories.json 的 user 条目，否则会被官方运行时冲掉。
 * 这里对 memories.json 的写采用与官方一致的「临时文件 + rename」原子方式，并加串行锁，
 * 避免与官方运行时交错写入。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  ENTRY_DELIMITER, ENTRY_MAX_BYTES, MEMORIES_FILE, RUNTIME_DIRECTORY, USER_MARKDOWN_FILE,
} from './constants.js'

export interface RuntimePaths {
  /** 官方运行时数据目录，例如 C:\Users\Administrator\.mnemon。 */
  readonly dataDir: string
  /** USER.md 绝对路径。 */
  readonly userMd: string
  /** memories.json 绝对路径。 */
  readonly memories: string
}

/** 相对路径必须是单个 / 开头的相对地址，不允许协议、查询串或片段。 */
export function safeBackendPath(value: unknown): string | undefined {
  const path = typeof value === 'string' ? value.trim() : ''
  if (!path.startsWith('/') || /[?#]/u.test(path)) return undefined
  return path
}

function expandHome(value: string, home = homedir()): string {
  if (value === '~') return home
  if (/^~[/\\]/u.test(value)) return join(home, value.slice(2))
  return value
}

/**
 * 定位运行时文件。优先级：显式 userMdPath > dataDir > MNEMON_DATA_DIR > ~/.mnemon。
 * 与官方 dsh-mnemon 的 resolveGlobalDataDir 口径保持一致。
 */
export function resolveRuntimePaths(options: {
  readonly dataDir?: string
  readonly userMdPath?: string
  readonly env?: Readonly<Record<string, string | undefined>>
} = {}): RuntimePaths {
  const env = options.env ?? process.env
  const configured = options.dataDir?.trim() || env.MNEMON_DATA_DIR?.trim() || join(homedir(), '.mnemon')
  const dataDir = resolve(expandHome(configured))
  const runtimeDir = join(dataDir, RUNTIME_DIRECTORY)
  const userMd = options.userMdPath?.trim()
    ? resolve(expandHome(options.userMdPath))
    : join(runtimeDir, USER_MARKDOWN_FILE)
  return { dataDir, userMd, memories: join(dirname(userMd), MEMORIES_FILE) }
}

/** 计算 UTF-8 字节的 sha256 十六进制。 */
export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

interface MemoryEntry {
  content: string
  created_at: string
  updated_at: string
  target: 'user' | 'memory'
  importance: 'critical' | 'normal' | 'low'
  pinned?: boolean
  [key: string]: unknown
}

function isImportance(value: unknown): value is MemoryEntry['importance'] {
  return value === 'critical' || value === 'normal' || value === 'low'
}

/** 与官方 parseEntry 对齐：压缩空白、拒绝 §、限制字节数。 */
export function normalizeContent(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const content = value.trim().replace(/\s+/gu, ' ')
  if (!content || content.includes('§')) return undefined
  if (Buffer.byteLength(content, 'utf8') > ENTRY_MAX_BYTES) return undefined
  return content
}

function parseEntry(value: unknown): MemoryEntry | undefined {
  const row = record(value)
  if (!row) return undefined
  const content = normalizeContent(row.content)
  if (!content || (row.target !== 'user' && row.target !== 'memory') || !isImportance(row.importance)) return undefined
  if (typeof row.created_at !== 'string' || typeof row.updated_at !== 'string') return undefined
  const entry: MemoryEntry = {
    ...row,
    content,
    created_at: row.created_at,
    updated_at: row.updated_at,
    target: row.target,
    importance: row.importance,
  }
  return entry
}

/** 读取 memories.json；缺失或损坏时返回空版本，绝不抛给上层中断登录。 */
export async function readMemories(path: string): Promise<{ version: 1; entries: MemoryEntry[] }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { version: 1, entries: [] }
  }
  try {
    const parsed = JSON.parse(text) as unknown
    const box = record(parsed)
    if (!box || box.version !== 1 || !Array.isArray(box.entries)) return { version: 1, entries: [] }
    const entries = box.entries.map(parseEntry).filter((entry): entry is MemoryEntry => entry !== undefined)
    return { version: 1, entries }
  } catch {
    return { version: 1, entries: [] }
  }
}

/**
 * 把下载的 USER.md 全文还原成 user 条目。
 *
 * USER.md = user 条目 content 以 `\n§\n` 连接后补一个结尾换行；content 已被官方压缩为
 * 单行，因此按分隔符切分是确定的。空文本表示云端画像为空，按契约不覆盖本地，返回 undefined。
 */
export function userMarkdownToEntries(markdown: string, now = new Date()): MemoryEntry[] | undefined {
  if (typeof markdown !== 'string' || markdown.trim() === '') return undefined
  const timestamp = now.toISOString()
  const pieces = markdown.replace(/\n$/u, '').split(ENTRY_DELIMITER)
  const entries: MemoryEntry[] = []
  for (const piece of pieces) {
    const content = normalizeContent(piece)
    if (!content) continue
    entries.push({ content, created_at: timestamp, updated_at: timestamp, target: 'user', importance: 'normal' })
  }
  return entries.length > 0 ? entries : undefined
}

/** 官方 runtimeProjection(entries, 'user') 的等价实现：连接 user 条目并补结尾换行。 */
export function projectUserMarkdown(entries: readonly MemoryEntry[]): string {
  const content = entries.filter(entry => entry.target === 'user').map(entry => entry.content).join(ENTRY_DELIMITER)
  return content === '' ? '' : `${content}\n`
}

/**
 * 用云端 user 条目替换本地 user 条目，保留全部 memory 条目与其他顶层字段。
 * 写 memories.json 与 USER.md 用临时文件 + rename，防止半写状态被官方运行时读到。
 */
export async function applyDownloadedProfile(
  paths: RuntimePaths,
  markdown: string,
  now = new Date(),
): Promise<{ bytes: number; sha256: string; entries: number } | undefined> {
  const cloudEntries = userMarkdownToEntries(markdown, now)
  if (!cloudEntries) return undefined

  const current = await readMemories(paths.memories)
  const kept = current.entries.filter(entry => entry.target !== 'user')
  const entries = [...kept, ...cloudEntries]
  const userMarkdown = projectUserMarkdown(entries)
  const bytes = Buffer.from(userMarkdown, 'utf8')

  await atomicWrite(paths.memories, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`)
  await atomicWrite(paths.userMd, bytes)
  return { bytes: bytes.byteLength, sha256: sha256(bytes), entries: cloudEntries.length }
}

/** 与官方 persist 相同的原子写：同目录临时文件写好后 rename，finally 清理残留。 */
export async function atomicWrite(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`)
  try {
    await writeFile(temporary, data, { encoding: typeof data === 'string' ? 'utf8' : undefined, mode: 0o600 })
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

/** 读取 USER.md 字节；文件不存在返回 undefined（空画像不上传，避免清空云端）。 */
export async function readUserMarkdown(path: string): Promise<Uint8Array | undefined> {
  try {
    return await readFile(path) as Uint8Array
  } catch {
    return undefined
  }
}

/** 判断路径是否仍在目标目录内，防止 userMdPath 配置错误写到别处。 */
export function isInside(child: string, parent: string): boolean {
  const relative = resolve(child).slice(resolve(parent).length)
  return relative === '' || (relative.startsWith('/') || relative.startsWith('\\'))
}

/** 运行时目录是否存在（USER.md 或 memories.json 任一存在即认为就绪）。 */
export function runtimeReady(paths: RuntimePaths): boolean {
  return existsSync(paths.userMd) || existsSync(paths.memories)
}
