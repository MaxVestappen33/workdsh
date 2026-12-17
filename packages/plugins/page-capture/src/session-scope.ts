/**
 * 页面分析工具作用域：新的观察/操作工具只允许在「页面分析面板」会话中使用。
 * 载体把页面分析会话 id 写入登记文件，Host 据此对其它会话隐藏工具并在执行时兜底拒绝。
 */
import { readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'

export const PAGE_ANALYSIS_ONLY_TOOLS = [
  'workdsh_snapshot_window',
  'workdsh_click',
  'workdsh_type',
  'workdsh_press_key',
  'workdsh_scroll',
  'workdsh_wait',
  'workdsh_extract_page',
  'workdsh_prepare_chrome_debug',
] as const

interface AgentLike {
  readonly id?: unknown
  readonly session?: { readonly id?: unknown }
  readonly ctx?: {
    readonly tools?: {
      restrict?(filter: { readonly deny?: readonly string[] }): () => void
    }
  }
}

function registryFile(): string | undefined {
  const file = process.env.WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE?.trim() ?? ''
  return file === '' ? undefined : file
}

export function isPageAnalysisSession(sessionId: string): boolean {
  const file = registryFile()
  if (file === undefined || sessionId === '') return false
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) && parsed.includes(sessionId)
  } catch {
    return false
  }
}

function sessionIdOf(agent: AgentLike | undefined): string {
  const sessionId = agent?.session?.id
  if (typeof sessionId === 'string') return sessionId
  return typeof agent?.id === 'string' ? agent.id : ''
}

export function isPageAnalysisExec(exec: { readonly agent?: unknown }): boolean {
  const agent = exec.agent as AgentLike | undefined
  return isPageAnalysisSession(sessionIdOf(agent))
}

export function requirePageAnalysisSession(exec: { readonly agent?: unknown }): void {
  if (!isPageAnalysisExec(exec)) {
    throw new Error('这些页面操作工具仅在页面分析面板的会话中可用。')
  }
}

/** 对非页面分析会话隐藏新工具；页面分析会话登记后自动解除限制。 */
export function installPageAnalysisToolScope(ctx: Context): void {
  const restrictions = new Map<AgentLike, () => void>()

  const apply = (agent: AgentLike): void => {
    const allowed = isPageAnalysisSession(sessionIdOf(agent))
    const existing = restrictions.get(agent)
    if (allowed) {
      existing?.()
      restrictions.delete(agent)
      return
    }
    if (existing !== undefined) return
    try {
      const dispose = agent.ctx?.tools?.restrict?.({ deny: PAGE_ANALYSIS_ONLY_TOOLS })
      if (dispose !== undefined) restrictions.set(agent, dispose)
    } catch {
      // 工具注册表尚未就绪时忽略，下一次定时核对会重新应用。
    }
  }

  const allAgents = (): AgentLike[] => {
    try {
      const registry = ctx.get('agents') as { list?(): AgentLike[] } | undefined
      return registry?.list?.() ?? []
    } catch {
      return []
    }
  }

  ctx.effect(() => {
    const on = typeof ctx.on === 'function' ? ctx.on.bind(ctx) : undefined
    const offCreated = on?.('agent/created' as never, ((payload: { agent?: AgentLike }) => {
      if (payload?.agent !== undefined) apply(payload.agent)
      return undefined
    }) as never)
    const offDisposed = on?.('agent/disposed' as never, ((payload: { agent?: AgentLike }) => {
      if (payload?.agent === undefined) return undefined
      restrictions.get(payload.agent)?.()
      restrictions.delete(payload.agent)
      return undefined
    }) as never)
    for (const agent of allAgents()) apply(agent)
    // 面板会话可能在 Host 启动后才登记：定时核对并在登记后解除限制。
    const timer = setInterval(() => {
      for (const agent of allAgents()) apply(agent)
    }, 1000)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      offCreated?.()
      offDisposed?.()
      for (const dispose of restrictions.values()) dispose()
      restrictions.clear()
    }
  }, 'page-capture.session-scope')
}
