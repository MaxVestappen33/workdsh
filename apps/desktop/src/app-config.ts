/** Carrier appearance and backend-platform server configuration. Independent of deployment-config. */
import { existsSync, readFileSync } from 'node:fs'
import { join, isAbsolute, resolve, dirname } from 'node:path'

export const APP_CONFIG_FILENAME = 'workdsh-app.json'

/**
 * 运行环境。仅 dev 打开调试日志（Host 出站 HTTP、Host 原始输出落盘），
 * prod 下这些日志完全不产生，避免内网机器长期写入敏感数据。
 */
export type AppEnvironment = 'dev' | 'prod'

/** Splash screen copy. All fields are user-editable without repackaging. */
export interface SplashCopy {
  /** Big cent title. */
  title: string
  /** Subtitle below the title. */
  subtitle: string
}

/** 后台管理平台（服务器）API 配置：登录、退出等接口都挂在这个地址下。 */
export interface ServerConfig {
  /** API 根地址，例如 http://localhost:18080/ytsj-ai */
  baseUrl: string
  /** Relative login path. */
  loginPath: string
  /** Relative logout path. */
  logoutPath: string
  /** 会话校验 + 用户信息刷新接口路径（账号模式运行中轮询）。 */
  mePath: string
  /**
   * 积分使用情况：Higress consumer 用量接口。
   * 路径以 // 开头是网关要求，必须原样拼在 baseUrl 后，不能按普通相对路径规整。
   */
  pointsUsagePath: string
  /** 运行中后台校验的轮询间隔（秒）。 */
  syncIntervalSeconds: number
  /** MCP 市场：列表接口路径。 */
  mcpMarketListPath: string
  /** MCP 上架申请：我的申请列表接口路径（与技能 queryMyListingSkillList 对称）。 */
  mcpListingListPath: string
  /** MCP 上架申请：提交接口路径（创建草稿并提交审批）。 */
  mcpListingSubmitPath: string
  /** MCP 上架申请：撤回待审批单。 */
  mcpListingWithdrawPath: string
  /** MCP 上架申请：对已有档案再次提交审批。 */
  mcpListingRelistPath: string
  /** MCP 上架申请：删除草稿 / 已驳回 / 已下架档案。 */
  mcpListingDeletePath: string
  /** MCP 上架申请：下架已上架档案。 */
  mcpListingOfflinePath: string
  /** 资产授权申请：提交接口路径。 */
  assetApplyPath: string
  /** 资产授权申请：按资产撤回待审批单。 */
  assetWithdrawApplyPath: string
  /** 市场业务场景字典：MCP 与技能市场共用（后台已合并为同一个接口）。 */
  bizSceneListPath: string
  /** 技能市场：已授权技能列表接口路径。 */
  skillMarketListPath: string
  /** 资产操作记录：安装/卸载完成后实时上报一条事件（技能与 MCP 共用）。 */
  assetOperationReportPath: string
  /** 技能上架申请：提交接口路径。 */
  skillListingSubmitPath: string
  /** 技能上架申请：我的申请列表接口路径。 */
  skillListingListPath: string
  /** 技能上架申请：撤回待审批单。 */
  skillListingWithdrawPath: string
  /** 技能上架申请：对已有档案再次提交审批。 */
  skillListingRelistPath: string
  /** 技能上架申请：删除草稿 / 已驳回 / 已下架档案。 */
  skillListingDeletePath: string
  /** 技能上架申请：下架已上架档案。 */
  skillListingOfflinePath: string
  /** 技能上架申请：来源节点列表接口路径。 */
  skillListingNodePath: string
  /** 技能上架申请：业务场景树接口路径。 */
  skillListingScenePath: string
  /** 通用字典前缀：实际请求为 `${skillDictPath}/{dictCode}`。 */
  skillDictPath: string
  /** 通用文件上传接口路径（multipart，免签）。 */
  skillUploadPath: string
  /** 模型市场：已授权模型列表接口路径。 */
  modelMarketListPath: string
  /** 专家市场：已授权专家（个人）列表接口路径。 */
  expertMarketAgentListPath: string
  /** 专家市场：已授权专家团列表接口路径。 */
  expertMarketTeamListPath: string
  /** 专家上架申请：我的申请列表（个人专家）接口路径。 */
  expertMyListingAgentPath: string
  /** 专家上架申请：我的申请列表（专家团）接口路径。 */
  expertMyListingTeamPath: string
  /** 专家上架申请：提交（个人专家）接口路径。 */
  expertListingSubmitAgentPath: string
  /** 专家上架申请：提交（专家团）接口路径。 */
  expertListingSubmitTeamPath: string
  /** 专家上架申请：撤回（个人专家）接口路径。 */
  expertListingWithdrawAgentPath: string
  /** 专家上架申请：撤回（专家团）接口路径。 */
  expertListingWithdrawTeamPath: string
  /** 专家上架申请：再次申请（个人专家）接口路径。 */
  expertListingRelistAgentPath: string
  /** 专家上架申请：再次申请（专家团）接口路径。 */
  expertListingRelistTeamPath: string
  /** 专家上架申请：删除档案（个人专家）接口路径。 */
  expertListingDeleteAgentPath: string
  /** 专家上架申请：删除档案（专家团）接口路径。 */
  expertListingDeleteTeamPath: string
  /** 专家上架申请：下架（个人专家）接口路径。 */
  expertListingOfflineAgentPath: string
  /** 专家上架申请：下架（专家团）接口路径。 */
  expertListingOfflineTeamPath: string
  /** 用户反馈：新增接口路径（提交分类与详情）。 */
  feedbackAddPath: string
  /** 授权提示词列表接口路径（会话输入框「提示词」入口）。 */
  promptListPath: string
  /** 授权知识库列表接口路径（会话输入框「知识库」入口）。 */
  knowledgeListPath: string
  /** 正在使用的客户端发布接口路径（相对 baseUrl）。 */
  latestVersionPath: string
  /** 后台管理系统单点登录地址（不含查询参数），客户端跳转时追加 `?params=`。 */
  adminSsoUrl: string
  /** 生成单点登录加密参数的接口路径（相对 baseUrl）。 */
  adminSsoParamsPath: string
  /** 资产闸门：后台闸门策略接口路径。 */
  assetGatePolicyPath: string
  /** 资产闸门：授权快照接口路径（可带 revision 查询参数命中）。 */
  assetGateSnapshotPath: string
  /** 资产闸门：审计上报接口路径。 */
  assetGateReportPath: string
  /** 资产签名：查询资产签名（envelope）接口路径。 */
  assetGateSignaturePath: string
  /** 云端资料库：单文件上传（multipart；后台没有分片接口）。 */
  cloudLibraryUploadPath: string
  /** 云端资料库：云端文件列表。 */
  resourceLibraryListPath: string
  /** 云端资料库：重命名云端文件。 */
  resourceLibraryRenamePath: string
  /** 云端资料库：删除云端文件。 */
  resourceLibraryDeletePath: string
  /** 云端资料库：获取下载签名地址。 */
  resourceLibraryPresignedUrlPath: string
  /** 云端资料库：查询配额与已用空间。 */
  resourceLibraryQuotaPath: string
  /** 桌面端工作区与会话登记：登录后上报、地址调整与新增会话同步。 */
  clientWorkspaceSyncPath: string
  /** 账户管理：查询/保存个人信息（姓名、部门、身份证号、联系电话）。 */
  accountProfilePath: string
  /** 账户管理：修改登录密码。 */
  accountChangePasswordPath: string
  /** 发布记录中的应用标识，与服务端表 app_id 对应。 */
  appId: string
  /** 自动检查更新的间隔（分钟），默认 360。 */
  updateCheckIntervalMinutes: number
  /** 是否启用客户端在线更新；默认启用。 */
  updateEnabled: boolean
  /** 内网 npm registry 基址（Sonatype Nexus），用于离线安装基于 stdio 的 npm MCP；未配置表示该部署不支持本机包安装。 */
  mcpPackageRegistry?: string
}

export interface FeatureFlags {
  /** 云端资料库入口（结果物卡片上传与「本次产物」上传工具条）；仅莱阳交付包开启，默认关闭。 */
  cloudLibrary: boolean
}

export interface AppConfig {
  /** Path of the general PNG logo. Absolute, or relative to the config file that declared it. */
  logo: string
  /** 运行环境开关：dev 打开调试日志，默认 prod。 */
  environment: AppEnvironment
  splash: SplashCopy
  server: ServerConfig
  features: FeatureFlags
}

/** Per-page logo fields. Each page-specific logo falls back to the general `logo`. */
type LogoField = 'logo' | 'loginLogo' | 'splashLogo'

/** A config file that has been read and validated, with the directory its paths resolve against. */
interface ConfigSource {
  parsed: PartialAppConfig
  dir: string
}

/**
 * 代码内置的缺省值，也是接口路径的唯一维护点：随包 workdsh-app.json 只保留部署差异
 * 与运维可调项（appId、会话校验间隔、在线更新开关），不再重复声明与这里相同的接口路径
 * （由 tests/app-config.spec.ts 锁定）。
 */
export const APP_CONFIG_DEFAULTS: AppConfig = {
  logo: 'logo.png',
  environment: 'prod',
  splash: {
    title: '环境准备中',
    subtitle: '正在准备好您的工作区，请稍候...',
  },
  // 云端资料库仅对莱阳交付包开放；默认关闭，确保其它环境不显示上传入口。
  features: { cloudLibrary: false },
  server: {
    /** 版本发布记录中的应用标识（后台表 app_id）：决定向后台查询哪一条客户端发布记录。 */
    appId: 'police-assistant',
    /** 后台管理平台根地址；运行时还会被 WORKDSH_SERVER_BASE 环境变量覆盖。 */
    baseUrl: 'http://127.0.0.1:18080/ytsj-ai',
    /** 自动检查更新的间隔，单位「分钟」：360 分钟 = 6 小时检查一次（允许 5-10080）。 */
    updateCheckIntervalMinutes: 5,
    /** 账号模式运行中校验会话的轮询间隔，单位「秒」：300 秒一次（允许 1-3600）。 */
    syncIntervalSeconds: 300,
    /** 是否启用客户端在线更新：false 时完全不检查、不提示新版本。 */
    updateEnabled: true,
    /** 登录接口路径。 */
    loginPath: '/sys/pcClientLogin',
    /** 注销接口路径。 */
    logoutPath: '/sys/logout',
    /** 获取当前登录用户信息接口路径。 */
    mePath: '/sys/pcClientVerifyUser',
    /** 积分使用情况：Higress consumer 用量接口；双斜杠由网关路由要求。 */
    pointsUsagePath: '//higress/consumer/myUsage',
    /** 市场接口都在 desktop-client 命名空间；安装不再从后台取连接配置（连接字段全部来自市场列表）。 */
    mcpMarketListPath: '/desktop-client/mcptool/queryAuthorizedMcpToolList',
    /** MCP 上架申请台账：桌面端「我的连接器 → 我申请的」；与技能 queryMyListingSkillList 对称。 */
    mcpListingListPath: '/desktop-client/mcptool/queryMyListingMcpToolList',
    /** MCP 上架申请提交：桌面弹窗直提，创建草稿后立即进入审批。 */
    mcpListingSubmitPath: '/desktop-client/mcptool/listingRequest',
    /** MCP 上架申请撤回：撤回待审批单。 */
    mcpListingWithdrawPath: '/desktop-client/mcptool/withdrawListingRequest',
    mcpListingRelistPath: '/desktop-client/mcptool/submitListing',
    mcpListingDeletePath: '/desktop-client/mcptool/delete',
    mcpListingOfflinePath: '/desktop-client/mcptool/offline',
    /** 资产授权申请 / 撤回：桌面弹窗直提，不走管理端菜单权限。 */
    assetApplyPath: '/desktop-client/asset/apply',
    assetWithdrawApplyPath: '/desktop-client/asset/withdrawApply',
    /** 业务场景字典：MCP 市场与技能市场共用这一个接口（后台已合并 queryMcpToolBizSceneList / querySkillBizSceneList）。 */
    bizSceneListPath: '/desktop-client/queryBizSceneList',
    /** 技能市场的查询接口与 MCP 市场同属 desktop-client 命名空间。 */
    skillMarketListPath: '/desktop-client/skill/queryAuthorizedSkillList',
    /** 资产操作记录：旧的安装/卸载上报接口已下线，技能与 MCP 统一实时上报到这一个接口。 */
    assetOperationReportPath: '/desktop-client/asset/operation/report',
    /** 技能上架申请与表单字典：同属 desktop-client 命名空间，上传接口免签。 */
    skillListingSubmitPath: '/desktop-client/skill/listingRequest',
    skillListingListPath: '/desktop-client/skill/queryMyListingSkillList',
    skillListingWithdrawPath: '/desktop-client/skill/withdrawListingRequest',
    skillListingRelistPath: '/desktop-client/skill/submitListing',
    skillListingDeletePath: '/desktop-client/skill/delete',
    skillListingOfflinePath: '/desktop-client/skill/offline',
    skillListingNodePath: '/desktop-client/queryAiNodeList',
    skillListingScenePath: '/desktop-client/queryAiBizSceneList',
    skillDictPath: '/desktop-client/getDictItems',
    skillUploadPath: '/desktop-client/upload',
    /** 模型市场与技能/MCP 市场同属 desktop-client 命名空间；安装/卸载统一走资产操作记录上报。 */
    modelMarketListPath: '/desktop-client/model/queryAuthorizedModelList',
    /** 专家目录、上架申请与撤回都在 desktop-client 命名空间，个人专家与专家团各一套端点。 */
    expertMarketAgentListPath: '/desktop-client/expert/queryAuthorizedExpertList',
    expertMarketTeamListPath: '/desktop-client/expertgroup/queryAuthorizedExpertGroupList',
    expertMyListingAgentPath: '/desktop-client/expert/queryMyListingExpertList',
    expertMyListingTeamPath: '/desktop-client/expertgroup/queryMyListingExpertGroupList',
    expertListingSubmitAgentPath: '/desktop-client/expert/listingRequest',
    expertListingSubmitTeamPath: '/desktop-client/expertgroup/listingRequest',
    expertListingWithdrawAgentPath: '/desktop-client/expert/withdrawListingRequest',
    expertListingWithdrawTeamPath: '/desktop-client/expertgroup/withdrawListingRequest',
    expertListingRelistAgentPath: '/desktop-client/expert/submitListing',
    expertListingRelistTeamPath: '/desktop-client/expertgroup/submitListing',
    expertListingDeleteAgentPath: '/desktop-client/expert/delete',
    expertListingDeleteTeamPath: '/desktop-client/expertgroup/delete',
    expertListingOfflineAgentPath: '/desktop-client/expert/offline',
    expertListingOfflineTeamPath: '/desktop-client/expertgroup/offline',
    /** 用户反馈新增接口：官方反馈弹窗提交的分类与详情经宿主转发到这里。 */
    feedbackAddPath: '/desktop-client/feedback/add',
    /** 授权提示词列表：会话输入框的「提示词」入口按 keyword / pageNo / pageSize 查询。 */
    promptListPath: '/desktop-client/prompt/queryAuthorizedPromptList',
    /** 授权知识库列表：会话输入框的「知识库」入口按 keyword / pageNo / pageSize 查询已上架项。 */
    knowledgeListPath: '/desktop-client/knowledge/queryAuthorizedKnowledgeList',
    /** 客户端版本检查与后台版本管理表共用 desktop-client 命名空间。 */
    latestVersionPath: '/desktop-client/queryLatestVersionApp',
    /** 后台管理系统单点登录入口：换端口部署时由 workdsh-app.json 覆盖。 */
    adminSsoUrl: 'http://localhost:3100/clientSSO',
    /** 生成单点登录加密参数：与 baseUrl 同源。 */
    adminSsoParamsPath: '/sys/generateCasLoginParams',
    /** 资产闸门：策略与授权快照同属 desktop-client 命名空间。 */
    assetGatePolicyPath: '/desktop-client/asset/queryGatePolicy',
    assetGateSnapshotPath: '/desktop-client/asset/queryEntitlementSnapshot',
    assetGateReportPath: '/desktop-client/asset/reportGateAudit',
    /** 资产签名：按 assetType/assetId 取签名 envelope（技能、专家、专家团共用）。 */
    assetGateSignaturePath: '/desktop-client/asset/queryAssetSignature',
    /** 云端资料库：后台当前只提供单文件上传，列表/管理在 resourceLibrary 命名空间。 */
    cloudLibraryUploadPath: '/resourceLibrary/aiClientResourceLibrary/client/upload',
    resourceLibraryListPath: '/resourceLibrary/aiClientResourceLibrary/client/page',
    resourceLibraryRenamePath: '/resourceLibrary/aiClientResourceLibrary/client/rename',
    resourceLibraryDeletePath: '/resourceLibrary/aiClientResourceLibrary/client/delete',
    resourceLibraryPresignedUrlPath: '/resourceLibrary/aiClientResourceLibrary/client/presignedUrl',
    resourceLibraryQuotaPath: '/resourceLibrary/aiClientResourceLibrary/client/quota',
    /** 工作区与会话同步：与桌面客户端接口同在 desktop-client 命名空间，走 X-Access-Token 鉴权。 */
    clientWorkspaceSyncPath: '/desktop-client/clientWorkspace/sync',
    /** 账户管理：个人信息查询与保存；后台表就绪后按此路径对接。 */
    accountProfilePath: '/desktop-client/account/profile',
    /** 账户管理：修改密码；后台就绪后按此路径对接，桌面不再跳 Web SSO。 */
    accountChangePasswordPath: '/desktop-client/account/changePassword',
  },
}

/** Partially-declared appearance/server overrides merged over the defaults. */
type PartialAppConfig = {
  logo?: string
  loginLogo?: string
  splashLogo?: string
  environment?: AppEnvironment
  splash?: Partial<SplashCopy>
  server?: Partial<ServerConfig>
  features?: Partial<FeatureFlags>
}

/** 所有相对接口路径字段：统一要求以单个 `/` 开头，避免协议相对地址或外站路径。 */
export const SERVER_PATH_FIELDS = [
  'loginPath', 'logoutPath', 'mePath', 'pointsUsagePath',
  'mcpMarketListPath', 'mcpListingListPath', 'mcpListingSubmitPath', 'mcpListingWithdrawPath', 'mcpListingRelistPath', 'mcpListingDeletePath', 'mcpListingOfflinePath', 'bizSceneListPath',
  'assetApplyPath', 'assetWithdrawApplyPath',
  'skillMarketListPath', 'assetOperationReportPath',
  'skillListingSubmitPath', 'skillListingListPath', 'skillListingWithdrawPath', 'skillListingRelistPath', 'skillListingDeletePath', 'skillListingOfflinePath', 'skillListingNodePath', 'skillListingScenePath',
  'skillDictPath', 'skillUploadPath',
  'modelMarketListPath',
  'expertMarketAgentListPath', 'expertMarketTeamListPath',
  'expertMyListingAgentPath', 'expertMyListingTeamPath',
  'expertListingSubmitAgentPath', 'expertListingSubmitTeamPath',
  'expertListingWithdrawAgentPath', 'expertListingWithdrawTeamPath',
  'expertListingRelistAgentPath', 'expertListingRelistTeamPath',
  'expertListingDeleteAgentPath', 'expertListingDeleteTeamPath',
  'expertListingOfflineAgentPath', 'expertListingOfflineTeamPath',
  'feedbackAddPath',
  'promptListPath',
  'knowledgeListPath',
  'latestVersionPath',
  'adminSsoParamsPath',
  'assetGatePolicyPath', 'assetGateSnapshotPath', 'assetGateReportPath', 'assetGateSignaturePath',
  'cloudLibraryUploadPath',
  'resourceLibraryListPath', 'resourceLibraryRenamePath', 'resourceLibraryDeletePath', 'resourceLibraryPresignedUrlPath', 'resourceLibraryQuotaPath',
  'clientWorkspaceSyncPath',
  'accountProfilePath', 'accountChangePasswordPath',
] as const

/** server 段中非路径的标量字段，各自有独立校验。 */
const SERVER_SCALAR_FIELDS = ['baseUrl', 'adminSsoUrl', 'appId', 'updateCheckIntervalMinutes', 'updateEnabled', 'syncIntervalSeconds', 'mcpPackageRegistry'] as const

/** Highest-priority declared value for the first matching field, override files first. */
function pickLogo(sources: ConfigSource[], fields: LogoField[]): { value: string, dir: string } | undefined {
  for (const field of fields) {
    for (const source of sources) {
      const value = source.parsed[field]
      if (typeof value === 'string' && value.length > 0) return { value, dir: source.dir }
    }
  }
  return undefined
}

/** Validate the appearance/account input. Only safe display and endpoint values are accepted. */
export function parseAppConfig(value: unknown): PartialAppConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('应用外观配置必须是 JSON 对象')
  const root = value as Record<string, unknown>
  const result: PartialAppConfig = {}
  const logoFields: LogoField[] = ['logo', 'loginLogo', 'splashLogo']
  for (const key of Object.keys(root)) {
    if (key !== 'logo' && key !== 'loginLogo' && key !== 'splashLogo' && key !== 'environment' && key !== 'splash' && key !== 'server' && key !== 'features') throw new Error(`应用外观配置不接受字段 ${key}`)
  }
  if (root.features !== undefined) {
    if (!root.features || typeof root.features !== 'object' || Array.isArray(root.features)) throw new Error('features 配置无效')
    const f = root.features as Record<string, unknown>
    for (const k of Object.keys(f)) if (k !== 'cloudLibrary') throw new Error(`features 配置不接受字段 ${k}`)
    if (f.cloudLibrary !== undefined) {
      if (typeof f.cloudLibrary !== 'boolean') throw new Error('features.cloudLibrary 必须是布尔值')
      result.features = { ...(result.features ?? {}), cloudLibrary: f.cloudLibrary }
    }
  }
  if (root.environment !== undefined) {
    if (root.environment !== 'dev' && root.environment !== 'prod') throw new Error('environment 只能是 dev 或 prod')
    result.environment = root.environment
  }
  for (const field of logoFields) {
    const raw = root[field]
    if (raw !== undefined) {
      if (typeof raw !== 'string' || !raw.trim()) throw new Error(`${field} 必须是文件路径字符串`)
      result[field] = raw
    }
  }
  if (root.splash !== undefined) {
    if (!root.splash || typeof root.splash !== 'object' || Array.isArray(root.splash)) throw new Error('splash 配置无效')
    const s = root.splash as Record<string, unknown>
    if (s.title !== undefined) { if (typeof s.title !== 'string') throw new Error('splash.title 必须是字符串'); result.splash = { ...(result.splash ?? {}), title: s.title } }
    if (s.subtitle !== undefined) { if (typeof s.subtitle !== 'string') throw new Error('splash.subtitle 必须是字符串'); result.splash = { ...(result.splash ?? {}), subtitle: s.subtitle } }
  }
  if (root.server !== undefined) {
    if (!root.server || typeof root.server !== 'object' || Array.isArray(root.server)) throw new Error('server 配置无效')
    const a = root.server as Record<string, unknown>
    const known = new Set<string>([...SERVER_PATH_FIELDS, ...SERVER_SCALAR_FIELDS])
    for (const k of Object.keys(a)) if (!known.has(k)) throw new Error(`server 配置不接受字段 ${k}`)
    if (a.baseUrl !== undefined) {
      if (typeof a.baseUrl !== 'string') throw new Error('server.baseUrl 必须是字符串')
      result.server = { ...(result.server ?? {}), baseUrl: normalizeBase(a.baseUrl) }
    }
    if (a.adminSsoUrl !== undefined) {
      if (typeof a.adminSsoUrl !== 'string') throw new Error('server.adminSsoUrl 必须是字符串')
      result.server = { ...(result.server ?? {}), adminSsoUrl: normalizeAdminSsoUrl(a.adminSsoUrl) }
    }
    for (const k of SERVER_PATH_FIELDS) {
      const raw = a[k]
      if (raw === undefined) continue
      // 所有端点都拼在 baseUrl 之后，必须是相对路径。
      // 积分接口是 Higress 网关路径，允许一至两个前导斜杠；其余路径仍只允许单个 /。
      const pattern = k === 'pointsUsagePath' ? /^\/{1,2}(?!\/)/u : /^\/(?!\/)/u
      if (typeof raw !== 'string' || !pattern.test(raw)) throw new Error(k === 'pointsUsagePath' ? 'server.pointsUsagePath 必须以一至两个 / 开头' : `server.${k} 必须以单个 / 开头`)
      result.server = { ...(result.server ?? {}), [k]: raw }
    }
    if (a.appId !== undefined) { if (typeof a.appId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(a.appId)) throw new Error('server.appId 只能使用小写字母、数字、点、短横线'); result.server = { ...(result.server ?? {}), appId: a.appId } }
    if (a.updateCheckIntervalMinutes !== undefined) {
      // 5 分钟到 7 天：过短会给后台造成无意义压力，过长会让补丁迟迟不到位。
      if (typeof a.updateCheckIntervalMinutes !== 'number' || !Number.isInteger(a.updateCheckIntervalMinutes) || a.updateCheckIntervalMinutes < 5 || a.updateCheckIntervalMinutes > 10080) throw new Error('server.updateCheckIntervalMinutes 必须是 5-10080 的整数')
      result.server = { ...(result.server ?? {}), updateCheckIntervalMinutes: a.updateCheckIntervalMinutes }
    }
    if (a.updateEnabled !== undefined) { if (typeof a.updateEnabled !== 'boolean') throw new Error('server.updateEnabled 必须是布尔值'); result.server = { ...(result.server ?? {}), updateEnabled: a.updateEnabled } }
    if (a.mcpPackageRegistry !== undefined) { if (typeof a.mcpPackageRegistry !== 'string' || !/^https?:\/\//u.test(a.mcpPackageRegistry)) throw new Error('server.mcpPackageRegistry 必须是 http(s) 地址'); result.server = { ...(result.server ?? {}), mcpPackageRegistry: a.mcpPackageRegistry } }
    if (a.syncIntervalSeconds !== undefined) {
      // 轮询间隔需为正整数秒，且不超过 1 小时，避免配置错误导致请求风暴或长期不校验。
      if (typeof a.syncIntervalSeconds !== 'number' || !Number.isInteger(a.syncIntervalSeconds) || a.syncIntervalSeconds < 1 || a.syncIntervalSeconds > 3600) throw new Error('server.syncIntervalSeconds 必须是 1-3600 的整数')
      result.server = { ...(result.server ?? {}), syncIntervalSeconds: a.syncIntervalSeconds }
    }
  }
  return result
}

export interface ResolvedAppConfig {
  /** Absolute path of the general logo; both pages fall back to it. */
  logoPath: string
  /** Absolute path of the logo shown on the login page. */
  loginLogoPath: string
  /** Absolute path of the logo shown on the splash page. */
  splashLogoPath: string
  /** 运行环境：dev 时载体与 Host 打开调试日志。 */
  environment: AppEnvironment
  splash: SplashCopy
  server: ServerConfig
  features: FeatureFlags
}

function readConfigFile(file: string): ConfigSource {
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8')) as unknown
  return { parsed: parseAppConfig(raw), dir: dirname(file) }
}

/**
 * Resolve the effective carrier config. Packaged `Resources/workdsh-app.json` provides
 * the default; a `userData/workdsh-app.json` override wins. Each logo may be absolute or
 * relative to the file that declared it; login/splash fall back to the general `logo`.
 */
export function readAppConfig(resources: string, userData: string): ResolvedAppConfig {
  const packagedFile = join(resources, APP_CONFIG_FILENAME)
  const overrideFile = join(userData, APP_CONFIG_FILENAME)
  const packaged = existsSync(packagedFile) ? readConfigFile(packagedFile) : undefined
  const override = existsSync(overrideFile) ? readConfigFile(overrideFile) : undefined
  // Override first, then packaged: the first declared value wins per field.
  const sources = [override, packaged].filter((source): source is ConfigSource => source !== undefined)

  const splash: SplashCopy = { ...APP_CONFIG_DEFAULTS.splash, ...packaged?.parsed.splash, ...override?.parsed.splash }
  // 后台平台地址可由管理员经 WORKDSH_SERVER_BASE 环境变量提供，否则取配置文件。
  const serverBase = process.env.WORKDSH_SERVER_BASE ?? override?.parsed.server?.baseUrl ?? packaged?.parsed.server?.baseUrl ?? APP_CONFIG_DEFAULTS.server.baseUrl
  const server: ServerConfig = {
    ...APP_CONFIG_DEFAULTS.server,
    ...packaged?.parsed.server,
    ...override?.parsed.server,
    ...(serverBase ? { baseUrl: normalizeBase(serverBase) } : {}),
  }
  const resolveLogo = (fields: LogoField[]): string => {
    const hit = pickLogo(sources, fields)
    if (!hit) return resolve(resources, APP_CONFIG_DEFAULTS.logo)
    return isAbsolute(hit.value) ? hit.value : resolve(hit.dir || resources, hit.value)
  }
  // 打包期可用 WORKDSH_CLOUD_LIBRARY_ENABLED=1 直接开启，避免手工改 workdsh-app.json 漏配；
  // 否则按用户覆盖 → 随包配置 → 内置默认（关闭）的顺序解析，fail closed。
  const envCloudLibrary = process.env.WORKDSH_CLOUD_LIBRARY_ENABLED
  const envFeature = envCloudLibrary === '1' || envCloudLibrary === 'true' ? true
    : envCloudLibrary === '0' || envCloudLibrary === 'false' ? false : undefined
  const features: FeatureFlags = {
    cloudLibrary: envFeature ?? override?.parsed.features?.cloudLibrary ?? packaged?.parsed.features?.cloudLibrary ?? APP_CONFIG_DEFAULTS.features.cloudLibrary,
  }
  return {
    logoPath: resolveLogo(['logo']),
    loginLogoPath: resolveLogo(['loginLogo', 'logo']),
    splashLogoPath: resolveLogo(['splashLogo', 'logo']),
    environment: override?.parsed.environment ?? packaged?.parsed.environment ?? APP_CONFIG_DEFAULTS.environment,
    splash,
    server,
    features,
  }
}

function normalizeBase(value: string): string {
  const url = new URL(value.includes('://') ? value : `http://${value}`)
  return url.origin + url.pathname.replace(/\/+$/u, '')
}

/**
 * 单点登录地址只保留 origin + pathname：配置里允许写成 `.../clientSSO?params=`，
 * 查询串由宿主在拿到加密参数后统一拼接，避免重复或签名参数被截断。
 */
function normalizeAdminSsoUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('server.adminSsoUrl 必须是合法的 http(s) 地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('server.adminSsoUrl 必须是 http(s) 地址')
  if (url.username || url.password) throw new Error('server.adminSsoUrl 不能包含用户名或密码')
  return url.origin + url.pathname.replace(/\/+$/u, '')
}