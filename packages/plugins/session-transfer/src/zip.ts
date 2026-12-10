/**
 * ZIP 流式打包与解包。
 *
 * - 打包：沿用 packages/plugins/diagnostics/src/zip.ts 的 fflate 流式实现
 *   （Zip + ZipDeflate + desiredSize 背压），Host 不把整包堆进内存。
 * - 解包：先读中央目录拿到每个成员的精确偏移与压缩长度，再按成员边界把
 *   deflate 数据交给 Inflate；每个成员直接同步写盘（fd），内存占用恒等于
 *   单个 chunk。**不能**改用 fflate 的流式 Unzip：导出侧是「数据描述符 +
 *   长度 0」的本地头，Unzip 只能扫描 PK 签名来猜条目边界，而不可压缩文件
 *   （xlsx/docx 等本身是 ZIP）会被 deflate 回退成 stored 块，内层 ZIP 头
 *   `PK\x03\x04` 原样出现在压缩流里，会被误判成新成员并以未完成的 deflate
 *   流结尾，报 `unexpected EOF` 导致整包导入失败。
 *
 * 只允许 deflate(8) 与 store(0)，拒绝加密/未知压缩方式；含 zip-slip 与
 * 解压后总字节上限（压缩炸弹）校验。
 */

import {
  closeSync, createReadStream, createWriteStream, mkdirSync, openSync, rmSync, writeSync,
} from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import type { WriteStream } from 'node:fs'
import { Inflate, Zip, ZipDeflate, strToU8 } from 'fflate'
import { LIMITS } from './constants.js'
import { checkMember, stripCommonWrapper } from './paths.js'

// ---------------------------------------------------------------------------
// 打包
// ---------------------------------------------------------------------------

export interface ZipEntry {
  path: string
  content?: string
  data?: Uint8Array
  chunks?: AsyncIterable<Uint8Array>
}

/** 把条目序列写成 ZIP 流，只在消费端拉取时继续产出。 */
export function zipStream(
  entries: AsyncIterable<ZipEntry>,
  { level = 6, signal }: { level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9; signal?: AbortSignal } = {},
): ReadableStream<Uint8Array> {
  let release: (() => void) | undefined
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const waitForPull = (): Promise<void> => {
        if ((controller.desiredSize ?? 1) > 0) return Promise.resolve()
        return new Promise<void>((resolve) => {
          release = resolve
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
      }
      const pump = async (): Promise<void> => {
        try {
          const zip = new Zip((error, chunk, final) => {
            if (error) {
              controller.error(error)
              return
            }
            if (chunk.byteLength > 0) controller.enqueue(chunk)
            if (final) controller.close()
          })
          for await (const entry of entries) {
            signal?.throwIfAborted()
            const file = new ZipDeflate(entry.path, { level })
            zip.add(file)
            if (entry.content !== undefined) {
              file.push(strToU8(entry.content), true)
              await waitForPull()
            } else if (entry.data !== undefined) {
              file.push(entry.data, true)
              await waitForPull()
            } else if (entry.chunks !== undefined) {
              const iterator = entry.chunks[Symbol.asyncIterator]()
              let current = await iterator.next()
              if (current.done) {
                file.push(new Uint8Array(0), true)
              } else {
                for (;;) {
                  const next = await iterator.next()
                  file.push(current.value, next.done === true)
                  if (next.done === true) break
                  current = next
                  await waitForPull()
                }
              }
            } else {
              file.push(new Uint8Array(0), true)
            }
          }
          zip.end()
        } catch (error) {
          controller.error(error)
        }
      }
      void pump()
    },
    pull() {
      const pending = release
      release = undefined
      pending?.()
    },
  })
}

// ---------------------------------------------------------------------------
// 上传落盘
// ---------------------------------------------------------------------------

/** 把 Request 的字节流写到临时 .zip 文件，返回写入字节数；超限抛错。 */
export async function writeUploadTo(
  body: ReadableStream<Uint8Array> | null | undefined,
  destination: string,
  signal?: AbortSignal,
): Promise<number> {
  if (body === null || body === undefined) {
    await writeEmpty(destination)
    return 0
  }
  const stream = createWriteStream(destination, { mode: 0o600 })
  let total = 0
  const reader = body.getReader()
  try {
    for (;;) {
      if (signal?.aborted) throw new Error('upload aborted')
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value as Uint8Array
      total += chunk.byteLength
      if (total > LIMITS.maxArchiveBytes) {
        throw new Error(`archive exceeds ${LIMITS.maxArchiveBytes} bytes`)
      }
      if (!stream.write(chunk)) {
        await once(stream, 'drain')
        if (signal?.aborted) throw new Error('upload aborted')
      }
    }
    stream.end()
    await once(stream, 'finish')
  } catch (error) {
    stream.destroy()
    try { rmSync(destination, { force: true }) } catch { /* ignore */ }
    throw error
  }
  return total
}

async function writeEmpty(destination: string): Promise<void> {
  const stream: WriteStream = createWriteStream(destination, { mode: 0o600 })
  stream.end()
  await once(stream, 'finish')
}

// ---------------------------------------------------------------------------
// 解包
// ---------------------------------------------------------------------------

export interface ExtractedMember {
  /** 规范化后的包内相对路径（已剥离可能的顶层包装目录） */
  readonly name: string
  readonly bytes: number
}

export interface ExtractResult {
  /** name → bytes */
  readonly members: ReadonlyMap<string, number>
  /** 剥离的顶层包装目录（若有），不含末尾 `/` */
  readonly wrapper: string
}

/** 中央目录里一个成员的定位信息（不依赖本地头，也不扫描签名）。 */
interface CentralEntry {
  readonly name: string
  readonly compression: number
  readonly compressedBytes: number
  readonly plainBytes: number
  readonly localOffset: number
}

const LOCAL_HEADER_SIGNATURE = 0x04034b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const EOCD_SIGNATURE = 0x06054b50
const ZIP64_SENTINEL = 0xffffffff
/** 中央目录理论最大字节数（5000+ 成员 × 单条约 300 字节，留足余量）。 */
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024
const CHUNK_BYTES = 128 * 1024

/** 从指定偏移读满 length 字节；提前 EOF 视为包损坏。 */
async function readExact(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled)
    if (bytesRead === 0) throw new Error('unexpected end of archive')
    filled += bytesRead
  }
  return buffer
}

/** 按 UTF-8 标志解码成员名；与 fflate 的历史行为保持一致（无标志按单字节）。 */
function decodeEntryName(bytes: Buffer, utf8: boolean): string {
  return utf8 ? new TextDecoder('utf-8').decode(bytes) : bytes.toString('latin1')
}

/** 解析 EOCD + 中央目录，得到成员的精确定位信息。 */
async function readCentralDirectory(handle: FileHandle, archiveBytes: number): Promise<readonly CentralEntry[]> {
  const tailLength = Math.min(archiveBytes, 22 + 0xffff)
  if (tailLength < 22) throw new Error('invalid zip: end of central directory not found')
  const tail = await readExact(handle, tailLength, archiveBytes - tailLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIGNATURE) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('invalid zip: end of central directory not found')

  const total = tail.readUInt16LE(eocd + 10)
  const directoryBytes = tail.readUInt32LE(eocd + 12)
  const directoryOffset = tail.readUInt32LE(eocd + 16)
  if (total === 0xffff || directoryBytes === ZIP64_SENTINEL || directoryOffset === ZIP64_SENTINEL) {
    throw new Error('unsupported zip: zip64 archive')
  }
  if (directoryBytes > MAX_CENTRAL_DIRECTORY_BYTES) throw new Error('invalid zip: central directory too large')
  if (directoryOffset + directoryBytes > archiveBytes) throw new Error('invalid zip: central directory out of range')

  const directory = await readExact(handle, directoryBytes, directoryOffset)
  const entries: CentralEntry[] = []
  let cursor = 0
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== CENTRAL_HEADER_SIGNATURE) {
      throw new Error('invalid zip: corrupted central directory')
    }
    const flags = directory.readUInt16LE(cursor + 8)
    const compression = directory.readUInt16LE(cursor + 10)
    const compressedBytes = directory.readUInt32LE(cursor + 20)
    const plainBytes = directory.readUInt32LE(cursor + 24)
    const nameLength = directory.readUInt16LE(cursor + 28)
    const extraLength = directory.readUInt16LE(cursor + 30)
    const commentLength = directory.readUInt16LE(cursor + 32)
    const localOffset = directory.readUInt32LE(cursor + 42)
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength
    if (recordEnd > directory.length) throw new Error('invalid zip: corrupted central directory')
    if (compressedBytes === ZIP64_SENTINEL || plainBytes === ZIP64_SENTINEL || localOffset === ZIP64_SENTINEL) {
      throw new Error('unsupported zip: zip64 member')
    }
    entries.push({
      name: decodeEntryName(directory.subarray(cursor + 46, cursor + 46 + nameLength), (flags & 0x800) !== 0),
      compression,
      compressedBytes,
      plainBytes,
      localOffset,
    })
    cursor = recordEnd
  }
  return entries
}

/** 由本地头算出该成员压缩数据的起始偏移（成员名/扩展字段长度以本地头为准）。 */
async function entryDataStart(handle: FileHandle, entry: CentralEntry, archiveBytes: number): Promise<number> {
  if (entry.localOffset + 30 > archiveBytes) throw new Error('invalid zip: local header out of range')
  const header = await readExact(handle, 30, entry.localOffset)
  if (header.readUInt32LE(0) !== LOCAL_HEADER_SIGNATURE) throw new Error('invalid zip: corrupted local header')
  const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
  if (start + entry.compressedBytes > archiveBytes) throw new Error('invalid zip: member data out of range')
  return start
}

/** 按 128 KiB 分块读取 [start, start+length)，最后一块标记 final。 */
async function streamRange(
  handle: FileHandle,
  start: number,
  length: number,
  onChunk: (chunk: Uint8Array, last: boolean) => void,
  signal?: AbortSignal,
): Promise<void> {
  const buffer = Buffer.allocUnsafe(Math.max(1, Math.min(length, CHUNK_BYTES)))
  let position = start
  let remaining = length
  do {
    if (signal?.aborted === true) throw new Error('extract aborted')
    const want = Math.min(buffer.length, remaining)
    const bytesRead = want === 0 ? 0 : (await handle.read(buffer, 0, want, position)).bytesRead
    if (bytesRead === 0 && remaining > 0) throw new Error('unexpected end of archive')
    onChunk(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead), remaining === bytesRead)
    remaining -= bytesRead
    position += bytesRead
  } while (remaining > 0)
}

/** 解一个成员并写盘：store 直接拷贝，deflate 交给 Inflate（长度已知，不做签名扫描）。 */
async function extractEntry(
  handle: FileHandle,
  entry: CentralEntry,
  archiveBytes: number,
  target: string,
  budget: { expanded: number },
  maxExpanded: number,
  signal?: AbortSignal,
): Promise<number> {
  const start = await entryDataStart(handle, entry, archiveBytes)
  const fd = openSync(target, 'w', 0o600)
  let written = 0
  const accept = (data: Uint8Array): void => {
    if (data.byteLength === 0) return
    budget.expanded += data.byteLength
    if (budget.expanded > maxExpanded) throw new Error('expanded size exceeds limit')
    written += data.byteLength
    writeSync(fd, data)
  }
  try {
    if (entry.compression === 0) {
      await streamRange(handle, start, entry.compressedBytes, (chunk) => accept(chunk), signal)
    } else {
      const inflate = new Inflate((data: Uint8Array) => accept(data))
      await streamRange(handle, start, entry.compressedBytes, (chunk, last) => inflate.push(chunk, last), signal)
    }
  } finally {
    closeSync(fd)
  }
  return written
}

/**
 * 把临时 .zip 文件解到 directory。
 *
 * 成员边界一律取自中央目录（偏移 + 压缩长度），逐个成员精确读取并同步写盘，
 * 内存占用恒等于单个 chunk；每个成员之间交还事件循环，长任务不会把 Host
 * 完全卡死。相比扫描 PK 签名的流式 Unzip，这里不会被 stored 块里的内层 ZIP
 * 头干扰（见文件头注释）。
 */
export async function extractZipTo(
  archivePath: string,
  directory: string,
  options: { signal?: AbortSignal; maxExpandedBytes?: number; maxMembers?: number } = {},
): Promise<ExtractResult> {
  const maxExpanded = options.maxExpandedBytes ?? LIMITS.maxExpandedBytes
  const maxMembers = options.maxMembers ?? LIMITS.maxFileCount + 200
  mkdirSync(directory, { recursive: true, mode: 0o700 })

  const handle = await open(archivePath, 'r')
  try {
    const { size: archiveBytes } = await handle.stat()
    const entries = await readCentralDirectory(handle, archiveBytes)
    const rawNames: string[] = []
    const bytesByName = new Map<string, number>()
    const budget = { expanded: 0 }

    for (const entry of entries) {
      if (options.signal?.aborted === true) throw new Error('extract aborted')
      // 目录条目（标准 zip 工具会产生）不落文件，也不参与顶层包装目录判定。
      if (entry.name.endsWith('/')) continue
      const checked = checkMember(entry.name)
      if (!checked.safe) throw new Error(`unsafe member: ${entry.name} (${checked.reason ?? 'unknown'})`)
      if (entry.compression !== 0 && entry.compression !== 8) {
        throw new Error(`unsupported compression: ${entry.compression}`)
      }
      if (rawNames.length >= maxMembers) throw new Error('too many members')
      const name = checked.normalized
      rawNames.push(name)
      const written = await extractEntry(
        handle, entry, archiveBytes, joinMember(directory, name), budget, maxExpanded, options.signal,
      )
      if (written !== entry.plainBytes) throw new Error(`member size mismatch: ${name}`)
      bytesByName.set(name, written)
    }

    const { prefix } = stripCommonWrapper(rawNames)
    const wrapper = prefix.endsWith('/') ? prefix.slice(0, -1) : ''
    const members = new Map<string, number>()
    for (const [name, bytes] of bytesByName) {
      members.set(wrapper !== '' && name.startsWith(prefix) ? name.slice(prefix.length) : name, bytes)
    }
    return { members, wrapper }
  } finally {
    await handle.close()
  }
}

/** 成员名 → 临时目录内的本机绝对路径；同时创建父目录。用 path.join 转成本机分隔符（Windows/Linux 一致）。 */
export function joinMember(directory: string, member: string): string {
  const segments = member.split('/')
  const filename = segments.pop() ?? ''
  const parent = segments.length > 0 ? join(directory, ...segments) : directory
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  return join(parent, filename)
}

/** 读取解包目录内某个成员的本机路径。 */
export function memberPath(directory: string, wrapper: string, name: string): string {
  const prefix = wrapper !== '' ? wrapper.split('/') : []
  return join(directory, ...prefix, ...name.split('/'))
}

/** 分块读取本机文件，交给 ZIP 流式写入。 */
export async function* streamFile(path: string): AsyncGenerator<Uint8Array> {
  const stream = createReadStream(path, { highWaterMark: 128 * 1024 })
  for await (const chunk of stream) yield chunk as Uint8Array
}
