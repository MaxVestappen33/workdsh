/**
 * 后台响应解析。
 *
 * workdshBackend（packages/providers/backend-channel）已经解开 { code, message, result }
 * 信封：code !== 200 会抛 BackendRequestError，成功时直接返回 result。因此本层只解析
 * 「已解封的 result」，不再重复判断 code。
 *
 * 「云端暂无画像」由后台用 code 200 + result=null 表示（否则会被通道归为通用失败），
 * 客户端据此保留本地文件、不报错。
 */

export type ProfileSyncError =
  | 'profile-sync/disabled'
  | 'profile-sync/backend-unavailable'
  | 'profile-sync/not-ready'
  | 'profile-sync/invalid-request'
  | 'profile-sync/invalid-content'
  | 'profile-sync/too-large'
  | 'profile-sync/not-found'
  | 'profile-sync/rejected'
  | 'profile-sync/response-invalid'

export class ProfileSyncRequestError extends Error {
  constructor(readonly code: ProfileSyncError, message: string) {
    super(message)
    this.name = 'ProfileSyncRequestError'
  }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined

export interface UploadResult {
  readonly sha256: string
  readonly updatedAt: string
  readonly already: boolean
}

/** 上传回包（已解封的 result）：拿到 sha256 与更新时间即可；already 缺省为 false。 */
export function parseUploadResult(result: unknown): UploadResult {
  const box = record(result)
  const sha256 = text(box?.sha256)
  const updatedAt = text(box?.updatedAt)
  if (!sha256 || !updatedAt) throw new ProfileSyncRequestError('profile-sync/response-invalid', '用户画像上传回包缺少校验信息。')
  return { sha256, updatedAt, already: box?.already === true }
}

export interface DownloadResult {
  /** USER.md 全文 UTF-8。 */
  readonly content: string
  readonly sha256: string
  readonly updatedAt: string
}

/**
 * 下载回包（已解封的 result）：
 * - result 为 null/undefined → 云端无对象，抛 not-found，调用方保留本地画像；
 * - result 缺 content/sha256/updatedAt → 回包非法。
 */
export function parseDownloadResult(result: unknown): DownloadResult {
  if (result === null || result === undefined)
    throw new ProfileSyncRequestError('profile-sync/not-found', '云端暂无用户画像。')
  const box = record(result)
  const content = box?.content
  const sha256 = text(box?.sha256)
  const updatedAt = text(box?.updatedAt)
  if (typeof content !== 'string' || content === '' || !sha256 || !updatedAt)
    throw new ProfileSyncRequestError('profile-sync/response-invalid', '用户画像下载回包内容不完整。')
  return { content, sha256, updatedAt }
}
