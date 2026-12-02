/** Host 与渲染层共享的云端资料库契约字段（仅类型，不引入任何运行时依赖）。 */

export interface CloudFileInfo {
  readonly name: string
  readonly size: number
  readonly version: string
}

export interface CloudStatusValue {
  /** 当前是否为账号登录模式；false 时界面不渲染任何入口。 */
  readonly enabled: boolean
  /** 后台绑定是否可用；false 时界面显示「未连接云端资料库」。 */
  readonly connected: boolean
  readonly uploaded: boolean
  /** 后台按 sha256 去重，文件已在云端。 */
  readonly already: boolean
  readonly overLimit: boolean
  readonly limitReason?: 'single' | 'total'
  /** 本账号已上传的总字节数（仅本机记录，最终配额以服务端为准）。 */
  readonly usedBytes: number
  readonly file?: CloudFileInfo
  readonly record?: { readonly fileId: string; readonly uploadedAt: string }
  readonly error?: { readonly code: string; readonly message: string }
}

export interface CloudStartValue {
  readonly jobId: string
}

export type CloudJobState = 'running' | 'done' | 'failed' | 'cancelled'
export type CloudJobStage = 'hashing' | 'uploading' | 'completing'

export interface CloudJobValue {
  readonly jobId: string
  readonly state: CloudJobState
  readonly stage: CloudJobStage
  readonly progress: number
  readonly uploadedBytes: number
  readonly totalBytes: number
  readonly fileId?: string
  readonly already?: boolean
  readonly error?: { readonly code: string; readonly message: string }
}

export interface CloudCancelValue {
  readonly cancelled: true
}

/** 云端文件来源：资料库列表默认只看 `library`；对话页上传标记为 `chat`。 */
export type CloudResourceSource = 'library' | 'chat'
/** 列表筛选：`all` 表示不按来源过滤。 */
export type CloudResourceSourceFilter = CloudResourceSource | 'all'
/** 后台排序字段：文件大小 / 上传时间。 */
export type CloudResourceSortField = 'fileSize' | 'createTime'
/** 排序方向。 */
export type CloudResourceSortOrder = 'asc' | 'desc'

/** 云端资料库中的一条文件记录。 */
export interface CloudResourceFile {
  readonly fileId: string
  readonly name: string
  readonly size: number
  readonly mimeType: string
  /** ISO 时间；后台未提供时为空字符串，界面显示“—”。 */
  readonly uploadedAt: string
  readonly source: CloudResourceSource
}

export interface CloudResourceListValue {
  /** 当前是否为账号登录模式；false 时整个云端资料库不可用。 */
  readonly enabled: boolean
  /** 后台绑定是否可用；false 时界面显示「未连接云端资料库」。 */
  readonly connected: boolean
  readonly items: readonly CloudResourceFile[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export interface CloudResourceQuotaValue {
  readonly enabled: boolean
  readonly connected: boolean
  /** 账号总配额（字节）；后台未下发时回退到内置 1 GiB。 */
  readonly limitBytes: number
  readonly usedBytes: number
}

/** 手动上传一个本地文件后的结果。 */
export interface CloudResourceUploadValue {
  readonly fileId: string
  /** 后台按内容去重，文件已在云端。 */
  readonly already?: boolean
}

/** 批量校验 fileId 是否仍存在；`missing` 是后台明确判定已不存在的 fileId。 */
export interface CloudResourceCheckValue {
  readonly missing: readonly string[]
}

/** 批量删除结果：成功条数与失败明细。 */
export interface CloudResourceBatchDeleteValue {
  readonly deleted: number
  readonly failed: readonly { readonly fileId: string; readonly message: string }[]
}
