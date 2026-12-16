/**
 * 用户画像云端同步常量。
 *
 * 后台路径缺省值可由载体配置覆盖；信封/鉴权与云端资料库完全共用 workdshBackend，
 * 这里只声明相对路径、上限与错误码，不接触后台地址与 JWT。
 */

/** 后台接口路径缺省值；部署可通过 workdsh-app.json 的 server 段覆盖。 */
export interface ProfileSyncPaths {
  /** multipart 上传 USER.md。 */
  readonly upload: string
  /** 下载当前登录名的 USER.md。 */
  readonly download: string
}

export const PROFILE_SYNC_DEFAULT_PATHS: ProfileSyncPaths = {
  upload: '/profileMemory/aiClientProfileMemory/client/upload',
  download: '/profileMemory/aiClientProfileMemory/client/download',
}

/** Host 路由：渲染层只连这里；本期无需界面，但保留可观测与手动触发入口。 */
export const PROFILE_SYNC_PATH = '/api/workdsh-profile-sync'

/** 本地用户画像文件名与数据源文件名（由官方 dsh-mnemon 定义，不得改名）。 */
export const USER_MARKDOWN_FILE = 'USER.md'
export const MEMORIES_FILE = 'memories.json'
export const RUNTIME_DIRECTORY = 'runtime'

/** 条目分隔符，与官方 dsh-mnemon 的 RUNTIME_ENTRY_DELIMITER 一致。 */
export const ENTRY_DELIMITER = '\n§\n'
/** 单条 content 的 UTF-8 上限，与官方 parseEntry 一致。 */
export const ENTRY_MAX_BYTES = 8192
/** 上传文件上限：用户画像远小于云端资料库的 200 MiB。 */
export const PROFILE_MAX_BYTES = 1024 * 1024

/** 只有账号登录模式启用同步；标识与 identity-account 提供方一致。 */
export const PROFILE_SYNC_ACCOUNT_PROVIDER = 'workdsh-account-member'

/** 下载+回写的串行键前缀，避免与云端资料库状态冲突。 */
export const PROFILE_SYNC_STATE_SCOPE = 'workdsh.profileSync'

/** 后台重连与启动延迟：登录时 identity 与后台绑定可能尚未就绪，退避重试。 */
export const INITIAL_PULL_DELAY_MS = 1_500
export const PULL_RETRY_MS = 5_000
export const PULL_MAX_ATTEMPTS = 3

/** 文件变更去抖窗口：官方运行时用「临时文件 + rename」写入，一次保存会触发多个事件。 */
export const WATCH_DEBOUNCE_MS = 400

export interface ProfileSyncOptions {
  /** 覆盖后台接口路径（相对 workdshBackend 的 baseUrl）。 */
  readonly paths?: Partial<ProfileSyncPaths>
  /** 覆盖官方运行时数据目录（默认取 MNEMON_DATA_DIR 或 ~/.mnemon）。 */
  readonly dataDir?: string
  /** 直接覆盖 USER.md 的绝对路径，优先级高于 dataDir。用于自定义 storageScope。 */
  readonly userMdPath?: string
  /** 关闭启动时的自动下载（测试用）。 */
  readonly disableAutoPull?: boolean
}
