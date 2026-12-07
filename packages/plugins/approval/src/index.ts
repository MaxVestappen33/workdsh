import type { Context } from '@deepseek-ai/cordis';

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 仅用于交付冒烟检查的轻量服务，审批放行逻辑全部在客户端插件中。 */
    workdshApprovalExtras: Readonly<{ kind: 'workdsh-approval-extras' }>;
  }
}

export const name = 'workdsh-plugin-approval';

/**
 * 插件没有 Host 侧业务逻辑；提供服务标识，便于运行时冒烟确认插件已装载。
 * @param ctx - 插件上下文。
 */
export function apply(ctx: Context): void {
  ctx.provide('workdshApprovalExtras', Object.freeze({ kind: 'workdsh-approval-extras' as const }));
}
