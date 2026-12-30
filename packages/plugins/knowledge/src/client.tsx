import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-slots';
import { createKnowledgeClient } from './client/management.js';
import { KnowledgePicker } from './client/KnowledgePicker.js';

export const name = 'workdsh-knowledge-client';
export const inject = ['slots'];

/**
 * Client 入口：在会话输入框工具行注册「知识库」入口。
 * order 35 夹在连接器 30 与提示词 40 之间；选择态按 sessionId 持久化，本期不注入检索链路。
 */
export function apply(ctx: Context): void {
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort(), 'workdsh.knowledge.client');
  const knowledge = createKnowledgeClient(lifetime.signal);
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'workdsh-knowledge-picker', order: 35,
    inject: () => ({ knowledge }),
  }, KnowledgePicker));
}
