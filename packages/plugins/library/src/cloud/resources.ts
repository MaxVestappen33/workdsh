/**
 * 云端资料库列表/配额的响应归一化。
 *
 * 后台字段命名未最终冻结，这里集中兼容常见写法；渲染层与 Host 都只依赖归一化后的
 * `CloudResourceFile` / 配额结构，后台调整字段时只改本文件。
 */
import type {
  CloudResourceFile, CloudResourceSortField, CloudResourceSortOrder, CloudResourceSource, CloudResourceSourceFilter,
} from './contract.js'

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const nonNegative = (value: unknown): number | undefined => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined
}

/** 来源只认 `chat`，其余一律按资料库文件处理，避免后台新增来源时误标。 */
export function normalizeResourceSource(value: unknown): CloudResourceSource {
  return typeof value === 'string' && value.trim().toLowerCase() === 'chat' ? 'chat' : 'library'
}

/** 渲染层筛选值：`all` 与 `chat` 保留，其余回到默认的 `library`。 */
export function normalizeResourceSourceFilter(value: unknown): CloudResourceSourceFilter {
  if (value === 'all') return 'all'
  if (typeof value === 'string' && value.trim().toLowerCase() === 'chat') return 'chat'
  return 'library'
}

/** 后台排序字段：只认 `fileSize` / `createTime`，其余视为不排序（由后台默认）。 */
export function normalizeResourceSortField(value: unknown): CloudResourceSortField | undefined {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (normalized === 'filesize' || normalized === 'size') return 'fileSize'
  if (normalized === 'createtime' || normalized === 'uploadedat' || normalized === 'time') return 'createTime'
  return undefined
}

/** 排序方向：只认 `asc` / `desc`。 */
export function normalizeResourceSortOrder(value: unknown): CloudResourceSortOrder | undefined {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return normalized === 'asc' || normalized === 'desc' ? normalized : undefined
}

/** 单条记录归一化；缺少 fileId 或名称时丢弃，绝不补假数据。 */
export function parseCloudResourceFile(value: unknown): CloudResourceFile | undefined {
  const row = record(value)
  if (!row) return undefined
  const fileId = text(row.fileId) ?? text(row.id) ?? text(row.resourceId)
  const name = text(row.name) ?? text(row.fileName) ?? text(row.originalName) ?? text(row.title)
  if (!fileId || !name) return undefined
  return {
    fileId,
    name,
    size: nonNegative(row.size) ?? nonNegative(row.fileSize) ?? nonNegative(row.bytes) ?? 0,
    mimeType: text(row.mimeType) ?? text(row.contentType) ?? text(row.fileType) ?? text(row.type) ?? 'application/octet-stream',
    uploadedAt: text(row.uploadedAt) ?? text(row.uploadTime) ?? text(row.createTime) ?? text(row.createdAt) ?? '',
    source: normalizeResourceSource(row.source),
  }
}

/** 列表响应既可能是数组，也可能是 `{ items/records/list/rows, total }` 包裹。 */
export function parseCloudResourcePage(result: unknown): { items: CloudResourceFile[]; total: number } {
  const container = record(result)
  const rows = Array.isArray(result)
    ? result
    : [container?.items, container?.records, container?.list, container?.rows].find(Array.isArray) ?? []
  const items = rows
    .map(row => parseCloudResourceFile(row))
    .filter((row): row is CloudResourceFile => row !== undefined)
  const total = nonNegative(container?.total) ?? nonNegative(container?.totalCount) ?? nonNegative(container?.count) ?? items.length
  return { items, total }
}

/** 配额响应：缺字段返回 undefined，由调用方回退到内置配额。 */
export function parseCloudResourceQuota(result: unknown): { limitBytes?: number; usedBytes?: number } {
  const row = record(result)
  if (!row) return {}
  const limitBytes = nonNegative(row.limitBytes) ?? nonNegative(row.totalBytes) ?? nonNegative(row.totalQuota)
    ?? nonNegative(row.quotaBytes) ?? nonNegative(row.totalSpace) ?? nonNegative(row.limit)
  const remaining = nonNegative(row.remainingBytes) ?? nonNegative(row.remainBytes) ?? nonNegative(row.remaining)
    ?? nonNegative(row.remain) ?? nonNegative(row.freeBytes) ?? nonNegative(row.freeSpace)
  const usedBytes = nonNegative(row.usedBytes) ?? nonNegative(row.usedQuota) ?? nonNegative(row.usedSpace)
    ?? nonNegative(row.used) ?? nonNegative(row.usage)
    ?? (limitBytes !== undefined && remaining !== undefined ? Math.max(0, limitBytes - remaining) : undefined)
  return { ...(limitBytes === undefined ? {} : { limitBytes }), ...(usedBytes === undefined ? {} : { usedBytes }) }
}

/**
 * 下载地址归一化：只接受 http/https 绝对地址。
 * 裸 JWT 不出 Host，这里返回的是后台生成的短期签名地址。
 */
export function parseCloudResourceUrl(result: unknown): string | undefined {
  const raw = typeof result === 'string' ? result : text(record(result)?.url) ?? text(record(result)?.presignedUrl) ?? text(record(result)?.downloadUrl)
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

/** 从数组或对象列表中取出 fileId 字符串。 */
const idsOf = (value: unknown): string[] => Array.isArray(value)
  ? value.flatMap(item => {
      if (typeof item === 'string' && item.trim()) return [item.trim()]
      const row = record(item)
      const id = text(row?.fileId) ?? text(row?.id)
      return id ? [id] : []
    })
  : []

/**
 * `/client/check` 响应归一化。
 *
 * 只在后台明确给出「缺失列表」或「存在列表/布尔状态」时才返回 missing；
 * 无法识别的回包一律当作全部存在，避免接口升级前误把已上传文件重置。
 */
export function parseCloudResourceCheck(result: unknown, fileIds: readonly string[]): { missing: string[] } {
  const requested = new Set(fileIds)
  const row = record(result)
  for (const raw of [row?.missingIds, row?.notExistIds, row?.notExists, row?.missing]) {
    if (raw === undefined) continue
    const missing = idsOf(raw).filter(id => requested.has(id))
    if (missing.length > 0) return { missing }
  }
  if (Array.isArray(result)) {
    const existing = new Set<string>()
    const missing: string[] = []
    for (const item of result) {
      if (typeof item === 'string' && item.trim()) { existing.add(item.trim()); continue }
      const itemRow = record(item)
      const id = text(itemRow?.fileId) ?? text(itemRow?.id)
      if (!id) continue
      const exists = itemRow?.exists ?? itemRow?.exist ?? itemRow?.available ?? itemRow?.uploaded
      if (exists === false) { if (requested.has(id)) missing.push(id) }
      else existing.add(id)
    }
    if (missing.length > 0) return { missing }
    if (existing.size > 0) return { missing: fileIds.filter(id => !existing.has(id)) }
    return { missing: [] }
  }
  for (const raw of [row?.existingIds, row?.existIds, row?.fileIds, row?.ids]) {
    if (!Array.isArray(raw)) continue
    const existing = new Set(idsOf(raw))
    return { missing: fileIds.filter(id => !existing.has(id)) }
  }
  return { missing: [] }
}

/** `/client/batchDelete` 响应归一化：成功条数 + 失败明细。 */
export function parseCloudResourceBatchDelete(result: unknown, fileIds: readonly string[]): {
  deleted: number
  failed: { fileId: string; message: string }[]
} {
  const row = record(result)
  const failed: { fileId: string; message: string }[] = []
  const failedRaw = row?.failed ?? row?.failures ?? row?.failedList
  if (Array.isArray(failedRaw)) {
    for (const item of failedRaw) {
      if (typeof item === 'string') { failed.push({ fileId: item, message: '删除失败。' }); continue }
      const itemRow = record(item)
      const id = text(itemRow?.fileId) ?? text(itemRow?.id)
      if (!id) continue
      failed.push({ fileId: id, message: text(itemRow?.message) ?? text(itemRow?.reason) ?? text(itemRow?.error) ?? '删除失败。' })
    }
  } else if (Array.isArray(result)) {
    // 数组结果按「删除成功的 fileId 列表」处理。
    const deleted = new Set(idsOf(result))
    for (const id of fileIds) if (!deleted.has(id)) failed.push({ fileId: id, message: '删除失败。' })
    return { deleted: deleted.size, failed }
  }
  const count = nonNegative(row?.deleted) ?? nonNegative(row?.successCount) ?? nonNegative(row?.count)
  const deleted = count === undefined ? Math.max(0, fileIds.length - failed.length) : Math.min(fileIds.length, count)
  return { deleted, failed }
}
