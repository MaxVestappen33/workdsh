/** 从官方动作地址里解析会话事件坐标，并统一云端资料库的错误码与文案。 */

export interface PresentedCoordinates {
  readonly sessionId: string
  readonly seq: number
  readonly index: number
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u

/**
 * `actionUrl` 形如 `api/present.open?sessionId=…&seq=…&index=…`（文档相对路由）。
 * 只接受 present.open 与合法坐标，其余一律拒绝，避免把任意 URL 当成文件来源。
 */
export function parsePresentedActionUrl(value: unknown): PresentedCoordinates | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return undefined
  let url: URL
  try { url = new URL(value, 'http://workdsh.invalid') } catch { return undefined }
  if (!/\/present\.open$/u.test(url.pathname)) return undefined
  const sessionId = url.searchParams.get('sessionId') ?? ''
  if (!SESSION_ID.test(sessionId)) return undefined
  const seq = nonNegativeInteger(url.searchParams.get('seq'))
  const index = nonNegativeInteger(url.searchParams.get('index'))
  if (seq === undefined || index === undefined) return undefined
  return { sessionId, seq, index }
}

function nonNegativeInteger(value: string | null): number | undefined {
  if (value === null || !/^\d{1,12}$/u.test(value)) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

export interface CloudError {
  readonly code: string
  readonly message: string
}

const MESSAGES: Readonly<Record<string, string>> = {
  'cloud/invalid-request': '云端资料库请求无效。',
  'cloud/not-ready': '会话文件服务尚未就绪，请稍后重试。',
  'cloud/file-not-found': '找不到这次产物对应的文件，可能已被移动或删除。',
  'cloud/file-changed': '文件在上传过程中发生变化，请重试。',
  'cloud/file-empty': '文件为空，无法上传。',
  'cloud/file-too-large': '文件超过单个 200MB 的限制，不能上传。',
  'cloud/quota-exceeded': '云端空间不足，请清理后重试。',
  'cloud/backend-unavailable': '未连接云端资料库，请确认后台地址与登录状态。',
  'cloud/backend-unreachable': '无法连接云端资料库，请检查网络后重试。',
  'cloud/backend-unauthorized': '登录已过期，请重新登录后再上传。',
  'cloud/backend-response-invalid': '云端资料库返回的数据无法识别，请稍后重试。',
  'cloud/resource-not-found': '云端文件不存在或已被删除，请刷新列表后重试。',
  'cloud/preview-too-large': '文件超过 50MB，暂不支持在线预览，请下载后查看。',
  'cloud/unsupported-preview': '该类型暂不支持文本预览，请下载后查看。',
  'library/invalid-docx': 'Word 文档解析失败，请下载后查看。',
  'library/invalid-pptx': 'PPT 解析失败，请下载后查看。',
  'library/invalid-xlsx': 'Excel 解析失败，请下载后查看。',
  'library/invalid-office-file': 'Office 文件解析失败，请下载后查看。',
  'cloud/disabled': '当前登录模式不支持云端资料库。',
  'cloud/job-not-found': '上传任务不存在或已结束。',
  'cloud/cancelled': '上传已取消。',
  'cloud/internal': '云端资料库操作失败。',
}

/** 把任意异常归类成可展示的云端错误；后台原文 message 优先透传。 */
export function mapCloudError(cause: unknown): CloudError {
  const raw = cause instanceof Error ? cause.message : ''
  const causeCode = typeof (cause as { code?: unknown } | undefined)?.code === 'string'
    ? (cause as { code: string }).code
    : ''
  if (causeCode === 'backend/unavailable') return { code: 'cloud/backend-unavailable', message: MESSAGES['cloud/backend-unavailable']! }
  if (causeCode === 'backend/unreachable') return { code: 'cloud/backend-unreachable', message: MESSAGES['cloud/backend-unreachable']! }
  if (causeCode === 'backend/unauthorized') return { code: 'cloud/backend-unauthorized', message: MESSAGES['cloud/backend-unauthorized']! }
  if (causeCode === 'backend/response-invalid' || causeCode === 'backend/path-invalid' || causeCode === 'backend/address-invalid' || causeCode === 'backend/authority-invalid') {
    return { code: 'cloud/backend-response-invalid', message: MESSAGES['cloud/backend-response-invalid']! }
  }
  // backend/rejected 的 message 是后台中文原文，原样展示。
  if (causeCode === 'backend/rejected' && raw) return { code: 'cloud/backend-rejected', message: raw }
  // 官方会话事件/工作区文件错误：会话事件或产物文件已不存在、移出工作区时，按产物文件缺失展示。
  if (causeCode === 'SESSION_QUERY_EVENT_NOT_FOUND' || causeCode === 'SESSION_QUERY_SESSION_NOT_FOUND'
    || causeCode === 'workspace-file/not-found' || causeCode === 'workspace-file/not-regular-file'
    || causeCode === 'workspace-file/outside-workspace' || causeCode === 'workspace-file/host-not-authorized') {
    return { code: 'cloud/file-not-found', message: MESSAGES['cloud/file-not-found']! }
  }
  const code = raw.startsWith('cloud/') && MESSAGES[raw] ? raw : 'cloud/internal'
  return { code, message: MESSAGES[code] ?? MESSAGES['cloud/internal']! }
}

/** 路由层 HTTP 状态：认证与未连接属于可重试/需重新登录，其余按请求错误处理。 */
export function cloudErrorStatus(code: string): number {
  if (code === 'cloud/backend-unauthorized') return 401
  if (code === 'cloud/backend-unavailable') return 503
  if (code === 'cloud/internal') return 500
  return 400
}

/**
 * 是否属于「未连接」：无后台绑定或网络不可达。
 * 列表/配额据此整块置灰，而不是把网络错误当成普通接口失败。
 */
export function isCloudDisconnected(cause: unknown): boolean {
  const code = mapCloudError(cause).code
  return code === 'cloud/backend-unavailable' || code === 'cloud/backend-unreachable'
}
