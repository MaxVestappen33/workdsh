/** 模型市场的宿主侧服务：授权模型查询、默认模型种子、安装/卸载与安装状态。 */
import { createHash } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import {
  CUSTOM_API_PROTOCOLS, CUSTOM_PROVIDER_ID, DEFAULT_MODEL_MARKET_PATHS, REASONING_LEVELS,
  installability, modelRouteEntry, protocolApi, validateReasoningEfforts,
  type CustomModelDefinition, type CustomModelDraft, type CustomModelEntry, type CustomReasoningEfforts,
  type ModelAdminSsoTarget, type ModelAuthorizationEntry, type ModelAuthorizationQuery, type ModelAuthorizationState,
  type ModelMarketDetail, type ModelMarketInstallResult, type ModelMarketModel, type ModelMarketPage,
  type ModelMarketPaths, type ModelMarketQuery, type ModelMarketUninstallResult,
} from './shared.js';
import { ModelMarketBackend, ModelMarketError, type BackendChannelLike, type BackendModel } from './market.js';
import {
  marketAccountKey, marketConfigFile, marketConfigOwnerFile, marketRecordFile, marketRouteIndexFile,
  readMarketRecords, readMarketRouteIndex, readModelConfig, readModelConfigOwner, routeModelKey,
  writeMarketDefaultsMarker, writeMarketRecords, writeMarketRouteIndex, writeModelConfig, writeModelConfigOwner,
  type InstallRecord, type MarketRecordFile, type MarketRouteIndex, type ModelConfigSnapshot,
} from './records.js';
import {
  ASSET_OPERATION_REPORT_PATH, AssetOperationReporter, assetOperationEventId, clientIdOf, isPermissionFailure,
  type AssetOperationBackend, type AssetOperationFailReason, type AssetOperationResult,
} from 'workdsh-contracts/asset-operation';

const SETTINGS_NS = 'llm-pi-ai';
const DEFAULT_MODEL_NS = 'agent-default-model';
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_RETRY_MIN_MS = 15_000;
const DEFAULT_RETRY_MAX_MS = 300_000;
/** 后台管理系统入口缺省值；与技能/MCP 市场同一地址，由宿主按 workdsh-app.json 覆盖。 */
const DEFAULT_ADMIN_SSO_URL = 'http://localhost:3100/clientSSO';

/**
 * 资产闸门是可选宿主能力：缺失、关闭或 model 子闸门未开启时完全透明，
 * 不解析身份、不读快照、也不改变任何返回结果。判定由 asset-gate 的纯函数给出。
 */
type GateAssetType = 'skill' | 'mcp' | 'expert' | 'expert_group' | 'model' | 'prompt';
/** 审计动作：数据层只上报这五种关键写操作。 */
type GateAuditAction = 'install' | 'enable' | 'restore' | 'uninstall' | 'delete';
interface AssetGateLike {
  enabled(assetType: GateAssetType): boolean;
  /** 触发式校验：进市场页/刷新/写操作完成后做一次 revision 比对；旧版闸门没有该方法时跳过。 */
  refreshNow?(): Promise<void>;
  decide(request: { assetType: GateAssetType; assetId: string; usage: 'read' | 'use' | 'write' }): Promise<{ allow: boolean; reason: string; message: string }>;
  /** 拒绝审计只入队；闸门关闭或上报异常都由实现自行吞掉。 */
  auditDenied?(input: {
    readonly layer: 'data_layer';
    readonly reasonCode: string;
    readonly action?: GateAuditAction;
    readonly assetType?: string;
    readonly assetId?: string;
    readonly assetName?: string;
  }): void;
  /** 当前授权快照（主闸门关闭或尚未就绪时不可用）；`assets.model` 是已授权的模型资产条目。 */
  snapshot?(): {
    readonly revision: string;
    readonly assets: { readonly model: readonly { readonly id: string }[] };
  } | undefined;
  /** 触发一次快照刷新；实现内部自带节流，失败由实现吞掉。 */
  refreshNow?(): void;
  /**
   * 忽略本地 revision 的整份快照刷新（内部有 15 秒节流）：
   * 后台在授权变化时不推进 revision 时，用它拿最新名单。
   */
  refreshNowFull?(): Promise<void>;
  /** 关键写操作审计；同样只入队、不阻断业务。 */
  auditWrite?(input: {
    readonly action: GateAuditAction;
    readonly assetType?: string;
    readonly assetId?: string;
    readonly assetName?: string;
    readonly succeeded: boolean;
    readonly reasonCode?: string;
    readonly failReason?: string;
  }): void;
}
const assetGate = (ctx: Context): AssetGateLike | undefined => ctx.reflect.get('workdshAssetGate') as AssetGateLike | undefined;

/** 拒绝时保留稳定原因码（gate/denied-*）与集中维护的文案，UI 据此区分「未授权」与「后台失败」。 */
export class AssetGateDenied extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'AssetGateDenied';
  }
}

async function requireAsset(ctx: Context, assetType: GateAssetType, assetId: string): Promise<void> {
  const gate = assetGate(ctx);
  if (!gate?.enabled(assetType)) return;
  const decision = await gate.decide({ assetType, assetId, usage: 'write' });
  if (!decision.allow) throw new AssetGateDenied(decision.reason, decision.message);
}

/** 写操作审计的共同元数据。 */
interface WriteAuditMeta {
  readonly action: GateAuditAction;
  readonly assetType?: string;
  readonly assetId?: string;
  readonly assetName?: string;
}

/** 审计异常一律吞掉，绝不影响模型市场业务。 */
function auditWrite(ctx: Context, meta: WriteAuditMeta, succeeded: boolean, failure?: unknown): void {
  try {
    assetGate(ctx)?.auditWrite?.({
      ...meta,
      succeeded,
      ...(succeeded ? {} : { failReason: failure instanceof Error ? failure.message : String(failure ?? '') }),
    });
  } catch {
    // 审计是可选旁路，失败不向调用方抛出。
  }
}

function auditDenied(ctx: Context, meta: WriteAuditMeta, reasonCode: string): void {
  try {
    assetGate(ctx)?.auditDenied?.({ layer: 'data_layer', reasonCode, ...meta });
  } catch {
    // 同上。
  }
}

/** 成功记 write/success，失败记 write/failed，被闸门拒绝时记 denied（带 action 与原因码）。 */
async function auditedWrite<T>(ctx: Context, meta: WriteAuditMeta, run: () => Promise<T>): Promise<T> {
  try {
    const value = await run();
    auditWrite(ctx, meta, true);
    return value;
  } catch (error) {
    if (error instanceof AssetGateDenied) auditDenied(ctx, meta, error.code);
    else auditWrite(ctx, meta, false, error);
    throw error;
  }
}

/** 不抛错的授权判断，供后台自动安装分支使用。 */
async function gateAllows(ctx: Context, assetId: string): Promise<boolean> {
  const gate = assetGate(ctx);
  if (!gate?.enabled('model')) return true;
  return (await gate.decide({ assetType: 'model', assetId, usage: 'write' })).allow;
}

type SettingsPathOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] };

interface SettingsDescriptorLike {
  readonly ns: string;
  readonly value?: unknown;
  readonly user?: unknown;
  readonly revision: number;
}

interface SettingsLike {
  readonly writable: boolean;
  describe(options?: { redactSecrets?: boolean }): readonly SettingsDescriptorLike[];
  mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>;
}

/** 与 settings 服务解耦的最小可用面：官方未挂载时明确报错，而不是静默写坏配置。 */
type ContextWithSettings = Context & { settings?: SettingsLike };

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

const providersOf = (descriptor: SettingsDescriptorLike | undefined): Record<string, unknown> =>
  record(record(descriptor?.value)?.providers) ?? {};

const providerOf = (providers: Record<string, unknown>, route: string): Record<string, unknown> =>
  record(providers[route]) ?? {};

const modelsOf = (provider: Record<string, unknown>): Record<string, unknown>[] =>
  Array.isArray(provider.models) ? provider.models.flatMap(item => { const row = record(item); return row ? [row] : []; }) : [];

const isConflict = (cause: unknown): boolean =>
  cause !== null && typeof cause === 'object'
  && ((cause as { code?: unknown }).code === 'SETTINGS_CONFLICT' || (cause as { name?: unknown }).name === 'SettingsConflictError');

function routeBase(provider: string): string {
  const slug = provider.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  return slug ? `workdsh-${slug}` : 'workdsh-model';
}

/**
 * 凭据引用名。账号隔离后新安装的密钥名追加账号指纹后缀，
 * 避免同一台电脑上另一个账号安装同一路由时覆盖前一个账号的 Key；
 * 未注入账号目录（Web / 单机）时保持原来的名字。
 */
function credentialName(route: string, accountTag = ''): string {
  const base = `${route.replace(/-/gu, '_').toUpperCase()}_API_KEY`;
  return accountTag ? `${base}_${accountTag.toUpperCase()}` : base;
}

function groupHashOf(model: BackendModel): string {
  return createHash('sha256')
    .update(`${model.provider}\u0000${model.apiProtocol}\u0000${model.apiUrl}\u0000${model.apiKey}`)
    .digest('hex');
}

function sanitize(model: BackendModel): ModelMarketModel {
  // 已经归一化过的字段不能再走一遍 normalizeModel：它会按后台原始字段名重新取值，
  // 导致 detail 返回的 providerName / departName 等 _dictText 结果丢失。
  const { apiKey: _apiKey, ...safe } = model;
  return safe;
}

const customProtocols = new Set<string>(CUSTOM_API_PROTOCOLS.map(([value]) => value));

/** Provider 级默认推理档位：有值时写入 reasoning，留空时删除该字段以跟随供应商默认。 */
function reasoningOp(route: string, level: string | undefined): SettingsPathOp {
  return level
    ? { op: 'set', path: ['providers', route, 'reasoning'], value: level }
    : { op: 'unset', path: ['providers', route, 'reasoning'] };
}

function invalidCustom(message: string): never {
  throw new ModelMarketError('model-market/invalid-custom', message);
}

function parseCustomModels(value: unknown): readonly CustomModelDefinition[] {
  if (!Array.isArray(value) || value.length === 0) invalidCustom('请至少填写一个模型。');
  const seen = new Set<string>();
  return value.map(raw => {
    const row = record(raw);
    if (!row) invalidCustom('模型信息格式无效。');
    const id = text(row.id).trim();
    if (!id) invalidCustom('模型 ID 不能为空。');
    if (seen.has(id)) invalidCustom(`模型 ID 重复：${id}。`);
    seen.add(id);
    const contextValue = row.contextWindow;
    if (contextValue !== undefined && (typeof contextValue !== 'number' || !Number.isInteger(contextValue) || contextValue <= 0)) {
      invalidCustom(`模型 ${id} 的上下文窗口必须是正整数。`);
    }
    const maxValue = row.maxTokens;
    if (maxValue !== undefined && (typeof maxValue !== 'number' || !Number.isInteger(maxValue) || maxValue <= 0)) {
      invalidCustom(`模型 ${id} 的最大输出 token 数必须是正整数。`);
    }
    const inputs = Array.isArray(row.input)
      ? [...new Set(row.input.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image'))]
      : [];
    if (!inputs.length) invalidCustom(`模型 ${id} 至少选择一种输入类型。`);
    // 推理档位先整体校验再写入：官方适配器会拒绝空值、未知档位与只有 Off 的声明。
    let reasoningEfforts: CustomReasoningEfforts | undefined;
    if (row.reasoningEfforts !== undefined) {
      const invalid = validateReasoningEfforts(row.reasoningEfforts);
      if (invalid) invalidCustom(`模型 ${id}：${invalid}`);
      reasoningEfforts = Object.fromEntries(Object.entries(row.reasoningEfforts as Record<string, string | null>)
        .map(([level, wire]) => [level, wire === null ? null : wire.trim()]));
    }
    return {
      id,
      name: text(row.name).trim() || id,
      ...(contextValue === undefined ? {} : { contextWindow: contextValue }),
      ...(maxValue === undefined ? {} : { maxTokens: maxValue }),
      input: inputs,
      ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
    };
  });
}

function parseCustomDraft(value: unknown, options: { requireKey?: boolean } = {}): CustomModelDraft {
  const row = record(value);
  if (!row) invalidCustom('自定义模型信息格式无效。');
  const providerId = text(row.providerId).trim();
  if (!CUSTOM_PROVIDER_ID.test(providerId)) invalidCustom('Provider ID 必须以小写字母开头，且只包含小写字母、数字和连字符。');
  const apiUrl = text(row.apiUrl).trim();
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    invalidCustom('API 地址不是有效的 URL。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') invalidCustom('API 地址必须使用 HTTP 或 HTTPS。');
  const apiProtocol = text(row.apiProtocol).trim();
  if (!customProtocols.has(apiProtocol)) invalidCustom('请选择支持的 API 协议。');
  const apiKey = text(row.apiKey).trim();
  if (!apiKey && options.requireKey !== false) invalidCustom('请填写 API 密钥。');
  const models = parseCustomModels(row.models);
  // Provider 级默认档位必须真实存在于某个模型的档位表中，否则官方解析会静默忽略。
  const defaultReasoning = text(row.defaultReasoning).trim();
  if (defaultReasoning) {
    if (!(REASONING_LEVELS as readonly string[]).includes(defaultReasoning)) {
      invalidCustom(`未知的默认推理等级：${defaultReasoning}。`);
    }
    if (!models.some(model => model.reasoningEfforts && defaultReasoning in model.reasoningEfforts)) {
      invalidCustom(`默认推理等级 ${defaultReasoning} 未在任何模型的推理档位中声明。`);
    }
  }
  return {
    providerId,
    displayName: text(row.displayName).trim() || providerId,
    apiUrl,
    apiProtocol,
    apiKey,
    models,
    ...(defaultReasoning ? { defaultReasoning } : {}),
    setDefault: row.setDefault === true,
  };
}

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined;

function inputModalities(value: unknown): readonly ('text' | 'image')[] {
  const rows = Array.isArray(value) ? value : [];
  const result = new Set<'text' | 'image'>();
  for (const item of rows) {
    const label = text(item).toLowerCase();
    if (label.includes('image') || label.includes('vision')) result.add('image');
    if (label.includes('text')) result.add('text');
  }
  return result.size ? [...result] : ['text'];
}

/** 把 OpenAI / Anthropic 的模型列表响应归一化为表单候选。 */
function discoveredModels(payload: unknown): readonly CustomModelDefinition[] {
  const root = record(payload) ?? {};
  const source = Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.models)
      ? root.models
      : record(root.models)
        ? Object.entries(root.models as Record<string, unknown>).map(([id, value]) => ({ ...(record(value) ?? {}), id }))
        : [];
  const seen = new Set<string>();
  return source.flatMap(raw => {
    const row = record(raw);
    if (!row) return [];
    const id = text(row.id).trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const contextWindow = positiveNumber(row.context_window)
      ?? positiveNumber(row.context_length)
      ?? positiveNumber(row.max_input_tokens)
      ?? positiveNumber(row.contextWindow);
    const maxTokens = positiveNumber(row.max_output_tokens)
      ?? positiveNumber(row.max_tokens)
      ?? positiveNumber(row.maxTokens);
    return [{
      id,
      name: text(row.display_name) || text(row.name) || id,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      input: inputModalities(row.input ?? row.input_modalities ?? row.inputModalities ?? row.modalities),
    }];
  });
}

export interface ModelMarketOptions {
  /** 市场接口路径；Desktop 从 workdsh-app.json 注入，未配置时回退到内置默认值。 */
  readonly paths?: Partial<ModelMarketPaths>;
  /** 安装记录与默认模型标记所在目录；Desktop 按账号注入，未注入时回退到 DSH_HOME 下的共享目录。 */
  readonly stateDir?: string;
  /** 客户端应用标识：由宿主（Desktop）从 ServerConfig.appId 注入，用于资产操作记录。 */
  readonly clientId?: string;
  /** 后台管理系统入口地址：由宿主注入 ServerConfig.adminSsoUrl，缺省回退内置地址。 */
  readonly ssoUrl?: string;
}

/** 反查结果只保留判定需要的信息：来源标记与后台资产编号。 */
export interface ModelInstallBasis {
  readonly kind: 'market' | 'custom';
  readonly source?: 'market' | 'local';
  readonly assetId?: string;
}

export interface ModelMarketServiceApi {
  available(): Promise<boolean>;
  list(input?: ModelMarketQuery, signal?: AbortSignal): Promise<ModelMarketPage>;
  detail(id: string, signal?: AbortSignal): Promise<ModelMarketDetail>;
  /**
   * 执行期反查：按 route + modelCode 找安装记录，只返回判定需要的来源与后台编号。
   *
   * 读的是按账号注入的安装记录文件，所以结果天然按账号隔离；查不到表示用户在官方
   * 设置里自填的 provider，由调用方按自建豁免。
   */
  installManifestOfModel(route: string, modelCode: string): Promise<ModelInstallBasis | undefined>;
  install(id: string, signal?: AbortSignal): Promise<ModelMarketInstallResult>;
  uninstall(id: string, signal?: AbortSignal): Promise<ModelMarketUninstallResult>;
  /** 本机自定义模型（来自安装记录，不属于后台授权列表）。 */
  customList(): Promise<readonly CustomModelEntry[]>;
  customInstall(input: unknown): Promise<CustomModelEntry>;
  /** 编辑已安装的自定义模型；key 可以省略 custom: 前缀。 */
  customUpdate(key: string, input: unknown): Promise<CustomModelEntry>;
  customUninstall(key: string): Promise<ModelMarketUninstallResult>;
  /** 用当前表单的地址、协议和密钥探测可用的模型目录。 */
  customDiscover(input: unknown): Promise<readonly CustomModelDefinition[]>;
  /** 授权申请/取消申请的后台单点地址：菜单与业务参数由界面给出。 */
  adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ModelAdminSsoTarget>;
  /**
   * 执行期授权状态：按 provider 路由 + 模型标识反查安装记录。
   * 非市场来源完全豁免；市场来源查后台授权（缓存 60 秒，取不到时沿用上次已知结论，
   * 从未取到过则返回 unknown 由调用方放行）。
   */
  authorizationOf(provider: string, model: string, signal?: AbortSignal): Promise<ModelAuthorizationState>;
  /** 批量授权状态：模型选择器一次取全，避免逐个往返。 */
  authorizationsOf(items: readonly ModelAuthorizationQuery[], signal?: AbortSignal): Promise<readonly ModelAuthorizationEntry[]>;
  /** 一次性回填：为旧安装记录补写安装清单；幂等、可重复执行。 */
  backfillInstallManifests(): Promise<{ readonly scanned: number; readonly written: number; readonly failed: number }>;
  /** 把整机共享的 llm-pi-ai 配置切换为当前账号的快照；每个账号进程启动时执行一次。 */
  syncAccountConfig(): Promise<void>;
}

declare module '@deepseek-ai/cordis' { interface Context { workdshModelMarket: ModelMarketServiceApi } }

export class ModelMarketService extends Service implements ModelMarketServiceApi {
  static inject = ['settings', 'credentials', 'connection'];
  private readonly backend: ModelMarketBackend;
  /** 安装记录文件；按账号注入 stateDir 后每个账号各自一份。 */
  private readonly recordsFile: string;
  /** 设备级共享的路由索引；不随账号变化，用于跨账号复用路由与识别市场来源。 */
  private readonly routeIndexFile: string;
  private readonly stateDir: string | undefined;
  /** 账号快照文件：llm-pi-ai.providers 与 agent-default-model 的用户层取值。 */
  private readonly configFile: string;
  /** 迁移归属文件：记录哪个账号接管了隔离前的共享配置。 */
  private readonly configOwnerFile: string;
  /** 快照归属键（账号目录名，未注入时为 shared）。 */
  private readonly accountKey: string;
  /** 账号凭据后缀；未注入账号目录时为空，保持原来的固定名字。 */
  private readonly accountTag: string;
  /** 客户端应用标识（server.appId）：宿主注入；缺失时跳过资产操作记录。 */
  private readonly clientId: string | undefined;
  /** 资产操作记录接口路径：宿主注入优先，否则用内置缺省值。 */
  private readonly reportPath: string;
  /** 后台管理系统入口：宿主注入 ServerConfig.adminSsoUrl，缺省回退本机地址。 */
  private readonly ssoUrl: string;
  /**
   * 授权判定改成读资产授权快照：按 snapshot.revision 记忆已授权集合，
   * revision 变化时重建；主闸门关闭拿不到快照时返回 undefined。
   */
  private authMemo?: { readonly revision: string; readonly entitled: ReadonlySet<string> };
  /** 串行化安装/卸载与默认模型种子，避免同一配置被并发写坏。 */
  private serial: Promise<unknown> = Promise.resolve();
  private defaultsTimer?: ReturnType<typeof setTimeout>;
  private defaultsDone = false;
  /** 完成标记已写入；Desktop 过场页只等这一个文件。 */
  private defaultsReady = false;
  private retryDelay = DEFAULT_RETRY_MIN_MS;
  /** 账号配置对齐进行中：期间不把共享配置回写成快照，避免把别的账号的配置记到自己名下。 */
  private configSyncing = false;
  /** 首次对齐已完成：官方设置页的改动才能回写快照。 */
  private configReady = false;
  private configTimer?: ReturnType<typeof setTimeout>;

  constructor(ctx: Context, options: ModelMarketOptions = {}) {
    super(ctx, 'workdshModelMarket');
    const paths: ModelMarketPaths = { ...DEFAULT_MODEL_MARKET_PATHS, ...options.paths };
    this.stateDir = options.stateDir;
    this.clientId = options.clientId;
    this.recordsFile = marketRecordFile(options.stateDir);
    this.routeIndexFile = marketRouteIndexFile(options.stateDir);
    this.configFile = marketConfigFile(options.stateDir);
    this.configOwnerFile = marketConfigOwnerFile(options.stateDir);
    this.accountKey = marketAccountKey(options.stateDir);
    // 未注入账号目录时不追加后缀：Web/单机沿用原有凭据名，避免无谓的迁移。
    this.accountTag = options.stateDir ? createHash('sha256').update(this.accountKey).digest('hex').slice(0, 8) : '';
    this.reportPath = options.paths?.report?.trim() || DEFAULT_MODEL_MARKET_PATHS.report || ASSET_OPERATION_REPORT_PATH;
    const sso = typeof options.ssoUrl === 'string' ? options.ssoUrl.trim() : '';
    this.ssoUrl = /^https?:\/\//u.test(sso) ? sso.replace(/\/+$/u, '') : DEFAULT_ADMIN_SSO_URL;
    this.backend = new ModelMarketBackend(
      () => this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined,
      paths,
    );
  }

  [Service.init](): void {
    this.ctx.effect(() => () => {
      if (this.defaultsTimer) clearTimeout(this.defaultsTimer);
      this.defaultsTimer = undefined;
      if (this.configTimer) clearTimeout(this.configTimer);
      this.configTimer = undefined;
    }, 'workdsh.modelMarket.defaults');
    // 官方设置页直接改共享配置时也要回写当前账号快照：否则 A 账号的手工修改会在 B 登录后被覆盖丢失。
    this.ctx.effect(() => {
      const host = this.ctx as unknown as {
        on?: (name: string, handler: (ns: unknown) => void) => unknown;
      };
      const off = host.on?.('settings/document-updated', (ns: unknown) => {
        const name = typeof ns === 'string' ? ns : '';
        if (name === SETTINGS_NS || name === DEFAULT_MODEL_NS) this.scheduleConfigCapture();
      });
      return () => {
        if (typeof off === 'function') (off as () => void)();
      };
    }, 'workdsh.modelMarket.config');
    // 账号配置对齐必须先于默认模型补齐：避免刚登录的账号继承上一个账号的 Provider。
    void this.enqueue(async () => {
      await this.syncAccountConfig();
      await this.migrateAccountState();
    }).catch(cause => {
      this.ctx.logger.warn(`模型市场：账号模型配置对齐失败（${cause instanceof Error ? cause.message : String(cause)}）。`);
    });
    // 登录绑定由身份提供方稍后建立；延迟首次尝试，失败后按指数退避重试。
    this.scheduleDefaults(3_000);
  }

  /**
   * 把整机共享的 llm-pi-ai 配置对齐为当前账号的快照。
   *
   * - 有快照：直接用快照覆盖共享配置（换回该账号时看到的就是自己的模型）；
   * - 无快照且没有归属：第一个启动隔离版的账号接管升级前已有的共享配置；
   * - 无快照且归属别的账号：当前账号从空配置开始，绝不继承别人的模型。
   */
  async syncAccountConfig(): Promise<void> {
    if (this.configReady) return;
    const settings = (this.ctx as ContextWithSettings).settings;
    if (!settings) {
      this.configReady = true;
      return;
    }
    this.configSyncing = true;
    try {
      const snapshot = await readModelConfig(this.configFile);
      if (snapshot) {
        await this.applyModelConfig(snapshot);
      } else {
        const owner = await readModelConfigOwner(this.configOwnerFile);
        if (owner === undefined || owner === this.accountKey) {
          // 首个账号接管现有共享配置（升级迁移），或此前由本账号接管但快照被删。
          if (owner === undefined) await writeModelConfigOwner(this.accountKey, this.configOwnerFile);
          await this.persistModelConfig();
        } else {
          // 别的账号拥有隔离前的配置：当前账号必须是空白配置。
          const empty: ModelConfigSnapshot = { version: 1, providers: {}, defaultModel: null };
          await this.applyModelConfig(empty);
          await writeModelConfig(empty, this.configFile);
        }
      }
      this.configReady = true;
    } finally {
      this.configSyncing = false;
    }
  }

  async available(): Promise<boolean> {
    return this.backend.available();
  }

  async list(input: ModelMarketQuery = {}, signal?: AbortSignal): Promise<ModelMarketPage> {
    // 加载列表前先触发一次整份快照刷新（宿主内部有 15 秒节流），避免授权信息陈旧。
    const refresh = assetGate(this.ctx)?.refreshNowFull?.();
    if (refresh) void refresh.catch(() => {});
    else assetGate(this.ctx)?.refreshNow?.();
    const page = await this.backend.list(input, signal);
    // 市场页被打开时也尝试补齐默认模型，避免用户必须先重启客户端。
    this.scheduleDefaults(0);
    // 列表不再按读权限过滤：授权状态由后台 isAuthorized 下发并由界面展示，
    // 未授权条目必须留在列表里，才能筛出「未授权」并给出申请入口；添加/移除仍由闸门拦截。
    return { ...page, installedIds: await this.installedIds() };
  }

  /** 授权申请/取消申请的后台单点地址：菜单与业务参数由界面给出，宿主只负责生成参数。 */
  async adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ModelAdminSsoTarget> {
    return this.backend.adminSsoTarget(menuId, bizParams, this.ssoUrl, signal);
  }

  async detail(id: string, signal?: AbortSignal): Promise<ModelMarketDetail> {
    const model = await this.backend.get(id, signal);
    const records = await readMarketRecords(this.recordsFile);
    const installed = (await this.installedIds()).includes(id);
    return { model: sanitize(model), installed, ...(installed && records.installs[id] ? { route: records.installs[id].route } : {}) };
  }

  async installManifestOfModel(route: string, modelCode: string): Promise<ModelInstallBasis | undefined> {
    if (!route || !modelCode) return undefined;
    const records = await readMarketRecords(this.recordsFile);
    // 同一 route 下按 modelCode 唯一命中；market 用单值，custom 可能有多个模型。
    for (const install of Object.values(records.installs)) {
      if (install.route !== route) continue;
      const custom = install.kind === 'custom';
      const matched = custom ? install.modelCodes?.includes(modelCode) === true : install.modelCode === modelCode;
      if (!matched) continue;
      return {
        kind: custom ? 'custom' : 'market',
        ...(install.manifest
          ? { source: install.manifest.source, ...(install.manifest.assetId ? { assetId: install.manifest.assetId } : {}) }
          : {}),
      };
    }
    return undefined;
  }

  /**
   * 执行期授权判定：先看后台默认模型（无需授权），再读资产授权快照。
   * 自建/非市场模型一律已授权；主闸门关闭、拿不到快照时，市场模型按未授权处理。
   */
  async authorizationOf(provider: string, model: string, signal?: AbortSignal): Promise<ModelAuthorizationState> {
    if (!provider || !model) return 'authorized';
    const records = await readMarketRecords(this.recordsFile);
    const index = await readMarketRouteIndex(this.routeIndexFile);
    const assetIds = this.marketAssetIdsOf(records, provider, model, index);
    if (assetIds === undefined) return 'authorized';
    const gate = assetGate(this.ctx);
    // 关闸时判定统一在客户端：市场模型一律按已授权处理，不使用缓存的授权索引。
    if (gate && !gate.enabled('model')) return 'authorized';
    gate?.refreshNow?.();
    const entitled = this.entitledIds();
    return entitled !== undefined && assetIds.some(id => entitled.has(id)) ? 'authorized' : 'unauthorized';
  }

  /**
   * 模型选择器批量入口：与单个判定同一套口径，全程不产生后台模型查询。
   */
  async authorizationsOf(items: readonly ModelAuthorizationQuery[], signal?: AbortSignal): Promise<readonly ModelAuthorizationEntry[]> {
    // 关闸时不判定、不读缓存：所有条目统一按已授权返回。
    const gate = assetGate(this.ctx);
    if (gate && !gate.enabled('model')) {
      return items.map(item => ({ provider: item.provider, model: item.model, state: 'authorized' as const }));
    }
    // 打开面板时强制要一份整份快照（15 秒节流内直接复用）；最多等 300ms，
    // 慢的时候先用当前已恢复的快照出结论，不把面板拖住。
    const refresh = gate?.refreshNowFull?.();
    if (refresh) await Promise.race([refresh.catch(() => {}), new Promise(resolve => setTimeout(resolve, 300))]);
    else gate?.refreshNow?.();
    const records = await readMarketRecords(this.recordsFile);
    const index = await readMarketRouteIndex(this.routeIndexFile);
    const entitled = this.entitledIds();
    return items.map(item => {
      const assetIds = this.marketAssetIdsOf(records, item.provider, item.model, index);
      const authorized = assetIds === undefined
        || (entitled !== undefined && assetIds.some(id => entitled.has(id)));
      return { provider: item.provider, model: item.model, state: authorized ? 'authorized' : 'unauthorized' };
    });
  }

  /**
   * 按后台资产编号反查市场安装记录：
   * 先按 route + 模型精确匹配，再退化到只看模型——同一资产换过 route 时仍能认出；
   * 自建 provider 及其模型直接豁免（返回 undefined，视为已授权）。
   *
   * 同一 route + modelCode 可能因后台重新签发资产编号而残留多条记录，
   * 这里返回全部候选，由调用方按「任一候选仍在授权快照中」判定，
   * 避免历史遗留的旧编号（已不在快照里）把仍在授权的当前模型误判为未授权。
   */
  private marketAssetIdsOf(
    records: MarketRecordFile,
    provider: string,
    model: string,
    index: MarketRouteIndex,
  ): readonly string[] | undefined {
    const entries = Object.entries(records.installs);
    for (const [, install] of entries) {
      if (install.kind === 'custom' && install.route === provider && install.modelCodes?.includes(model)) return undefined;
    }
    const market = entries.filter(([key, install]) => install.kind !== 'custom' && this.assetIdOf(key, install) !== undefined);
    const exact = market.filter(([, install]) => install.route === provider && install.modelCode === model);
    const matched = exact.length ? exact : market.filter(([, install]) => install.modelCode === model);
    const ids = new Set(matched.flatMap(([key, install]) => {
      const id = this.assetIdOf(key, install);
      return id === undefined ? [] : [id];
    }));
    if (ids.size) return [...ids];
    // 跨账号：共享配置里残留了别的账号安装的市场模型，当前账号没有安装记录。
    // 这种情况不能按「用户自建」豁免，否则未授权账号可以直接使用；返回空集合即按未授权处理。
    if (index.models[routeModelKey(provider, model)]?.source === 'market') return [];
    return undefined;
  }

  /** 市场安装的资产编号：优先 manifest.assetId，老记录没有 manifest 时用数字记录键兜底。 */
  private assetIdOf(key: string, install: InstallRecord): string | undefined {
    const id = install.manifest?.assetId ?? key;
    return /^\d+$/.test(id) ? id : undefined;
  }

  /** 快照里的已授权模型集合：按 revision + 闸门状态记忆；关闸或快照未就绪时返回 undefined。 */
  private entitledIds(): ReadonlySet<string> | undefined {
    const gate = assetGate(this.ctx);
    // 关闸时不得继续使用缓存的授权索引：直接跳过，由调用方按已授权处理。
    if (gate && !gate.enabled('model')) return undefined;
    const snapshot = gate?.snapshot?.();
    if (!snapshot) return undefined;
    if (this.authMemo?.revision !== snapshot.revision) {
      this.authMemo = { revision: snapshot.revision, entitled: new Set(snapshot.assets.model.map(entry => entry.id)) };
    }
    return this.authMemo.entitled;
  }

  async install(id: string, signal?: AbortSignal): Promise<ModelMarketInstallResult> {
    // 安装判授权；卸载始终放行。两者都记关键写操作。
    return auditedWrite(this.ctx, { action: 'install', assetType: 'model', assetId: id }, async () => {
      await requireAsset(this.ctx, 'model', id);
      return this.enqueue(() => this.installInternal(id, signal, true));
    });
  }

  /**
   * 卸载：本机配置移除成功后上报 uninstall/success，失败上报 failed 后照常抛出；
   * 上报失败只记日志，不阻断本机卸载（结果通过 reported 暴露）。
   */
  async uninstall(id: string, signal?: AbortSignal): Promise<ModelMarketUninstallResult> {
    return auditedWrite(this.ctx, { action: 'uninstall', assetType: 'model', assetId: id }, async () => {
      const eventId = assetOperationEventId();
      try {
        await this.enqueue(() => this.uninstallInternal(id, signal));
      } catch (cause) {
        await this.reportFailure(id, id, eventId, 'uninstall', cause, signal);
        throw cause;
      }
      // 卸载时不再额外查询后台：assetName 先传标识，后台按 assetType + assetId 补全名称。
      const reported = await this.reportOperation(id, id, eventId, 'uninstall', { result: 'success' });
      return { uninstalled: true, reported };
    });
  }

  /**
   * 一次性回填：为没有安装清单的旧记录补写清单（幂等、失败不阻断启动）。
   * 来源按既有记录推定：market 记录用 installs 的键作为后台编号；custom 记录记 local。
   */
  async backfillInstallManifests(): Promise<{ scanned: number; written: number; failed: number }> {
    return this.enqueue(() => this.backfillInstallManifestsInternal());
  }

  private async backfillInstallManifestsInternal(): Promise<{ scanned: number; written: number; failed: number }> {
    const records = await readMarketRecords(this.recordsFile);
    const entries = Object.entries(records.installs);
    let written = 0;
    const installs: Record<string, InstallRecord> = {};
    for (const [id, record] of entries) {
      if (record.manifest) { installs[id] = record; continue; }
      installs[id] = {
        ...record,
        manifest: {
          assetType: 'model',
          ...(record.kind === 'custom' ? {} : { assetId: id }),
          source: record.kind === 'custom' ? 'local' : 'market',
          installedAt: record.installedAt || new Date().toISOString(),
        },
      };
      written += 1;
    }
    if (written) await writeMarketRecords({ ...records, installs }, this.recordsFile);
    return { scanned: entries.length, written, failed: 0 };
  }

  async customList(): Promise<readonly CustomModelEntry[]> {
    const descriptor = this.descriptor(SETTINGS_NS);
    if (!descriptor) return [];
    const providers = providersOf(descriptor);
    const records = await readMarketRecords(this.recordsFile);
    const defaultSelection = record(this.descriptor(DEFAULT_MODEL_NS)?.value) ?? {};
    return Object.entries(records.installs).flatMap(([key, install]) => {
      if (install.kind !== 'custom') return [];
      const provider = record(providers[install.route]);
      if (!provider) return [];
      const models = modelsOf(provider).flatMap(row => {
        const id = text(row.id);
        if (!id) return [];
        const contextWindow = typeof row.contextWindow === 'number' ? row.contextWindow : undefined;
        const maxTokens = typeof row.maxTokens === 'number' ? row.maxTokens : undefined;
        const inputs = Array.isArray(row.input)
          ? row.input.filter((item): item is 'text' | 'image' => item === 'text' || item === 'image')
          : [];
        const efforts = record(row.reasoningEfforts);
        const reasoningEfforts: CustomReasoningEfforts | undefined = efforts
          ? Object.fromEntries(Object.entries(efforts).filter(([, wire]) => wire === null || typeof wire === 'string')) as CustomReasoningEfforts
          : undefined;
        return [{
          id,
          name: text(row.name) || id,
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(maxTokens === undefined ? {} : { maxTokens }),
          input: inputs.length ? inputs : ['text'] as const,
          ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
        }];
      });
      const defaultReasoning = text(provider.reasoning).trim();
      return [{
        key,
        providerId: install.route,
        displayName: text(provider.displayName) || install.route,
        apiUrl: text(provider.baseURL),
        apiProtocol: text(provider.api),
        models,
        ...(defaultReasoning ? { defaultReasoning } : {}),
        installed: true as const,
        isDefault: text(defaultSelection.provider) === install.route,
      }];
    }).sort((left, right) => left.displayName.localeCompare(right.displayName, 'zh-CN'));
  }

  async customInstall(input: unknown): Promise<CustomModelEntry> {
    return this.enqueue(() => this.customInstallInternal(input));
  }

  async customUpdate(key: string, input: unknown): Promise<CustomModelEntry> {
    return this.enqueue(() => this.customUpdateInternal(key, input));
  }

  async customUninstall(key: string): Promise<ModelMarketUninstallResult> {
    return this.enqueue(() => this.customUninstallInternal(key));
  }

  async customDiscover(input: unknown): Promise<readonly CustomModelDefinition[]> {
    return this.discoverCustomModels(input);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.serial.then(task, task);
    this.serial = run.then(() => undefined, () => undefined);
    return run;
  }

  private settings(): SettingsLike {
    const service = (this.ctx as ContextWithSettings).settings;
    if (!service) throw new ModelMarketError('model-market/settings-unavailable', '当前环境缺少模型配置，无法添加。');
    return service;
  }

  private descriptor(ns: string): SettingsDescriptorLike | undefined {
    return this.settings().describe({ redactSecrets: true }).find(item => item.ns === ns);
  }

  /** 用户层 provider 表；视图没有用户层概念时（测试桩）退回解析后的值。 */
  private userProvidersOf(descriptor: SettingsDescriptorLike | undefined): Record<string, unknown> {
    if (!descriptor) return {};
    if (descriptor.user === undefined) return providersOf(descriptor);
    return record(record(descriptor.user)?.providers) ?? {};
  }

  /** 用户层默认模型；与 provider 表同一口径，避免把组成层默认值写进账号快照。 */
  private userDefaultOf(descriptor: SettingsDescriptorLike | undefined): Record<string, unknown> {
    if (!descriptor) return {};
    const source = descriptor.user === undefined ? descriptor.value : descriptor.user;
    return record(source) ?? {};
  }

  /** 当前账号的配置快照：只含用户层配置，不含组成层默认值与任何密钥。 */
  private currentModelConfig(): ModelConfigSnapshot {
    const providers = this.userProvidersOf(this.descriptor(SETTINGS_NS));
    const defaultModel = this.userDefaultOf(this.descriptor(DEFAULT_MODEL_NS));
    return {
      version: 1,
      providers,
      defaultModel: Object.keys(defaultModel).length ? defaultModel : null,
    };
  }

  /**
   * 把目标配置写入共享设置：只增删改用户层出现过的 provider，避开组成层默认值，
   * 因此在只读环境下也能安全跳过。
   */
  private async applyModelConfig(target: ModelConfigSnapshot): Promise<void> {
    const settings = this.settings();
    if (!settings.writable) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const descriptor = this.descriptor(SETTINGS_NS);
      if (!descriptor) return;
      const current = this.userProvidersOf(descriptor);
      const ops: SettingsPathOp[] = [];
      for (const route of Object.keys(current)) {
        if (!(route in target.providers)) ops.push({ op: 'unset', path: ['providers', route] });
      }
      for (const [route, value] of Object.entries(target.providers)) {
        if (JSON.stringify(current[route]) === JSON.stringify(value)) continue;
        ops.push({ op: 'set', path: ['providers', route], value });
      }
      if (ops.length === 0) break;
      try {
        await settings.mutate(SETTINGS_NS, ops, descriptor.revision);
        break;
      } catch (cause) {
        if (attempt === 0 && isConflict(cause)) continue;
        throw cause;
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const descriptor = this.descriptor(DEFAULT_MODEL_NS);
      if (!descriptor) return;
      const current = this.userDefaultOf(descriptor);
      const targetDefault = target.defaultModel ?? {};
      const ops: SettingsPathOp[] = [];
      for (const field of ['provider', 'model', 'reasoningEffort'] as const) {
        const want = targetDefault[field];
        if (want === undefined) {
          if (current[field] !== undefined) ops.push({ op: 'unset', path: [field] });
        } else if (JSON.stringify(current[field]) !== JSON.stringify(want)) {
          ops.push({ op: 'set', path: [field], value: want });
        }
      }
      if (ops.length === 0) break;
      try {
        await settings.mutate(DEFAULT_MODEL_NS, ops, descriptor.revision);
        break;
      } catch (cause) {
        if (attempt === 0 && isConflict(cause)) continue;
        throw cause;
      }
    }
  }

  /** 无条件把当前共享配置写入账号快照（对齐阶段使用，绕过 configReady 守卫）。 */
  private async persistModelConfig(): Promise<void> {
    try {
      await writeModelConfig(this.currentModelConfig(), this.configFile);
    } catch (cause) {
      this.ctx.logger.warn(`模型市场：账号模型配置快照未写入（${cause instanceof Error ? cause.message : String(cause)}）。`);
    }
  }

  /**
   * 把当前共享配置回写为当前账号快照。安装/卸载、官方设置页改动（经防抖事件）都会调用；
   * 首次对齐完成前不写，避免把别的账号的配置记到自己名下。
   */
  async captureAccountConfig(): Promise<void> {
    if (!this.configReady || this.configSyncing) return;
    await this.persistModelConfig();
  }

  private scheduleConfigCapture(): void {
    if (!this.configReady || this.configSyncing || this.configTimer) return;
    this.configTimer = setTimeout(() => {
      this.configTimer = undefined;
      void this.captureAccountConfig();
    }, 300);
    this.configTimer.unref?.();
  }

  /** 迁移清理：同一模型的重复安装记录与重复 Provider，启动时执行一次且幂等。 */
  async migrateAccountState(): Promise<void> {
    const deduped = await this.dedupeInstallRecords();
    const merged = await this.mergeDuplicateProviders();
    if (deduped || merged) await this.persistModelConfig();
  }

  /**
   * 同一 route + modelCode 因后台重新签发资产编号可能残留多条记录：
   * 优先保留仍在授权快照里的编号，否则保留最近安装的一条。
   */
  private async dedupeInstallRecords(): Promise<boolean> {
    const records = await readMarketRecords(this.recordsFile);
    const groups = new Map<string, [string, InstallRecord][]>();
    for (const [id, install] of Object.entries(records.installs)) {
      if (install.kind === 'custom') continue;
      const key = routeModelKey(install.route, install.modelCode);
      groups.set(key, [...(groups.get(key) ?? []), [id, install]]);
    }
    const entitled = this.entitledIds();
    const dropped = new Set<string>();
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      const keep = this.preferredInstall(rows, entitled);
      for (const [id] of rows) if (id !== keep) dropped.add(id);
    }
    if (dropped.size === 0) return false;
    await writeMarketRecords({
      ...records,
      installs: Object.fromEntries(Object.entries(records.installs).filter(([id]) => !dropped.has(id))),
    }, this.recordsFile);
    return true;
  }

  private preferredInstall(rows: readonly [string, InstallRecord][], entitled?: ReadonlySet<string>): string {
    const authorized = entitled
      ? rows.filter(([id, install]) => entitled.has(install.manifest?.assetId ?? id))
      : [];
    const pool = authorized.length ? authorized : [...rows];
    pool.sort((left, right) => {
      const leftAt = left[1].installedAt || '';
      const rightAt = right[1].installedAt || '';
      if (leftAt !== rightAt) return leftAt < rightAt ? 1 : -1;
      return left[0] < right[0] ? 1 : -1;
    });
    return pool[0]![0];
  }

  /**
   * 合并重复 Provider：同协议 + 同地址下重复出现的同一市场模型只保留一条，
   * 并同步修正安装记录、路由索引与默认模型指向。
   */
  private async mergeDuplicateProviders(): Promise<boolean> {
    const settings = this.settings();
    if (!settings.writable) return false;
    const descriptor = this.descriptor(SETTINGS_NS);
    if (!descriptor) return false;
    const records = await readMarketRecords(this.recordsFile);
    const index = await readMarketRouteIndex(this.routeIndexFile);
    const providers = providersOf(descriptor);
    // 本账号登记过的自定义 Provider 由用户显式定义，不参与按端点合并。
    const customRoutes = new Set(Object.values(records.installs)
      .flatMap(install => install.kind === 'custom' ? [install.route] : []));

    // 只有同端点（协议 + 地址）下的路由才允许按模型去重：跨端点同 ID 是不同模型。
    const endpointGroups = new Map<string, string[]>();
    for (const [route, raw] of Object.entries(providers)) {
      const provider = record(raw);
      if (!provider) continue;
      const key = `${text(provider.api)}\u0000${text(provider.baseURL)}`;
      endpointGroups.set(key, [...(endpointGroups.get(key) ?? []), route]);
    }

    const removals = new Map<string, Set<string>>();
    const remap = new Map<string, string>();
    for (const routes of endpointGroups.values()) {
      if (routes.length < 2) continue;
      const owners = new Map<string, string[]>();
      for (const route of routes) {
        if (customRoutes.has(route)) continue;
        for (const model of modelsOf(providerOf(providers, route))) {
          const id = text(model.id);
          if (!id) continue;
          // 自定义模型由用户显式定义，不参与跨路由合并。
          if (index.models[routeModelKey(route, id)]?.source === 'custom') continue;
          owners.set(id, [...(owners.get(id) ?? []), route]);
        }
      }
      for (const [id, candidates] of owners) {
        if (candidates.length < 2) continue;
        const keep = this.retainedRouteOf(id, candidates, records);
        for (const route of candidates) {
          if (route === keep) continue;
          removals.set(route, new Set([...(removals.get(route) ?? []), id]));
          remap.set(routeModelKey(route, id), keep);
        }
      }
    }
    if (removals.size === 0) return false;

    const defaultSelection = record(this.descriptor(DEFAULT_MODEL_NS)?.value) ?? {};
    const credentialOf = (route: string): string | undefined => text(providerOf(providers, route).apiKeyEnv) || undefined;

    // 先改共享配置：空 Provider 直接移除，其余只删被合并的模型条目。
    await this.mutateProvider(providersNow => {
      const ops: SettingsPathOp[] = [];
      for (const [route, removed] of removals) {
        const remaining = modelsOf(providerOf(providersNow, route)).filter(model => !removed.has(text(model.id)));
        ops.push(remaining.length === 0
          ? { op: 'unset', path: ['providers', route] }
          : { op: 'set', path: ['providers', route, 'models'], value: remaining });
      }
      return ops;
    });

    // 安装记录改指保留路由，凭据引用同步为保留路由的引用，卸载时才能清对 Key。
    let recordsChanged = false;
    const remappedRecords: Record<string, InstallRecord> = {};
    for (const [key, install] of Object.entries(records.installs)) {
      const keep = install.kind === 'custom' ? undefined : remap.get(routeModelKey(install.route, install.modelCode));
      if (!keep) { remappedRecords[key] = install; continue; }
      recordsChanged = true;
      const credentialRef = credentialOf(keep);
      remappedRecords[key] = { ...install, route: keep, ...(credentialRef ? { credentialRef } : {}) };
    }
    if (recordsChanged) await writeMarketRecords({ ...records, installs: remappedRecords }, this.recordsFile);

    // 索引：被删模型的键改指保留路由，分组映射同步替换。
    const routeReplacements = new Map<string, string>();
    for (const [key, keep] of remap) {
      const route = key.slice(0, key.indexOf('\u0000'));
      if (!routeReplacements.has(route)) routeReplacements.set(route, keep);
    }
    await this.updateRouteIndex(current => {
      const models = { ...current.models };
      for (const [key, keep] of remap) {
        delete models[key];
        models[routeModelKey(keep, key.slice(key.indexOf('\u0000') + 1))] = { source: 'market' as const };
      }
      const groups = Object.fromEntries(Object.entries(current.groups)
        .map(([hash, route]) => [hash, routeReplacements.get(route) ?? route]));
      return { ...current, groups, models };
    });

    // 默认模型仍指向被合并的路由时改指保留路由。
    const defaultProvider = text(defaultSelection.provider);
    const defaultModel = text(defaultSelection.model);
    const keep = defaultProvider && defaultModel ? remap.get(routeModelKey(defaultProvider, defaultModel)) : undefined;
    if (keep) await this.setSessionDefault({ modelCode: defaultModel }, keep);
    return true;
  }

  /** 保留路由：优先安装记录指向的路由，其次配置中靠前的路由。 */
  private retainedRouteOf(modelCode: string, candidates: readonly string[], records: MarketRecordFile): string {
    for (const [, install] of Object.entries(records.installs)) {
      if (install.kind === 'custom' || install.modelCode !== modelCode) continue;
      if (candidates.includes(install.route)) return install.route;
    }
    return candidates[0]!;
  }

  private async installedIds(): Promise<readonly string[]> {
    const descriptor = this.descriptor(SETTINGS_NS);
    if (!descriptor) return [];
    const providers = providersOf(descriptor);
    const records = await readMarketRecords(this.recordsFile);
    return Object.entries(records.installs).flatMap(([id, install]) => {
      if (install.kind === 'custom') return [];
      const models = modelsOf(providerOf(providers, install.route));
      return models.some(model => text(model.id) === install.modelCode) ? [id] : [];
    });
  }

  /**
   * 本机安装：写官方 llm-pi-ai 配置与凭据，并记下「市场条目 id → 路由」。
   * 安装清单写完后上报 install/success；任一步失败上报 failed。已在本机的模型
   * （安装记录存在且配置里仍有该 modelCode）按覆盖安装处理，不上报，避免重复计数。
   */
  private async installInternal(id: string, signal: AbortSignal | undefined, setDefault: boolean): Promise<ModelMarketInstallResult> {
    // 事件标识在流程开始时生成一次：成功与失败上报复用它，后台据此幂等。
    const eventId = assetOperationEventId();
    let assetName = id;
    let alreadyInstalled = false;
    try {
      const records = await readMarketRecords(this.recordsFile);
      const model = await this.backend.get(id, signal);
      assetName = model.modelName || model.modelCode || id;
      const usable = installability(model);
      if (!usable.installable) {
        const code = !model.modelCode.trim() || !model.apiUrl.trim()
          ? 'model-market/invalid-model'
          : protocolApi(model.apiProtocol) ? 'model-market/unsupported-type' : 'model-market/unsupported-protocol';
        throw new ModelMarketError(code, usable.reason);
      }
      const api = protocolApi(model.apiProtocol)!;
      if (!model.apiKey.trim()) throw new ModelMarketError('model-market/invalid-model', '模型缺少访问密钥，无法添加。');

      const settings = this.settings();
      if (!settings.writable) throw new ModelMarketError('model-market/settings-readonly', '当前配置为只读，无法添加模型。');
      const descriptor = this.descriptor(SETTINGS_NS);
      if (!descriptor) throw new ModelMarketError('model-market/settings-unavailable', '当前环境缺少模型配置，无法添加。');
      const providers = providersOf(descriptor);
      // 已安装判定与 installedIds 同口径：安装记录存在且配置里仍有该 modelCode。
      const previous = records.installs[id];
      alreadyInstalled = previous !== undefined && previous.kind !== 'custom'
        && modelsOf(providerOf(providers, previous.route)).some(item => text(item.id) === previous.modelCode);

      const groupHash = groupHashOf(model);
      const routeIndex = await readMarketRouteIndex(this.routeIndexFile);
      const route = this.allocateRoute(model, groupHash, providers, records, api, routeIndex);
      const credentialRefName = credentialName(route, this.accountTag);
      const entry = modelRouteEntry(model);

      const changedCredential = await this.writeCredential(credentialRefName, model.apiKey);
      try {
        await this.mutateProvider(providersNow => {
          const provider = providerOf(providersNow, route);
          const models = modelsOf(provider);
          const index = models.findIndex(item => text(item.id) === entry.id);
          // 覆盖安装要反映后台最新配置：entry 没有 reasoningEfforts（后台未开启/档位无效）时，
          // 必须清掉旧条目残留的档位，否则会话选择器会继续显示已失效的推理等级。
          const merged = (item: Record<string, unknown>): Record<string, unknown> => {
            const result = { ...item, ...entry };
            if (entry.reasoningEfforts === undefined) delete result.reasoningEfforts;
            return result;
          };
          const next = index >= 0
            ? models.map((item, position) => position === index ? merged(item) : item)
            : [...models, entry];
          return [
            { op: 'set', path: ['providers', route, 'displayName'], value: model.providerName || model.provider || route },
            { op: 'set', path: ['providers', route, 'api'], value: api },
            { op: 'set', path: ['providers', route, 'baseURL'], value: model.apiUrl },
            { op: 'set', path: ['providers', route, 'apiKeyEnv'], value: credentialRefName },
            { op: 'set', path: ['providers', route, 'models'], value: next },
          ];
        });
      } catch (cause) {
        if (changedCredential) await this.removeCredential(credentialRefName);
        throw cause;
      }

      const installedAt = new Date().toISOString();
      const install = {
        route, modelCode: entry.id, groupHash, credentialRef: credentialRefName, installedAt,
        // 模型没有资产目录：清单写进安装记录值，后台编号显式记在 assetId（不再只当 map 的键）。
        manifest: { assetType: 'model' as const, assetId: id, source: 'market' as const, installedAt },
      };
      await this.updateRecords(current => {
        // 后台重新签发资产编号时，同一 route + modelCode 的旧记录必须清掉：
        // 否则执行期授权反查可能命中已失效的旧编号，把当前模型误判为未授权。
        const installs = Object.fromEntries(Object.entries(current.installs).filter(([key, record]) =>
          key === id || record.kind === 'custom' || record.route !== route || record.modelCode !== entry.id));
        return {
          ...current,
          installs: { ...installs, [id]: install },
          handledDefaults: model.isDefault ? [...current.handledDefaults, id] : current.handledDefaults,
          // 用户重新安装某个默认模型后，撤销先前的卸载忽略，允许后续缺失时再次自动补齐。
          dismissedDefaults: current.dismissedDefaults.filter(value => value !== id),
        };
      });

      // 记录设备级索引：跨账号重装时复用同一路由，并标记来源供授权兜底使用。
      await this.updateRouteIndex(current => ({
        ...current,
        groups: { ...current.groups, [groupHash]: route },
        models: { ...current.models, [routeModelKey(route, entry.id)]: { source: 'market' as const } },
      }));

      if (setDefault && model.isDefault) await this.setSessionDefault(model, route);
      // 共享配置已变化：立刻回写当前账号快照，换账号后能原样恢复。
      await this.captureAccountConfig();
      // 覆盖安装不算一次新的安装：不上报 install。
      if (!alreadyInstalled) await this.reportOperation(id, assetName, eventId, 'install', { result: 'success' });
      return { installed: true, route, modelCode: entry.id };
    } catch (cause) {
      if (!alreadyInstalled) await this.reportFailure(id, assetName, eventId, 'install', cause, signal);
      throw cause;
    }
  }

  private async uninstallInternal(id: string, _signal: AbortSignal | undefined): Promise<void> {
    const records = await readMarketRecords(this.recordsFile);
    const install = records.installs[id];
    if (!install) throw new ModelMarketError('model-market/not-installed', '该模型尚未添加。');
    const descriptor = this.descriptor(SETTINGS_NS);
    if (!descriptor) throw new ModelMarketError('model-market/settings-unavailable', '当前环境缺少模型配置，无法移除。');

    const providers = providersOf(descriptor);
    if (providers[install.route] !== undefined) {
      const remaining = modelsOf(providerOf(providers, install.route)).filter(model => text(model.id) !== install.modelCode);
      await this.mutateProvider(() => remaining.length === 0
        ? [{ op: 'unset', path: ['providers', install.route] }]
        : [{ op: 'set', path: ['providers', install.route, 'models'], value: remaining }]);
      if (remaining.length === 0) await this.removeCredential(install.credentialRef);
    }

    await this.updateRecords(current => ({
      ...current,
      installs: Object.fromEntries(Object.entries(current.installs).filter(([key]) => key !== id)),
      handledDefaults: [...new Set([...current.handledDefaults, id])],
      dismissedDefaults: [...new Set([...current.dismissedDefaults, id])],
    }));
    // 同步清理共享索引：模型键移除；路由已无任何安装记录时连同分组映射一起删掉。
    await this.updateRouteIndex(current => {
      const models = Object.fromEntries(Object.entries(current.models)
        .filter(([key]) => key !== routeModelKey(install.route, install.modelCode)));
      const stillUsed = Object.entries(records.installs).some(([key, row]) => key !== id && row.route === install.route);
      const groups = stillUsed
        ? current.groups
        : Object.fromEntries(Object.entries(current.groups).filter(([, route]) => route !== install.route));
      return { ...current, groups, models };
    });
    await this.clearSessionDefault(install.route, install.modelCode);
    await this.captureAccountConfig();
  }

  private async customInstallInternal(input: unknown): Promise<CustomModelEntry> {
    const draft = parseCustomDraft(input);
    const settings = this.settings();
    if (!settings.writable) throw new ModelMarketError('model-market/settings-readonly', '当前配置为只读，无法添加模型。');
    const descriptor = this.descriptor(SETTINGS_NS);
    if (!descriptor) throw new ModelMarketError('model-market/settings-unavailable', '当前环境缺少模型配置，无法添加。');
    if (providersOf(descriptor)[draft.providerId] !== undefined) {
      throw new ModelMarketError('model-market/provider-exists', 'Provider ID 已存在，请换一个。');
    }

    const route = draft.providerId;
    const credentialRefName = credentialName(route, this.accountTag);
    const changedCredential = await this.writeCredential(credentialRefName, draft.apiKey);
    try {
      await this.mutateProvider(providersNow => {
        if (providersNow[route] !== undefined) {
          throw new ModelMarketError('model-market/provider-exists', 'Provider ID 已存在，请换一个。');
        }
        return [
          { op: 'set', path: ['providers', route, 'displayName'], value: draft.displayName },
          { op: 'set', path: ['providers', route, 'api'], value: draft.apiProtocol },
          { op: 'set', path: ['providers', route, 'baseURL'], value: draft.apiUrl },
          { op: 'set', path: ['providers', route, 'apiKeyEnv'], value: credentialRefName },
          { op: 'set', path: ['providers', route, 'models'], value: draft.models },
          reasoningOp(route, draft.defaultReasoning),
        ];
      });
    } catch (cause) {
      if (changedCredential) await this.removeCredential(credentialRefName);
      throw cause;
    }

    const key = `custom:${route}`;
    const installedAt = new Date().toISOString();
    await this.updateRecords(current => ({
      ...current,
      installs: {
        ...current.installs,
        [key]: {
          kind: 'custom', route, modelCode: '', modelCodes: draft.models.map(model => model.id),
          groupHash: key, credentialRef: credentialRefName, installedAt,
          // 本机自定义模型同样留清单，来源记 local（没有后台编号）。
          manifest: { assetType: 'model' as const, source: 'local' as const, installedAt },
        },
      },
    }));
    // 自定义模型同样登记到共享索引：来源记 custom，跨账号不会被误判成市场模型。
    await this.updateRouteIndex(current => ({
      ...current,
      groups: { ...current.groups, [key]: route },
      models: Object.fromEntries([
        ...Object.entries(current.models),
        ...draft.models.map(model => [routeModelKey(route, model.id), { source: 'custom' as const }]),
      ]),
    }));
    if (draft.setDefault) await this.setSessionDefault({ modelCode: draft.models[0]!.id }, route);
    await this.captureAccountConfig();
    return {
      key,
      providerId: route,
      displayName: draft.displayName,
      apiUrl: draft.apiUrl,
      apiProtocol: draft.apiProtocol,
      models: draft.models,
      ...(draft.defaultReasoning ? { defaultReasoning: draft.defaultReasoning } : {}),
      installed: true,
      isDefault: draft.setDefault,
    };
  }

  private async customUpdateInternal(key: string, input: unknown): Promise<CustomModelEntry> {
    const records = await readMarketRecords(this.recordsFile);
    const route = key.startsWith('custom:') ? key.slice('custom:'.length) : key;
    const recordKey = Object.keys(records.installs).find(candidate => {
      const install = records.installs[candidate];
      return install.kind === 'custom' && (candidate === key || install.route === route);
    });
    if (!recordKey) throw new ModelMarketError('model-market/not-installed', '该自定义模型尚未添加。');
    const install = records.installs[recordKey]!;
    // 编辑时密钥留空表示沿用现有凭据，因此不强制要求重新填写。
    const draft = parseCustomDraft(input, { requireKey: false });
    if (draft.providerId !== install.route) throw new ModelMarketError('model-market/invalid-custom', 'Provider ID 创建后不能修改。');
    const settings = this.settings();
    if (!settings.writable) throw new ModelMarketError('model-market/settings-readonly', '当前配置为只读，无法保存修改。');
    const descriptor = this.descriptor(SETTINGS_NS);
    if (!descriptor) throw new ModelMarketError('model-market/settings-unavailable', '当前环境缺少模型配置，无法保存修改。');
    if (providersOf(descriptor)[install.route] === undefined) {
      throw new ModelMarketError('model-market/not-installed', '该自定义模型尚未添加。');
    }

    if (draft.apiKey) await this.writeCredential(install.credentialRef, draft.apiKey);
    await this.mutateProvider(() => [
      { op: 'set', path: ['providers', install.route, 'displayName'], value: draft.displayName },
      { op: 'set', path: ['providers', install.route, 'api'], value: draft.apiProtocol },
      { op: 'set', path: ['providers', install.route, 'baseURL'], value: draft.apiUrl },
      { op: 'set', path: ['providers', install.route, 'apiKeyEnv'], value: install.credentialRef },
      { op: 'set', path: ['providers', install.route, 'models'], value: draft.models },
      reasoningOp(install.route, draft.defaultReasoning),
    ]);
    await this.updateRecords(current => ({
      ...current,
      installs: {
        ...current.installs,
        [recordKey]: { ...install, modelCodes: draft.models.map(model => model.id) },
      },
    }));
    // 索引里同步删掉被移除的模型，补上新增模型，来源保持 custom。
    await this.updateRouteIndex(current => {
      const models = { ...current.models };
      for (const modelCode of install.modelCodes ?? []) delete models[routeModelKey(install.route, modelCode)];
      for (const model of draft.models) models[routeModelKey(install.route, model.id)] = { source: 'custom' as const };
      return { ...current, models };
    });

    // 会话默认指向被删掉的模型时回落到第一个模型，避免默认模型悬空。
    const selection = record(this.descriptor(DEFAULT_MODEL_NS)?.value) ?? {};
    const defaultRoute = text(selection.provider);
    const defaultModel = text(selection.model);
    if (defaultRoute === install.route && defaultModel && !draft.models.some(model => model.id === defaultModel)) {
      await this.setSessionDefault({ modelCode: draft.models[0]!.id }, install.route);
    }
    await this.captureAccountConfig();
    return {
      key: recordKey,
      providerId: install.route,
      displayName: draft.displayName,
      apiUrl: draft.apiUrl,
      apiProtocol: draft.apiProtocol,
      models: draft.models,
      ...(draft.defaultReasoning ? { defaultReasoning: draft.defaultReasoning } : {}),
      installed: true,
      isDefault: defaultRoute === install.route,
    };
  }

  private async customUninstallInternal(key: string): Promise<ModelMarketUninstallResult> {
    const records = await readMarketRecords(this.recordsFile);
    const route = key.startsWith('custom:') ? key.slice('custom:'.length) : key;
    const recordKey = Object.keys(records.installs).find(candidate => {
      const install = records.installs[candidate];
      return install.kind === 'custom' && (candidate === key || install.route === route);
    });
    if (!recordKey) throw new ModelMarketError('model-market/not-installed', '该自定义模型尚未添加。');
    const install = records.installs[recordKey]!;
    const descriptor = this.descriptor(SETTINGS_NS);
    if (descriptor && providersOf(descriptor)[install.route] !== undefined) {
      await this.mutateProvider(() => [{ op: 'unset', path: ['providers', install.route] }]);
    }
    await this.removeCredential(install.credentialRef);
    await this.updateRecords(current => ({
      ...current,
      installs: Object.fromEntries(Object.entries(current.installs).filter(([id]) => id !== recordKey)),
    }));
    // 自定义模型卸载：清掉该路由的全部模型键与分组映射。
    await this.updateRouteIndex(current => ({
      ...current,
      groups: Object.fromEntries(Object.entries(current.groups).filter(([hash]) => hash !== recordKey)),
      models: Object.fromEntries(Object.entries(current.models)
        .filter(([key]) => !(install.modelCodes ?? []).some(modelCode => key === routeModelKey(install.route, modelCode)))),
    }));
    await this.clearSessionDefault(install.route);
    await this.captureAccountConfig();
    return { uninstalled: true, reported: true };
  }

  /** 用当前表单的接口信息探测模型目录；密钥只用于本次请求，不落盘。 */
  private async discoverCustomModels(input: unknown): Promise<readonly CustomModelDefinition[]> {
    const row = record(input);
    if (!row) throw new ModelMarketError('model-market/discover-failed', '探测参数无效。');
    const apiUrl = text(row.apiUrl).trim();
    const apiProtocol = text(row.apiProtocol).trim();
    const apiKey = text(row.apiKey).trim();
    let url: URL;
    try {
      url = new URL(apiUrl);
    } catch {
      throw new ModelMarketError('model-market/discover-failed', 'API 地址不是有效的 URL。');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ModelMarketError('model-market/discover-failed', 'API 地址必须使用 HTTP 或 HTTPS。');
    }
    if (!customProtocols.has(apiProtocol)) throw new ModelMarketError('model-market/discover-failed', '请选择支持的 API 协议。');
    if (!apiKey) throw new ModelMarketError('model-market/discover-failed', '请先填写 API 密钥。');

    const base = apiUrl.replace(/\/+$/u, '');
    const anthropic = apiProtocol === 'anthropic-messages';
    const json = { accept: 'application/json' };
    // 依次尝试的探测地址：Anthropic 兼容网关不一定实现模型列表接口，
    // 因此 404/405 时回退到同一服务的 OpenAI 兼容列表；安装仍按所选协议写入。
    const attempts: { url: string; headers: Record<string, string> }[] = [];
    if (anthropic) {
      attempts.push({
        url: `${base}${base.endsWith('/v1') ? '' : '/v1'}/models?limit=1000`,
        headers: { ...json, 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      });
      const openaiBase = base.replace(/\/anthropic$/u, '');
      if (openaiBase !== base) attempts.push({
        url: `${openaiBase}/models`,
        headers: { ...json, authorization: `Bearer ${apiKey}` },
      });
    } else {
      attempts.push({ url: `${base}/models`, headers: { ...json, authorization: `Bearer ${apiKey}` } });
    }

    let lastStatus: number | undefined;
    for (const [index, attempt] of attempts.entries()) {
      let response: Response;
      try {
        response = await fetch(attempt.url, { headers: attempt.headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
      } catch {
        throw new ModelMarketError('model-market/discover-failed', '无法连接模型接口，请检查地址和网络。');
      }
      lastStatus = response.status;
      if (!response.ok) {
        // 仅当接口未实现（404/405）且还有备选地址时继续尝试；鉴权失败等直接报告。
        if ((response.status === 404 || response.status === 405) && index < attempts.length - 1) continue;
        throw new ModelMarketError('model-market/discover-failed', `模型接口返回 ${response.status}，请检查地址、协议和密钥。`);
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ModelMarketError('model-market/discover-failed', '模型接口返回的数据无法识别。');
      }
      const models = discoveredModels(payload);
      if (models.length) return models;
    }
    throw new ModelMarketError(
      'model-market/discover-failed',
      lastStatus === 404
        ? '模型接口返回 404：该地址未提供模型列表，请改用 OpenAI 协议获取，或手动填写模型 ID。'
        : '接口没有返回可用模型。',
    );
  }

  /** 同一组（供应商 + 协议 + 地址 + 密钥）复用已有路由，否则分配新的 workdsh-* 路由。 */
  private allocateRoute(
    model: BackendModel,
    groupHash: string,
    providers: Record<string, unknown>,
    records: MarketRecordFile,
    api: string,
    index: MarketRouteIndex,
  ): string {
    // 1. 设备级索引优先：跨账号安装同一组模型时复用同一路由，避免生成 workdsh-xxx-2。
    const indexed = index.groups[groupHash];
    if (indexed !== undefined && providers[indexed] !== undefined) return indexed;
    // 2. 回退到当前账号的安装记录（索引缺失的老数据）。
    for (const install of Object.values(records.installs)) {
      if (install.groupHash === groupHash && providers[install.route] !== undefined) return install.route;
    }
    // 3. 兼容历史共享配置：同端点且已包含同名模型时复用现有路由，不再新增副本。
    for (const [route, provider] of Object.entries(providers)) {
      const row = record(provider);
      if (!row) continue;
      if (text(row.api) !== api || text(row.baseURL) !== model.apiUrl) continue;
      if (modelsOf(row).some(item => text(item.id) === model.modelCode)) return route;
    }
    const base = routeBase(model.provider);
    let candidate = base;
    let suffix = 2;
    while (providers[candidate] !== undefined) candidate = `${base}-${suffix++}`;
    return candidate;
  }

  /**
   * 更新设备级共享路由索引。失败只记日志：
   * 索引用于跨账号去重与来源判定，不应因为写盘失败阻断安装/卸载主流程。
   */
  private async updateRouteIndex(mutate: (index: MarketRouteIndex) => MarketRouteIndex): Promise<void> {
    try {
      const current = await readMarketRouteIndex(this.routeIndexFile);
      await writeMarketRouteIndex(mutate(current), this.routeIndexFile);
    } catch (cause) {
      this.ctx.logger.warn(`模型市场：路由索引写入失败（${cause instanceof Error ? cause.message : String(cause)}）。`);
    }
  }

  /** 写入 Key；由启动环境提供的只读凭据只在值与后台一致时接受。 */
  private async writeCredential(name: string, value: string): Promise<boolean> {
    const reference = credentialRef(name) as unknown as Parameters<Context['credentials']['describe']>[0];
    const described = await this.ctx.credentials.describe(reference);
    if (described.configured && !described.writable) {
      const current = await this.ctx.credentials.resolve(reference);
      if (current?.value !== value) {
        throw new ModelMarketError('model-market/credential-readonly', '模型密钥由启动环境提供，无法覆盖，请在该环境中更新。');
      }
      return false;
    }
    await this.ctx.credentials.set(reference, value);
    return !described.configured;
  }

  private async removeCredential(name: string): Promise<void> {
    const reference = credentialRef(name) as unknown as Parameters<Context['credentials']['describe']>[0];
    try {
      const described = await this.ctx.credentials.describe(reference);
      if (described.writable) await this.ctx.credentials.unset(reference);
    } catch {
      // 凭据清理是尽力而为：配置已经移除，残留密钥不会让模型继续可用。
    }
  }

  /** 读取最新 revision 后写入；并发修改时重读一次配置再构建操作。 */
  private async mutateProvider(build: (providers: Record<string, unknown>) => readonly SettingsPathOp[]): Promise<void> {
    const settings = this.settings();
    for (let attempt = 0; attempt < 2; attempt++) {
      const descriptor = this.descriptor(SETTINGS_NS);
      if (!descriptor) throw new ModelMarketError('model-market/settings-unavailable', '当前环境缺少模型配置，无法添加。');
      try {
        await settings.mutate(SETTINGS_NS, build(providersOf(descriptor)), descriptor.revision);
        return;
      } catch (cause) {
        if (attempt === 0 && isConflict(cause)) continue;
        if (cause instanceof ModelMarketError) throw cause;
        if (isConflict(cause)) throw new ModelMarketError('model-market/conflict', '模型配置已被其他操作修改，请刷新后重试。');
        throw new ModelMarketError('model-market/settings-rejected', cause instanceof Error ? cause.message : '模型配置写入失败。');
      }
    }
  }

  /** 把默认模型同步为会话默认；失败只记录日志，不影响模型已经安装成功。 */
  private async setSessionDefault(model: Pick<ModelMarketModel, 'modelCode'>, route: string): Promise<void> {
    try {
      const descriptor = this.descriptor(DEFAULT_MODEL_NS);
      if (!descriptor) return;
      const settings = this.settings();
      if (!settings.writable) return;
      const current = record(descriptor.value) ?? {};
      if (text(current.provider) === route && text(current.model) === model.modelCode) return;
      await settings.mutate(DEFAULT_MODEL_NS, [
        { op: 'set', path: ['provider'], value: route },
        { op: 'set', path: ['model'], value: model.modelCode },
        { op: 'unset', path: ['reasoningEffort'] },
      ], descriptor.revision);
    } catch (cause) {
      this.ctx.logger.warn(`模型市场：默认模型会话配置未写入（${cause instanceof Error ? cause.message : String(cause)}）。`);
    }
  }

  /** 卸载默认模型时撤销会话默认覆盖，回退到组成层默认值。 */
  private async clearSessionDefault(route: string, modelCode?: string): Promise<void> {
    try {
      const descriptor = this.descriptor(DEFAULT_MODEL_NS);
      if (!descriptor) return;
      const current = record(descriptor.value) ?? {};
      if (text(current.provider) !== route || (modelCode !== undefined && text(current.model) !== modelCode)) return;
      const settings = this.settings();
      if (!settings.writable) return;
      await settings.mutate(DEFAULT_MODEL_NS, [
        { op: 'unset', path: ['provider'] },
        { op: 'unset', path: ['model'] },
        { op: 'unset', path: ['reasoningEffort'] },
      ], descriptor.revision);
    } catch (cause) {
      this.ctx.logger.warn(`模型市场：会话默认模型未清除（${cause instanceof Error ? cause.message : String(cause)}）。`);
    }
  }

  private async updateRecords(update: (current: MarketRecordFile) => MarketRecordFile): Promise<void> {
    const current = await readMarketRecords(this.recordsFile);
    await writeMarketRecords(update(current), this.recordsFile);
  }

  /** 资产操作记录：一次一条实时上报；上报失败只记日志，不阻断本机安装/卸载。 */
  private async reportOperation(
    assetId: string,
    assetName: string,
    eventId: string,
    operationType: 'install' | 'uninstall',
    outcome: { readonly result: AssetOperationResult; readonly failReason?: AssetOperationFailReason; readonly detail?: string },
  ): Promise<boolean> {
    const channel = this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;
    if (!channel) return false;
    const reporter = new AssetOperationReporter({
      backend: { post: (path, body) => channel.post(path, body) } as AssetOperationBackend,
      // 客户端应用标识来自载体配置 server.appId；缺失时上报器会跳过并记日志。
      clientId: () => clientIdOf(this.clientId),
      path: this.reportPath,
      warn: message => this.ctx.logger.warn(message),
    });
    const result = await reporter.report({
      eventId,
      assetType: 'model',
      assetId,
      assetName,
      operationType,
      operationResult: outcome.result,
      ...(outcome.failReason ? { failReason: outcome.failReason } : {}),
      ...(outcome.detail ? { failDetail: outcome.detail } : {}),
    });
    return result.reported;
  }

  /** 失败上报：用户取消按 canceled，其余结合错误码归类；只放短说明。 */
  private async reportFailure(
    assetId: string,
    assetName: string,
    eventId: string,
    operationType: 'install' | 'uninstall',
    cause: unknown,
    signal?: AbortSignal,
  ): Promise<void> {
    const canceled = signal?.aborted === true;
    await this.reportOperation(assetId, assetName, eventId, operationType, {
      result: canceled ? 'canceled' : 'failed',
      failReason: canceled ? 'canceled_by_user' : this.failReasonOf(cause),
      detail: cause instanceof Error ? cause.message : String(cause),
    });
  }

  /** 失败大类：后台码按错误码归类，权限类错误优先于通用兜底。 */
  private failReasonOf(cause: unknown): AssetOperationFailReason {
    if (cause instanceof ModelMarketError) {
      switch (cause.code) {
        case 'model-market/unavailable':
        case 'model-market/backend':
        case 'model-market/not-found': return 'network_failed';
        case 'model-market/settings-readonly':
        case 'model-market/credential-readonly': return 'permission_denied';
        case 'model-market/settings-unavailable':
        case 'model-market/conflict':
        case 'model-market/settings-rejected': return 'write_failed';
        default: break;
      }
    }
    if (isPermissionFailure(cause)) return 'permission_denied';
    return 'other';
  }

  private scheduleDefaults(delay: number): void {
    if (this.defaultsDone || this.defaultsTimer) return;
    this.defaultsTimer = setTimeout(() => {
      this.defaultsTimer = undefined;
      void this.enqueue(() => this.ensureDefaults()).catch(cause => {
        this.ctx.logger.warn(`模型市场：默认模型初始化失败（${cause instanceof Error ? cause.message : String(cause)}）。`);
      });
    }, delay);
    this.defaultsTimer.unref?.();
  }

  /** 首次登录后安装 isDefault=1 的模型；用户卸载过的默认模型不再自动装回。 */
  private async ensureDefaults(): Promise<void> {
    if (this.defaultsDone) return;
    if (!(await this.backend.available())) {
      // 后台暂不可用时不阻塞首次登录：先放行，随后按退避继续重试。
      await this.markDefaultsReady();
      this.scheduleDefaults(DEFAULT_RETRY_MIN_MS);
      return;
    }
    let defaults: readonly ModelMarketModel[];
    try {
      defaults = await this.fetchDefaults();
    } catch (cause) {
      // 拉取失败同样放行过场页，后台继续重试；已安装的默认模型不受影响。
      this.ctx.logger.warn(`模型市场：默认模型列表获取失败（${cause instanceof Error ? cause.message : String(cause)}）。`);
      await this.markDefaultsReady();
      this.scheduleDefaults(this.nextRetryDelay());
      return;
    }
    if (!defaults.length) {
      await this.markDefaultsReady();
      this.defaultsDone = true;
      return;
    }
    const handled = new Set<string>();
    let firstInstalled: ModelMarketModel | undefined;
    let pending = false;
    for (const model of defaults) {
      const current = await readMarketRecords(this.recordsFile);
      if (current.dismissedDefaults.includes(model.id) || current.handledDefaults.includes(model.id)) continue;
      if ((await this.installedIds()).includes(model.id)) {
        // 已经安装但不改写当前会话默认：避免每次启动都覆盖用户在模型选择器里的选择。
        handled.add(model.id);
        continue;
      }
      const usable = installability(model);
      if (!usable.installable) {
        // 类型/协议不支持是永久结论；缺少地址或密钥属于后台数据问题，下次启动继续尝试。
        const permanent = (model.modelType !== 'LLM' && model.modelType !== 'MLLM') || !protocolApi(model.apiProtocol);
        if (permanent) handled.add(model.id);
        this.ctx.logger.warn(`模型市场：默认模型「${model.modelName || model.modelCode}」跳过自动安装：${usable.reason}。`);
        continue;
      }
      try {
        if (!(await gateAllows(this.ctx, model.id))) {
          // 未授权的默认模型不再自动安装；记入 handled，避免每轮退避重复尝试。
          handled.add(model.id);
          this.ctx.logger.warn(`模型市场：默认模型「${model.modelName || model.modelCode}」未获授权，已跳过自动安装。`);
          continue;
        }
        await this.installInternal(model.id, undefined, false);
        handled.add(model.id);
        firstInstalled ??= model;
      } catch (cause) {
        pending = true;
        this.ctx.logger.warn(`模型市场：默认模型「${model.modelName || model.modelCode}」安装失败（${cause instanceof Error ? cause.message : String(cause)}）。`);
      }
    }
    if (handled.size) {
      await this.updateRecords(current => ({
        ...current,
        handledDefaults: [...new Set([...current.handledDefaults, ...handled])],
      }));
    }
    if (firstInstalled) {
      const records = await readMarketRecords(this.recordsFile);
      const route = records.installs[firstInstalled.id]?.route;
      if (route) await this.setSessionDefault(firstInstalled, route);
    }
    // 本轮处理结束就写标记：成功、部分失败、无默认可装都放行过场页，剩余重试在后台完成。
    await this.markDefaultsReady();
    if (pending) {
      this.scheduleDefaults(this.nextRetryDelay());
    } else {
      this.retryDelay = DEFAULT_RETRY_MIN_MS;
      this.defaultsDone = true;
    }
  }

  /** 写入完成标记；失败只记日志，Desktop 侧以超时兜底。 */
  private async markDefaultsReady(): Promise<void> {
    if (this.defaultsReady) return;
    this.defaultsReady = true;
    try {
      await writeMarketDefaultsMarker(this.stateDir);
    } catch (cause) {
      this.ctx.logger.warn(`模型市场：默认模型完成标记未写入（${cause instanceof Error ? cause.message : String(cause)}）。`);
    }
  }

  private nextRetryDelay(): number {
    const delay = this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, DEFAULT_RETRY_MAX_MS);
    return delay;
  }

  private async fetchDefaults(): Promise<readonly ModelMarketModel[]> {
    const rows: ModelMarketModel[] = [];
    for (let pageNo = 1; pageNo <= 10; pageNo++) {
      const page = await this.backend.list({ isDefault: true, pageNo, pageSize: DEFAULT_PAGE_SIZE });
      rows.push(...page.records);
      if (page.pages === 0 || pageNo >= page.pages || page.records.length === 0) break;
    }
    return rows;
  }
}
