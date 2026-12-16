/** 模型市场的公共类型、字典与纯函数；Host 与 Client 共用。 */

/** 授权申请状态：与后台 applyStatus 同口径，缺省 none（未申请）。 */
export type ModelApplyStatus = 'none' | 'pending' | 'approved' | 'rejected';

/** 后台管理系统的单点地址：degraded 时只拿到纯登录地址，界面据此提示手动打开。 */
export interface ModelAdminSsoTarget {
  readonly url: string;
  readonly degraded: boolean;
}

/**
 * 已安装市场模型的执行期授权状态：
 * - `authorized`：有授权，或不是市场来源（用户自建模型完全豁免）；
 * - `unauthorized`：后台明确判定未授权；
 * - `unknown`：取不到授权状态（后台不可用等）——调用方按放行处理。
 */
export type ModelAuthorizationState = 'authorized' | 'unauthorized' | 'unknown';

/** 授权状态查询的一条输入：provider 路由名 + 模型标识，与模型选择器的分组一一对应。 */
export interface ModelAuthorizationQuery {
  readonly provider: string;
  readonly model: string;
}

export interface ModelAuthorizationEntry extends ModelAuthorizationQuery {
  readonly state: ModelAuthorizationState;
}

export interface ModelMarketPaths {
  /** 已授权模型列表（GET）。 */
  readonly list: string;
  /** 资产操作记录上报（POST）：安装/卸载完成后实时上报一条事件，宿主可覆盖。 */
  readonly report?: string;
  /** 后台单点登录参数接口（POST）：生成申请/取消申请跳转用的加密参数。 */
  readonly ssoParams?: string;
}

/**
 * 与 Desktop 随包 workdsh-app.json 的 server 段保持一致；Desktop 可通过插件选项覆盖。
 * 上报路径只在 Host 侧使用（缺省回退到 contracts 的常量），这里写字面量是为了避免
 * 客户端 bundle 引入 contracts 子路径模块（它依赖 node:crypto）。
 */
export const DEFAULT_MODEL_MARKET_PATHS: ModelMarketPaths = {
  list: '/desktop-client/model/queryAuthorizedModelList',
  report: '/desktop-client/asset/operation/report',
  ssoParams: '/sys/generateCasLoginParams',
};

/** 后台字典（与 jeecg 字典 model_provider 一致）。 */
export const MODEL_PROVIDERS = [
  ['OPENAI', 'OpenAI'],
  ['ZHIPU', '智谱AI'],
  ['QIANFAN', '千帆大模型'],
  ['QWEN', '通义千问'],
  ['DEEPSEEK', 'DeepSeek'],
  ['OLLAMA', 'Ollama'],
  ['SELF', '自研'],
] as const;

/** 后台字典（与 jeecg 字典 model_type_new 一致）。 */
export const MODEL_TYPES = [
  ['LLM', '大语言模型'],
  ['MLLM', '多模态模型'],
  ['ASR', '语音识别'],
  ['EMBED', '向量模型'],
  ['Reranker', '重排序模型'],
] as const;

/** 后台字典（与 jeecg 字典 api_protocol 一致）。 */
export const API_PROTOCOLS = [
  ['01', 'OpenAI 兼容'],
  ['02', 'Anthropic'],
  ['03', '自定义 HTTP'],
  ['04', 'gRPC'],
] as const;

/** 自定义模型表单支持的协议（与官方 pi-ai 适配器一致）。 */
export const CUSTOM_API_PROTOCOLS = [
  ['openai-completions', 'OpenAI Chat Completions'],
  ['openai-responses', 'OpenAI Responses'],
  ['anthropic-messages', 'Anthropic Messages'],
] as const;

/** Provider ID：小写字母开头，只含小写字母、数字与连字符，最长 48 字符。 */
export const CUSTOM_PROVIDER_ID = /^[a-z][a-z0-9-]{0,47}$/u;

/** pi-ai 可声明的推理档位，按强度升序；与官方设置页的档位集合一致。 */
export const REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

/** 开启推理等级时的初始档位：Off 加常见三档，与官方编辑器的初始值一致。 */
export const INITIAL_REASONING_LEVELS = ['off', 'low', 'medium', 'high'] as const;

/** 档位到 API 参数值的映射；off 可以为 null，表示不发送任何参数。 */
export type CustomReasoningEfforts = Readonly<Record<string, string | null>>;

/** 校验推理档位声明：未知档位、缺少参数值与只有 Off 都会被官方适配器拒绝。 */
export function validateReasoningEfforts(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return '推理等级配置格式无效。';
  const known = new Set<string>(REASONING_LEVELS);
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return '请至少添加一个档位。';
  for (const [level, wire] of entries) {
    if (!known.has(level)) return `未知的推理档位：${level}。`;
    if (wire === null) {
      if (level !== 'off') return `档位 ${level} 需要填写 API 参数值。`;
      continue;
    }
    if (typeof wire !== 'string' || !wire.trim()) return `档位 ${level} 需要填写 API 参数值。`;
  }
  if (!entries.some(([level]) => level !== 'off')) return '至少添加一个 Off 以外的档位；不需要思考请关闭推理等级。';
  return undefined;
}

export interface CustomModelDefinition {
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly input: readonly ('text' | 'image')[];
  /** 可选推理档位；缺省表示手写模型不提供推理，会话选择器也不会显示推理等级。 */
  readonly reasoningEfforts?: CustomReasoningEfforts;
}

export interface CustomModelDraft {
  readonly providerId: string;
  readonly displayName: string;
  readonly apiUrl: string;
  readonly apiProtocol: string;
  readonly apiKey: string;
  readonly models: readonly CustomModelDefinition[];
  /** Provider 级默认推理档位；留空表示跟随供应商默认。 */
  readonly defaultReasoning?: string;
  readonly setDefault: boolean;
}

/** 市场里展示的本地自定义模型（来自本机安装记录，不是后台授权模型）。 */
export interface CustomModelEntry {
  readonly key: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly apiUrl: string;
  readonly apiProtocol: string;
  readonly models: readonly CustomModelDefinition[];
  /** Provider 级默认推理档位；缺省表示跟随供应商默认。 */
  readonly defaultReasoning?: string;
  readonly installed: true;
  /** 是否为当前会话默认模型。 */
  readonly isDefault: boolean;
}

/** 当前客户端只支持对话模型：语音、向量与重排序模型展示但不可安装。 */
const INSTALLABLE_TYPES = new Set(['LLM', 'MLLM']);

/** 后台 inputTypes 的展示文案；目前只有文本与图片，未知取值原样展示。 */
const INPUT_TYPES: Readonly<Record<string, string>> = { text: '文本', image: '图片' };

/** 后台推理等级表的一行：tier 是档位，value 是发给 API 的参数值。 */
export interface ModelReasoningLevel {
  readonly tier: string;
  readonly value: string;
  readonly description: string;
  /** 消耗速度倍率，保留后台原始精度（例如 0.8001）。 */
  readonly rate: string;
}

/** 官方 pi-ai 适配器支持的协议标识。 */
const PROTOCOL_API: Readonly<Record<string, string>> = {
  '01': 'openai-completions',
  '02': 'anthropic-messages',
};

export interface ModelMarketQuery {
  readonly pageNo?: number;
  readonly pageSize?: number;
  readonly keyword?: string;
  readonly provider?: string;
  readonly modelType?: string;
  readonly apiProtocol?: string;
  readonly isDefault?: boolean;
  /** 授权状态：下发为 `authStatus`（Y 已授权、N 未授权）；缺省表示不筛选。 */
  readonly authStatus?: 'Y' | 'N';
  /** 授权申请状态：下发为 `applyStatus`；缺省表示不筛选。 */
  readonly applyStatus?: ModelApplyStatus;
}

/** 发给界面展示的模型信息：永远不包含 apiKey。 */
export interface ModelMarketModel {
  readonly id: string;
  readonly provider: string;
  readonly providerName: string;
  readonly modelName: string;
  readonly version: string;
  readonly modelCode: string;
  readonly modelType: string;
  readonly modelTypeName: string;
  readonly contextLength: string;
  readonly maxOutputTokens: string;
  /** 逗号分隔的输入模态；为空表示后台未配置。 */
  readonly inputTypes: string;
  readonly reasoningLevelEnabled: boolean;
  readonly reasoningLevels: readonly ModelReasoningLevel[];
  /** 订阅数；后台为 null 时按 0 展示。 */
  readonly subscribeCount: number;
  readonly icon: string;
  readonly apiProtocol: string;
  readonly apiProtocolName: string;
  readonly apiUrl: string;
  readonly isDefault: boolean;
  readonly description: string;
  readonly tag: string;
  readonly owner: string;
  readonly depart: string;
  readonly departName: string;
  readonly createTime: string;
  readonly updateTime: string;
  /**
   * 后台授权状态（isAuthorized：Y/N）。字段缺失或未知取值按已授权处理，
   * 与 MCP 市场对旧后台的兜底一致，避免灰度期把所有模型显示成「未授权」。
   */
  readonly authorized: boolean;
  /** 后台授权申请状态（applyStatus）：缺省或未知取值按 none（未申请）处理。 */
  readonly applyStatus: ModelApplyStatus;
  /** 后台资产编号：与主键不同时用于发起授权申请，缺省回退主键。 */
  readonly assetId?: string;
}

export interface ModelMarketPage {
  readonly current: number;
  readonly pages: number;
  readonly size: number;
  readonly total: number;
  readonly records: readonly ModelMarketModel[];
  /** 本机已安装的模型主键，界面据此显示「已安装」。 */
  readonly installedIds: readonly string[];
}

export interface ModelMarketDetail {
  readonly model: ModelMarketModel;
  readonly installed: boolean;
  readonly route?: string;
}

export interface ModelMarketInstallResult {
  readonly installed: true;
  readonly route: string;
  readonly modelCode: string;
}

export interface ModelMarketUninstallResult {
  readonly uninstalled: true;
  /** 后台上报是否成功；失败不阻断本机卸载。 */
  readonly reported: boolean;
}

export type ModelMarketInstallability =
  | { readonly installable: true }
  | { readonly installable: false; readonly reason: string };

export function dictionaryLabel(options: readonly (readonly [string, string])[], value: string): string {
  return options.find(([key]) => key === value)?.[1] ?? value;
}

/** 逗号分隔的多值字段（inputTypes、tag）展开成去空白的数组。 */
export function splitList(value: string): readonly string[] {
  return value.split(',').map(item => item.trim()).filter(Boolean);
}

/** 输入模态：key 保留后台原始取值（用于配色匹配），label 为展示文案。 */
export interface ModelInputType {
  readonly key: string;
  readonly label: string;
}

/** 输入模态按逗号拆分并翻译；未知取值原样展示。大小写不敏感，兼容 TEXT/text。 */
export function inputTypes(value: string): readonly ModelInputType[] {
  return splitList(value).map(item => ({ key: item, label: INPUT_TYPES[item.toLowerCase()] ?? item }));
}

/** 只取展示文案，供纯文本场景使用。 */
export function inputTypeLabels(value: string): readonly string[] {
  return inputTypes(value).map(item => item.label);
}

/** 添加前的静态校验：类型、协议与必填字段。 */
export function installability(model: ModelMarketModel): ModelMarketInstallability {
  if (!INSTALLABLE_TYPES.has(model.modelType)) return { installable: false, reason: '当前客户端仅支持对话模型' };
  if (!PROTOCOL_API[model.apiProtocol]) return { installable: false, reason: '该协议暂不支持添加' };
  if (!model.modelCode.trim() || !model.apiUrl.trim() || !model.id.trim()) return { installable: false, reason: '模型信息不完整，无法添加' };
  return { installable: true };
}

export function protocolApi(apiProtocol: string): string | undefined {
  return PROTOCOL_API[apiProtocol];
}

/** 不可添加时的按钮文案：类型/协议不支持与后台数据缺失分开表达。 */
export function installActionLabel(model: ModelMarketModel, result: ModelMarketInstallability): string {
  if (result.installable) return '添加';
  if ((model.modelType !== 'LLM' && model.modelType !== 'MLLM') || !protocolApi(model.apiProtocol)) return '不支持';
  return '待完善';
}

/**
 * 后台上下文长度是自由文本（例如 128K、1M、131072）。
 * 解析失败时返回 undefined，让 pi-ai 使用路由默认值，不伪造容量。
 *
 * K/M 按十进制换算（K=1000、M=1000000），与官方上下文面板的显示基准一致
 * （官方 formatTokens 以 1e3/1e6 换算），避免"填 800K 显示 819K"的错位。
 * token 是计数单位，用 1024 会得出偏大的声明值，进而推迟自动压缩。
 */
export function parseContextWindow(value: string | undefined): number | undefined {
  const text = value?.trim().replace(/,/g, '');
  if (!text) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM])?/u.exec(text);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = match[2]?.toLowerCase();
  return Math.round(amount * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1));
}

export interface ModelRouteEntry {
  readonly id: string;
  readonly name: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly input: readonly string[];
  /** 可选推理档位；缺省表示该模型不提供推理，会话选择器也不会显示推理等级。 */
  readonly reasoningEfforts?: CustomReasoningEfforts;
}

/** 已知档位集合：后台 tier 必须命中，未知档位 fail closed 丢弃，不写进配置。 */
const KNOWN_REASONING_LEVELS: ReadonlySet<string> = new Set<string>(REASONING_LEVELS);

/**
 * 把后台推理等级表转换为 pi-ai 的 reasoningEfforts 声明。
 *
 * 映射规则：
 * - 未开启推理等级（reasoningLevelEnabled 为 false）或没有有效档位时返回 undefined，
 *   保持缺省，会话选择器不显示推理等级；
 * - off 档固定写 null（不发送任何参数）；后台 off 的 value 是「关闭思考」这类中文说明，
 *   绝不能当作 wire 参数值透传；
 * - 非 off 档取 value.trim() 作为 wire 值，空值跳过；最终至少要有一个非 off 档位，
 *   否则官方适配器会拒绝「只有 Off」的声明；
 * - 未知档位与重复档位直接丢弃；最后用 validateReasoningEfforts 兜底校验，不通过则不写。
 */
export function reasoningEffortsOf(model: ModelMarketModel): CustomReasoningEfforts | undefined {
  if (!model.reasoningLevelEnabled) return undefined;
  const efforts: Record<string, string | null> = {};
  for (const level of model.reasoningLevels) {
    const tier = level.tier.trim();
    if (!KNOWN_REASONING_LEVELS.has(tier) || tier in efforts) continue;
    if (tier === 'off') {
      efforts.off = null;
      continue;
    }
    const wire = level.value.trim();
    if (wire) efforts[tier] = wire;
  }
  // 兜底校验：空表、只有 Off 等无效声明直接按「无档位」处理，不写入配置。
  if (validateReasoningEfforts(efforts) !== undefined) return undefined;
  return efforts;
}

/**
 * 本机路由里声明的输入模态：以后台「输入类型」为准。
 *
 * 后台把「模型类别」和「输入类型」分开维护：类别仍是大语言模型（LLM）时也能勾选图片。
 * 只看 modelType 会把图片能力丢掉，安装后的配置就变成纯文本模型，图片请求会被适配器拒绝。
 * 只有后台没填输入类型时才退回按类别推断；未知取值不写入，避免官方适配器读到无法识别的模态。
 */
export function modelInputModalities(model: ModelMarketModel): readonly string[] {
  const raw = typeof model.inputTypes === 'string' ? model.inputTypes : '';
  const declared = [...new Set(splitList(raw).map(item => item.toLowerCase()))]
    .filter(item => INPUT_TYPES[item] !== undefined);
  if (declared.length > 0) {
    return declared.includes('text') ? ['text', ...declared.filter(item => item !== 'text')] : declared;
  }
  return model.modelType === 'MLLM' ? ['text', 'image'] : ['text'];
}

/** 把一个市场模型转换为 pi-ai 路由里的模型条目。 */
export function modelRouteEntry(model: ModelMarketModel): ModelRouteEntry {
  const contextWindow = parseContextWindow(model.contextLength);
  const reasoningEfforts = reasoningEffortsOf(model);
  return {
    id: model.modelCode,
    name: model.modelName || model.modelCode,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
    input: modelInputModalities(model),
  };
}

/**
 * 把 token 数格式化为官方界面的 K/M 简写（十进制，与 parseContextWindow 对称）。
 * 只有能整除时才缩写，保证回填输入框后再次解析得到同一个值；
 * 无法整除的旧值（例如按 1024 写入的 131072）保留原数字，不做有损四舍五入。
 */
export function formatCapacity(value: number | undefined): string {
  if (value === undefined) return '';
  if (value >= 1e6 && value % 1e6 === 0) return `${value / 1e6}M`;
  if (value >= 1e3 && value % 1e3 === 0) return `${value / 1e3}K`;
  return String(value);
}

/**
 * 把探测到的模型合并进当前目录：按 id 新增或就地更新，保留原顺序与未选中的手工条目。
 * 覆盖会删除探测未返回的条目、冲掉手工修改，因此这里只在同 id 时用探测结果更新元数据。
 * @param current - 当前目录（调用方先过滤掉完全空白的行）。
 * @param additions - 本次勾选的模型。
 * @param merge - 合并同 id 行的策略；返回原对象表示无变化，不计入 updated。
 * @returns 合并后的目录与新增/更新数量。
 */
export function mergeDiscoveredModels<T extends { readonly id: string }>(
  current: readonly T[],
  additions: readonly T[],
  merge: (existing: T, addition: T) => T,
): { readonly rows: T[]; readonly added: number; readonly updated: number } {
  const rows = [...current];
  let added = 0;
  let updated = 0;
  for (const addition of additions) {
    const id = addition.id.trim();
    const index = rows.findIndex(row => row.id.trim() === id);
    if (index < 0) {
      rows.push(addition);
      added += 1;
      continue;
    }
    const merged = merge(rows[index]!, addition);
    if (merged !== rows[index]) {
      rows[index] = merged;
      updated += 1;
    }
  }
  return { rows, added, updated };
}

/** 归一化后台分页字段（JSON 数字可能是字符串）。 */
export function positiveInteger(value: unknown, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

export function nonNegativeInteger(value: unknown, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : fallback;
}
