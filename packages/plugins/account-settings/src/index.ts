import type { Context } from '@deepseek-ai/cordis';

export const name = 'workdsh-plugin-account-settings';
/** 宿主侧只提供账号菜单用到的后台单点入口；账号展示与退出仍走同源身份路由。 */
export const inject = ['connection'];

/** 客户端调用的同源路由：与技能/连接器等插件的「功能自有路由」口径一致。 */
export const ACCOUNT_PATH = '/api/workdsh-account';

/** 本地开发默认的后台管理系统单点入口；打包时由 workdsh-app.json 覆盖。 */
const DEFAULT_ADMIN_SSO_URL = 'http://localhost:3100/clientSSO';
/** 生成单点登录加密参数的缺省接口路径；与后台固定路由一致。 */
const DEFAULT_SSO_PARAMS_PATH = '/sys/generateCasLoginParams';

/** 单点跳转结果：degraded 为 true 时只拿到纯登录地址。 */
interface AdminSsoTarget {
  readonly url: string;
  readonly degraded: boolean;
}

/** 通用后台通道的最小结构：单点登录由它统一实现，缺失时按不可用降级。 */
interface BackendChannelLike {
  adminSsoTarget?(menuId: string, bizParams: Readonly<Record<string, string>>, request: {
    readonly ssoUrl: string;
    readonly paramsPath?: string;
    readonly signal?: AbortSignal;
  }): Promise<AdminSsoTarget>;
}

/** 官方 Connection 的最小结构：只用到宿主路由注册。 */
interface HostConnection {
  readonly fetch: {
    register(route: {
      readonly path: string;
      readonly methods: readonly string[];
      readonly requestBody: 'buffered';
      readonly fetch: (request: Request) => Promise<Response>;
    }): () => void;
  };
}

/** 宿主注入的配置：入口地址与参数接口路径都来自 workdsh-app.json 的 server 段。 */
export interface AccountSettingsOptions {
  readonly ssoUrl?: string;
  readonly paths?: { readonly ssoParams?: string };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const fail = (code: string, message: string): { ok: false; error: { code: string; message: string; details: Record<string, never> } } =>
  ({ ok: false, error: { code, message, details: {} } });
const noStore = { 'cache-control': 'no-store' };

/** 入口地址只接受 http(s)，去掉末尾斜杠；非法取值回退本地开发地址。 */
function adminSsoUrlOf(value: string | undefined): string {
  const url = typeof value === 'string' ? value.trim() : '';
  return /^https?:\/\//u.test(url) ? url.replace(/\/+$/u, '') : DEFAULT_ADMIN_SSO_URL;
}

/** 参数接口路径必须是单个 / 开头的相对路径；非法取值回退内置默认值。 */
function ssoParamsPathOf(value: string | undefined): string {
  const path = typeof value === 'string' ? value.trim() : '';
  return /^\/(?!\/)/u.test(path) ? path : DEFAULT_SSO_PARAMS_PATH;
}

/**
 * 账号菜单的后台单点入口。实现与其它功能插件一致：客户端只拿入口地址，
 * 加密参数由宿主的通用后台通道统一换取，令牌不进入渲染层。
 */
export function apply(ctx: Context, options: AccountSettingsOptions = {}): void {
  const connection = (ctx as unknown as { connection?: HostConnection }).connection;
  if (!connection) return;
  const ssoUrl = adminSsoUrlOf(options.ssoUrl);
  const paramsPath = ssoParamsPathOf(options.paths?.ssoParams);
  ctx.effect(() => connection.fetch.register({
    path: ACCOUNT_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      try {
        const body = record(await request.json());
        if (body?.endpoint !== 'admin-sso') return Response.json(fail('account/invalid-request', '请求无效。'), { headers: noStore });
        const payload = record(body.payload);
        const menuId = payload?.menuId;
        const box = record(payload?.bizParams);
        if (typeof menuId !== 'string' || !/^\d{10,25}$/u.test(menuId) || !box)
          return Response.json(fail('account/invalid-request', '单点登录参数不完整。'), { headers: noStore });
        const bizParams: Record<string, string> = {};
        for (const [key, value] of Object.entries(box)) {
          if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) || typeof value !== 'string' || !value.trim() || value.length > 200)
            return Response.json(fail('account/invalid-request', '单点登录业务参数不合法。'), { headers: noStore });
          bizParams[key] = value;
        }
        const channel = ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;
        if (typeof channel?.adminSsoTarget !== 'function')
          return Response.json(ok<AdminSsoTarget>({ url: ssoUrl, degraded: true }), { headers: noStore });
        return Response.json(ok(await channel.adminSsoTarget(menuId, bizParams, { ssoUrl, paramsPath, signal: request.signal })), { headers: noStore });
      } catch {
        return Response.json(fail('account/request-failed', '单点登录地址获取失败，请重试。'), { headers: noStore });
      }
    },
  }), 'workdsh.account-settings.admin-sso');
}
