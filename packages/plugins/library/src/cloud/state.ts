import { createHash } from 'node:crypto'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const id = z.string().min(1).max(256)
const sha = z.string().regex(/^[a-f0-9]{64}$/u)

/** 一条已上传记录：按「绝对路径 + 大小 + 版本」定位，内容摘要只用于展示与去重核对。 */
const uploadedRecord = z.object({
  name: z.string().min(1).max(512),
  absolutePath: z.string().min(1).max(4096),
  size: z.number().int().nonnegative(),
  version: z.string().min(1).max(512),
  sha256: sha,
  fileId: id,
  uploadedAt: z.string().datetime(),
  /** 后台按 sha256 命中去重（云端已有）时为 true。 */
  already: z.boolean(),
})

export const cloudLibraryStateSchema = z.object({
  schemaVersion: z.literal(1),
  organizationId: id,
  principalId: id,
  records: z.record(sha, uploadedRecord).default({}),
})

export type CloudLibraryState = z.infer<typeof cloudLibraryStateSchema>

export const cloudLibraryDomainSpec = defineDomain({
  name: 'workdsh_cloud_library',
  version: 1,
  layout: 'per-record',
  tables: { states: domainTable<string, CloudLibraryState>(cloudLibraryStateSchema) },
})

/** 与资料库一致：账号状态按组织 + 用户隔离。 */
export const cloudLibraryStateKey = (organizationId: string, principalId: string): string =>
  `${organizationId}_${principalId}`.replace(/[^a-zA-Z0-9_-]+/gu, '-').slice(0, 240)

/** 记录键只由文件坐标决定；文件变化（版本不同）会得到新的键，旧记录自然失效。 */
export const cloudLibraryRecordKey = (absolutePath: string, size: number, version: string): string =>
  createHash('sha256').update(`${absolutePath}\u0000${size}\u0000${version}`).digest('hex')

export const cloudLibraryUsedBytes = (state: CloudLibraryState): number =>
  Object.values(state.records).reduce((total, record) => total + record.size, 0)
