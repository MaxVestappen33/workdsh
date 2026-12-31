import { Service, type Context } from '@deepseek-ai/cordis';
import { BackendClient, type BackendBinding, type BackendBindingProvider, type BackendChannelClient, type BackendQuery, type BackendRequestOptions } from './backend-client.js';

/** 错误转成可落日志的简短原因；不包含令牌等凭据。 */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}
export * from './backend-client.js';

/** 后台管理系统单点跳转结果：degraded 为 true 时只拿到纯登录地址。 */
export interface AdminSsoTarget {
  readonly url: string;
  readonly degraded: boolean;
}

/** 生成单点登录加密参数的缺省接口路径；与后台固定路由一致。 */
export const DEFAULT_ADMIN_SSO_PARAMS_PATH = '/sys/generateCasLoginParams';

/** 单点跳转所需配置：入口地址由调用方按部署配置解析后传入。 */
export interface AdminSsoRequest {
  /** 后台管理系统入口（不含 `?params=`），调用方负责校验并去掉末尾斜杠。 */
  readonly ssoUrl: string;
  /** 生成加密参数的接口路径；缺省用后台固定路径。 */
  readonly paramsPath?: string;
  readonly signal?: AbortSignal;
}

/**
 * 通用业务后台通道的宿主侧入口。各功能插件（MCP 市场、后续的 skills 等）
 * 只声明自己的路径与字段映射，请求头、地址拼接、信封解开与错误透传都在本通道内完成。
 */
export interface BackendChannel extends BackendChannelClient {
  /** 绑定存在且可用于请求时为 true；界面据此隐藏后台能力入口。 */
  available(): Promise<boolean>;
  /**
   * 后台管理系统单点地址：向后台换取加密登录参数并拼到入口地址上。
   * 绑定缺失、参数接口失败或回包为空时退回纯地址并标记 degraded，由界面决定是否继续打开。
   * 所有需要「跳到后台管理系统」的功能共用这一份实现。
   */
  adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, request: AdminSsoRequest): Promise<AdminSsoTarget>;
}

declare module '@deepseek-ai/cordis' { interface Context { workdshBackend: BackendChannel } }

/** 身份提供方按需下发的业务后台绑定；只有 Desktop 账号/企业身份才会实现它。 */
interface BackendBindingIdentity {
  backendBinding?(signal?: AbortSignal): Promise<BackendBinding>;
  /** 可选：成员身份的请求被后台判定为未授权时通知身份侧触发失效流程。 */
  backendUnauthorized?(): Promise<void> | void;
}

export const name = 'workdsh-provider-backend-channel';
export const inject = ['workdshIdentity'];

/**
 * 通道本身不持有身份：绑定每次向 workdshIdentity.backendBinding() 索取，缺失或不可用时
 * 整体降级为不可用，不抛错、也不影响本插件与消费方插件加载。
 */
export class BackendChannelService extends Service implements BackendChannel {
  private readonly backend: BackendClient;
  /** 最近一次不可用原因，用于去重后写入 Host 日志。 */
  private unavailableReason: string | undefined;

  constructor(ctx: Context) {
    super(ctx, 'workdshBackend');
    const provider: BackendBindingProvider = {
      binding: signal => this.binding(signal),
      // 绑定来源实现 backendUnauthorized() 时，把后台的 401 通知转达给身份侧；未实现即静默。
      unauthorized: () => this.unauthorized(),
    };
    this.backend = new BackendClient({ binding: provider });
  }

  async available(): Promise<boolean> {
    try { return (await this.binding()) !== undefined; } catch { return false; }
  }

  get<T = unknown>(path: string, query?: BackendQuery, signal?: AbortSignal, options?: BackendRequestOptions): Promise<T> {
    return this.backend.get<T>(path, query, signal, options);
  }

  post<T = unknown>(path: string, body?: unknown, query?: BackendQuery, signal?: AbortSignal, options?: BackendRequestOptions): Promise<T> {
    return this.backend.post<T>(path, body, query, signal, options);
  }

  postForm<T = unknown>(path: string, form: FormData, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
    return this.backend.postForm<T>(path, form, signal, timeoutMs);
  }

  async adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, request: AdminSsoRequest): Promise<AdminSsoTarget> {
    const fallback: AdminSsoTarget = { url: request.ssoUrl, degraded: true };
    try { if (!(await this.available())) return fallback; } catch { return fallback; }
    const path = request.paramsPath?.trim() || DEFAULT_ADMIN_SSO_PARAMS_PATH;
    if (!path.startsWith('/')) return fallback;
    try {
      const params = await this.post<unknown>(path, { menuId, bizParams }, undefined, request.signal);
      if (typeof params !== 'string' || !params.trim()) return fallback;
      return { url: `${request.ssoUrl}?params=${encodeURIComponent(params.trim())}`, degraded: false };
    } catch {
      return fallback;
    }
  }

  /** 不缓存凭据，也不把绑定写入任何 Host 状态；身份提供方未实现该能力时视为没有绑定。 */
  private binding(signal?: AbortSignal): Promise<BackendBinding | undefined> {
    const identity = this.ctx.reflect.get('workdshIdentity') as BackendBindingIdentity | undefined;
    if (typeof identity?.backendBinding !== 'function') {
      this.reportUnavailable('身份服务 workdshIdentity 不存在或未实现 backendBinding()');
      return Promise.resolve(undefined);
    }
    let pending: Promise<BackendBinding>;
    try {
      pending = identity.backendBinding(signal);
    } catch (error) {
      this.reportUnavailable(`workdshIdentity.backendBinding() 抛错: ${reasonOf(error)}`);
      return Promise.reject(error);
    }
    return pending.then(binding => {
      if (binding === undefined) this.reportUnavailable('workdshIdentity.backendBinding() 返回空绑定');
      else this.unavailableReason = undefined;
      return binding;
    }, error => {
      this.reportUnavailable(`workdshIdentity.backendBinding() 失败: ${reasonOf(error)}`);
      throw error;
    });
  }

  /** 失败原因去重后写入 Host 原始输出日志（host-output），避免每个产物重复刷屏。 */
  private reportUnavailable(reason: string): void {
    if (this.unavailableReason === reason) return;
    this.unavailableReason = reason;
    console.warn(`[workdsh-backend] 后台绑定不可用: ${reason}`);
  }

  /** 身份侧未实现 backendUnauthorized() 时静默返回；它的失败由通道吞掉，不影响原始错误。 */
  private async unauthorized(): Promise<void> {
    const identity = this.ctx.reflect.get('workdshIdentity') as BackendBindingIdentity | undefined;
    await identity?.backendUnauthorized?.();
  }
}

export function apply(ctx: Context): void {
  ctx.plugin(BackendChannelService);
}
