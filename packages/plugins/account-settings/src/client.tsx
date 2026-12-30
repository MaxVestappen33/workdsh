/** WorkDSH 侧栏底部个人账号入口：占用官方 settings.launcher 槽位，取代回退的「设置」行。 */
import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Menu, MenuItemButton, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';

export const name = 'workdsh-account-settings-client';
export const inject = ['slots'];

/** 同源账号读取与退出：Desktop 由账号身份提供方托管，浏览器形态下不存在。 */
const ACCOUNT_PATH = '/api/auth/me';
const LOGOUT_PATH = '/api/auth/logout';
const ACCOUNT_TIMEOUT_MS = 8_000;
/** 「刷新缓存」：让宿主立即回源后台刷新用户信息快照（`/api/auth/me` 只读本机快照，不会回源）。 */
const ACCOUNT_REFRESH_PATH = '/api/auth/refresh';
/** 回源链路是「宿主 → 本机回环 → 后台」，后端慢时比读快照慢得多，单独放宽超时。 */
const ACCOUNT_REFRESH_TIMEOUT_MS = 30_000;
/** 积分接口要经 Host 访问 Higress 用量网关，实测 8 秒左右，单独给更长的超时，避免慢请求被误判为失败。 */
const POINTS_TIMEOUT_MS = 30_000;
/** 退出登录的最短点击间隔：请求失败（如后端无响应）后仍保持锁定，避免被连点反复打请求。 */
const LOGOUT_COOLDOWN_MS = 3_000;
/** 账号菜单「密码修改」：同源宿主路由与后台固定的菜单、登录后动作。 */
const ADMIN_SSO_PATH = '/api/workdsh-account';
const PASSWORD_SSO = { menuId: '1596141938193747970', bizParams: { postLoginAction: 'changePassword' } } as const;
/** 单点地址的请求超时：与技能等插件保持一致。 */
const ADMIN_SSO_TIMEOUT_MS = 30_000;
/** SkillHub 广场的入口按钮：侧栏展示已由 WorkDSH 隐藏，改由本菜单触发同一个广场。 */
const PLAZA_TRIGGER_SELECTOR = '.sh-plaza-trigger';

/** 同源积分读取：由宿主后台通道带 X-Access-Token 请求，令牌不进入渲染层。 */
const POINTS_PATH = '/api/workdsh-points';

/** 积分数值来自后台；有消耗数据时精确到小数点后两位，超过 1 万转成 K。 */
type PointsUsage = {
  readonly total: number;
  /** 后台标记查询失败或未返回消耗数据时为 null，界面显示“-”。 */
  readonly used: number | null;
  readonly remaining: number | null;
};

function formatPoints(value: number): string {
  if (value < 10_000) return value.toFixed(2);
  const scaled = value / 1_000;
  const fixed = scaled.toFixed(2);
  // 10000 → 10.00K，10200 → 10.2K：整数保留两位，非整数去掉末尾多余的 0。
  return `${fixed.endsWith('.00') ? fixed : fixed.replace(/0+$/u, '').replace(/\.$/u, '')}K`;
}

/** 消耗字段：null 表示后台没有返回，非法值返回 undefined 由调用方按请求失败处理。 */
function optionalPoints(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return undefined;
}


/** 按已用比例划分 5 档：0–20 / 20–40 / 40–60 / 60–80 / 80–100。 */
type PointsStage = 'ample' | 'good' | 'normal' | 'watch' | 'low';

function pointsStage(used: number, total: number): PointsStage {
  const ratio = total > 0 ? (used / total) * 100 : 100;
  if (ratio < 20) return 'ample';
  if (ratio < 40) return 'good';
  if (ratio < 60) return 'normal';
  if (ratio < 80) return 'watch';
  return 'low';
}

const POINTS_STAGE_LABELS: Record<PointsStage, string> = {
  ample: '充足',
  good: '良好',
  normal: '正常',
  watch: '偏低',
  low: '不足',
};

/** 版本号与主对话 hero 气泡同源：品牌插件把构建期配置同步到该全局。 */
function brandVersion(): string | undefined {
  const brand = (globalThis as {
    __WORKDSH_BRAND__?: { hero?: { badge?: { label?: unknown } } };
  }).__WORKDSH_BRAND__;
  const label = brand?.hero?.badge?.label;
  return typeof label === 'string' && label ? label : undefined;
}

/** 读取当前账号积分；后台未返回成功信封或字段不完整时给出错误标记，由界面提示“无法获取积分”。 */
function usePointsUsage(enabled: boolean): {
  points?: PointsUsage;
  error: boolean;
  refreshing: boolean;
  refresh: () => void;
} {
  const [points, setPoints] = useState<PointsUsage>();
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const read = useCallback((): void => {
    if (!enabled || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setRefreshing(true);
    void (async () => {
      try {
        const response = await fetch(POINTS_PATH, {
          credentials: 'same-origin',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(POINTS_TIMEOUT_MS)]),
        });
        if (!response.ok) throw new Error('points/http');
        const envelope = await response.json() as { ok?: unknown; value?: unknown };
        const value = envelope?.ok === true && envelope.value !== null && typeof envelope.value === 'object'
          ? envelope.value as Record<string, unknown>
          : undefined;
        const total = value?.total;
        const used = optionalPoints(value?.used);
        const remaining = optionalPoints(value?.remaining);
        if (typeof total !== 'number' || !Number.isFinite(total) || total < 0
          || used === undefined || remaining === undefined)
          throw new Error('points/invalid');
        if (controller.signal.aborted) return;
        setPoints({ total, used, remaining });
        setError(false);
      } catch {
        // 连不上、信封非 200、字段缺失都只提示无法获取积分，不把后台细节带到界面。
        if (!controller.signal.aborted) { setPoints(undefined); setError(true); }
      } finally {
        if (pending.current === controller) { pending.current = undefined; setRefreshing(false); }
      }
    })();
  }, [enabled]);
  useEffect(() => {
    if (enabled) read();
    return () => { pending.current?.abort(); pending.current = undefined; };
  }, [enabled, read]);
  return { points, error, refreshing, refresh: read };
}

/**
 * 打开后台管理系统：Desktop 的 window.open 由主进程转交系统浏览器，
 * Web 预览被拦截时退回当前页跳转。
 */
function openAdminSso(url: string): void {
  const popup = window.open(url, '_blank', 'noopener');
  if (!popup && !/Electron/iu.test(navigator.userAgent)) window.location.assign(url);
}

/** 账号档案：不可用时整体为 undefined，入口退化为官方回退的「设置」外观。 */
type AccountProfile = {
  readonly displayName: string;
  readonly organizationName?: string;
  readonly avatar?: string;
};

export function apply(ctx: Context): void {
  // 官方 ui-settings-account 在 0.2.1-rc.5 里会无条件注册 settings.launcher（官方壳和普通 Web 都注册），
  // 并不存在“两边互斥”的判定。这里刻意保持同优先级 0，并且依赖 Profile 让本插件先注册：
  // 官方随后用 0 注册时 slot 会抛错，它的入口因此永远不会挂载，也不会作为备选出现。
  // 注意：不要改优先级。改成 -1 会让官方入口成为我们卸载后的备选；改成 1 则官方 0 胜出、我们的账号菜单消失。
  // 代价是每次启动会留下一条已知的 Uncaught Error，排序或 bundle 顺序变化时可能反转，调整 Profile 时需复核。
  if ('dshDesktop' in globalThis) return;
  ctx.slots.inject('settings.launcher', () => ctx.slots.register({ name: 'settings.launcher' }, AccountLauncher));
}

/** 账号档案缓存：上次成功读到的姓名/组织/头像。首次读取失败时用它顶住，避免入口退回「设置」外观。 */
const PROFILE_CACHE_KEY = 'workdsh.account.profile';
/** 首次读取失败后的短重试节奏：覆盖启动瞬时拥塞，用完后交给 60s 轮询。 */
const PROFILE_RETRY_DELAYS = [300, 1_000, 3_000, 5_000] as const;

function readCachedProfile(): AccountProfile | undefined {
  try {
    const raw = window.localStorage.getItem(PROFILE_CACHE_KEY);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as Partial<AccountProfile>;
    if (typeof value.displayName !== 'string' || !value.displayName) return undefined;
    return {
      displayName: value.displayName,
      ...(typeof value.organizationName === 'string' && value.organizationName ? { organizationName: value.organizationName } : {}),
      ...(typeof value.avatar === 'string' && value.avatar ? { avatar: value.avatar } : {}),
    };
  } catch { return undefined; }
}

function writeCachedProfile(profile: AccountProfile | undefined): void {
  try {
    if (profile === undefined) window.localStorage.removeItem(PROFILE_CACHE_KEY);
    else window.localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
  } catch { /* 隐私模式等写失败不影响展示 */ }
}

/** 读取当前登录账号；失败按 300ms/1s/3s/5s 短重试，仍未成功则保持缓存或骨架、等 60s 轮询。
 *  首次在挂载时读取，之后可由调用方（打开菜单）触发刷新，避免后端改了头像/组织名却要重启才生效。 */
function useAccountProfile(): { profile?: AccountProfile, desktop: boolean, refresh: (force?: boolean) => void } {
  const [profile, setProfile] = useState<AccountProfile | undefined>(readCachedProfile);
  // 桌面身份提供方在 /api/auth/me 里带 desktop: true；浏览器形态没有这条路由。
  const [desktop, setDesktop] = useState(false);
  const inFlight = useRef<AbortController | undefined>(undefined);
  const retryTimer = useRef<number | undefined>(undefined);
  const retryIndex = useRef(0);
  const mounted = useRef(true);
  const read = useCallback((force = false): void => {
    // 已有请求在途时忽略本次触发，避免连点菜单产生并发请求。
    if (inFlight.current) {
      // 强制刷新（「刷新缓存」）：中断在途读取，确保读到刚被宿主回源刷新过的快照。
      if (!force) return;
      inFlight.current.abort();
      inFlight.current = undefined;
    }
    window.clearTimeout(retryTimer.current);
    const controller = new AbortController();
    inFlight.current = controller;
    const startedAt = Date.now();
    const source = force ? 'refresh' : 'mount';
    /** 失败后进入短重试；短重试用完只保留轮询，不再堆积定时器。 */
    const scheduleRetry = (reason: string): void => {
      if (!mounted.current) return;
      const index = retryIndex.current;
      const delay = PROFILE_RETRY_DELAYS[index];
      if (delay === undefined) {
        console.warn(`[account] profile unavailable (${source}: ${reason}): fall back to 60s poll`);
        return;
      }
      retryIndex.current = index + 1;
      console.warn(`[account] profile retry in ${delay}ms (${source}: ${reason})`);
      retryTimer.current = window.setTimeout(() => { read(); }, delay);
    };
    void (async () => {
      let status = 0;
      try {
        const response = await fetch(ACCOUNT_PATH, {
          credentials: 'same-origin',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ACCOUNT_TIMEOUT_MS)]),
        });
        status = response.status;
        if (controller.signal.aborted) return;
        if (!response.ok) {
          // 以前这里静默 return，入口只能等 60s 轮询才自愈；现在记录状态码并立即短重试。
          scheduleRetry(`HTTP ${status} in ${Date.now() - startedAt}ms`);
          return;
        }
        const value = await response.json() as { displayName?: unknown, organizationName?: unknown, avatar?: unknown, backendUrl?: unknown, desktop?: unknown };
        if (controller.signal.aborted) return;
        setDesktop(value?.desktop === true);
        // 身份显示是可选信息：字段不完整时不猜、不降级成假账号，保持骨架/缓存。
        if (typeof value?.displayName !== 'string' || !value.displayName) {
          scheduleRetry(`incomplete profile in ${Date.now() - startedAt}ms`);
          return;
        }
        const organizationName = organizationLabel(value.organizationName, value.backendUrl);
        const next: AccountProfile = {
          displayName: value.displayName,
          ...(organizationName === undefined ? {} : { organizationName }),
          ...(typeof value.avatar === 'string' && value.avatar ? { avatar: absoluteUrl(value.avatar, value.backendUrl) } : {}),
        };
        setProfile(next);
        writeCachedProfile(next);
        retryIndex.current = 0;
      } catch (error) {
        if (controller.signal.aborted) return;
        // 超时（宿主 generation 未就绪、回环桥短暂不可用）走同一条短重试，不直接判失败。
        const reason = error instanceof Error && error.name === 'TimeoutError'
          ? `timeout after ${Date.now() - startedAt}ms`
          : `error after ${Date.now() - startedAt}ms: ${error instanceof Error ? error.message : String(error)}`;
        scheduleRetry(status === 0 ? reason : `HTTP ${status} ${reason}`);
      } finally {
        if (inFlight.current === controller) inFlight.current = undefined;
      }
    })();
  }, []);
  useEffect(() => {
    mounted.current = true;
    read();
    return () => {
      mounted.current = false;
      window.clearTimeout(retryTimer.current);
      inFlight.current?.abort();
      inFlight.current = undefined;
    };
  }, [read]);
  // 主进程后台刷新了用户信息快照，渲染层不会自动感知；这里叠加 60s 轮询保持展示同步。
  // 同源 loopback 请求，成本可忽略；打开菜单时的即时刷新仍保留。
  useEffect(() => {
    const timer = setInterval(() => read(), 60_000);
    return () => clearInterval(timer);
  }, [read]);
  return { profile, desktop, refresh: read };
}

/** 后端头像可能是相对路径；统一成绝对地址。相对路径按后台地址(backendUrl)解析，
 *  而不是按当前 DSH 页面源解析——否则会去本机 DSH 服务上找图片。失败时原样返回由图片自身回退。 */
function absoluteUrl(value: string, backendUrl: unknown): string {
  if (/^(?:https?:|data:)/iu.test(value)) return value;
  const base = typeof backendUrl === 'string' && backendUrl ? backendUrl : window.location.origin;
  try { return new URL(value, base).href; } catch { return value; }
}

/**
 * 组织名：主进程在登录响应缺少 orgCodeTxt 时用账号服务主机名兜底（例如 127.0.0.1），
 * 那是部署细节而不是组织名。这里按 /api/auth/me 返回的 backendUrl 识别这种兜底并隐藏该行，
 * 后端补上 orgCodeTxt 后自动恢复显示。
 */
function organizationLabel(value: unknown, backendUrl: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  return value === accountHost(backendUrl) ? undefined : value;
}

function accountHost(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  try { return new URL(value).hostname; } catch { return undefined; }
}

/** 头像首字与配色：不依赖远端图片也能稳定区分不同账号。 */
const AVATAR_COLORS = ['#3b6ef5', '#2f9e6f', '#b5651d', '#7a4fd6', '#c2417a'] as const;

function avatarInitial(name: string): string {
  return Array.from(name.trim())[0] ?? '·';
}

function avatarColor(seed: string): string {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 997;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]!;
}

/** 头像：优先后端图片，加载失败或未提供时回退姓名首字。 */
function AccountAvatar({ profile, size }: { profile: AccountProfile, size: number }) {
  const [broken, setBroken] = useState(false);
  const avatar = profile.avatar;
  // 头像地址变化时复位失败标记：否则一次加载失败会让本组件在整个会话内永久回退首字，
  // 即使之后刷新拿到了新的可用地址也不再重试。
  useEffect(() => { setBroken(false); }, [avatar]);
  if (avatar && !broken) {
    return <img className="wd-account-avatar" src={avatar} alt="" width={size} height={size} onError={() => setBroken(true)} />;
  }
  return (
    <span
      className="wd-account-avatar"
      style={{ width: size, height: size, background: avatarColor(profile.displayName), fontSize: Math.round(size * 0.44) }}
      aria-hidden
    >
      {avatarInitial(profile.displayName)}
    </span>
  );
}

function GearIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M9 3l1-2h4l1 2 3 2 2 0 2 4-1 2v3l1 2-2 4h-2l-3 2h-6l-3-2H4l-2-4 1-2v-3L2 9l2-4h2zM16 12a4 4 0 11-8 0 4 4 0 018 0" />
    </svg>
  );
}

function LogoutIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M14 4H7a2 2 0 00-2 2v12a2 2 0 002 2h7M11 12h9M17 8l4 4-4 4" />
    </svg>
  );
}

function KeyIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <circle cx="8" cy="16" r="4" />
      <path d="M11 13l9-9M16 4h4v4" />
    </svg>
  );
}

function PointsStarIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="currentColor" aria-hidden focusable={false}>
      <path d="M12 2l2.2 6.4L21 10l-5.5 3.9L17.6 21 12 17.2 6.4 21l2.1-7.1L3 10l6.8-1.6z" />
    </svg>
  );
}

function PointsCaretIcon() {
  return (
    <svg className="wd-points-caret" width={9} height={9} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

function PointsWarningIcon() {
  return (
    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden focusable={false}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16.5v.5" />
    </svg>
  );
}

function PlazaIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M4 5h7v6H4zM13 5h7v6h-7zM4 14h7v5H4zM13 14h7v5h-7z" />
    </svg>
  );
}

function UpdateIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M20 12a8 8 0 11-2.34-5.66M20 5v5h-5" />
    </svg>
  );
}

function LogFileIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8zM14 3v5h5M9 13h6M9 17h6" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false}>
      <path d="M21 12a9 9 0 11-2.64-6.36M21 3v6h-6" />
    </svg>
  );
}

/** 桌面载体的窄通道：工作台里用一次 workdsh:// 导航触发检查更新，不往官方页面注入桥。 */
const CHECK_UPDATE_PATH = 'workdsh://check-update';
/** 与单个会话的诊断包区分：这里导出整个软件的运行日志，由载体主进程收集。 */
const DOWNLOAD_LOGS_PATH = 'workdsh://runtime-logs';

/** 侧栏底部入口：账号可用时为头像 + 姓名，否则复用官方「设置」外观。 */
function AccountLauncher({ wide, settingsShortcut, openSettings }: PropsRuntime<'settings.launcher'>) {
  const { profile, desktop, refresh } = useAccountProfile();
  const { points, error: pointsError, refreshing: pointsRefreshing, refresh: refreshPoints } = usePointsUsage(profile !== undefined);
  const [open, setOpen] = useState(false);
  const [plazaReady, setPlazaReady] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** 「刷新缓存」在途：避免连点重复拉取用户信息与授权快照。 */
  const [cacheBusy, setCacheBusy] = useState(false);
  /** 刷新结果：显示在「刷新缓存」这一行右侧（进行中为蓝色，成功绿色、失败红色），结束后 3 秒自动消失。 */
  const [cacheResult, setCacheResult] = useState<'busy' | 'ok' | 'fail' | 'policy-fail'>();
  /** 「密码修改」单点跳转在途：避免连点重复请求。 */
  const [passwordBusy, setPasswordBusy] = useState(false);
  /** 密码修改的提示弹窗：degraded 时带纯登录地址，失败时只带错误文案。 */
  const [passwordDialog, setPasswordDialog] = useState<{ url?: string; error?: string }>();
  /** 积分详情默认展开；关闭菜单后重置为展开状态。 */
  const [pointsOpen, setPointsOpen] = useState(true);
  const cacheTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => { window.clearTimeout(cacheTimer.current); }, []);
  const showCacheResult = (result: 'ok' | 'fail' | 'policy-fail'): void => {
    setCacheResult(result);
    window.clearTimeout(cacheTimer.current);
    cacheTimer.current = window.setTimeout(() => setCacheResult(undefined), 3_000);
  };
  const dismissCacheResult = (): void => {
    window.clearTimeout(cacheTimer.current);
    setCacheResult(undefined);
  };
  // 连点保护：busy 状态要等下一次渲染才生效，双击/连点仍可能发出第二个退出请求；
  // 这里用 ref 在事件处理里同步上锁，请求失败后还保留一段冷却期。
  const signingOut = useRef(false);
  // 主进程已确认退出（local:true）：此后按钮一直保持禁用，直到主进程收尾完成把整页切回登录页。
  const leaving = useRef(false);
  const cooldownUntil = useRef(0);
  const cooldownTimer = useRef<number | undefined>(undefined);
  const [cooling, setCooling] = useState(false);
  useEffect(() => () => { window.clearTimeout(cooldownTimer.current); }, []);

  // 打开菜单时刷新账号档案与积分：后端改了头像/组织名或消耗了积分后无需重启应用即可生效。
  const toggle = (): void => {
    if (!open) {
      refresh();
      refreshPoints();
      // 广场由第三方插件可选提供：只有入口按钮确实存在时才给出这一项。
      setPlazaReady(document.querySelector(PLAZA_TRIGGER_SELECTOR) !== null);
      // 每次打开菜单默认展开积分详情。
      setPointsOpen(true);
    }
    setOpen(!open);
  };

  // 积分按后台返回值展示：有已用/剩余时才计算进度与配色，否则显示“-”和提示。
  const usageAvailable = points !== undefined && points.used !== null && points.remaining !== null;
  const pointsShare = points && points.used !== null && points.remaining !== null && points.total > 0
    ? (points.used / points.total) * 100
    : 0;
  const pointsShareText = pointsShare.toFixed(2);
  const stage = points && points.used !== null && points.remaining !== null
    ? pointsStage(points.used, points.total)
    : 'unknown';
  const stageLabel = stage === 'unknown' ? '' : POINTS_STAGE_LABELS[stage];
  const pointsWarning = stage === 'watch' ? '积分余量偏低，请留意使用'
    : stage === 'low' ? '积分不足，请及时联系管理员' : '';
  const version = brandVersion();
  // Desktop 载体在主窗注入 workdshShell 桥；浏览器形态没有。Desktop 下身份未就绪时用骨架占位，
  // 任何情况下都不能回退成官方的齿轮+「设置」外观（会被当成“登录后还在设置页”）。
  const desktopShell = typeof window !== 'undefined' && 'workdshShell' in window;
  const showSkeleton = profile === undefined && desktopShell;

  /**
   * 刷新缓存：先让宿主回源后台刷新用户信息快照（姓名/头像/组织），再重读账号档案，
   * 并让宿主重拉闸门策略与资产授权快照：主闸门/子闸门的开关变化立即反映到后续列表与判定，
   * 撤权/授权变更也不用等到下一轮轮询。策略拉取失败会按 failClosed 语义生效，并如实提示失败。
   */
  const refreshCache = async (): Promise<void> => {
    if (cacheBusy) return;
    setCacheBusy(true);
    // 行内先显示蓝色「正在刷新...」，结束后替换为成功/失败标签。
    window.clearTimeout(cacheTimer.current);
    setCacheResult('busy');
    let profileOk = false;
    try {
      // /api/auth/me 只返回本机登录时的快照、不产生后台请求；不先回源，菜单里永远是旧姓名。
      const refreshed = await fetch(ACCOUNT_REFRESH_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(ACCOUNT_REFRESH_TIMEOUT_MS),
      });
      profileOk = refreshed.ok;
    } catch { profileOk = false; }
    // 快照刷新后再重读账号档案，姓名/头像才会立刻更新。
    refresh(true);
    let listOk = false;
    let policyOk = true;
    try {
      const response = await fetch('/api/workdsh-skills', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: 'refresh-cache', payload: {} }),
        signal: AbortSignal.timeout(30_000),
      });
      const result = response.ok ? await response.json() as {
        ok?: boolean;
        value?: { refreshed?: boolean; policyRefreshed?: boolean };
      } : undefined;
      listOk = result?.ok === true && result.value?.refreshed !== false;
      // 策略拉取失败：宿主已按 failClosed 语义处理，这里必须显示失败而不是「刷新成功」。
      policyOk = result?.ok === true && result.value?.policyRefreshed !== false;
    } catch { listOk = false; policyOk = false; }
    finally { setCacheBusy(false); }
    // 用户需要明确知道刷新有没有生效：成功/失败直接在菜单行内给一个状态标签。
    showCacheResult(!profileOk || !listOk ? 'fail' : policyOk ? 'ok' : 'policy-fail');
  };

  /**
   * 密码修改：向宿主换取后台管理系统的单点地址后打开。
   * 绑定不可用时宿主只返回纯登录地址（degraded），先弹窗提示再由用户确认继续打开。
   */
  const openPasswordAdmin = async (): Promise<void> => {
    if (passwordBusy) return;
    setOpen(false);
    setPasswordBusy(true);
    setPasswordDialog(undefined);
    try {
      const response = await fetch(ADMIN_SSO_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: 'admin-sso', payload: PASSWORD_SSO }),
        signal: AbortSignal.timeout(ADMIN_SSO_TIMEOUT_MS),
      });
      const result = await response.json().catch(() => undefined) as {
        ok?: boolean;
        value?: { url?: unknown; degraded?: unknown };
        error?: { message?: unknown };
      } | undefined;
      const url = result?.value?.url;
      if (!response.ok || result?.ok !== true || typeof url !== 'string' || !url) {
        const message = typeof result?.error?.message === 'string' && result.error.message
          ? result.error.message : '密码修改入口获取失败，请重试。';
        throw new Error(message);
      }
      if (result.value?.degraded === true) setPasswordDialog({ url });
      else openAdminSso(url);
    } catch (cause) {
      setPasswordDialog({
        error: cause instanceof DOMException && cause.name === 'TimeoutError' ? '请求超时，请检查连接后重试。'
          : cause instanceof TypeError ? '无法连接本机服务，请稍后重试。'
            : cause instanceof Error && cause.message ? cause.message : '密码修改入口获取失败，请重试。',
      });
    } finally {
      setPasswordBusy(false);
    }
  };

  const signOut = async (): Promise<void> => {
    // 请求在途或仍在冷却期内：忽略点击，不发出第二个退出请求。
    if (signingOut.current || Date.now() < cooldownUntil.current) return;
    signingOut.current = true;
    cooldownUntil.current = Date.now() + LOGOUT_COOLDOWN_MS;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(LOGOUT_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error('退出登录失败，请重试。');
      const value = await response.json().catch(() => ({})) as { local?: unknown };
      // Desktop 主进程在收到 local:true 后清理会话并切回登录页，页面无需再跳转。
      // 主进程收尾（含后台登出确认）可能还要等待数秒，这期间必须保持按钮禁用：
      // 否则后台卡住时用户仍能继续点击并打出新的退出请求。
      if (value?.local === true) { leaving.current = true; return; }
      window.location.assign('/login');
    } catch (cause) {
      // 主进程已受理退出，后续请求必然失败（会话/回环路由已关闭），不再展示误导性的错误。
      if (leaving.current) return;
      // 网络层失败（fetch 抛 TypeError，如本机服务已停止）统一给中文提示，不直出英文原文。
      setError(cause instanceof TypeError ? '无法连接本机服务，请稍后重试。'
        : cause instanceof Error && cause.message ? cause.message : '退出登录失败，请重试。');
    } finally {
      signingOut.current = false;
      // 已确认退出时保持 busy，直到主进程切换登录页卸载本组件。
      if (!leaving.current) {
        setBusy(false);
        // 失败（例如后端长时间无响应）后仍要冷却一段时间，期间按钮保持禁用。
        const remain = cooldownUntil.current - Date.now();
        if (remain > 0) {
          setCooling(true);
          cooldownTimer.current = window.setTimeout(() => { cooldownTimer.current = undefined; setCooling(false); }, remain);
        }
      }
    }
  };

  return (
    <>
      <style>{accountCss}</style>
      <Menu
        open={open}
        side="top"
        align="start"
        portal
        autoFocus
        className="wd-account-anchor"
        listClassName="wd-account-menu"
        onClose={() => { setOpen(false); setPointsOpen(true); }}
        anchor={(
          <button
            type="button"
            className="wd-account-trigger"
            data-collapsed={!wide}
            aria-label={profile ? '账号' : showSkeleton ? '账号加载中' : '设置'}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={toggle}
          >
            {profile
              ? <AccountAvatar profile={profile} size={20} />
              : showSkeleton
                ? <span className="wd-account-glyph" aria-hidden="true" data-skeleton="true"><span style={{ display: 'block', width: 18, height: 18, borderRadius: '50%', background: 'rgba(148,163,184,.45)' }} /></span>
                : <span className="wd-account-glyph"><GearIcon /></span>}
            {wide && (profile
              ? <span className="wd-account-name">{profile.displayName}</span>
              : showSkeleton
                ? <span className="wd-account-name" aria-hidden="true" style={{ display: 'inline-block', width: 52, height: 10, borderRadius: 5, background: 'rgba(148,163,184,.35)' }} />
                : <span className="wd-account-name">设置</span>)}
          </button>
        )}
      >
        {profile && (
          <div className="wd-account-header">
            <AccountAvatar profile={profile} size={32} />
            <span className="wd-account-header-text">
              <span className="wd-account-header-name">{profile.displayName}</span>
              {profile.organizationName && <span className="wd-account-header-org">{profile.organizationName}</span>}
            </span>
            {pointsError ? (
              <span className="wd-points-wrap">
                <button
                  type="button"
                  className="wd-points-pill wd-points-error-pill"
                  data-stage="low"
                  data-refreshing={pointsRefreshing}
                  disabled={pointsRefreshing}
                  aria-label="无法获取积分，点击重新获取"
                  onClick={(event) => { event.stopPropagation(); refreshPoints(); }}
                >
                  <RefreshIcon />
                  无法获取积分
                </button>
                <span className="wd-points-tip" role="tooltip">点击重新获取积分</span>
              </span>
            ) : points ? (
              <span className="wd-points-wrap">
                <button
                  type="button"
                  className="wd-points-pill"
                  data-stage={stage}
                  aria-expanded={pointsOpen}
                  aria-controls="wd-account-points-detail"
                  aria-label={points.used !== null && points.remaining !== null
                    ? `积分余额 ${formatPoints(points.remaining)} / ${formatPoints(points.total)}，${pointsOpen ? '点击收起积分详情' : '点击查看积分详细使用情况'}`
                    : `积分余额暂时无法获取，总积分 ${formatPoints(points.total)}，${pointsOpen ? '点击收起积分详情' : '点击查看积分详细使用情况'}`}
                  onClick={(event) => { event.stopPropagation(); setPointsOpen(!pointsOpen); }}
                >
                  <PointsStarIcon />
                  <span className="wd-points-pill-text">
                    {points.remaining === null ? '-' : formatPoints(points.remaining)}/{formatPoints(points.total)}
                  </span>
                  <PointsCaretIcon />
                </button>
                <span className="wd-points-tip" role="tooltip">
                  {pointsOpen ? '点击收起积分详情' : '点击查看积分详细使用情况'}
                </span>
              </span>
            ) : (
              <span className="wd-points-pill wd-points-loading-pill" data-stage="unknown" role="status" aria-live="polite">
                <RefreshIcon />
                加载中
              </span>
            )}
          </div>
        )}
        {profile && points && pointsOpen && (
          <div className="wd-points-detail" data-stage={stage} id="wd-account-points-detail">
            <div className="wd-points-detail-head">
              <span className="wd-points-detail-title">
                积分使用情况
                {points.used !== null && points.remaining !== null && (
                  <span className="wd-points-status"><i />{stageLabel}</span>
                )}
              </span>
              <span className="wd-points-detail-right">
                <span className="wd-points-detail-used">
                  {points.used !== null && points.remaining !== null
                    ? <>已用 <b>{pointsShareText}%</b></>
                    : <>已用 <b>-</b></>}
                </span>
                <span className="wd-points-refresh-wrap">
                  <button
                    type="button"
                    className="wd-points-refresh"
                    data-refreshing={pointsRefreshing}
                    disabled={pointsRefreshing}
                    aria-label="刷新积分"
                    onClick={(event) => { event.stopPropagation(); refreshPoints(); }}
                  >
                    <RefreshIcon />
                  </button>
                  <span className="wd-points-tip" role="tooltip">点击刷新积分</span>
                </span>
              </span>
            </div>
            <div className="wd-points-stats">
              <span className="wd-points-stat">
                <span className="wd-points-stat-label">总积分</span>
                <span className="wd-points-stat-value">{formatPoints(points.total)}</span>
              </span>
              <span className="wd-points-stat">
                <span className="wd-points-stat-label">已用</span>
                <span className="wd-points-stat-value">{points.used === null ? '-' : formatPoints(points.used)}</span>
              </span>
              <span className="wd-points-stat">
                <span className="wd-points-stat-label">剩余</span>
                <span className="wd-points-stat-value">{points.remaining === null ? '-' : formatPoints(points.remaining)}</span>
              </span>
            </div>
            {points.used === null || points.remaining === null ? (
              <div className="wd-points-note">
                <PointsWarningIcon />
                暂时无法获取已用、剩余积分，请稍后重试
              </div>
            ) : (
              <div
                className="wd-points-progress"
                role="progressbar"
                aria-label="积分使用进度"
                aria-valuemin={0}
                aria-valuemax={points.total}
                aria-valuenow={points.used}
              >
                <i style={{ width: `${Math.min(100, Math.max(0, pointsShare))}%` }} />
              </div>
            )}
            {pointsWarning && (
              <div className="wd-points-warning">
                <PointsWarningIcon />
                {pointsWarning}
              </div>
            )}
          </div>
        )}
        <MenuItemButton
          icon={<GearIcon />}
          {...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut })}
          onSelect={() => { setOpen(false); openSettings(); }}
        >
          设置
        </MenuItemButton>
        {desktop && (
          <>
            <MenuItemButton
              icon={<UpdateIcon />}
              onSelect={() => { setOpen(false); window.location.assign(CHECK_UPDATE_PATH); }}
            >
              <span className="wd-account-update-row">
                <span>检查更新</span>
                {version && <span className="wd-account-version">{version}</span>}
              </span>
            </MenuItemButton>
            <MenuItemButton
              icon={<LogFileIcon />}
              onSelect={() => { setOpen(false); window.location.assign(DOWNLOAD_LOGS_PATH); }}
            >
              下载运行日志
            </MenuItemButton>
          </>
        )}
        {desktop && (
          <MenuItemButton
            icon={<RefreshIcon />}
            disabled={cacheBusy}
            onSelect={() => { void refreshCache(); }}
          >
            <span className="wd-account-cache-row">
              <span>刷新缓存</span>
              {cacheResult && (
                <span
                  role="status"
                  className={`wd-account-cache-result ${cacheResult === 'ok' ? 'ok' : cacheResult === 'busy' ? 'busy' : 'fail'}`}
                  title={cacheResult === 'busy' ? undefined : '点击关闭'}
                  onClick={(event) => {
                    // 行本身是菜单按钮：状态标签不能被当成「再次刷新」。
                    event.stopPropagation();
                    if (cacheResult !== 'busy') dismissCacheResult();
                  }}
                >
                  {cacheResult === 'busy' ? '正在刷新...' : cacheResult === 'ok' ? '刷新成功' : cacheResult === 'policy-fail' ? '授权策略刷新失败' : '刷新失败'}
                </span>
              )}
            </span>
          </MenuItemButton>
        )}
        {desktop && (
          <MenuItemButton
            icon={<KeyIcon />}
            disabled={passwordBusy}
            onSelect={() => { void openPasswordAdmin(); }}
          >
            密码修改
          </MenuItemButton>
        )}
        {/* {plazaReady && (
          <MenuItemButton
            icon={<PlazaIcon />}
            onSelect={() => { setOpen(false); document.querySelector<HTMLButtonElement>(PLAZA_TRIGGER_SELECTOR)?.click(); }}
          >
            插件广场
          </MenuItemButton>
        )} */}
        {desktop && (
          <MenuItemButton
            separatorBefore
            danger
            disabled={busy}
            icon={<LogoutIcon />}
            onSelect={() => { setOpen(false); setError(''); setConfirming(true); }}
          >
            退出登录
          </MenuItemButton>
        )}
      </Menu>
      <Modal
        open={confirming}
        title="退出登录"
        closeLabel="关闭"
        description="退出后需要重新输入账号密码才能继续使用，正在运行的任务会中断。"
        onClose={() => { if (!busy) setConfirming(false); }}
        footer={(
          <>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(false)}>取消</Button>
            <Button variant="primary" size="sm" disabled={busy || cooling} onClick={() => void signOut()}>{busy ? '正在退出…' : cooling ? '请稍候…' : '退出登录'}</Button>
          </>
        )}
      >
        {error && <p className="wd-account-error" role="alert">{error}</p>}
      </Modal>
      <Modal
        open={Boolean(passwordDialog)}
        title="密码修改"
        closeLabel="关闭"
        {...(passwordDialog?.error
          ? {}
          : { description: '无法自动登录后台管理系统，是否继续打开登录页？' })}
        onClose={() => setPasswordDialog(undefined)}
        footer={passwordDialog?.error ? (
          <Button variant="primary" size="sm" onClick={() => setPasswordDialog(undefined)}>关闭</Button>
        ) : (
          <>
            <Button variant="outline" size="sm" onClick={() => setPasswordDialog(undefined)}>取消</Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => { const url = passwordDialog?.url; setPasswordDialog(undefined); if (url) openAdminSso(url); }}
            >
              继续打开
            </Button>
          </>
        )}
      >
        {passwordDialog?.error && <p className="wd-account-error" role="alert">{passwordDialog.error}</p>}
      </Modal>
    </>
  );
}

const accountCss = `
.wd-account-anchor { display: flex; flex: 1 1 auto; min-width: 0; }
/* 与左侧菜单行（sidebar.panellist 的 panelRow）保持一致：高 36px、内边距 7px 8px、
   圆角 12px、间距 8px、字号 14px/行高 22px、左右各留 2px 外边距。 */
.wd-account-trigger {
  display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-width: 0;
  height: 36px; margin: 0 2px; padding: 7px 8px; border: 0; border-radius: 12px; background: transparent;
  color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px; line-height: 22px; cursor: pointer;
}
.wd-account-trigger:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
.wd-account-trigger[data-collapsed="true"] { flex: 0 0 auto; width: 36px; margin: 0; padding: 0; justify-content: center; }
.wd-account-glyph { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.wd-account-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-account-avatar { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; border-radius: 50%; object-fit: cover; color: #fff; font-weight: 600; }
.wd-account-menu { width: 270px; min-width: 270px; max-width: calc(100vw - 24px); }
/* 刷新缓存：行内状态标签，颜色对齐 ant-design 的 info / success / error。 */
.wd-account-cache-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
.wd-account-cache-result {
  flex: 0 0 auto; padding: 1px 8px; border-radius: 6px;
  border: 1px solid; font-size: 12px; line-height: 18px; cursor: pointer;
}
.wd-account-cache-result.busy { background: #e6f7ff; border-color: #91d5ff; color: #0958d9; cursor: default; }
.wd-account-cache-result.ok { background: #f6ffed; border-color: #b7eb8f; color: #389e0d; }
.wd-account-cache-result.fail { background: #fff2f0; border-color: #ffccc7; color: #cf1322; }
.wd-account-header { display: flex; align-items: center; gap: 10px; padding: 8px 10px 10px; }
.wd-account-header-text { display: grid; gap: 2px; min-width: 0; flex: 1 1 auto; }
.wd-account-header-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-account-header-org { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wd-account-update-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
.wd-account-version { color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 400; font-variant-numeric: tabular-nums; }
/* 积分：默认只显示胶囊，点击展开详情 */
.wd-points-wrap { position: relative; flex: 0 0 auto; margin-left: auto; }
.wd-points-pill {
  display: inline-flex; align-items: center; gap: 3px; height: 28px; padding: 0 8px;
  border: 1px solid var(--wd-points-border); border-radius: 999px;
  background: var(--wd-points-bg); color: var(--wd-points-color);
  font: inherit; font-size: 11.5px; font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer;
}
.wd-points-error-pill { cursor: pointer; }
.wd-points-error-pill:disabled { cursor: default; opacity: .7; }
.wd-points-loading-pill { cursor: default; }
.wd-points-pill:hover { filter: brightness(0.985); }
.wd-points-pill:disabled:hover { filter: none; }
.wd-points-pill-text { white-space: nowrap; }
.wd-points-caret { transition: transform 0.16s ease; }
.wd-points-pill[aria-expanded="true"] .wd-points-caret { transform: rotate(180deg); }
.wd-points-tip {
  position: absolute; top: calc(100% + 9px); right: 0; z-index: 5;
  padding: 6px 9px; border-radius: 7px; background: #101828; color: #fff;
  font-size: 10.5px; font-weight: 500; line-height: 15px; white-space: nowrap;
  box-shadow: 0 8px 20px rgba(16, 24, 40, 0.2);
  opacity: 0; transform: translateY(-2px); pointer-events: none;
  transition: opacity 0.14s ease, transform 0.14s ease;
}
.wd-points-tip::before {
  content: ""; position: absolute; top: -4px; right: 18px; width: 8px; height: 8px;
  border-radius: 1px; background: #101828; transform: rotate(45deg);
}
.wd-points-wrap:hover .wd-points-tip { opacity: 1; transform: none; }
.wd-points-detail {
  margin: 0 4px 6px; padding: 11px; border-radius: 11px;
  background: var(--dsw-alias-bg-layer-2, #f7f8fa);
  animation: wd-points-in 0.18s ease;
}
@keyframes wd-points-in { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
.wd-points-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.wd-points-detail-title { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 600; }
.wd-points-status {
  display: inline-flex; align-items: center; gap: 4px; height: 16px; padding: 0 6px;
  border: 1px solid var(--wd-points-border); border-radius: 999px;
  background: var(--wd-points-bg); color: var(--wd-points-color);
  font-size: 9.5px; font-weight: 600; line-height: 16px;
}
.wd-points-status i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.wd-points-detail[data-stage="watch"] .wd-points-status i,
.wd-points-detail[data-stage="low"] .wd-points-status i { animation: wd-points-pulse 1.6s ease-in-out infinite; }
.wd-points-detail-used { color: var(--dsw-alias-label-tertiary); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.wd-points-detail-used b { color: var(--wd-points-color); font-weight: 600; }
.wd-points-detail-right { display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.wd-points-refresh-wrap { position: relative; display: inline-flex; }
.wd-points-refresh-wrap:hover .wd-points-tip { opacity: 1; transform: none; }
.wd-points-refresh {
  display: grid; place-items: center; width: 22px; height: 22px; padding: 0;
  border: 0; border-radius: 7px; background: transparent;
  color: var(--dsw-alias-label-tertiary); cursor: pointer;
}
.wd-points-refresh:hover:not(:disabled) { background: rgba(16, 24, 40, 0.06); color: var(--dsw-alias-label-secondary); }
.wd-points-refresh:disabled { cursor: default; opacity: 0.6; }
.wd-points-refresh svg, .wd-points-error-pill svg, .wd-points-loading-pill svg { width: 13px; height: 13px; }
.wd-points-refresh[data-refreshing="true"] svg,
.wd-points-error-pill[data-refreshing="true"] svg,
.wd-points-loading-pill svg { animation: wd-points-spin 0.9s linear infinite; }
@keyframes wd-points-spin { to { transform: rotate(360deg); } }
.wd-points-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 9px 0 10px; }
.wd-points-stat { display: grid; gap: 1px; }
.wd-points-stat + .wd-points-stat { padding-left: 10px; border-left: 1px solid var(--dsw-alias-border-l2, #e4e7ec); }
.wd-points-stat-label { color: var(--dsw-alias-label-tertiary); font-size: 10px; line-height: 14px; }
.wd-points-stat-value { font-size: 16px; font-weight: 650; line-height: 21px; font-variant-numeric: tabular-nums; }
.wd-points-detail[data-stage="low"] .wd-points-stat:last-child .wd-points-stat-value { color: var(--wd-points-color); }
.wd-points-note {
  display: flex; align-items: center; gap: 4px; margin: 0;
  color: var(--dsw-alias-label-tertiary); font-size: 10px; line-height: 15px;
}
.wd-points-note svg { flex: 0 0 auto; }
.wd-points-progress { height: 6px; border-radius: 999px; overflow: hidden; background: var(--wd-points-track); }
.wd-points-progress > i { display: block; height: 100%; border-radius: inherit; background: var(--wd-points-color); transition: width 0.3s ease; }
.wd-points-warning { display: flex; align-items: center; gap: 4px; margin-top: 7px; color: var(--wd-points-color); font-size: 10.5px; line-height: 15px; }
@keyframes wd-points-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) {
  .wd-points-detail, .wd-points-status i,
  .wd-points-refresh svg, .wd-points-error-pill svg, .wd-points-loading-pill svg { animation: none !important; }
}
/* 五段配色：已用 0–20% / 20–40% / 40–60% / 60–80% / 80–100% */
.wd-points-pill[data-stage="ample"], .wd-points-detail[data-stage="ample"] {
  --wd-points-color: #067647; --wd-points-bg: #ecfdf3; --wd-points-border: #abefc6; --wd-points-track: #e7f6ec;
}
.wd-points-pill[data-stage="good"], .wd-points-detail[data-stage="good"] {
  --wd-points-color: #0e9384; --wd-points-bg: #f0fdfa; --wd-points-border: #99f6e4; --wd-points-track: #ccfbf1;
}
.wd-points-pill[data-stage="normal"], .wd-points-detail[data-stage="normal"] {
  --wd-points-color: #175cd3; --wd-points-bg: #eff8ff; --wd-points-border: #b2ddff; --wd-points-track: #d1e9ff;
}
.wd-points-pill[data-stage="watch"], .wd-points-detail[data-stage="watch"] {
  --wd-points-color: #dc6803; --wd-points-bg: #fffaeb; --wd-points-border: #fedf89; --wd-points-track: #fef0c7;
}
.wd-points-pill[data-stage="low"], .wd-points-detail[data-stage="low"] {
  --wd-points-color: #d92d20; --wd-points-bg: #fef3f2; --wd-points-border: #fecdca; --wd-points-track: #fee4e2;
}
.wd-points-pill[data-stage="unknown"], .wd-points-detail[data-stage="unknown"] {
  --wd-points-color: #475467; --wd-points-bg: #f2f4f7; --wd-points-border: #e4e7ec; --wd-points-track: #eaecf0;
}
.wd-account-error { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary); }
`;
