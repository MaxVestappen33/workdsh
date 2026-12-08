import type { Context } from '@deepseek-ai/cordis';

export const name = 'workdsh-plugin-account-settings';
/** 宿主侧只提供账号菜单用到的后台单点入口；账号展示与退出仍走同源身份路由。 */
export const inject = ['connection'];

/** 客户端调用的同源路由：与技能/连接器等插件的「功能自有路由」口径一致。 */
export const ACCOUNT_PATH = '/api/workdsh-account';
/** 积分使用情况：由宿主后台通道带 X-Access-Token 请求，渲染层不接触令牌。 */
export const POINTS_PATH = '/api/workdsh-points';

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
  get?<T = unknown>(path: string, query?: unknown, signal?: AbortSignal): Promise<T>;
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
  readonly paths?: { readonly ssoParams?: string; readonly pointsUsage?: string };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const fail = (code: string, message: string): { ok: false; error: { code: string; message: string; details: Record<string, never> } } =>
  ({ ok: false, error: { code, message, details: {} } });
const noStore = { 'cache-control': 'no-store' };

/** 入口地址只接受 http(s)，去掉末尾斜杠；未注入时视为不可用，不再保留插件内缺省值。 */
function adminSsoUrlOf(value: string | undefined): string | undefined {
  const url = typeof value === 'string' ? value.trim() : '';
  return /^https?:\/\//u.test(url) ? url.replace(/\/+$/u, '') : undefined;
}

/** 参数接口路径必须是单个 / 开头的相对路径；未注入时由宿主通道使用自身默认值。 */
function ssoParamsPathOf(value: string | undefined): string | undefined {
  const path = typeof value === 'string' ? value.trim() : '';
  return /^\/(?!\/)/u.test(path) ? path : undefined;
}

/** 积分接口是 Higress 网关路径，允许一至两个前导斜杠；未注入时该功能返回“无法获取积分”。 */
function pointsUsagePathOf(value: string | undefined): string | undefined {
  const path = typeof value === 'string' ? value.trim() : '';
  return /^\/{1,2}(?!\/)/u.test(path) ? path : undefined;
}

/** 后台可能用科学计数法（3E+2）返回数值，统一转成有限数字；null 表示该字段暂未生成。 */
function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * 只取界面需要的三个积分数值。
 * queryHigressQuotaSuccess=false 或 used/remain 都未返回时，只保留总积分，消耗字段置 null，
 * 由界面显示“-”并提示暂时无法获取；单边缺失时仍按总量与另一边推导。
 */
function pointsUsageOf(value: unknown): {
  total: number;
  used: number | null;
  remaining: number | null;
} | undefined {
  const box = record(value);
  const total = finiteNumber(box?.pointsTotal);
  if (total === undefined || total < 0) return undefined;
  if (box?.queryHigressQuotaSuccess === false) return { total, used: null, remaining: null };
  const usedRaw = box?.pointsUsed;
  const remainRaw = box?.pointsRemain;
  const usedValue = finiteNumber(usedRaw);
  const remainValue = finiteNumber(remainRaw);
  const usedMissing = usedRaw === null || usedRaw === undefined;
  const remainMissing = remainRaw === null || remainRaw === undefined;
  if (usedMissing && remainMissing) return { total, used: null, remaining: null };
  if (usedMissing) {
    if (remainValue === undefined || remainValue < 0) return undefined;
    return { total, used: Math.max(0, total - remainValue), remaining: remainValue };
  }
  if (usedValue === undefined || usedValue < 0) return undefined;
  if (remainMissing) return { total, used: usedValue, remaining: Math.max(0, total - usedValue) };
  if (remainValue === undefined || remainValue < 0) return undefined;
  return { total, used: usedValue, remaining: remainValue };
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
  const pointsUsagePath = pointsUsagePathOf(options.paths?.pointsUsage);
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
        if (!ssoUrl)
          return Response.json(fail('account/unavailable', '单点登录地址未配置，请重试。'), { headers: noStore });
        if (typeof channel?.adminSsoTarget !== 'function')
          return Response.json(ok<AdminSsoTarget>({ url: ssoUrl, degraded: true }), { headers: noStore });
        return Response.json(ok(await channel.adminSsoTarget(menuId, bizParams, { ssoUrl, paramsPath, signal: request.signal })), { headers: noStore });
      } catch {
        return Response.json(fail('account/request-failed', '单点登录地址获取失败，请重试。'), { headers: noStore });
      }
    },
  }), 'workdsh.account-settings.admin-sso');
  // 积分使用情况：后台 code 非 200、未登录、网络失败或字段不完整，统一提示“无法获取积分”。
  ctx.effect(() => connection.fetch.register({
    path: POINTS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async request => {
      try {
        const channel = ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;
        if (!pointsUsagePath || typeof channel?.get !== 'function')
          return Response.json(fail('points/unavailable', '无法获取积分'), { headers: noStore });
        const points = pointsUsageOf(await channel.get(pointsUsagePath, undefined, request.signal));
        if (!points)
          return Response.json(fail('points/response-invalid', '无法获取积分'), { headers: noStore });
        return Response.json(ok(points), { headers: noStore });
      } catch {
        return Response.json(fail('points/request-failed', '无法获取积分'), { headers: noStore });
      }
    },
  }), 'workdsh.account-settings.points');
}
