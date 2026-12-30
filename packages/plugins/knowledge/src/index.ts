import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { registerKnowledgeConnection } from './connection-api.js';
import { registerKnowledgeContextInjection } from './runtime/context-injection.js';
import { KnowledgeService, type KnowledgeOptions } from './service.js';

export * from './shared.js';
export * from './market.js';
export * from './service.js';
export * from './runtime/context-injection.js';
export { registerKnowledgeConnection } from './connection-api.js';

export const name = 'workdsh-plugin-knowledge';
export const inject = ['connection'];

/** Host 入口：登记知识库服务、本机连接端点与会话上下文注入。 */
export async function apply(ctx: Context, options: KnowledgeOptions = {}): Promise<void> {
  await ctx.plugin(KnowledgeService, options);
  await ctx.plugin({
    name: 'workdsh-knowledge-integration',
    inject: [...inject, 'systemPrompt', 'workdshKnowledge'],
    apply(integration: Context) {
      registerKnowledgeConnection(integration);
      registerKnowledgeContextInjection(integration);
    },
  });
}
