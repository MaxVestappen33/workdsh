import { createHash } from 'node:crypto';
import { Service } from '@deepseek-ai/cordis';
import type { Context } from '@deepseek-ai/cordis';
import type { BackendChannel } from 'workdsh-provider-backend-channel';
import {
  ASSET_OPERATION_REPORT_PATH, AssetOperationReporter, assetOperationEventId, clientIdOf, isPermissionFailure,
  type AssetOperationFailReason, type AssetOperationResult,
} from 'workdsh-contracts/asset-operation';
import { ConnectorMarketClient, MarketRequestError, type MarketCategory, type MarketIndexItem, type MarketItem, type MarketPage, type MarketPaths, type MarketQuery } from './market.js';
import { installNodePackage, removeNodePackage, type ConnectorInstallOptions } from './install-package.js';
import type { ConnectorInstallState, ConnectorInstallTask, ConnectorSummary, MarketInstallResult } from './shared.js';
import { requireAsset } from './asset-access.js';
import {
  ConnectorListingClient, resolveConnectorListingPaths,
  type ConnectorListingOptions, type ConnectorListingPage, type ConnectorListingQuery, type ConnectorListingRequest,
} from './listing.js';


/**
 * 市场接口路径缺省值：与 Desktop 随包 workdsh-app.json 的 server 段保持一致。
 * 列表、分类字典与资产操作记录都在 desktop-client 命名空间；Desktop 侧可通过插件选项覆盖。
 */
const DEFAULT_MARKET_PATHS: MarketPaths = {
  list: '/desktop-client/mcptool/queryAuthorizedMcpToolList',
  categories: '/desktop-client/queryBizSceneList',
  report: ASSET_OPERATION_REPORT_PATH,
  ssoParams: '/sys/generateCasLoginParams',
};

/** 本地开发默认的后台管理系统单点入口；打包时由 workdsh-app.json 覆盖。 */
const DEFAULT_ADMIN_SSO_URL = 'http://localhost:3100/clientSSO';

/** 单点跳转结果：degraded 为 true 时只拿到纯登录地址。 */
export interface ConnectorAdminSsoTarget {
  readonly url: string;
  readonly degraded: boolean;
}

/** 索引缓存时长：本地 MCP 卡片按它展示授权/申请状态，短时间内重复进页不重复取全量。 */
const INDEX_CACHE_MS = 60_000;

export interface ConnectorMarketOptions {
  /**
   * 市场接口路径。由宿主（Desktop）从 ServerConfig 注入；未配置时回退到内置默认值。
   * connectors 是 Desktop/Web 共用的 Profile 包，因此不从 Desktop 专有模块读取配置。
   */
  readonly paths?: Partial<MarketPaths>;
  /**
   * 本机包安装能力（内网仓库地址 + 随包 Node/pnpm + 安装根目录），同样由宿主注入。
   * 缺失时市场里需要下载依赖的条目会明确报错，直接执行与本机自建的条目不受影响。
   */
  readonly install?: ConnectorInstallOptions;
  /** 客户端应用标识：由宿主（Desktop）从 ServerConfig.appId 注入，用于资产操作记录。 */
  readonly clientId?: string;
  /**
   * 后台管理系统单点入口（不含 `?params=`）：由宿主从 ServerConfig.adminSsoUrl 注入，
   * 未配置时回退本地开发地址。申请/取消申请只拿登录参数，真正跳转由界面完成。
   */
  readonly ssoUrl?: string;
}

export interface ConnectorMarketUninstall {
  readonly originId?: string;
  readonly id?: string;
}

/** 官方 MCP 客户端与本地连接器定义都要求 serverName 为 `[A-Za-z0-9_-]{1,32}`。 */
const SERVER_NAME_LIMIT = 32;

/**
 * 把市场 serviceId 换算成本机可用的 serverName。
 * 原值就合规时原样使用；超长或含其它字符时清洗后截断并追加 serviceId 的短哈希，
 * 保证同一 serviceId 每次都得到同一个（≤32 且不冲突的）本地标识。
 */
function localServerNameOf(serviceId: string): string {
  const service = serviceId.trim();
  const clean = service.replace(/[^A-Za-z0-9_-]+/gu, '-').replace(/^[-_]+|[-_]+$/gu, '');
  if (clean === service && clean.length <= SERVER_NAME_LIMIT) return clean;
  const digest = createHash('sha256').update(service).digest('hex').slice(0, 8);
  const head = clean.slice(0, SERVER_NAME_LIMIT - digest.length - 1).replace(/[-_]+$/u, '');
  return `${head || 'mcp'}-${digest}`;
}

/** 用户取消导致的中断：AbortSignal 的 abort 原因与 DOMException AbortError 都按取消处理。 */
function isAbortError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  if (cause.name === 'AbortError') return true;
  return (cause as { code?: unknown }).code === 'ABORT_ERR';
}

/** 卸载结果：`reported` 表示后台卸载上报是否成功（上报失败不阻断本地卸载）。 */
export interface ConnectorMarketUninstallResult {
  readonly uninstalled: boolean;
  readonly reported: boolean;
}

/** 技能安装确认页使用的 MCP 依赖状态；与 skills 插件的展示契约保持结构兼容。 */
export interface ConnectorMarketDependency {
  readonly originId: string;
  readonly title: string;
  readonly serverName?: string;
  readonly description?: string;
  readonly state: 'new' | 'existing' | 'installing' | 'unauthorized' | 'unresolved' | 'failed';
  readonly code?: string;
  readonly message?: string;
}

export interface ConnectorMarket {
  /** 市场是否可用：通用后台通道缺失或没有绑定时为 false，界面据此隐藏市场入口。 */
  available(): Promise<boolean>;
  list(input?: MarketQuery, signal?: AbortSignal): Promise<MarketPage>;
  categories(signal?: AbortSignal): Promise<readonly MarketCategory[]>;
  /** 全量授权索引：本地实例按后台编号/市场标识匹配授权与申请状态。 */
  index(signal?: AbortSignal, refresh?: boolean): Promise<readonly MarketIndexItem[]>;
  /** 后台管理系统单点地址：绑定不可用或参数生成失败时返回 degraded 纯登录地址。 */
  adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ConnectorAdminSsoTarget>;
  listingOptions(signal?: AbortSignal): Promise<ConnectorListingOptions>;
  listingList(input?: { page?: number; pageSize?: number; keyword?: string; status?: string }, signal?: AbortSignal): Promise<ConnectorListingPage>;
  submitListing(input: ConnectorListingRequest, signal?: AbortSignal): Promise<string>;
  uploadListingIcon(fileName: string, bytes: Uint8Array, signal?: AbortSignal): Promise<{ readonly url: string; readonly fileName: string; readonly size: number }>;
  applyAsset(input: { readonly assetId: string; readonly reason: string }, signal?: AbortSignal): Promise<string>;
  withdrawAsset(input: { readonly assetId: string }, signal?: AbortSignal): Promise<string>;
  withdrawListing(input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal): Promise<string>;
  /** 再次申请上架：草稿 / 已驳回 / 已下架可重新提交。 */
  relistListing(input: { readonly id: string; readonly reason: string }, signal?: AbortSignal): Promise<string>;
  /** 删除草稿 / 已驳回 / 已下架 MCP 档案。 */
  deleteListing(input: { readonly id: string }, signal?: AbortSignal): Promise<string>;
  /** 下架已上架 MCP：下架后可删除 / 编辑 / 再次上传。 */
  offlineListing(input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal): Promise<string>;
  /** 安装市场条目：直接执行的条目同步建连；需要下载依赖的条目返回 installing 并转入后台任务。 */
  install(originId: string, signal?: AbortSignal): Promise<MarketInstallResult>;
  /** 解析技能 mcp_ids 对应的条目、本机安装状态与安装任务；单个 ID 无法解析不影响其他项。 */
  dependencyPlan(originIds: readonly string[], signal?: AbortSignal): Promise<readonly ConnectorMarketDependency[]>;
  /** 查询某条目的本机安装任务；没有任务（未安装过或已清理）时返回 null。 */
  installStatus(originId: string): Promise<ConnectorInstallTask | null>;
  uninstall(target: ConnectorMarketUninstall, signal?: AbortSignal): Promise<ConnectorMarketUninstallResult>;
}

declare module '@deepseek-ai/cordis' { interface Context { workdshConnectorMarket: ConnectorMarket } }

/** 市场是宿主侧能力：绑定缺失时整体降级为不可用，不影响连接器插件加载。 */
export class ConnectorMarketService extends Service implements ConnectorMarket {
  static inject = ['workdshConnectors'];
  private client?: ConnectorMarketClient;
  /**
   * 本机安装任务：只存在于当前 Host 进程。进程重启后未完成的安装随之中断，
   * 界面也随页面重载回到「未安装」，重试时会先清空目标目录再装，不会留下半装状态。
   */
  private readonly tasks = new Map<string, ConnectorInstallTask>();
  /** 全量授权索引缓存：避免每次进页/切页签都拉一遍全量。 */
  private indexCache?: { readonly at: number; readonly rows: readonly MarketIndexItem[]; readonly enforced: boolean };

  constructor(ctx: Context, private readonly options: ConnectorMarketOptions = {}) { super(ctx, 'workdshConnectorMarket'); }

  async available(): Promise<boolean> {
    const channel = this.channel();
    if (!channel) return false;
    try { return await channel.available(); } catch { return false; }
  }

  async list(input: MarketQuery = {}, signal?: AbortSignal): Promise<MarketPage> {
    return (await this.client_()).list(input, signal);
  }

  async categories(signal?: AbortSignal): Promise<readonly MarketCategory[]> {
    return (await this.client_()).categories(signal);
  }

  /**
   * 全量授权索引：进页、刷新、安装/卸载后由界面取一次，用于本地卡片的授权/申请状态。
   * 缓存只减少重复请求；`refresh` 用于用户主动刷新时绕过缓存。
   */
  async index(signal?: AbortSignal, refresh = false): Promise<readonly MarketIndexItem[]> {
    const enforced = this.gateEnforced();
    // 闸门状态纳入缓存键：关闸后不得继续用开闸期间取回的授权索引展示授权状态。
    if (!refresh && this.indexCache && this.indexCache.enforced === enforced && Date.now() - this.indexCache.at < INDEX_CACHE_MS) {
      return this.indexCache.rows;
    }
    const rows = await (await this.client_()).index(signal);
    this.indexCache = { at: Date.now(), rows, enforced };
    return rows;
  }

  /** 连接器子闸门是否开启；闸门服务不可用时按关闭处理（不做授权判定）。 */
  private gateEnforced(): boolean {
    try {
      const gate = this.ctx.reflect.get('workdshAssetGate') as { enabled?(assetType: string): boolean } | undefined;
      return gate?.enabled?.('mcp') === true;
    } catch {
      return false;
    }
  }

  /**
   * 后台管理系统单点地址：复用通用后台通道的唯一实现。
   * 通道缺失、不可用或参数生成失败时退回纯地址并标记 degraded，由界面提示用户手动登录。
   */
  async adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ConnectorAdminSsoTarget> {
    const ssoUrl = this.ssoUrl();
    const fallback: ConnectorAdminSsoTarget = { url: ssoUrl, degraded: true };
    const channel = this.channel();
    if (!channel || typeof channel.adminSsoTarget !== 'function') return fallback;
    return channel.adminSsoTarget(menuId, bizParams, { ssoUrl, paramsPath: this.options.paths?.ssoParams, signal });
  }

  async listingOptions(signal?: AbortSignal): Promise<ConnectorListingOptions> {
    return (await this.listing_()).options(signal);
  }

  async listingList(input?: ConnectorListingQuery, signal?: AbortSignal): Promise<ConnectorListingPage> {
    return (await this.listing_()).list(input, signal);
  }

  async submitListing(input: ConnectorListingRequest, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).submit(input, signal);
  }

  async uploadListingIcon(fileName: string, bytes: Uint8Array, signal?: AbortSignal): Promise<{ readonly url: string; readonly fileName: string; readonly size: number }> {
    return (await this.listing_()).uploadIcon(fileName, bytes, signal);
  }

  async applyAsset(input: { readonly assetId: string; readonly reason: string }, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).applyAsset(input, signal);
  }

  async withdrawAsset(input: { readonly assetId: string }, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).withdrawAsset(input, signal);
  }

  async withdrawListing(input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).withdrawListing(input, signal);
  }

  async relistListing(input: { readonly id: string; readonly reason: string }, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).relist(input, signal);
  }

  async deleteListing(input: { readonly id: string }, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).deleteListing(input, signal);
  }

  async offlineListing(input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal): Promise<string> {
    return (await this.listing_()).offlineListing(input, signal);
  }

  /** 后台管理系统入口地址：只接受 http(s)，去掉末尾斜杠；非法取值回退默认地址。 */
  private ssoUrl(): string {
    const url = typeof this.options.ssoUrl === 'string' ? this.options.ssoUrl.trim() : '';
    return /^https?:\/\//u.test(url) ? url.replace(/\/+$/u, '') : DEFAULT_ADMIN_SSO_URL;
  }

  private async listing_(): Promise<ConnectorListingClient> {
    const channel = this.channel();
    if (!channel) throw new MarketRequestError('connector/listing-unavailable', '当前环境未接入 MCP 上架申请服务。');
    return new ConnectorListingClient(resolveConnectorListingPaths(this.options.paths), channel);
  }

  /**
   * 从市场安装：先按条目描述的启动方式在本机建连，成功后再上报一次 install。
   * 启动方式有两种：直接执行（node/python/绝对路径，本机自备）同步完成；
   * 依赖 npm 包（command 是 npx/npm/pnpm…）则先从内网仓库装包，安装期间返回 installing 由界面轮询。
   */
  async install(originId: string, signal?: AbortSignal): Promise<MarketInstallResult> {
    const client = await this.client_();
    const key = originId.trim();
    const item = key ? client.item(key) : undefined;
    if (!item) throw new MarketRequestError('connector/market-item-unknown', '市场条目信息已失效，请刷新市场后重试。');
    // 同一条目重复点击时复用正在跑的安装任务：不能让两份 pnpm 同时装同一个目录。
    if (this.tasks.get(item.originId)?.state === 'installing')
      return { originId: item.originId, title: item.title, state: 'installing' };
    // 本机已有同一市场条目的实例：直接按「已安装」返回，不重复建连、也不再写一遍安装记录。
    const existingLocal = (await this.ctx.workdshConnectors.list()).find(row => row.originId === item.originId);
    if (existingLocal) return { originId: item.originId, title: item.title, state: 'existing' };
    // 事件标识在流程开始时生成一次：同一条安装流程的成功与失败上报共用它，后台据此幂等。
    const eventId = assetOperationEventId();
    // 市场 serviceId 可能超出官方 serverName 约束，这里换算成本机标识后再落盘。
    const serverName = localServerNameOf(item.serverName);
    if (item.launch === 'direct') {
      try {
        await this.createFrom(item, item.transport === 'stdio'
          ? { kind: 'stdio', command: item.command, args: item.args }
          : { kind: 'http', url: item.url }, serverName);
      } catch (cause) {
        await this.reportFailure(item, eventId, 'install', cause);
        throw cause;
      }
      this.record(item, 'ready');
      // 建连成功之后再上报 install/success；上报失败只记日志，不影响已完成的安装。
      await this.reportOperation(item, eventId, 'install', { result: 'success' });
      return { originId: item.originId, title: item.title, state: 'ready' };
    }
    // 装包耗时无法在一次请求里等完：先落任务态再进后台，超时/失败都留在任务里可见、可重试。
    this.record(item, 'installing');
    void this.installPackage(item, serverName, eventId);
    return { originId: item.originId, title: item.title, state: 'installing' };
  }

  /**
   * 解析技能声明的 mcp_ids。已有实例和进行中的安装优先；
   * 其余 ID 按 ids 一次性查后台（不读列表缓存），未命中按 unresolved 处理，
   * 并通过与实际安装一致的授权判定区分 new / unauthorized。
   */
  async dependencyPlan(originIds: readonly string[], signal?: AbortSignal): Promise<readonly ConnectorMarketDependency[]> {
    const ids = [...new Set(originIds.map(id => id.trim()).filter(Boolean))];
    if (!ids.length) return [];
    const locals = await this.ctx.workdshConnectors.list(signal);
    const localByOrigin = new Map(locals.flatMap(row => row.originId ? [[row.originId, row] as const] : []));
    // 本机已安装与正在安装的条目不需要再查后台；其余 ID 一次性按 ids 查后台，避免缓存过期导致状态偏差。
    const pendingIds = ids.filter(id => !localByOrigin.has(id) && this.tasks.get(id)?.state !== 'installing');
    const remoteByOrigin = new Map<string, MarketItem>();
    let remoteError: string | undefined;
    if (pendingIds.length) {
      try {
        const listed = await (await this.client_()).list({ ids: pendingIds }, signal);
        // list() 会把条目写入 catalog，后续安装直接复用同一份参数，无需再次请求。
        for (const item of listed.items) remoteByOrigin.set(item.originId, item);
      } catch (cause) {
        if (signal?.aborted) throw cause;
        remoteError = cause instanceof Error && cause.message ? cause.message : 'MCP 市场暂时不可用，无法解析该依赖。';
      }
    }

    const rows: ConnectorMarketDependency[] = [];
    for (const originId of ids) {
      const local = localByOrigin.get(originId);
      const task = this.tasks.get(originId);
      const item = remoteByOrigin.get(originId);
      if (local) {
        rows.push({
          originId, title: local.title || item?.title || originId,
          ...(local.serverName ? { serverName: local.serverName } : {}),
          ...(local.description ? { description: local.description } : {}),
          state: 'existing',
        });
        continue;
      }
      if (task?.state === 'installing') {
        rows.push({
          originId, title: task.title || item?.title || originId,
          ...(task.serverName ? { serverName: task.serverName } : {}),
          state: 'installing', message: '正在后台安装依赖包，请稍后在连接器页面查看。',
        });
        continue;
      }
      if (!item) {
        rows.push({
          originId, title: `MCP ${originId}`, state: 'unresolved',
          message: remoteError ?? '未找到该 MCP 市场条目，可能已下架或当前账号不可见。',
        });
        continue;
      }
      const base = {
        originId, title: item.title, serverName: item.serverName, description: item.description,
      };
      if (task?.state === 'failed') {
        rows.push({ ...base, state: 'failed', message: task.message ?? '上次安装失败，确认后可重试。' });
        continue;
      }
      try {
        await requireAsset(this.ctx, originId);
        rows.push({ ...base, state: 'new' });
      } catch (cause) {
        const code = cause instanceof Error && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
        rows.push({
          ...base,
          state: code.startsWith('gate/') ? 'unauthorized' : 'failed',
          ...(code ? { code } : {}),
          message: cause instanceof Error && cause.message ? cause.message : '暂时无法校验该连接器的安装权限。',
        });
      }
    }
    return rows;
  }

  async installStatus(originId: string): Promise<ConnectorInstallTask | null> {
    return this.tasks.get(originId.trim()) ?? null;
  }

  /**
   * 从市场卸载：先移除本机实例并清理该条目的安装目录，成功后再上报 uninstall。
   * 上报失败不阻断本地卸载：后台异常或网络问题时若先报错，用户会卡在「卸载不了、也删不掉」的状态；
   * 上报结果通过返回值暴露，界面据此提示后台记录可能未同步。
   */
  async uninstall(target: ConnectorMarketUninstall, signal?: AbortSignal): Promise<ConnectorMarketUninstallResult> {
    const manager = this.ctx.workdshConnectors;
    const rows = await manager.list(signal);
    const id = target.id?.trim(); const local = id ? rows.find(row => row.id === id) : undefined;
    if (id && !local) throw new Error('connector/not-found');
    const originId = target.originId?.trim() || local?.originId;
    if (!originId) throw new MarketRequestError('connector/market-origin-required', '该 MCP 不是从市场安装的，无法从市场卸载。');
    const matched = local ?? rows.find(row => row.originId === originId);
    const eventId = assetOperationEventId();
    const asset = { originId, title: matched?.title ?? matched?.serverName ?? originId };
    try {
      if (matched?.id) await manager.remove(matched.id);
      // 安装目录是市场安装的产物：卸载条目时一并清掉，避免留下没人引用的包树。
      const install = this.options.install;
      if (install && matched?.serverName) {
        await removeNodePackage(install.root, matched.serverName).catch(cause => {
          this.ctx.logger.warn(`连接器：清理 ${matched.serverName} 的安装目录失败（${cause instanceof Error ? cause.message : String(cause)}）。`);
        });
      }
    } catch (cause) {
      // 本机卸载失败：如实上报 failed，然后仍把错误抛给界面（本机状态优先）。
      await this.reportFailure(asset, eventId, 'uninstall', cause);
      throw cause;
    }
    this.tasks.delete(originId);
    // 本机卸载成功后才上报 uninstall/success；上报失败只记日志，不阻断。
    const outcome = await this.reportOperation(asset, eventId, 'uninstall', { result: 'success' });
    return { uninstalled: true, reported: outcome.reported };
  }

  /** 资产操作记录：一次一条实时上报；上报失败只记日志，不阻断本机安装/卸载。 */
  private async reportOperation(
    asset: { readonly originId: string; readonly title: string },
    eventId: string,
    operationType: 'install' | 'uninstall',
    outcome: { readonly result: AssetOperationResult; readonly failReason?: AssetOperationFailReason; readonly detail?: string },
  ): Promise<{ readonly reported: boolean }> {
    const channel = this.channel();
    if (!channel) return { reported: false };
    const reporter = new AssetOperationReporter({
      backend: channel,
      // 客户端应用标识来自载体配置 server.appId；缺失时上报器会跳过并记日志。
      clientId: () => clientIdOf(this.options.clientId),
      ...(this.options.paths?.report?.trim() ? { path: this.options.paths.report.trim() } : {}),
      warn: message => this.ctx.logger.warn(message),
    });
    return reporter.report({
      eventId,
      assetType: 'mcp',
      assetId: asset.originId,
      assetName: asset.title,
      operationType,
      operationResult: outcome.result,
      ...(outcome.failReason ? { failReason: outcome.failReason } : {}),
      ...(outcome.detail ? { failDetail: outcome.detail } : {}),
    });
  }

  /** 失败上报：用户取消按 canceled，其余结合错误码归类。 */
  private async reportFailure(
    asset: { readonly originId: string; readonly title: string },
    eventId: string,
    operationType: 'install' | 'uninstall',
    cause: unknown,
  ): Promise<void> {
    const canceled = isAbortError(cause);
    await this.reportOperation(asset, eventId, operationType, {
      result: canceled ? 'canceled' : 'failed',
      failReason: this.failReasonOf(cause, canceled),
      detail: cause instanceof Error ? cause.message : String(cause),
    });
  }

  /** 失败大类：取消、权限优先，其余按市场/依赖安装错误码归类。 */
  private failReasonOf(cause: unknown, canceled: boolean): AssetOperationFailReason {
    if (canceled) return 'canceled_by_user';
    if (isPermissionFailure(cause)) return 'permission_denied';
    if (cause instanceof MarketRequestError) {
      switch (cause.code) {
        case 'connector/market-unavailable':
        case 'connector/market-unauthorized':
        case 'connector/market-authority-changed': return 'network_failed';
        case 'connector/package-install-unsupported':
        case 'connector/package-spec-missing':
        case 'connector/package-install-failed':
        case 'connector/package-entry-missing': return 'dependency_missing';
        default: break;
      }
    }
    return 'other';
  }

  /**
   * 需要依赖的条目：先用随包 pnpm 从内网仓库把包（含全部依赖）装到本机目录，
   * 再用「随包 Node + 包内入口」建连。整个过程在后台跑，状态写进安装任务供界面轮询。
   */
  private async installPackage(item: MarketItem, serverName: string, eventId: string): Promise<void> {
    try {
      const install = this.options.install;
      if (!install) throw new MarketRequestError('connector/package-install-unsupported', '当前环境未配置内网包仓库，无法安装依赖 npm 包的 MCP。');
      if (!item.packageSpec) throw new MarketRequestError('connector/package-spec-missing', '市场条目没有提供要安装的包名。');
      const installed = await installNodePackage({ ...install, serverName, spec: item.packageSpec });
      await this.createFrom(item, { kind: 'stdio', command: install.node, args: [installed.entry, ...(item.packageArgs ?? [])] }, serverName);
      this.record(item, 'ready');
      this.ctx.logger.info(`连接器：已从内网仓库安装 ${installed.packageName}@${installed.version}（${installed.directory}）。`);
      // 装包与建连都成功之后再上报 install/success；上报失败只记日志。
      await this.reportOperation(item, eventId, 'install', { result: 'success' });
    } catch (cause) {
      const message = cause instanceof Error && cause.message ? cause.message : '依赖安装失败，请重试。';
      this.record(item, 'failed', message);
      this.ctx.logger.warn(`连接器：市场条目 ${item.serverName} 安装失败（${message}）。`);
      await this.reportFailure(item, eventId, 'install', cause);
    }
  }

  /** 记录安装任务状态：startedAt 保留首次安装时间，便于界面提示「已等待多久」。 */
  private record(item: MarketItem, state: ConnectorInstallState, message?: string): void {
    const now = new Date().toISOString();
    this.tasks.set(item.originId, {
      originId: item.originId, serverName: item.serverName, title: item.title, state,
      ...(message ? { message } : {}), startedAt: this.tasks.get(item.originId)?.startedAt ?? now, updatedAt: now,
    });
  }

  /**
   * 用最终启动方式在本机建连。同一市场条目重复安装时改现有实例的启动配置，
   * 而不是新建同名连接器（serverName 唯一，重复 create 会被拒）；
   * 只有同来源（originId 相同）的实例才会被改写，避免覆盖用户自建的连接器。
   */
  private async createFrom(item: MarketItem, launch: { kind: 'stdio'; command?: string; args?: readonly string[] } | { kind: 'http'; url?: string }, serverName: string): Promise<ConnectorSummary> {
    const manager = this.ctx.workdshConnectors;
    // 连接器定义对名称与说明有长度上限，超长时截断，避免市场文案过长导致安装失败。
    const input = {
      title: item.title.slice(0, 80),
      description: item.description.slice(0, 240),
      serverName,
      transport: item.transport,
      ...(launch.kind === 'stdio' ? { command: launch.command, args: [...(launch.args ?? [])] } : { url: launch.url }),
      // 市场条目自带的请求头（后台可自定义名称与个数的 JSON 配置）由连接器管理器写入官方凭据服务，
      // 定义里只落引用，界面的列表与详情都不会回传明文。
      ...(item.requestHeaders.length ? { requestHeaders: item.requestHeaders } : {}),
      originId: item.originId,
      // 本地标识被换算过时保留原始 serviceId，卸载上报仍回传后台的原值。
      ...(serverName === item.serverName ? {} : { marketServiceId: item.serverName }),
      // 本机实例的分类取后台展开后的 bizSceneList 名称（多值全部保留）：本地卡片、详情与分类筛选
      // 直接用这份文案，不再回查分类字典，也就不会出现「编码没被翻译」的情况。
      ...(item.categoryLabels.length ? { categories: [...item.categoryLabels] } : {}),
    };
    const existing = (await manager.list()).find(row => row.originId === item.originId);
    return existing ? manager.update(existing.id, input) : manager.create(input);
  }

  private async client_(): Promise<ConnectorMarketClient> {
    if (this.client) return this.client;
    const channel = this.channel();
    if (!channel) throw new MarketRequestError('connector/market-unavailable', '当前环境未接入 MCP 市场。');
    // 地址、授权头、信封与超时都由通用后台通道负责；市场只提供路径，绑定由通道按需获取。
    const paths = this.options.paths ?? {};
    this.client = new ConnectorMarketClient({
      paths: {
        list: paths.list?.trim() || DEFAULT_MARKET_PATHS.list,
        categories: paths.categories?.trim() || DEFAULT_MARKET_PATHS.categories,
        // 资产操作记录有内置缺省路径；宿主注入时以注入值为准。
        report: paths.report?.trim() || DEFAULT_MARKET_PATHS.report,
      },
      backend: channel,
    });
    return this.client;
  }

  /** 通用后台通道是可选注入的宿主能力：缺失时市场整体不可用，连接器插件本身照常加载。 */
  private channel(): BackendChannel | undefined {
    return this.ctx.reflect.get('workdshBackend') as BackendChannel | undefined;
  }
}
