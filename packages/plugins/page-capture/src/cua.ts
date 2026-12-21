/**
 * CUA Driver 的统一封装层。
 *
 * 页面分析助手只向模型暴露 workdsh_* 工具；这些工具内部通过 Host 已注册的
 * cua_driver_native__* 工具执行桌面观察与动作，避免模型直接调用裸 CUA 工具
 * 绕过窗口绑定、截图清洗和后续的权限策略。
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { listWindows, type CaptureEndpoint } from './endpoint.js'

/** CUA list_windows 返回的窗口信息（只声明当前封装需要的字段）。 */
export interface CuaWindowInfo {
  readonly window_id: number
  readonly pid: number
  readonly app_name: string
  readonly title: string
  readonly bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly z_index?: number | null
  readonly is_on_screen?: boolean
  readonly on_current_space?: boolean
}

/** CUA get_window_state 返回的可访问性元素。 */
export interface CuaElement {
  readonly element_token?: string
  readonly element_index?: number
  readonly role?: string
  readonly label?: string
  readonly value?: unknown
  readonly actions?: readonly string[]
  readonly frame?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  readonly enabled?: boolean
  readonly selected?: boolean
  readonly in_web_content?: boolean
}

/** CUA get_window_state 的结构化结果。 */
export interface CuaWindowState {
  readonly snapshot_id?: string
  readonly window_id?: number
  readonly pid?: number
  readonly window_title?: string
  readonly app_name?: string
  readonly elements?: readonly CuaElement[]
  readonly tree_markdown?: string
  readonly element_count?: number
  readonly elements_complete?: boolean
  readonly degraded?: boolean
  readonly degraded_reason?: string
  readonly background_input?: unknown
  readonly window_bounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly screenshot_width?: number
  readonly screenshot_height?: number
  readonly screenshot_scale?: number
}

export interface CuaCallResult<T> {
  readonly structured: T
  readonly text: string
}

/** 解析后的目标窗口：同时保留载体截图 id 与 CUA 的 pid/window_id。 */
export interface ResolvedWindow {
  /** 载体 workdsh_list_windows 返回的 id（形如 window:<nativeId>:0），用于干净截图。 */
  readonly carrierId?: string
  /** CUA 的窗口 id（CGWindowID / HWND 等）。 */
  readonly cuaWindowId: number
  readonly pid: number
  readonly app: string
  readonly title: string
}

export class CuaUnavailableError extends Error {
  constructor(message = '当前运行环境没有可用的 CUA 桌面操作能力，请确认电脑操作插件已加载。') {
    super(message)
    this.name = 'CuaUnavailableError'
  }
}

export class WindowTargetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WindowTargetError'
  }
}

/** 从 desktopCapturer 的 source id 中取出平台窗口句柄。 */
export function nativeIdFromWindowId(windowId: string): string {
  const trimmed = windowId.trim()
  const parts = trimmed.split(':')
  if (parts[0] === 'window' && parts[1] !== undefined && parts[1] !== '') return parts[1]
  return trimmed
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('操作已取消'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('操作已取消'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function extractContentText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const texts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const item = block as { type?: unknown; text?: unknown }
    if (item.type === 'text' && typeof item.text === 'string') texts.push(item.text)
  }
  return texts.join('\n').trim()
}

const CUA_SESSION_ENDED = /session has ended|start_session/iu

async function rawCuaExecute(
  ctx: Context,
  exec: ToolRunContext,
  toolName: string,
  args: Record<string, unknown>,
) {
  try {
    const batch = await ctx.tools.execute({
      calls: [{
        type: 'tool-call',
        id: ToolCallId(`workdsh-cua-${randomUUID()}`),
        name: `cua_driver_native__${toolName}`,
        arguments: JSON.stringify(args),
      }],
      ...(exec.agent === undefined ? {} : { agent: exec.agent }),
      signal: exec.signal,
    })
    const outcome = batch.results[0]
    if (outcome === undefined) throw new Error(`工具 cua_driver_native__${toolName} 未返回结果`)
    return { ...outcome.result, additionalContexts: batch.additionalContexts }
  } catch (error) {
    throw new CuaUnavailableError(
      `调用 CUA 工具 ${toolName} 失败：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function cuaErrorMessage(result: Awaited<ReturnType<typeof rawCuaExecute>>): string {
  return result.error?.message ?? extractContentText(result.content) ?? ''
}

/**
 * 通过 Host 工具注册表调用官方 CUA 工具。
 * 使用嵌套调用的 parent/rootCallId，保证与当前 Agent 调用链、取消信号一致。
 * CUA 守护进程的空闲会话可能已结束，此时显式 start_session 后重试一次。
 */
export async function callCuaTool<T = Record<string, unknown>>(
  ctx: Context,
  exec: ToolRunContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<CuaCallResult<T>> {
  let result = await rawCuaExecute(ctx, exec, toolName, args)
  if (result.isError && toolName !== 'start_session' && CUA_SESSION_ENDED.test(cuaErrorMessage(result))) {
    await rawCuaExecute(ctx, exec, 'start_session', {})
    result = await rawCuaExecute(ctx, exec, toolName, args)
  }
  if (result.isError) {
    const message = cuaErrorMessage(result)
    if (/unknown tool|not found|不存在|未知工具/iu.test(message)) throw new CuaUnavailableError()
    throw new Error(`CUA 工具 ${toolName} 执行失败：${message || '未知错误'}`)
  }
  const value = result.value as { content?: unknown; structuredContent?: T } | undefined
  const structured = (
    value !== null && typeof value === 'object' && value.structuredContent !== null
    && typeof value.structuredContent === 'object'
      ? value.structuredContent
      : {}
  ) as T
  const text = extractContentText(value?.content) || extractContentText(result.content)
  return { structured, text }
}

export async function listCuaWindows(ctx: Context, exec: ToolRunContext): Promise<readonly CuaWindowInfo[]> {
  const { structured } = await callCuaTool<{ windows?: readonly CuaWindowInfo[] }>(ctx, exec, 'list_windows', {
    on_screen_only: true,
  })
  return Array.isArray(structured.windows) ? structured.windows : []
}

function sameApp(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || left === '' || right === undefined || right === '') return false
  return left === right || left.includes(right) || right.includes(left)
}

/**
 * 把 workdsh_list_windows 的窗口 id（或 CUA 数字窗口 id）解析成统一的 CUA 目标。
 * 优先按平台窗口句柄精确匹配；句柄对不上时只在标题唯一匹配时兜底，避免操作错窗口。
 */
export async function resolveWindowTarget(
  ctx: Context,
  exec: ToolRunContext,
  endpoint: CaptureEndpoint | undefined,
  windowId: string,
  options: { requireCarrier?: boolean } = {},
): Promise<ResolvedWindow> {
  const trimmed = windowId.trim()
  if (trimmed === '') throw new WindowTargetError('window_id 不能为空，请先调用 workdsh_list_windows 获取窗口。')
  const cuaWindows = await listCuaWindows(ctx, exec)
  if (cuaWindows.length === 0) throw new WindowTargetError('当前没有可操作的桌面窗口。')

  let carrierId: string | undefined
  let carrierTitle: string | undefined
  let carrierApp: string | undefined
  if (endpoint !== undefined) {
    const listed = await listWindows(endpoint, exec.signal)
    const carrierWindow = listed.windows.find(window => window.id === trimmed)
      ?? listed.windows.find(window => nativeIdFromWindowId(window.id) === nativeIdFromWindowId(trimmed))
    if (carrierWindow !== undefined) {
      carrierId = carrierWindow.id
      carrierTitle = carrierWindow.title
      carrierApp = carrierWindow.app
    }
  }

  const nativeId = nativeIdFromWindowId(carrierId ?? trimmed)
  let matched = cuaWindows.find(window => String(window.window_id) === nativeId)
  if (matched === undefined && carrierTitle !== undefined) {
    const byTitle = cuaWindows.filter(window =>
      window.title === carrierTitle && (carrierApp === undefined || sameApp(window.app_name, carrierApp)))
    if (byTitle.length === 1) matched = byTitle[0]
  }
  if (matched === undefined && carrierId === undefined) {
    // 兼容模型直接传入 CUA 窗口 id 的情况。
    const numeric = Number(trimmed)
    if (Number.isInteger(numeric)) {
      matched = cuaWindows.find(window => window.window_id === numeric)
    }
  }
  if (matched === undefined) {
    throw new WindowTargetError(
      `找不到窗口 ${trimmed}，它可能已经关闭或不在当前桌面；请重新调用 workdsh_list_windows 并让用户确认。`,
    )
  }
  if (options.requireCarrier === true && (endpoint === undefined || carrierId === undefined)) {
    throw new WindowTargetError('当前窗口没有对应的桌面截图服务，无法读取干净截图。')
  }
  return {
    ...(carrierId === undefined ? {} : { carrierId }),
    cuaWindowId: matched.window_id,
    pid: matched.pid,
    app: matched.app_name,
    title: matched.title,
  }
}

export function isChromiumBrowser(appName: string): boolean {
  return /chrome|chromium|edge|brave|vivaldi|opera/iu.test(appName)
}

export interface WindowStateOptions {
  readonly includeAccessibilityTree?: boolean
  readonly includeScreenshot?: boolean
  readonly maxElements?: number
  readonly maxDepth?: number
  readonly query?: string
}

/**
 * 读取窗口 AX 状态。
 * Chrome 的网页可访问性树是懒激活的：第一次请求可能只返回浏览器 UI，
 * 因此对 Chromium 系窗口做一次短延迟重试；非 Chromium 空树也重试一次。
 */
export async function readWindowState(
  ctx: Context,
  exec: ToolRunContext,
  target: ResolvedWindow,
  options: WindowStateOptions = {},
): Promise<CuaWindowState> {
  const args: Record<string, unknown> = {
    pid: target.pid,
    window_id: target.cuaWindowId,
    include_screenshot: options.includeScreenshot ?? false,
    include_accessibility_tree: options.includeAccessibilityTree ?? true,
    max_elements: options.maxElements ?? 400,
    max_depth: options.maxDepth ?? 25,
  }
  if (options.query !== undefined && options.query.trim() !== '') args.query = options.query.trim()
  const readOnce = async (): Promise<CuaWindowState> =>
    (await callCuaTool<CuaWindowState>(ctx, exec, 'get_window_state', args)).structured

  let state = await readOnce()
  const elements = state.elements ?? []
  const hasWebArea = elements.some(element => element.role === 'AXWebArea')
  const needsChromeRetry = isChromiumBrowser(target.app) && !hasWebArea
  const needsEmptyRetry = elements.length === 0
  if (needsChromeRetry || needsEmptyRetry) {
    await delay(needsChromeRetry ? 450 : 250, exec.signal)
    state = await readOnce()
  }
  return state
}

/** 把 CUA 元素转成给模型看的精简结构，限制单个文本字段长度，避免整棵树撑爆上下文。 */
export function summarizeElements(elements: readonly CuaElement[], textLimit = 2000): Record<string, unknown>[] {
  return elements.map(element => ({
    element_token: element.element_token,
    element_index: element.element_index,
    role: element.role,
    label: typeof element.label === 'string' ? element.label.slice(0, textLimit) : undefined,
    value: typeof element.value === 'string'
      ? element.value.slice(0, textLimit)
      : element.value,
    actions: element.actions,
    frame: element.frame,
    enabled: element.enabled,
    in_web_content: element.in_web_content,
  }))
}

/** 从 AX 元素中抽取可读文本，用于列表/表格内容提取。 */
export function extractStateText(state: CuaWindowState, limit = 40_000): string {
  const textRoles = new Set([
    'AXStaticText', 'AXHeading', 'AXLink', 'AXButton', 'AXTextField', 'AXTextArea',
    'AXMenuItem', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXList', 'AXRow', 'AXCell',
  ])
  const lines: string[] = []
  let last = ''
  for (const element of state.elements ?? []) {
    if (element.role === undefined || !textRoles.has(element.role)) continue
    const raw = element.value !== undefined && element.value !== null && String(element.value).trim() !== ''
      ? String(element.value)
      : element.label ?? ''
    const text = raw.replace(/\s+/gu, ' ').trim()
    if (text === '' || text === last) continue
    last = text
    lines.push(text)
    if (lines.join('\n').length >= limit) break
  }
  return lines.join('\n').slice(0, limit)
}
