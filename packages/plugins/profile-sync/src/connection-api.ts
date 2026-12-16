/**
 * Host 路由：渲染层/测试只连这里，不接触后台地址、JWT 或 MinIO 对象键。
 * 本期没有界面，路由仅提供状态查询与手动触发，供交付检查与后续 UI 复用。
 */
import type { Context } from '@deepseek-ai/cordis'
import { PROFILE_SYNC_PATH } from './constants.js'
import { ProfileSyncRequestError, type ProfileSyncError } from './contract.js'

/** 与官方 Host 连接桥对齐的最小结构类型，避免引入额外包依赖。 */
interface ConnectionRpcResult<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { code: string; message: string; details: Record<string, never> }
}
interface HostConnectionHandle {
  readonly fetch: {
    register(route: {
      readonly path: string
      readonly methods: readonly string[]
      readonly requestBody: 'buffered'
      readonly fetch: (request: Request) => Promise<Response>
    }): () => void
  }
}

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value })
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } })
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** 错误码到 HTTP 状态；与云端资料库的口径保持一致。 */
function statusOf(code: ProfileSyncError): number {
  if (code === 'profile-sync/disabled' || code === 'profile-sync/backend-unavailable') return 503
  if (code === 'profile-sync/invalid-request' || code === 'profile-sync/invalid-content' || code === 'profile-sync/too-large') return 400
  return 502
}

export function registerProfileSyncConnection(ctx: Context): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection
  const unregister = connection.fetch.register({
    path: PROFILE_SYNC_PATH, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      try {
        const action = record(await request.json())?.action
        const service = ctx.workdshProfileSync
        if (action === 'status') return Response.json(ok(await service.status()))
        if (action === 'pull') return Response.json(ok(await service.pull()))
        if (action === 'push') return Response.json(ok(await service.push()))
        return Response.json(fail('profile-sync/invalid-request', '用户画像同步请求无效。'), { status: 400 })
      } catch (cause) {
        if (cause instanceof ProfileSyncRequestError)
          return Response.json(fail(cause.code, cause.message), { status: statusOf(cause.code) })
        return Response.json(fail('profile-sync/response-invalid', '用户画像同步失败。'), { status: 502 })
      }
    },
  })
  ctx.effect(() => () => { void unregister() }, 'workdsh.profileSync.fetch')
}
