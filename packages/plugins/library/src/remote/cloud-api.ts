import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { CLOUD_LIBRARY_PATH, CLOUD_LIBRARY_UPLOAD_PATH } from '../cloud/limits.js'
import { cloudErrorStatus, mapCloudError } from '../cloud/coordinates.js'

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value })
const fail = (code: string, message: string): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details: {} } })
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/**
 * 渲染层唯一入口：`POST /api/workdsh-cloud-library`。
 * 入参只有动作与官方动作地址/任务 id；后台地址、JWT、真实文件路径都留在 Host。
 */
export function registerCloudLibraryConnection(ctx: Context): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection
  const unregister = connection.fetch.register({
    path: CLOUD_LIBRARY_PATH, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      let action = 'unknown'
      try {
        const body = record(await request.json())
        if (typeof body?.action === 'string') action = body.action
        const service = ctx.workdshCloudLibrary
        const current = await ctx.workdshIdentity.resolve(undefined, request.signal)
        if (action === 'status' && typeof body?.actionUrl === 'string') return Response.json(ok(await service.status(current, body.actionUrl, request.signal)))
        if (action === 'upload' && typeof body?.actionUrl === 'string') return Response.json(ok(await service.start(current, body.actionUrl, request.signal)))
        if (action === 'job' && typeof body?.jobId === 'string') return Response.json(ok(service.job(current, body.jobId)))
        if (action === 'cancel' && typeof body?.jobId === 'string') return Response.json(ok(service.cancel(current, body.jobId)))
        if (action === 'resource-list') return Response.json(ok(await service.listResources(current, body, request.signal)))
        if (action === 'resource-rename') return Response.json(ok(await service.renameResource(current, body, request.signal)))
        if (action === 'resource-delete') return Response.json(ok(await service.removeResource(current, body, request.signal)))
        if (action === 'resource-check') return Response.json(ok(await service.checkResources(current, body, request.signal)))
        if (action === 'resource-batch-delete') return Response.json(ok(await service.batchDeleteResources(current, body, request.signal)))
        if (action === 'resource-download') return Response.json(ok({ url: await service.resourceDownloadUrl(current, body, request.signal) }))
        if (action === 'resource-original') return Response.json(ok(await service.readResourceOriginal(current, body, request.signal)))
        if (action === 'resource-text') return Response.json(ok(await service.readResourceText(current, body, request.signal)))
        if (action === 'resource-quota') return Response.json(ok(await service.resourceQuota(current, request.signal)))
        return Response.json(fail('cloud/invalid-request', '云端资料库请求无效。'), { status: 400 })
      } catch (cause) {
        const error = mapCloudError(cause)
        // 未知原因统一归为 cloud/internal，附带原始原因便于现场定位。
        const rawCode = typeof (cause as { code?: unknown } | undefined)?.code === 'string' ? (cause as { code: string }).code : ''
        const rawMessage = cause instanceof Error ? cause.message : String(cause ?? '')
        const detail = error.code === 'cloud/internal' && (rawCode || rawMessage)
          ? ` detail=${rawCode ? `${rawCode}: ` : ''}${rawMessage}`
          : ''
        console.warn(`[workdsh-cloud-library] 接口失败 action=${action} code=${error.code} message=${error.message}${detail}`)
        return Response.json(fail(error.code, error.message), { status: cloudErrorStatus(error.code) })
      }
    },
  })
  // 手动上传：请求体是文件原始字节，文件名/类型走查询参数，避免大文件 base64 膨胀。
  const unregisterUpload = connection.fetch.register({
    path: CLOUD_LIBRARY_UPLOAD_PATH, methods: ['POST'], requestBody: 'buffered',
    fetch: async request => {
      try {
        const service = ctx.workdshCloudLibrary
        const current = await ctx.workdshIdentity.resolve(undefined, request.signal)
        const params = new URL(request.url, 'http://localhost').searchParams
        const bytes = new Uint8Array(await request.arrayBuffer())
        const value = await service.uploadResource(current, {
          name: params.get('name') ?? '',
          mimeType: params.get('mimeType') ?? undefined,
          bytes,
        }, request.signal)
        return Response.json(ok(value))
      } catch (cause) {
        const error = mapCloudError(cause)
        console.warn(`[workdsh-cloud-library] 文件上传接口失败 code=${error.code} message=${error.message}`)
        return Response.json(fail(error.code, error.message), { status: cloudErrorStatus(error.code) })
      }
    },
  })
  ctx.effect(() => () => { void unregister(); void unregisterUpload() }, 'workdsh.cloudLibrary.fetch')
}
