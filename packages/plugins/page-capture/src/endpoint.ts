/**
 * 载体注入的截图服务端点。只接受回环地址，缺任何一项都按「当前环境没有截图能力」处理，
 * 让 Web 预览这类没有载体的运行方式自然降级，而不是报一个看不懂的错误。
 */
export interface CaptureEndpoint {
  readonly url: string
  readonly token: string
}

const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:\d+$/

export function readCaptureEndpoint(env: NodeJS.ProcessEnv = process.env): CaptureEndpoint | undefined {
  const url = env.WORKDSH_PAGE_CAPTURE_URL?.trim() ?? ''
  const token = env.WORKDSH_PAGE_CAPTURE_TOKEN?.trim() ?? ''
  if (url === '' || token === '') return undefined
  if (!LOOPBACK_URL.test(url)) return undefined
  return { url, token }
}

export interface CapturableWindow {
  readonly id: string
  readonly title: string
  /** 窗口所属应用名；Windows 逐窗口给出，macOS 通常没有。 */
  readonly app?: string
  /** 是否为用户当前前台窗口；只在载体能可靠判断时出现。 */
  readonly focused?: boolean
}

export interface CaptureWindowList {
  readonly windows: readonly CapturableWindow[]
  /** 前台应用名：Windows 由前台窗口反推，macOS 取自系统进程列表。 */
  readonly activeApp?: string
  /**
   * 窗口栈里紧挨在助手面板之下的外部窗口，即面板挡住、用户刚在看的那个窗口。
   * 只作为默认推荐，仍需用户确认后再截图。
   */
  readonly likelyTarget?: CapturableWindow
}

export interface CaptureSuccess {
  readonly window: CapturableWindow
  readonly width: number
  readonly height: number
  readonly png: string
}

export class CaptureUnavailableError extends Error {
  constructor() {
    super('当前运行环境不支持自动截图（缺少桌面载体），请让用户手动截图后把图片发给模型。')
  }
}

/** 候选里带上应用名与前台标记，让模型能把它们原样列给用户选择。 */
function describeWindow(window: CapturableWindow): string {
  const app = window.app === undefined ? '' : `（${window.app}）`
  const focused = window.focused === true ? '[前台]' : ''
  return `「${window.title}」${app}${focused}`
}

export class AmbiguousWindowError extends Error {
  constructor(
    readonly candidates: readonly CapturableWindow[],
    readonly activeApp?: string,
    readonly likelyTarget?: CapturableWindow,
  ) {
    super(
      '有多个可截图的窗口，必须让用户选择：'
      + candidates.map(describeWindow).join('、')
      + (likelyTarget === undefined
        ? ''
        : `。其中${describeWindow(likelyTarget)}紧挨在本助手面板之下，最可能是用户刚在看的窗口，请把它作为推荐项列在最前并请用户确认。`)
      + (activeApp === undefined ? '' : `用户当前前台应用是 ${activeApp}。`)
      + '请把这些候选列成选项询问用户，确认后再带 window_id 重新调用。',
    )
  }
}

function requestSignal(signal: AbortSignal, timeoutMs: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
}

async function call<T>(
  endpoint: CaptureEndpoint,
  path: string,
  init: { method: 'GET' | 'POST', body?: unknown },
  signal: AbortSignal,
  timeoutMs = 20_000,
): Promise<T> {
  const response = await fetch(`${endpoint.url}${path}`, {
    method: init.method,
    headers: {
      authorization: `Bearer ${endpoint.token}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: requestSignal(signal, timeoutMs),
  })
  const body = await response.json().catch(() => null) as
    | {
      ok?: boolean
      error?: string
      windows?: CapturableWindow[]
      activeApp?: string
      candidates?: CapturableWindow[]
      likelyTarget?: CapturableWindow
      result?: CaptureSuccess
    }
    | null
  if (response.status === 409 && Array.isArray(body?.candidates)) {
    throw new AmbiguousWindowError(body.candidates, body.activeApp, body.likelyTarget)
  }
  if (body?.ok !== true) {
    throw new Error(body?.error ?? `截图服务返回 ${response.status}`)
  }
  return body as T
}

export async function listWindows(endpoint: CaptureEndpoint, signal: AbortSignal): Promise<CaptureWindowList> {
  const body = await call<{ windows: CapturableWindow[], activeApp?: string, likelyTarget?: CapturableWindow }>(
    endpoint,
    '/windows',
    { method: 'GET' },
    signal,
  )
  return {
    windows: body.windows,
    ...(body.activeApp === undefined || body.activeApp === '' ? {} : { activeApp: body.activeApp }),
    ...(body.likelyTarget === undefined ? {} : { likelyTarget: body.likelyTarget }),
  }
}

export async function captureWindow(
  endpoint: CaptureEndpoint,
  windowId: string | undefined,
  signal: AbortSignal,
): Promise<CaptureSuccess> {
  const body = await call<{ result: CaptureSuccess }>(
    endpoint,
    '/capture',
    { method: 'POST', body: windowId === undefined ? {} : { windowId } },
    signal,
  )
  return body.result
}

export interface PageConfirmRequest {
  readonly action: string
  readonly risk?: string
  readonly intent?: string
  readonly detail?: string
  readonly window?: {
    readonly id?: string
    readonly title?: string
    readonly app?: string
  }
}

/** 向载体请求写操作确认；载体弹窗或面板卡片返回用户选择。 */
export async function requestConfirmation(
  endpoint: CaptureEndpoint,
  request: PageConfirmRequest,
  signal: AbortSignal,
): Promise<boolean> {
  // 确认需要等待用户操作，超时时间要长于载体面板的等待窗口（120s）。
  const body = await call<{ approved?: boolean }>(
    endpoint,
    '/confirm',
    { method: 'POST', body: request },
    signal,
    180_000,
  )
  return body.approved === true
}
