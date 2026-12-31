import { Service, type Context } from '@deepseek-ai/cordis';
import type { IdentityResolutionContext, IdentityService } from 'workdsh-contracts';
import type {} from '@deepseek-ai/dsh-client-connection';
import { AccountIdentity, isDefinitiveIdentityFailure } from './identity.js';
import { DesktopAuthority, type AccountDesktopConfig } from './desktop-authority.js';
export type { AccountDesktopConfig } from './desktop-authority.js';

declare module '@deepseek-ai/cordis' { interface Context { workdshIdentity: IdentityService } }

/** Explicit account Desktop composition. It cannot authenticate as a personal identity. */
export default class AccountDesktopIdentity extends Service implements IdentityService {
  static inject = ['connection'];
  readonly id = 'workdsh-account-desktop';
  private identity?: AccountIdentity;
  private readonly authority: DesktopAuthority;

  constructor(ctx: Context, config: AccountDesktopConfig) {
    super(ctx, 'workdshIdentity');
    this.authority = new DesktopAuthority(Object.freeze({ ...config }));
    ctx.effect(() => () => { this.identity?.revoke(); this.authority.close(); }, 'workdsh.account-desktop.authority');
    const register = (path: string, methods: Array<'GET' | 'POST'>, fetch: (request: Request) => Promise<Response>) => {
      ctx.effect(() => ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }),
        `workdsh.account-desktop.${path}`);
    };
    const denied = () => Response.json({ local: true, error: '账号认证未确认，请在桌面端重新登录。' }, { status: 401, headers: { 'cache-control': 'no-store' } });
    /**
     * Host 连接 generation 尚未就绪时 `resolve` 会抛瞬时错误。启动阶段这类失败很常见，
     * 直接返回 503 会让渲染层经历一次「账号不可用」；这里先退避重试一次，再决定是否降级。
     */
    const resolveIdentity = async (signal?: AbortSignal): Promise<void> => {
      try {
        await this.resolve(undefined, signal);
      } catch (error) {
        if (isDefinitiveIdentityFailure(error)) throw error;
        signal?.throwIfAborted();
        await new Promise(resolve => setTimeout(resolve, 300));
        await this.resolve(undefined, signal);
      }
    };
    register('/api/auth/me', ['GET'], async request => {
      try {
        await resolveIdentity(request.signal);
        const account = await this.authority.account(request.signal);
        return Response.json({ ...account, desktop: true }, { headers: { 'cache-control': 'no-store' } });
      } catch (error) {
        // 瞬时失败（请求被取消、超时、回环桥短暂不可用）不撤销身份，也不返回 401：
        // 否则一次抖动会被放大成整场会话永久 401，账号探针连续读不到后强制退回登录页。
        if (!isDefinitiveIdentityFailure(error)) {
          return Response.json({ local: true, error: '账号校验暂时不可用，请稍后重试。' }, { status: 503, headers: { 'cache-control': 'no-store' } });
        }
        this.identity?.revoke();
        return denied();
      }
    });
    // 「刷新缓存」：先让 Main 回源后台刷新用户信息快照，再让调用方重读 /api/auth/me。
    register('/api/auth/refresh', ['POST'], async request => {
      try {
        const { changed } = await this.authority.refreshProfile(request.signal);
        return Response.json({ ok: true, changed }, { headers: { 'cache-control': 'no-store' } });
      } catch (error) {
        // 与 /api/auth/me 一致：瞬时失败不回 401，避免把一次抖动放大成整场会话失效。
        if (!isDefinitiveIdentityFailure(error)) {
          return Response.json({ local: true, error: '账号信息刷新暂时不可用，请稍后重试。' }, { status: 503, headers: { 'cache-control': 'no-store' } });
        }
        this.identity?.revoke();
        return denied();
      }
    });
    register('/api/auth/logout', ['POST'], async request => {
      try {
        const value = await this.authority.logout(request.signal); this.identity?.revoke();
        return Response.json(value, { headers: { 'cache-control': 'no-store' } });
      } catch { this.identity?.revoke(); this.authority.close(); return denied(); }
    });
  }
  async [Service.init](): Promise<void> {
    this.identity = await AccountIdentity.admit(signal => this.authority.verify(signal));
  }
  profile() {
    if (!this.identity) throw new Error('Account Desktop authentication required');
    return this.identity.profile();
  }
  membership(organizationId: string, principalId: string) {
    return this.identity?.membership(organizationId, principalId);
  }
  /** 设备实例标识：Desktop 生成的设备文件里的稳定 id，资产操作记录上报按它区分设备。 */
  deviceId() { return this.authority.config.deviceId; }
  async resolve(evidence?: IdentityResolutionContext, signal?: AbortSignal) {
    if (!this.identity) throw new Error('Account Desktop authentication required');
    return this.identity.resolve(evidence, signal);
  }
  /** 通用业务后台通道的绑定来源：Main 只在登录态有效时经只读回环路由下发后台地址与裸 JWT。 */
  backendBinding(signal?: AbortSignal) { return this.authority.backendBinding(signal); }
  /** 后台把成员身份的请求判定为未授权时，转达 Main 触发与轮询一致的失效收尾。 */
  backendUnauthorized(signal?: AbortSignal) { return this.authority.unauthorized(signal); }
}