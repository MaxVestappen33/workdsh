/**
 * 技能市场（后台「查询已授权的技能列表」）在本插件内的契约：
 * 接口路径、查询参数、归一化后的条目结构，附件下载与正文提取，以及只做协议转发的 HTTP 客户端。
 * 请求头、地址拼接、信封解开与错误透传都由通用后台通道（workdshBackend）负责。
 */
import { unzipSync } from 'fflate';
import {
  ASSET_SIGNATURE_REASONS,
  AssetSignatureError,
  parseAssetSignatureEnvelope,
  type AssetSignatureEnvelope,
} from 'workdsh-asset-signature';

/** 业务场景字典项：字段名沿用后台字典对象（DictModel）。 */
export interface SkillScene {
  readonly value: string;
  readonly text: string;
  readonly color?: string;
}

/** 授权申请状态：与后台 applyStatus 同口径，缺省 none（未申请）。 */
export type SkillApplyStatus = 'none' | 'pending' | 'approved' | 'rejected';

/** 技能附件：后台 fjxxList 的第一条，既是安装要下载的文件，也是详情页说明的来源。 */
export interface SkillMarketFile {
  readonly fileName: string;
  /** 后台下发的文件地址（内网文件服务的绝对 http(s) 地址）。 */
  readonly filePath: string;
  readonly size?: number;
}

/** 详情页展示用的附件信息与正文：正文取不到时为空，界面只显示文件信息。 */
export interface SkillMarketDocument {
  readonly fileName: string;
  readonly filePath: string;
  readonly size?: number;
  /** SKILL.md 正文：md 附件直接读；zip 附件解出其中的 SKILL.md。 */
  readonly text?: string;
}

/** 安装结果：`installed` 本次写入成功；`existing` 本机已有同名技能，按「已安装」处理。 */
export interface SkillMarketInstallResult {
  readonly name: string;
  readonly state: 'installed' | 'existing';
  /** 关联 MCP 的逐项处理结果；没有依赖时为空数组，兼容旧调用方。 */
  readonly dependencies?: readonly SkillMcpInstallResult[];
}

/** 安装前依赖状态：new 待安装，existing 已安装，installing 后台装包中，unauthorized 未授权，unresolved 无法定位市场条目。 */
export type SkillMcpDependencyState = 'new' | 'existing' | 'installing' | 'unauthorized' | 'unresolved' | 'failed';

/** 技能依赖的 MCP 连接器：由技能条目的 mcp_ids 与 MCP 市场、本机连接器状态共同解析。 */
export interface SkillMcpDependency {
  /** 后台 MCP 资产主键，同时也是市场安装后的 originId。 */
  readonly originId: string;
  readonly title: string;
  readonly serverName?: string;
  readonly description?: string;
  readonly state: SkillMcpDependencyState;
  /** 稳定错误码（如 gate/denied-not-entitled），用于区分未授权与普通安装失败。 */
  readonly code?: string;
  /** 未授权、无法解析或上次安装失败时的展示原因。 */
  readonly message?: string;
}

/** 安装前确认清单：技能本体 + 去重后的 MCP 依赖。 */
export interface SkillDependencyPlan {
  readonly skill: {
    readonly id: string;
    readonly title: string;
    readonly slug: string;
    readonly version?: string;
  };
  readonly dependencies: readonly SkillMcpDependency[];
}

/** 单个 MCP 的最终处理结果；失败不会回滚技能或其他连接器。 */
export interface SkillMcpInstallResult {
  readonly originId: string;
  readonly title: string;
  readonly serverName?: string;
  readonly state: 'installed' | 'existing' | 'installing' | 'failed' | 'unresolved';
  readonly code?: string;
  readonly message?: string;
}

/**
 * 技能插件需要的连接器市场最小结构。由 connectors 插件通过 Cordis 提供；
 * 这里使用结构化类型，避免 skills 在构建期依赖另一个业务插件。
 */
export interface SkillMcpMarket {
  dependencyPlan(originIds: readonly string[], signal?: AbortSignal): Promise<readonly SkillMcpDependency[]>;
  install(originId: string, signal?: AbortSignal): Promise<{
    readonly originId: string;
    readonly title: string;
    readonly state: 'ready' | 'installing' | 'existing';
  }>;
}

/** 市场条目归一化后的结构。 */
export interface SkillMarketItem {
  /** 后台技能 id：列表去重键，后续安装/卸载上报的标识。 */
  readonly id: string;
  /** skillName：界面主标题。 */
  readonly title: string;
  /** skillNameEn：技能标识，与本地已安装技能名（目录名 / SKILL.md name）同口径，用于「已安装」判定。 */
  readonly slug: string;
  readonly description: string;
  /** skillVersion：后台自带版本前缀（如 V1.0.0），原样展示。 */
  readonly version?: string;
  /** bizScene 拆出的业务场景编码：与业务场景字典 value、列表筛选参数同一口径。 */
  readonly scenes: readonly string[];
  /**
   * bizSceneList 逐项展开后的业务场景名称（后台按 bizScene 顺序下发）。
   * 界面标签直接用这里的文案展示，不再回查字典；为空时再退回字典映射。
   */
  readonly sceneLabels: readonly string[];
  /** 图标：后台下发 http(s) 可达的 URL；ant-design 图标名等非 URL 取值由界面回退名称首字符。 */
  readonly icon?: string;
  /** 图标底色，可能为空。 */
  readonly color?: string;
  /**
   * 是否内置：后台 isNzzc 字段（1 是、0 否）。缺省表示后台没给出该属性，界面不显示徽标。
   */
  readonly builtin?: boolean;
  /**
   * 是否客户端内置：后台 isClientBuiltin 字段（1 是、0 否）。
   * 为真表示技能随客户端安装，技能市场不允许卸载。
   */
  readonly clientBuiltin?: boolean;
  /** 技能附件（fjxxList 的第一条）：为空表示后台没有上传说明文件，不能安装。 */
  readonly file?: SkillMarketFile;
  /** 关联 MCP 工具 ID（后台 mcp_ids，逗号分隔）；安装技能时按此级联安装连接器。 */
  readonly mcpIds: readonly string[];
  /**
   * 本机安装状态，由宿主在返回列表时补充（后台不下发这两个字段）：
   * `installed` 为真表示本机已有该条目对应的技能，`installedName` 是本机技能标识（卸载按它定位）。
   */
  readonly installed?: boolean;
  readonly installedName?: string;
  /**
   * 后台下发的授权状态（isAuthorized：Y/N）。缺省、N 与其它取值一律按未授权处理；
   * 界面只用它决定「安装 / 申请」按钮，真正的写操作仍由资产闸门判定。
   */
  readonly authorized: boolean;
  /** 后台下发的授权申请状态（applyStatus）：缺省或未知取值按 none（未申请）。 */
  readonly applyStatus: SkillApplyStatus;
}

/** 市场查询参数：业务场景与关键词都由服务端筛选。 */
export interface SkillMarketQuery {
  readonly page?: number;
  readonly pageSize?: number;
  /**
   * 业务场景筛选：下发为列表接口的 `bizScene` 参数，取值是业务场景字典的 value。
   * 多选时用英文逗号连接（如 `a,b`），后台语义为命中任一；为空表示不筛选。
   */
  readonly scene?: string;
  /** 关键词：下发为列表接口的 `keyword` 参数；为空表示不筛选。 */
  readonly keyword?: string;
  /**
   * 是否内置：下发为列表接口的 `isNzzc` 参数（1 是、0 否）。
   * 缺省表示不筛选；后台按该条件过滤。
   */
  readonly builtin?: boolean;
  /**
   * 是否排除客户端内置技能：为 true 时下发 `excludeClientBuiltin=1`，
   * 后台只返回 isClientBuiltin 不为 1 的记录；缺省表示不过滤，返回全部。
   */
  readonly excludeClientBuiltin?: boolean;
  /** 授权状态：下发为 `authStatus`（Y 已授权、N 未授权）；缺省表示不筛选。 */
  readonly authStatus?: 'Y' | 'N';
  /** 授权申请状态：下发为 `applyStatus`；缺省表示不筛选。 */
  readonly applyStatus?: SkillApplyStatus;
  /**
   * 按技能主键批量查询：下发为 `ids`（英文逗号连接），后台按 IN 精确匹配。
   * 用于解析专家关联技能，避免翻页拉全量；缺省表示不按 ID 筛选。
   */
  readonly ids?: readonly string[];
}

/** 一页市场列表：`page` 是后台返回的当前页码（缺省时回落到请求页码）。 */
export interface SkillMarketPage {
  readonly items: readonly SkillMarketItem[];
  readonly total: number;
  readonly page: number;
}

/**
 * 授权技能索引项：本地技能按标识匹配业务场景与内置属性时只需要这些字段。
 * 索引必须覆盖全部已授权技能，因此由 Host 侧翻页取全（见 index()）。
 */
export interface SkillMarketAuthorized {
  /** 后台技能 id：与安装记录同一口径，用于把市场内置属性同步回本地快照。 */
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly sceneLabels: readonly string[];
  /** 图标：与市场列表同口径（后台下发的 http(s) URL），本地技能缺少自带图标时用它展示。 */
  readonly icon?: string;
  /** 是否内置：本地技能的内置属性以它为准。 */
  readonly builtin?: boolean;
  /**
   * 是否客户端内置：后台 isClientBuiltin 字段（1 是、0 否）。
   * 客户端按 id 优先、技能标识兜底关联，用于收紧本地技能与市场条目的卸载/停用入口。
   */
  readonly clientBuiltin?: boolean;
  /** 后台授权状态：本地技能卡片据此显示「已授权 / 未授权」并决定是否给出申请入口。 */
  readonly authorized?: boolean;
  /** 后台申请状态：与市场卡片同一口径，用于本地技能卡片展示申请状态与取消申请。 */
  readonly applyStatus?: SkillApplyStatus;
}

/**
 * 升级对账用：授权索引里「随客户端内置」（后台 is_client_builtin=1）的技能标识集合。
 * 标识与本地技能名（目录名 / SKILL.md name）同口径，用于清理遮蔽随包副本的旧版同名技能。
 */
export function clientBuiltinSlugs(rows: readonly SkillMarketAuthorized[]): Set<string> {
  const names = new Set<string>();
  for (const row of rows) {
    const slug = text(row.slug);
    if (row.clientBuiltin === true && slug) names.add(slug);
  }
  return names;
}

/** 市场接口路径：全部由宿主配置注入，不写死在业务逻辑里。 */
export interface SkillMarketPaths {
  readonly list: string;
  readonly categories: string;
  /**
   * 资产操作记录接口：安装/卸载完成后实时上报一条事件。
   * 未配置时用内置默认路径（见 DEFAULT_MARKET_PATHS）。
   */
  readonly report?: string;
  /**
   * 资产签名接口：安装技能时取签名 envelope。
   * 未配置时安装直接拒绝（fail closed），不会当成「无签名可放行」。
   */
  readonly signature?: string;
}

/**
 * 通用后台通道在本插件用到的最小结构。这里用结构化类型而不是 import 通道包，
 * 是为了让 skills 包不新增跨包依赖：绑定缺失时通道整体不可用，市场随之降级。
 */
export interface SkillMarketBackend {
  /** 绑定存在且可用于请求时为 true；界面据此隐藏技能市场入口。 */
  available(): Promise<boolean>;
  get<T = unknown>(path: string, query?: URLSearchParams, signal?: AbortSignal): Promise<T>;
  /** 参数顺序与通用通道一致：body 在 query 之前，query 为空时也要显式占位。 */
  post<T = unknown>(path: string, body?: unknown, query?: URLSearchParams, signal?: AbortSignal): Promise<T>;
}

export interface Config {
  readonly paths: SkillMarketPaths;
  readonly backend: SkillMarketBackend;
}

/** 列表默认每页条数：真实分页由服务端执行，界面滚动到接近底部再取下一页。 */
const MARKET_LIST_PAGE_SIZE = 24;
/** 索引翻页的每页条数：索引是一次性取全，用大页减少请求次数。 */
const INDEX_PAGE_SIZE = 200;
/** 索引翻页上限：防止后台异常返回永远取不完的数据。 */
const INDEX_MAX_PAGES = 25;

/** 市场请求错误：code 为宿主侧错误码，message 为可直接展示的中文文案。 */
export class SkillMarketRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'SkillMarketRequestError';
  }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
/** 图标只接受 http(s) 可达的 URL；后台的 ant-design 图标名等取值一律视为没有图标，由界面回退。 */
const iconOf = (value: unknown): string | undefined => {
  const icon = text(value);
  return icon && /^https?:\/\//iu.test(icon) ? icon : undefined;
};
/** isNzzc 是后台的「是否内置资产」：1 是、0 否；其它取值一律视为未知，不展示徽标也不参与判定。 */
const builtinOf = (value: unknown): boolean | undefined => {
  const raw = text(value);
  return raw === '1' ? true : raw === '0' ? false : undefined;
};
/** isAuthorized 是后台的授权标记：只有 Y 视为已授权；缺省、N 与其它取值都按未授权处理。 */
const authorizedOf = (value: unknown): boolean => text(value)?.toUpperCase() === 'Y';
/** applyStatus：只接受四个已知取值，其它（含缺省）按 none（未申请）处理。 */
const applyStatusOf = (value: unknown): SkillApplyStatus => {
  const raw = text(value)?.toLowerCase();
  return raw === 'pending' || raw === 'approved' || raw === 'rejected' ? raw : 'none';
};
/** bizScene 是多值字段（逗号分隔）：拆成去空、去重的值数组，供筛选取值与界面展示。 */
const scenesOf = (value: unknown): readonly string[] => {
  const raw = text(value);
  if (!raw) return [];
  return [...new Set(raw.split(',').map(part => part.trim()).filter(Boolean))];
};
/**
 * 关联 ID 字段兼容逗号分隔字符串、字符串数组与数字主键。
 * mcp_ids 是后台资产主键；只接受标量，避免把对象等异常数据当成 ID 发起安装。
 */
export const relationIdsOf = (value: unknown): readonly string[] => {
  const values = Array.isArray(value) ? value : [value];
  const ids = values.flatMap(part => {
    // 兼容 ["1,2"] 这类“数组元素仍是逗号串”的后台返回。
    if (typeof part === 'string') return part.split(',').map(id => id.trim()).filter(Boolean);
    if (typeof part === 'number' && Number.isFinite(part)) return [String(part)];
    return [];
  });
  return [...new Set(ids)];
};
/**
 * bizSceneList：后台按 biz_scene 逐项展开后的业务场景对象数组（DictModel 形态：value / text / label / title）。
 * 只取名称字段作为展示文案（text 优先，其次 label / title），去空、去重并保持后台顺序；
 * 不拿 value 兜底，避免把编码当成名称显示给用户。
 */
const sceneLabelsOf = (value: unknown): readonly string[] => {
  if (!Array.isArray(value)) return [];
  const labels = value.flatMap(item => {
    const row = record(item);
    const label = text(row?.text) ?? text(row?.label) ?? text(row?.title);
    return label ? [label] : [];
  });
  return [...new Set(labels)];
};

/** 路径末段：用于从附件地址推导暂存文件名与在压缩包里找 SKILL.md。 */
const basenameOf = (path: string): string => path.split(/[\\/]/u).pop() ?? path;

/**
 * 技能附件：按约定只取 fjxxList 的第一条（后台把技能说明放在第一个附件里）。
 * 没有附件、或第一条缺少可用地址时返回 undefined，由调用方给出「缺少技能说明文件」的提示。
 */
const fileOf = (value: unknown): SkillMarketFile | undefined => {
  if (!Array.isArray(value) || !value.length) return undefined;
  const row = record(value[0]); if (!row) return undefined;
  const filePath = text(row.filePath);
  if (!filePath) return undefined;
  const fileName = text(row.fileName) ?? basenameOf(filePath);
  const size = typeof row.fileSize === 'string' ? Number(row.fileSize) : row.fileSize;
  return { fileName, filePath, ...(typeof size === 'number' && Number.isFinite(size) && size > 0 ? { size: Math.trunc(size) } : {}) };
};

/** 缺少 id 或技能名的条目无法判重与展示，跳过而不是让整页失败。 */
const itemOf = (value: unknown): SkillMarketItem | undefined => {
  const row = record(value); if (!row) return undefined;
  const id = text(row.id); const title = text(row.skillName);
  if (!id || !title) return undefined;
  const slug = text(row.skillNameEn) ?? title;
  const version = text(row.skillVersion);
  const description = text(row.skillDescr);
  const icon = iconOf(row.icon); const color = text(row.color); const file = fileOf(row.fjxxList);
  const builtin = builtinOf(row.isNzzc);
  const clientBuiltin = builtinOf(row.isClientBuiltin);
  return {
    id, title, slug, description: description ?? '',
    ...(version ? { version } : {}),
    scenes: scenesOf(row.bizScene), sceneLabels: sceneLabelsOf(row.bizSceneList),
    ...(icon ? { icon } : {}), ...(color ? { color } : {}), ...(file ? { file } : {}),
    mcpIds: relationIdsOf(row.mcp_ids ?? row.mcpIds),
    ...(builtin === undefined ? {} : { builtin }),
    ...(clientBuiltin === undefined ? {} : { clientBuiltin }),
    authorized: authorizedOf(row.isAuthorized),
    applyStatus: applyStatusOf(row.applyStatus),
  };
};

const pathOf = (value: unknown, label: string): string => {
  const path = typeof value === 'string' ? value.trim() : '';
  if (!path.startsWith('/') || /[?#]/u.test(path))
    throw new SkillMarketRequestError('skill/market-unavailable', `技能市场${label}路径无效。`);
  return path;
};
const pathsOf = (value: SkillMarketPaths): SkillMarketPaths => ({
  list: pathOf(value?.list, '列表'),
  categories: pathOf(value?.categories, '业务场景'),
  ...(value?.report ? { report: pathOf(value.report, '资产操作记录') } : {}),
  ...(value?.signature ? { signature: pathOf(value.signature, '资产签名') } : {}),
});

/**
 * 通用通道错误按 name + code 判定，而不是 instanceof：通道与市场可能在
 * Host 中解析到不同的模块实例，跨包 instanceof 不可靠。
 */
const backendCode = (error: unknown): string | undefined => {
  if (!(error instanceof Error) || error.name !== 'BackendRequestError') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
};

/** 通用通道错误码 → 市场错误码与界面文案：通用通道只描述后台，市场保留自己的用户可见文案。 */
const marketError = (error: unknown): Error => {
  const code = backendCode(error);
  if (code === 'backend/rejected')
    return new SkillMarketRequestError('skill/market-rejected', error instanceof Error && error.message ? error.message : '技能市场拒绝了本次请求。');
  if (code === 'backend/response-invalid')
    return new SkillMarketRequestError('skill/market-response-invalid', '技能市场返回的数据无法识别，请稍后重试。');
  if (code === 'backend/authority-invalid')
    return new SkillMarketRequestError('skill/market-authority-changed', '当前登录状态已变化，请重新登录后再试。');
  // 后台判定会话失效：透传后台原文，拿不到时用「登录已过期，请重新登录。」，绝不落入「数据无法识别」。
  if (code === 'backend/unauthorized')
    return new SkillMarketRequestError('skill/market-unauthorized', error instanceof Error && error.message ? error.message : '登录已过期，请重新登录。');
  if (code === 'backend/address-invalid' || code === 'backend/path-invalid' || code === 'backend/unavailable')
    return new SkillMarketRequestError('skill/market-unavailable', '当前环境未接入技能市场。');
  if (error instanceof SkillMarketRequestError) return error;
  if (error instanceof Error) return new SkillMarketRequestError('skill/market-unavailable', '无法连接技能市场，请检查网络后重试。');
  return new SkillMarketRequestError('skill/market-unavailable', '无法连接技能市场，请检查网络后重试。');
};

/** 技能文件大小上限：与官方导入边界一致（50 MiB）。 */
const MAXIMUM_FILE_BYTES = 50 * 1024 * 1024;
/** 详情页展示的正文上限：SKILL.md 正常只有几 KB，超过就截断，避免把大文件塞进界面。 */
const MAXIMUM_DOCUMENT_CHARS = 200_000;
/** 压缩包解压时的条目数与展开体积上限：与官方导入的校验口径一致。 */
const MAXIMUM_ARCHIVE_FILES = 400;

/** 暂存用的文件名：优先取附件地址的末段（fileName 可能没带扩展名），官方导入按扩展名区分 md / zip。 */
export function stagedNameOf(file: SkillMarketFile): string {
  const fromPath = basenameOf(file.filePath);
  if (/\.(?:md|zip)$/iu.test(fromPath)) return fromPath;
  if (/\.(?:md|zip)$/iu.test(file.fileName)) return file.fileName;
  throw new SkillMarketRequestError('skill/market-file-unavailable', '技能文件缺少 .md 或 .zip 扩展名，无法安装。');
}

/**
 * 打开技能文件下载流。后台下发的是内网文件服务的绝对 http(s) 地址，
 * 因此不走通用后台通道（通道只接受相对路径，也不需要带上会话令牌）。
 */
async function openSkillFile(file: SkillMarketFile, signal?: AbortSignal): Promise<Response> {
  if (!/^https?:\/\//iu.test(file.filePath))
    throw new SkillMarketRequestError('skill/market-file-unavailable', '技能文件地址无效，无法下载。');
  const timeout = AbortSignal.timeout(60_000);
  let response: Response;
  try {
    response = await fetch(file.filePath, { redirect: 'follow', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (cause) {
    if (signal?.aborted) throw new SkillMarketRequestError('skill/request-cancelled', '操作已取消。');
    throw new SkillMarketRequestError('skill/market-file-unavailable', cause instanceof DOMException && cause.name === 'TimeoutError'
      ? '技能文件下载超时，请检查网络后重试。'
      : '技能文件下载失败，请检查网络后重试。');
  }
  if (!response.ok) throw new SkillMarketRequestError('skill/market-file-unavailable', `技能文件下载失败（HTTP ${response.status}）。`);
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAXIMUM_FILE_BYTES)
    throw new SkillMarketRequestError('skill/market-file-too-large', '技能文件超过 50 MiB 上限，不能安装。');
  return response;
}

/** 安装用：把响应体直接交给官方导入暂存，不整包读进内存。 */
export async function streamSkillFile(file: SkillMarketFile, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const response = await openSkillFile(file, signal);
  if (!response.body) throw new SkillMarketRequestError('skill/market-file-unavailable', '技能文件下载失败，请稍后重试。');
  return response.body;
}

/** 展示用：整份读回附件字节（受 50 MiB 上限约束）。 */
export async function readSkillFile(file: SkillMarketFile, signal?: AbortSignal): Promise<Uint8Array> {
  const bytes = new Uint8Array(await (await openSkillFile(file, signal)).arrayBuffer());
  if (!bytes.byteLength) throw new SkillMarketRequestError('skill/market-file-unavailable', '技能文件为空，无法读取说明。');
  if (bytes.byteLength > MAXIMUM_FILE_BYTES) throw new SkillMarketRequestError('skill/market-file-too-large', '技能文件超过 50 MiB 上限，无法在详情中展示。');
  return bytes;
}

const boundedText = (value: string): string => value.length > MAXIMUM_DOCUMENT_CHARS ? `${value.slice(0, MAXIMUM_DOCUMENT_CHARS)}\n\n…（内容过长，此处已截断）` : value;

/**
 * 附件正文：md 附件直接按 UTF-8 读取；zip 附件解出其中的 SKILL.md（取层级最浅的一个）。
 * 非法压缩包、缺少 SKILL.md、条目数或体积超限时返回 undefined，由界面降级为只显示文件信息。
 */
export function skillDocumentText(file: SkillMarketFile, bytes: Uint8Array): string | undefined {
  const decoder = new TextDecoder('utf-8');
  const name = basenameOf(file.filePath).toLowerCase();
  if (name.endsWith('.md')) return boundedText(decoder.decode(bytes));
  if (!name.endsWith('.zip')) return undefined;
  let entries: Record<string, Uint8Array>;
  try {
    let count = 0; let expanded = 0;
    entries = unzipSync(bytes, { filter: info => {
      if (!info.name || info.name.endsWith('/')) return false;
      count += 1; expanded += info.originalSize;
      if (count > MAXIMUM_ARCHIVE_FILES || expanded > MAXIMUM_FILE_BYTES) throw new Error('skill/market-file-too-large');
      return true;
    }});
  } catch { return undefined; }
  const match = Object.keys(entries)
    .filter(path => basenameOf(path).toLowerCase() === 'skill.md')
    .sort((left, right) => left.split('/').length - right.split('/').length)[0];
  const content = match === undefined ? undefined : entries[match];
  return content ? boundedText(decoder.decode(content)) : undefined;
}

/** 宿主侧市场客户端：只声明路径与字段映射；地址、授权头、信封与超时都由通用后台通道负责。 */
export class SkillMarketClient {
  private readonly paths: SkillMarketPaths;
  private readonly backend: SkillMarketBackend;
  /** 最近见到的市场条目：安装/卸载上报时用于补齐后台不认识 id 时也能用的技能标识。 */
  private readonly catalog = new Map<string, SkillMarketItem>();

  constructor(config: Config) {
    if (!config.backend || typeof config.backend.get !== 'function' || typeof config.backend.post !== 'function')
      throw new SkillMarketRequestError('skill/market-unavailable', '技能市场缺少后台通道。');
    this.paths = pathsOf(config.paths);
    this.backend = config.backend;
  }

  /** 最近取到的市场条目（按 id），供安装/卸载上报补齐技能标识。 */
  item(id: string): SkillMarketItem | undefined { return this.catalog.get(id.trim()); }

  async list(input: SkillMarketQuery = {}, signal?: AbortSignal): Promise<SkillMarketPage> {
    // 业务场景与关键词都由服务端筛选：业务场景下发 bizScene（字典 value），关键词下发 keyword；
    // 两者为空时不下发，避免与「全部 / 未输入」混淆。分页是服务端能力，pageNo/pageSize 逐页取数；
    // _t 仅用于防缓存。
    // 按 ID 批量查询时固定第一页，并把每页条数设为 ID 数量，避免后台默认分页截断结果。
    const idList = [...new Set((input.ids ?? []).map(id => id.trim()).filter(Boolean))];
    const page = idList.length ? 1 : input.page && input.page > 0 ? Math.trunc(input.page) : 1;
    const pageSize = idList.length
      ? idList.length
      : input.pageSize && input.pageSize > 0 ? Math.trunc(input.pageSize) : MARKET_LIST_PAGE_SIZE;
    const query = new URLSearchParams({
      pageNo: String(page),
      pageSize: String(pageSize),
      _t: String(Date.now()),
    });
    if (idList.length) query.set('ids', idList.join(','));
    const scene = text(input.scene);
    if (scene) query.set('bizScene', scene);
    const keyword = text(input.keyword);
    if (keyword) query.set('keyword', keyword);
    // 是否内置由后台过滤：1 是、0 否；缺省不下发，避免与「全部」混淆。
    if (input.builtin !== undefined) query.set('isNzzc', input.builtin ? '1' : '0');
    // 是否排除客户端内置技能：仅开关关闭时下发，开关开启时不下发以返回全部。
    if (input.excludeClientBuiltin === true) query.set('excludeClientBuiltin', '1');
    // 授权状态与申请状态同样交给后台过滤；缺省不下发。
    if (input.authStatus !== undefined) query.set('authStatus', input.authStatus);
    if (input.applyStatus !== undefined) query.set('applyStatus', input.applyStatus);
    const result = record(await this.request('GET', this.paths.list, query, undefined, signal));
    if (!result || !Array.isArray(result.records))
      throw new SkillMarketRequestError('skill/market-response-invalid', '技能市场列表返回的数据无法识别，请稍后重试。');
    const items = result.records.flatMap(entry => { const item = itemOf(entry); return item ? [item] : []; });
    for (const item of items) this.catalog.set(item.id, item);
    const total = typeof result.total === 'number' ? count(result.total) : items.length;
    const current = typeof result.current === 'number' && result.current > 0 ? Math.trunc(result.current) : page;
    return { items, total, page: current };
  }

  async categories(signal?: AbortSignal): Promise<readonly SkillScene[]> {
    const result = await this.request('GET', this.paths.categories, undefined, undefined, signal);
    if (!Array.isArray(result))
      throw new SkillMarketRequestError('skill/market-response-invalid', '技能市场业务场景返回的数据无法识别，请稍后重试。');
    return result.flatMap(entry => {
      const row = record(entry); const value = text(row?.value); const label = text(row?.text);
      if (!row || !value || !label) return [];
      const color = text(row.color);
      return [{ value, text: label, ...(color ? { color } : {}) }];
    });
  }

  /**
   * 授权技能索引：本地技能的业务场景标签只能来自后台，因此这里按大页翻页取全。
   * 不假设后台一定接受大页：以「本页是否带回新条目」与后台返回的 total 共同判定是否继续，
   * 既能在后台把 pageSize 压到较小值时继续翻页，也不会在后台忽略分页时反复取同一页。
   */
  async index(signal?: AbortSignal): Promise<readonly SkillMarketAuthorized[]> {
    const rows: SkillMarketAuthorized[] = [];
    const seen = new Set<string>();
    let page = 1;
    for (;;) {
      const listed = await this.list({ page, pageSize: INDEX_PAGE_SIZE }, signal);
      let added = 0;
      for (const item of listed.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        rows.push({
          id: item.id, slug: item.slug, title: item.title, sceneLabels: item.sceneLabels,
          ...(item.icon ? { icon: item.icon } : {}),
          ...(item.builtin === undefined ? {} : { builtin: item.builtin }),
          ...(item.clientBuiltin === undefined ? {} : { clientBuiltin: item.clientBuiltin }),
          authorized: item.authorized,
          applyStatus: item.applyStatus,
        });
        added += 1;
      }
      if (!added || rows.length >= listed.total || page >= INDEX_MAX_PAGES) break;
      page += 1;
    }
    return rows;
  }

  /**
   * 资产签名：按后台编号取签名 envelope（assetType 本期固定 skill）。
   * 未配置签名接口、响应结构不符或后台报错都抛错——安装流程据此 fail closed。
   */
  async signature(assetId: string, signal?: AbortSignal): Promise<AssetSignatureEnvelope> {
    const id = text(assetId);
    if (!id) throw new SkillMarketRequestError(ASSET_SIGNATURE_REASONS.missing, '缺少技能标识，无法获取资产签名。');
    if (!this.paths.signature)
      throw new SkillMarketRequestError(ASSET_SIGNATURE_REASONS.missing, '当前环境未配置资产签名接口，已拒绝安装。');
    const query = new URLSearchParams({ assetType: 'skill', assetId: id });
    const value = await this.request('GET', this.paths.signature, query, undefined, signal);
    try {
      const envelope = parseAssetSignatureEnvelope(value);
      if (envelope.assetType !== 'skill') {
        throw new SkillMarketRequestError(
          ASSET_SIGNATURE_REASONS.assetMismatch,
          `签名返回的资产类型是 ${envelope.assetType}，当前请求的是技能。`,
        );
      }
      return envelope;
    } catch (error) {
      if (error instanceof SkillMarketRequestError) throw error;
      if (error instanceof AssetSignatureError)
        throw new SkillMarketRequestError(error.code, error.message);
      throw new SkillMarketRequestError(ASSET_SIGNATURE_REASONS.invalid, '资产签名返回的数据无法识别，已拒绝安装。');
    }
  }

  /** 只做协议转发：市场不实现请求头、地址拼接与信封解开。 */
  private async request(method: 'GET' | 'POST', path: string, query: URLSearchParams | undefined, body: unknown, signal?: AbortSignal): Promise<unknown> {
    try {
      return method === 'GET'
        ? await this.backend.get(path, query, signal)
        : await this.backend.post(path, body, query, signal);
    } catch (error) {
      throw marketError(error);
    }
  }
}
