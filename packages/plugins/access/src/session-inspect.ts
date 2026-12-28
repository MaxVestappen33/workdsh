import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { SessionInspection } from '@deepseek-ai/dsh-session-persistence';

function sessionNotFound(sessionId: SessionId): Error {
  return Object.assign(new Error(`session "${String(sessionId)}" not found`), { code: 'session/not-found' });
}

/** 0.3.0 移除了 SessionController.inspect：保留对旧控制器/测试桩的兼容，
 * 否则退回 sessionQuery 的冷读观察（与旧 inspect 实现等价，不激活 Agent）。 */
export async function inspectSessionCold(ctx: Context, sessionId: SessionId, signal?: AbortSignal): Promise<SessionInspection> {
  const controller = ctx.get('sessionController') as { inspect?: (id: SessionId, signal?: AbortSignal) => Promise<SessionInspection> } | undefined;
  if (typeof controller?.inspect === 'function') return controller.inspect(sessionId, signal);
  const query = ctx.get('sessionQuery') as {
    observeSession(id: SessionId, options?: { signal?: AbortSignal; projectionMode?: 'none' }): Promise<{
      header: { cwd?: string; [key: string]: unknown };
      inheritedEventCount: SessionInspection['inheritedEventCount'];
      events: readonly SessionInspection['events'][number][];
      [Symbol.dispose]?: () => void;
    }>;
  } | undefined;
  if (!query) throw new Error('Session query service is unavailable');
  let observation;
  try {
    observation = await query.observeSession(sessionId, {
      ...(signal === undefined ? {} : { signal }),
      projectionMode: 'none',
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: string }).code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw sessionNotFound(sessionId);
    }
    throw error;
  }
  try {
    if (observation.header.cwd === undefined) throw sessionNotFound(sessionId);
    return {
      meta: observation.header as unknown as SessionInspection['meta'],
      inheritedEventCount: observation.inheritedEventCount,
      events: [...observation.events],
    };
  } finally {
    observation[Symbol.dispose]?.();
  }
}
