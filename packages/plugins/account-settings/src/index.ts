import type { Context } from '@deepseek-ai/cordis';

export const name = 'workdsh-plugin-account-settings';
/** 宿主侧提供账户资料/改密与积分；账号展示与退出仍走同源身份路由。 */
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

/** 通用后台通道的最小结构：单点登录与业务接口都由它统一转发。 */
interface BackendChannelLike {
  adminSsoTarget?(menuId: string, bizParams: Readonly<Record<string, string>>, request: {
    readonly ssoUrl: string;
    readonly paramsPath?: string;
    readonly signal?: AbortSignal;
  }): Promise<AdminSsoTarget>;
  get?<T = unknown>(path: string, query?: unknown, signal?: AbortSignal): Promise<T>;
  post?<T = unknown>(path: string, body?: unknown, query?: unknown, signal?: AbortSignal): Promise<T>;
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

/** 宿主注入的配置：入口地址与业务接口路径都来自 workdsh-app.json 的 server 段。 */
export interface AccountSettingsOptions {
  readonly ssoUrl?: string;
  readonly paths?: {
    readonly ssoParams?: string;
    readonly pointsUsage?: string;
    readonly accountProfile?: string;
    readonly accountChangePassword?: string;
  };
}

/** 桌面「账户管理」页读写的个人资料字段。 */
export interface AccountProfileFields {
  readonly realname: string;
  readonly department: string;
  readonly idCard: string;
  readonly phone: string;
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

/** 普通业务接口路径：单个 / 开头。 */
function apiPathOf(value: string | undefined): string | undefined {
  const path = typeof value === 'string' ? value.trim() : '';
  return /^\/(?!\/)/u.test(path) ? path : undefined;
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
 * used/remain 都未返回时只保留总积分，消耗字段置 null，由界面显示“-”并提示暂时无法获取；
 * 单边缺失时仍按总量与另一边推导。
 */
function pointsUsageOf(value: unknown): {
  total: number;
  used: number | null;
  remaining: number | null;
} | undefined {
  const box = record(value);
  const total = finiteNumber(box?.pointsTotal);
  if (total === undefined || total < 0) return undefined;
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

/** 把后台回包规整成个人资料字段；缺省字段用空串，避免表单受控组件落到 undefined。 */
function profileFieldsOf(value: unknown): AccountProfileFields {
  const box = record(value) ?? {};
  const text = (key: string, aliases: readonly string[] = []): string => {
    for (const name of [key, ...aliases]) {
      const raw = box[name];
      if (typeof raw === 'string') return raw.trim();
    }
    return '';
  };
  return {
    realname: text('realname', ['displayName', 'name']),
    department: text('department', ['orgCodeTxt', 'organizationName', 'orgName']),
    idCard: text('idCard', ['idNumber', 'identityCard', 'idNo']),
    phone: text('phone', ['telephone', 'mobile']),
  };
}

function stringField(value: unknown, label: string, max: number): string | { error: string } {
  if (typeof value !== 'string') return { error: `请填写${label}。` };
  const text = value.trim();
  if (!text) return { error: `请填写${label}。` };
  if (text.length > max) return { error: `${label}过长。` };
  return text;
}

/**
 * 账号菜单与设置页的宿主入口。客户端只拿同源路由，令牌不进入渲染层。
 */
export function apply(ctx: Context, options: AccountSettingsOptions = {}): void {
  const connection = (ctx as unknown as { connection?: HostConnection }).connection;
  if (!connection) return;
  const ssoUrl = adminSsoUrlOf(options.ssoUrl);
  const paramsPath = ssoParamsPathOf(options.paths?.ssoParams);
  const pointsUsagePath = pointsUsagePathOf(options.paths?.pointsUsage);
  const profilePath = apiPathOf(options.paths?.accountProfile);
  const changePasswordPath = apiPathOf(options.paths?.accountChangePassword);

  ctx.effect(() => connection.fetch.register({
    path: ACCOUNT_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      try {
        const body = record(await request.json());
        if (!body) return Response.json(fail('account/invalid-request', '请求无效。'), { headers: noStore });
        const endpoint = body.endpoint;
        const channel = ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;

        if (endpoint === 'admin-sso') {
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
          if (!ssoUrl)
            return Response.json(fail('account/unavailable', '单点登录地址未配置，请重试。'), { headers: noStore });
          if (typeof channel?.adminSsoTarget !== 'function')
            return Response.json(ok<AdminSsoTarget>({ url: ssoUrl, degraded: true }), { headers: noStore });
          return Response.json(ok(await channel.adminSsoTarget(menuId, bizParams, { ssoUrl, paramsPath, signal: request.signal })), { headers: noStore });
        }

        if (endpoint === 'profile-get') {
          if (!profilePath || typeof channel?.get !== 'function')
            return Response.json(fail('account/profile-unavailable', '个人信息接口未配置。'), { headers: noStore });
          return Response.json(ok(profileFieldsOf(await channel.get(profilePath, undefined, request.signal))), { headers: noStore });
        }

        if (endpoint === 'profile-save') {
          if (!profilePath || typeof channel?.post !== 'function')
            return Response.json(fail('account/profile-unavailable', '个人信息接口未配置。'), { headers: noStore });
          const payload = record(body.payload) ?? {};
          const realname = stringField(payload.realname, '姓名', 64);
          if (typeof realname !== 'string') return Response.json(fail('account/invalid-request', realname.error), { headers: noStore });
          // 部门由组织架构决定，仅透传展示值；后台不落库自由文本。
          const department = typeof payload.department === 'string' ? payload.department.trim().slice(0, 128) : '';
          const idCard = stringField(payload.idCard, '身份证号', 32);
          if (typeof idCard !== 'string') return Response.json(fail('account/invalid-request', idCard.error), { headers: noStore });
          const phone = stringField(payload.phone, '联系电话', 32);
          if (typeof phone !== 'string') return Response.json(fail('account/invalid-request', phone.error), { headers: noStore });
          if (!/^1\d{10}$/u.test(phone) && !/^0\d{2,3}-?\d{7,8}$/u.test(phone))
            return Response.json(fail('account/invalid-request', '请输入有效的联系电话。'), { headers: noStore });
          const saved = profileFieldsOf(await channel.post(profilePath, { realname, department, idCard, phone }, undefined, request.signal));
          return Response.json(ok(saved.realname || saved.phone ? saved : { realname, department, idCard, phone }), { headers: noStore });
        }

        if (endpoint === 'change-password') {
          if (!changePasswordPath || typeof channel?.post !== 'function')
            return Response.json(fail('account/password-unavailable', '修改密码接口未配置。'), { headers: noStore });
          const payload = record(body.payload) ?? {};
          const oldPassword = typeof payload.oldPassword === 'string' ? payload.oldPassword : '';
          const newPassword = typeof payload.newPassword === 'string' ? payload.newPassword : '';
          const confirmPassword = typeof payload.confirmPassword === 'string' ? payload.confirmPassword : '';
          if (!oldPassword || oldPassword.length > 512)
            return Response.json(fail('account/invalid-request', '请输入当前密码。'), { headers: noStore });
          if (!newPassword || newPassword.length < 6 || newPassword.length > 512)
            return Response.json(fail('account/invalid-request', '新密码至少 6 位。'), { headers: noStore });
          if (newPassword !== confirmPassword)
            return Response.json(fail('account/invalid-request', '两次输入的新密码不一致。'), { headers: noStore });
          if (oldPassword === newPassword)
            return Response.json(fail('account/invalid-request', '新密码不能与当前密码相同。'), { headers: noStore });
          await channel.post(changePasswordPath, { oldPassword, newPassword, confirmPassword }, undefined, request.signal);
          return Response.json(ok({ changed: true }), { headers: noStore });
        }

        return Response.json(fail('account/invalid-request', '请求无效。'), { headers: noStore });
      } catch (cause) {
        const message = cause instanceof Error && cause.message.trim() ? cause.message.trim() : '';
        if (message.includes('401') || /未登录|登录失效|unauthorized/iu.test(message))
          return Response.json(fail('account/unauthorized', '登录已失效，请重新登录。'), { headers: noStore });
        return Response.json(fail('account/request-failed', message || '请求失败，请重试。'), { headers: noStore });
      }
    },
  }), 'workdsh.account-settings.account');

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
