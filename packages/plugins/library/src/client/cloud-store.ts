/**
 * 渲染层云端资料库状态仓库。
 *
 * 请求全部经 `cloud-client` 的唯一入口；这里不接触后台地址、JWT 或真实文件。
 * 同一动作地址在结果物卡片与「本次产物」工具条之间共享状态。
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { CloudJobValue, CloudStatusValue } from '../cloud/contract.js'
import { CloudConnectionError, CloudRequestError, createCloudLibraryClient } from './cloud-client.js'

const POLL_INTERVAL_MS = 500
const cloud = createCloudLibraryClient()

export type CloudEntryPhase = 'hidden' | 'loading' | 'ready' | 'uploading' | 'uploaded' | 'failed'

export interface CloudEntry {
  readonly phase: CloudEntryPhase
  readonly enabled: boolean
  readonly connected: boolean
  readonly uploaded: boolean
  readonly already: boolean
  readonly overLimit: boolean
  readonly limitReason?: 'single' | 'total'
  readonly usedBytes: number
  readonly name?: string
  readonly size?: number
  readonly progress: number
  readonly stage?: CloudJobValue['stage']
  readonly error?: string
  readonly errorCode?: string
  readonly jobId?: string
  /** 本地记录对应的云端 fileId；用于批量 check 与删除云端文件。 */
  readonly fileId?: string
  /** 后台状态说已上传，但还需要 check 校验 fileId 是否仍存在。 */
  readonly verifying?: boolean
  /** 校验前的后台结论（已上传），用于 check 失败时回退。 */
  readonly pendingUploaded?: boolean
}

export type CloudUploadOutcome = 'done' | 'cancelled' | 'failed'

const INITIAL: CloudEntry = {
  phase: 'loading', enabled: true, connected: false, uploaded: false, already: false,
  overLimit: false, usedBytes: 0, progress: 0,
}

const HIDDEN: CloudEntry = { ...INITIAL, phase: 'hidden' }

const errorMessage = (cause: unknown): string => cause instanceof Error && cause.message ? cause.message : '云端资料库操作失败。'
const errorCode = (cause: unknown): string | undefined =>
  cause instanceof CloudConnectionError ? 'cloud/backend-unreachable'
    : cause instanceof CloudRequestError ? cause.code
      : undefined
/** 没有绑定或网络不可达都按「未连接」呈现，避免把连不上伪装成普通的业务失败。 */
const disconnected = (code: string | undefined): boolean => code === 'cloud/backend-unavailable' || code === 'cloud/backend-unreachable'
const delay = (milliseconds: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  let timer = 0
  const abort = (): void => { window.clearTimeout(timer); reject(new Error('aborted')) }
  timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, milliseconds)
  signal.addEventListener('abort', abort, { once: true })
})

class CloudLibraryStore {
  private readonly entries = new Map<string, CloudEntry>()
  private readonly listeners = new Set<() => void>()
  private readonly loading = new Set<string>()
  private readonly asked = new Set<string>()
  private readonly uploads = new Map<string, Promise<CloudUploadOutcome>>()
  private readonly controllers = new Map<string, AbortController>()
  /** 每次状态变化递增；供需要同时读取多个地址的组件订阅。 */
  version = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  get(actionUrl: string): CloudEntry {
    return this.entries.get(actionUrl) ?? INITIAL
  }

  /** 只读取一次状态；重复调用（包括并发与切换组件）不会再触发请求。 */
  ensureLoaded(actionUrl: string): void {
    if (this.asked.has(actionUrl) || this.loading.has(actionUrl) || this.uploads.has(actionUrl)) return
    this.asked.add(actionUrl)
    void this.load(actionUrl)
  }

  /** 读取一次宿主状态；同一地址并发调用只发一次请求。 */
  async load(actionUrl: string): Promise<CloudEntry> {
    if (this.loading.has(actionUrl) || this.uploads.has(actionUrl)) return this.get(actionUrl)
    this.loading.add(actionUrl)
    const previous = this.get(actionUrl)
    this.set(actionUrl, { ...previous, phase: 'loading', error: undefined })
    try {
      const value = await cloud.status(actionUrl)
      const entry = this.fromStatus(value, previous)
      this.set(actionUrl, entry)
      if (entry.verifying) this.scheduleVerify()
      return entry
    } catch (cause) {
      const code = errorCode(cause)
      const message = errorMessage(cause)
      // 写入渲染器 console.warn（载体把 warning/error 收进 carrier 日志），便于现场定位 status 为何失败。
      console.warn(`[workdsh-cloud-library] 读取云端状态失败: code=${code ?? 'unknown'} message=${message}`)
      const entry: CloudEntry = {
        ...previous, phase: 'ready', progress: 0,
        connected: disconnected(code) ? false : previous.connected,
        error: message, errorCode: code,
        verifying: false, pendingUploaded: false,
      }
      this.set(actionUrl, entry)
      return entry
    } finally {
      this.loading.delete(actionUrl)
    }
  }

  /** 启动上传并在任务结束后返回结果；重复调用共享同一次任务。 */
  upload(actionUrl: string): Promise<CloudUploadOutcome> {
    const existing = this.uploads.get(actionUrl)
    if (existing) return existing
    const pending = this.runUpload(actionUrl).finally(() => { this.uploads.delete(actionUrl) })
    this.uploads.set(actionUrl, pending)
    return pending
  }

  async cancel(actionUrl: string): Promise<void> {
    const entry = this.get(actionUrl)
    if (entry.jobId) void cloud.cancelJob(entry.jobId).catch(() => undefined)
    this.controllers.get(actionUrl)?.abort()
    this.controllers.delete(actionUrl)
    this.set(actionUrl, { ...entry, phase: 'ready', progress: 0, jobId: undefined, stage: undefined })
  }

  private async runUpload(actionUrl: string): Promise<CloudUploadOutcome> {
    let entry = this.get(actionUrl)
    if (entry.phase === 'hidden') return 'failed'
    if (entry.phase === 'loading') entry = await this.load(actionUrl)
    // 仍在等待 check 的条目先完成校验，避免把云端已有的文件重复上传。
    if (entry.verifying) entry = await this.verify(actionUrl)
    if (entry.uploaded) return 'done'
    if (!entry.enabled) return 'failed'
    // 已失败（可能是上次网络不可达）时允许重试，真正发起请求后再由后台结果判定。
    if (!entry.connected && entry.phase !== 'failed') {
      this.set(actionUrl, { ...entry, phase: 'ready', error: '未连接云端资料库，请确认后台地址与登录状态。', errorCode: 'cloud/backend-unavailable' })
      return 'failed'
    }
    const controller = new AbortController()
    this.controllers.set(actionUrl, controller)
    this.set(actionUrl, { ...entry, phase: 'uploading', progress: 0, stage: 'hashing', error: undefined, jobId: undefined })
    try {
      const { jobId } = await cloud.start(actionUrl, controller.signal)
      this.set(actionUrl, { ...this.get(actionUrl), jobId })
      for (;;) {
        const job = await cloud.job(jobId, controller.signal)
        if (job.state === 'running') {
          this.set(actionUrl, {
            ...this.get(actionUrl), phase: 'uploading', stage: job.stage,
            progress: job.progress, size: job.totalBytes || this.get(actionUrl).size,
          })
          await delay(POLL_INTERVAL_MS, controller.signal)
          continue
        }
        if (job.state === 'done') {
          this.set(actionUrl, {
            ...this.get(actionUrl), phase: 'uploaded', uploaded: true, already: job.already === true,
            progress: 1, jobId: undefined, stage: undefined, error: undefined, connected: true,
            fileId: job.fileId ?? this.get(actionUrl).fileId, verifying: false, pendingUploaded: false,
          })
          return 'done'
        }
        if (job.state === 'cancelled') {
          this.set(actionUrl, { ...this.get(actionUrl), phase: 'ready', progress: 0, jobId: undefined, stage: undefined })
          return 'cancelled'
        }
        const current = this.get(actionUrl)
        // 任务失败可能来自网络/绑定不可用（后台不可达），这是「未连接」而不是普通上传失败。
        this.set(actionUrl, {
          ...current, phase: 'failed', progress: 0, jobId: undefined, stage: undefined,
          connected: disconnected(job.error?.code) ? false : current.connected,
          error: job.error?.message ?? '上传失败，请重试。', errorCode: job.error?.code,
        })
        return 'failed'
      }
    } catch (cause) {
      const current = this.get(actionUrl)
      if (controller.signal.aborted) {
        this.set(actionUrl, { ...current, phase: 'ready', progress: 0, jobId: undefined, stage: undefined })
        return 'cancelled'
      }
      this.set(actionUrl, {
        ...current, phase: 'failed', progress: 0, jobId: undefined, stage: undefined,
        connected: disconnected(errorCode(cause)) ? false : current.connected,
        error: errorMessage(cause), errorCode: errorCode(cause),
      })
      return 'failed'
    } finally {
      this.controllers.delete(actionUrl)
    }
  }

  /**
   * 批量校验已上传记录：用户可能在后台/存储侧手动删掉了文件和 MinIO 对象，
   * 这里用 fileId 调 `/client/check`，明确缺失的条目回落到「未上传」。
   */
  private verifyTimer = 0
  private scheduleVerify(): void {
    if (this.verifyTimer) return
    this.verifyTimer = window.setTimeout(() => { this.verifyTimer = 0; void this.verifyAll() }, 50)
  }

  private async verifyAll(): Promise<void> {
    const targets = [...this.entries.entries()].filter(([, entry]) => entry.verifying && entry.fileId)
    if (targets.length === 0) return
    const ids = [...new Set(targets.map(([, entry]) => entry.fileId!))]
    let missing: readonly string[]
    try { missing = (await cloud.check(ids)).missing }
    catch {
      // 校验失败（网络等）：回退到后台 status 的结论，不让界面卡在「校验中」。
      for (const [actionUrl, entry] of targets) this.finishVerify(actionUrl, entry, true)
      return
    }
    for (const [actionUrl, entry] of targets) this.finishVerify(actionUrl, entry, missing.includes(entry.fileId!))
  }

  /** 校验结束：missing 则回落未上传，否则确认已上传。 */
  private finishVerify(actionUrl: string, entry: CloudEntry, missing: boolean): void {
    if (missing) { this.revertUploaded(actionUrl, entry); return }
    this.set(actionUrl, {
      ...entry, phase: 'uploaded', uploaded: true, verifying: false, pendingUploaded: false, progress: 1,
    })
  }

  /** 点击已上传图标时单独复检一次；返回复检后的状态。 */
  async verify(actionUrl: string): Promise<CloudEntry> {
    const entry = this.get(actionUrl)
    if (!entry.fileId) return entry
    try {
      const { missing } = await cloud.check([entry.fileId])
      this.finishVerify(actionUrl, entry, missing.includes(entry.fileId))
    } catch {
      // 校验失败：沿用本地已有的上传结论，不清空状态。
      if (entry.verifying) this.finishVerify(actionUrl, entry, false)
    }
    return this.get(actionUrl)
  }

  private revertUploaded(actionUrl: string, entry: CloudEntry): void {
    this.set(actionUrl, {
      ...entry, phase: entry.connected ? 'ready' : 'failed',
      uploaded: false, already: false, fileId: undefined, progress: 0,
      verifying: false, pendingUploaded: false,
    })
  }

  /** 删除云端文件（单个 fileId 走批量删除接口）；成功后状态回到未上传。 */
  async deleteCloud(actionUrl: string): Promise<{ ok: boolean; error?: string; errorCode?: string }> {
    const entry = this.get(actionUrl)
    const fileId = entry.fileId
    if (!fileId) return { ok: false, error: '找不到云端文件编号，请刷新后重试。', errorCode: 'cloud/record-missing' }
    try {
      await cloud.deleteFiles([fileId])
      this.set(actionUrl, {
        ...entry, phase: 'ready', uploaded: false, already: false, fileId: undefined,
        progress: 0, error: undefined, errorCode: undefined,
      })
      return { ok: true }
    } catch (cause) {
      return { ok: false, error: errorMessage(cause), errorCode: errorCode(cause) }
    }
  }

  private fromStatus(value: CloudStatusValue, previous: CloudEntry): CloudEntry {
    if (!value.enabled) return { ...HIDDEN }
    const base: CloudEntry = {
      ...previous,
      enabled: true,
      connected: value.connected,
      uploaded: value.uploaded,
      already: value.already,
      fileId: value.uploaded ? value.record?.fileId ?? previous.fileId : undefined,
      overLimit: value.overLimit,
      ...(value.limitReason === undefined ? { limitReason: undefined } : { limitReason: value.limitReason }),
      usedBytes: value.usedBytes,
      ...(value.file ? { name: value.file.name, size: value.file.size } : {}),
      progress: value.uploaded ? 1 : 0,
      stage: undefined,
      error: value.error?.message,
      errorCode: value.error?.code,
    }
    if (value.error) return { ...base, phase: 'failed', verifying: false, pendingUploaded: false }
    if (value.uploaded) {
      // 有 fileId 时先显示「校验中」，等 check 确认文件仍存在后再展示已上传。
      if (base.fileId) {
        return { ...base, phase: 'loading', uploaded: false, progress: 0, verifying: true, pendingUploaded: true }
      }
      return { ...base, phase: 'uploaded', verifying: false, pendingUploaded: false }
    }
    return { ...base, phase: 'ready', verifying: false, pendingUploaded: false }
  }

  private set(actionUrl: string, entry: CloudEntry): void {
    this.entries.set(actionUrl, entry)
    this.version += 1
    for (const listener of this.listeners) listener()
  }
}

export const cloudLibraryStore = new CloudLibraryStore()

/** 订阅仓库版本号；用于一次渲染里读取多个文件状态（工具条统计）。 */
export function useCloudVersion(): number {
  return useSyncExternalStore(cloudLibraryStore.subscribe, () => cloudLibraryStore.version, () => cloudLibraryStore.version)
}

/** 订阅一个动作地址的云端状态；`enabled` 为 false 时不发请求。 */
export function useCloudEntry(actionUrl: string | undefined, enabled = true): CloudEntry {
  const read = useCallback(() => actionUrl ? cloudLibraryStore.get(actionUrl) : HIDDEN, [actionUrl])
  const entry = useSyncExternalStore(cloudLibraryStore.subscribe, read, read)
  useEffect(() => {
    if (enabled && actionUrl) void cloudLibraryStore.load(actionUrl)
  }, [enabled, actionUrl])
  return entry
}

// 对话页「在云端资料库中查看」：先记录意图，面板挂载后再消费，避免面板尚未打开时丢事件。
let cloudViewRequested = false

export function requestCloudLibraryView(): void {
  cloudViewRequested = true
  window.dispatchEvent(new Event('workdsh:open-cloud-library'))
}

export function consumeCloudLibraryView(): boolean {
  const requested = cloudViewRequested
  cloudViewRequested = false
  return requested
}
