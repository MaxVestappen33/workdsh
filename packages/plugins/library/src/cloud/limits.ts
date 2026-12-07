/**
 * 云端资料库一期第一版配额与接口路径。
 *
 * 配额目前按产品口径硬编码：单文件 200 MiB、单用户 1 GiB。
 * 后台接入后会通过接口下发真实配额，届时只需替换本文件的读取入口，
 * 界面与 Host 都从 {@link CLOUD_LIBRARY_LIMITS} 取值（`readCloudLibraryLimits` 预留）。
 */

export interface CloudLibraryLimits {
  /** 单个文件允许上传的最大字节数。 */
  readonly singleFileBytes: number
  /** 单账号允许占用的云端总字节数。 */
  readonly userTotalBytes: number
}

/** 硬编码配额：后台未实现前只用于禁用提示，最终仍以服务端校验为准。 */
export const CLOUD_LIBRARY_LIMITS: CloudLibraryLimits = {
  singleFileBytes: 200 * 1024 * 1024,
  userTotalBytes: 1024 * 1024 * 1024,
}

/**
 * 预留：后期改成后台接口读取配置时，从这里返回服务端配额。
 * 当前实现只返回硬编码值，调用方无需改动。
 */
export function readCloudLibraryLimits(): CloudLibraryLimits {
  return CLOUD_LIBRARY_LIMITS
}

/**
 * 分块大小。`workspaceFiles.readBytes` 的部署窗口上限默认是 2 MiB，
 * 读取窗口不能超过它，因此分块与窗口保持一致（不用 4 MiB）。
 */
export const CLOUD_LIBRARY_CHUNK_BYTES = 2 * 1024 * 1024

/**
 * 在线预览单文件上限。云端允许 200 MiB，但预览要把字节经 Host 转成 base64
 * 送进渲染层，超过该阈值只提供下载，避免大文件拖垮界面。
 */
export const CLOUD_PREVIEW_BYTES = 50 * 1024 * 1024

/** 后台接口路径缺省值；部署可通过 workdsh-app.json 的 server 段覆盖。 */
export interface CloudLibraryPaths {
  /** 单文件上传（multipart）；后台当前没有分片接口。 */
  readonly upload: string
}

export const CLOUD_LIBRARY_DEFAULT_PATHS: CloudLibraryPaths = {
  upload: '/resourceLibrary/aiClientResourceLibrary/client/upload',
}

/** Host 路由：渲染层只连这里，不接触后台地址与 JWT。 */
export const CLOUD_LIBRARY_PATH = '/api/workdsh-cloud-library'

/** 手动上传本地文件：请求体是原始字节流，文件名与类型放查询参数。 */
export const CLOUD_LIBRARY_UPLOAD_PATH = '/api/workdsh-cloud-library/upload'

/** 云端文件来源标记：对话页上传写 `chat`，资料库列表默认按 `library` 过滤。 */
export const CLOUD_RESOURCE_SOURCE_LIBRARY = 'library'
export const CLOUD_RESOURCE_SOURCE_CHAT = 'chat'

/** 云端资料库列表/重命名/删除/下载/配额接口路径。 */
export interface CloudResourcePaths {
  readonly list: string
  readonly rename: string
  readonly remove: string
  readonly check: string
  readonly batchDelete: string
  readonly presignedUrl: string
  readonly quota: string
}

export const CLOUD_RESOURCE_DEFAULT_PATHS: CloudResourcePaths = {
  list: '/resourceLibrary/aiClientResourceLibrary/client/page',
  rename: '/resourceLibrary/aiClientResourceLibrary/client/rename',
  remove: '/resourceLibrary/aiClientResourceLibrary/client/delete',
  check: '/resourceLibrary/aiClientResourceLibrary/client/check',
  batchDelete: '/resourceLibrary/aiClientResourceLibrary/client/batchDelete',
  presignedUrl: '/resourceLibrary/aiClientResourceLibrary/client/presignedUrl',
  quota: '/resourceLibrary/aiClientResourceLibrary/client/quota',
}

/** 当前项目只对账号登录模式开放；该标识来自账号身份提供方。 */
export const CLOUD_LIBRARY_ACCOUNT_PROVIDER = 'workdsh-account-member'

/** 常见扩展名的 MIME；未知类型交给后台按文件名判断。 */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.zip': 'application/zip',
}

export function cloudMediaType(name: string): string {
  const index = name.lastIndexOf('.')
  if (index < 0) return 'application/octet-stream'
  return MEDIA_TYPES[name.slice(index).toLowerCase()] ?? 'application/octet-stream'
}
