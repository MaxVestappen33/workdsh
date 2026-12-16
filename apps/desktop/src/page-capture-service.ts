/**
 * 页面截图的本地服务。只监听回环地址并用一次性令牌保护，供 Host 侧插件以工具形式调用。
 * 「枚举窗口 → 隐藏悬浮界面 → 等两帧 → 截图 → 恢复界面」全部由这里保证，
 * 不再依赖模型自觉去点按钮，从根上解决面板遮挡和窗口选错的问题。
 */
import { execFile } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { BrowserWindow, desktopCapturer, type DesktopCapturerSource, type NativeImage } from 'electron'

/** 缩略图最长边上限：足够看清界面文字，又不至于让单次请求体积过大。 */
const MAX_THUMBNAIL_EDGE = 2560
/** 请求体上限，截图请求只有一个可选的窗口 id。 */
const MAX_BODY_BYTES = 64 * 1024
/** 隐藏悬浮界面后等待合成器完成一帧所需的时间。 */
const HIDE_SETTLE_MS = 180

const run = promisify(execFile)

export interface PageCaptureEndpoint {
  /** 形如 http://127.0.0.1:<port>，注入给 Host 侧插件。 */
  readonly url: string
  readonly token: string
  stop(): void
}

export interface CaptureWindowSummary {
  readonly id: string
  readonly title: string
  /** 窗口所属应用名；Windows 可逐窗口给出，macOS 只能给前台应用名提示。 */
  readonly app?: string
  /** 是否为用户当前正在用的前台窗口；只在能可靠判断时出现。 */
  readonly focused?: boolean
}

export interface CaptureWindowList {
  readonly windows: readonly CaptureWindowSummary[]
  /** 前台应用名：Windows 由前台窗口反推，macOS 取自 lsappinfo。 */
  readonly activeApp?: string
  /**
   * 窗口栈里紧挨在本应用之下的外部窗口，即面板挡住的那个、用户刚在看的窗口。
   * 作为默认分析目标，仍需用户确认后才截图。
   */
  readonly likelyTarget?: CaptureWindowSummary
}

export interface CaptureResult {
  readonly window: CaptureWindowSummary
  readonly width: number
  readonly height: number
  /** PNG 的 base64 编码。 */
  readonly png: string
}

export interface PageCaptureServiceOptions {
  /** 隐藏悬浮球、任务胶囊和面板，返回恢复函数。 */
  hideSurfaces(): () => void
  log(message: string): void
  /**
   * 截图中要排除的本应用窗口（窗口句柄）。
   * 默认排除本进程全部窗口；载体传入时只排除悬浮球/面板，主工作台窗口仍可被分析。
   */
  excludeNativeIds?(): readonly string[]
}

interface PlatformWindow {
  readonly app: string
  readonly title: string
  readonly focused: boolean
  /** 平台层的窗口句柄（CGWindowID / HWND），用于与捕获源精确对应。 */
  readonly nativeId?: string
}

/** 桌面捕获源的 id 形如 `window:<nativeId>:0`，取出其中稳定的部分用于比对。 */
function nativeIdOf(sourceId: string): string {
  return sourceId.split(':')[1] ?? sourceId
}

/** 本应用自己的窗口不参与候选，避免截到悬浮球、面板或工作台自身。 */
function ownNativeIds(): Set<string> {
  const ids = new Set<string>()
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    const nativeId = window.getMediaSourceId()?.split(':')[1]
    if (nativeId) ids.add(nativeId)
  }
  return ids
}

/** 排除集合由载体决定：只排除悬浮界面时，工作台主窗口才能成为分析目标。 */
function excludedNativeIds(options?: PageCaptureServiceOptions): Set<string> {
  const provided = options?.excludeNativeIds?.()
  return provided === undefined ? ownNativeIds() : new Set(provided)
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * macOS 前台应用名。lsappinfo 是系统自带命令，不需要辅助功能或自动化授权，
 * 但它只能给出应用名，无法把窗口归属到应用，因此不产生逐窗口的 focused 标记。
 */
async function activeApplicationName(): Promise<string | undefined> {
  if (process.platform !== 'darwin') return undefined
  try {
    const front = (await run('lsappinfo', ['front'])).stdout.trim()
    if (!front.startsWith('ASN:')) return undefined
    const info = (await run('lsappinfo', ['info', '-only', 'name', front])).stdout
    return /"([^"]+)"\s+ASN:/u.exec(info)?.[1]
  } catch {
    return undefined
  }
}

/** Windows 枚举可见顶层窗口：应用名、标题与是否前台，用系统 API，不需要额外权限。 */
const WINDOWS_ENUM_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WorkdshWin {
  public delegate bool EnumProc(IntPtr handle, IntPtr param);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr param);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr handle);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr handle, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr handle, out int processId);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$foreground = [WorkdshWin]::GetForegroundWindow()
$rows = New-Object System.Collections.ArrayList
$callback = [WorkdshWin+EnumProc]{
  param($handle, $param)
  if ([WorkdshWin]::IsWindowVisible($handle) -and [WorkdshWin]::GetWindowTextLength($handle) -gt 0) {
    $text = New-Object System.Text.StringBuilder 512
    [void][WorkdshWin]::GetWindowText($handle, $text, 512)
    $processId = 0
    [void][WorkdshWin]::GetWindowThreadProcessId($handle, [ref]$processId)
    $process = Get-Process -Id $processId
    [void]$rows.Add([pscustomobject]@{
      handle = $handle.ToInt64().ToString()
      app = if ($process) { $process.ProcessName } else { '' }
      title = $text.ToString()
      focused = ($handle -eq $foreground)
    })
  }
  return $true
}
[void][WorkdshWin]::EnumWindows($callback, [IntPtr]::Zero)
@($rows) | ConvertTo-Json -Compress
`

/** macOS 用 CoreGraphics 窗口列表拿归属应用：只读窗口信息，不需要辅助功能授权。 */
const MAC_WINDOW_SCRIPT = `
import AppKit
import CoreGraphics
let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
var out: [[String: Any]] = []
for window in list {
  guard let layer = window[kCGWindowLayer as String] as? Int, layer == 0,
        let owner = window[kCGWindowOwnerName as String] as? String,
        let pid = window[kCGWindowOwnerPID as String] as? Int else { continue }
  let name = window[kCGWindowName as String] as? String ?? ""
  let wid = window[kCGWindowNumber as String] as? Int ?? 0
  out.append(["app": owner, "title": name, "pid": pid, "wid": wid, "focused": pid == frontPid])
}
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
`

async function windowsPlatformWindows(): Promise<readonly PlatformWindow[] | undefined> {
  try {
    const encoded = Buffer.from(WINDOWS_ENUM_SCRIPT, 'utf16le').toString('base64')
    const { stdout } = await run(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
    )
    const parsed: unknown = JSON.parse(stdout.trim() || '[]')
    if (!Array.isArray(parsed)) return undefined
    return parsed.flatMap(row => {
      if (!row || typeof row !== 'object') return []
      const item = row as Record<string, unknown>
      if (typeof item.title !== 'string' || item.title === '') return []
      return [{
        app: typeof item.app === 'string' ? item.app : '',
        title: item.title,
        focused: item.focused === true,
        ...(typeof item.handle === 'string' && item.handle !== '' ? { nativeId: item.handle } : {}),
      }]
    })
  } catch {
    // 枚举失败时退化为「只有标题」的列表，仍然可以询问用户，不影响可用性。
    return undefined
  }
}

async function macPlatformWindows(): Promise<readonly PlatformWindow[] | undefined> {
  try {
    const { stdout } = await run('swift', ['-e', MAC_WINDOW_SCRIPT], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })
    const parsed: unknown = JSON.parse(stdout.trim() || '[]')
    if (!Array.isArray(parsed)) return undefined
    const rows = parsed.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      if (typeof row.title !== 'string' || row.title === '') return []
      return [{
        app: typeof row.app === 'string' ? row.app : '',
        title: row.title,
        pid: typeof row.pid === 'number' ? row.pid : -1,
        nativeId: typeof row.wid === 'number' && row.wid > 0 ? String(row.wid) : undefined,
        focused: row.focused === true,
      }]
    })
    // 同一应用开着多个窗口时无法判断用户在看哪一个，只有唯一窗口才标前台。
    const perProcess = new Map<number, number>()
    for (const row of rows) perProcess.set(row.pid, (perProcess.get(row.pid) ?? 0) + 1)
    return rows.map(row => ({
      app: row.app,
      title: row.title,
      ...(row.nativeId === undefined ? {} : { nativeId: row.nativeId }),
      focused: row.focused && (perProcess.get(row.pid) ?? 0) === 1,
    }))
  } catch {
    // 未安装 Command Line Tools 时没有 swift，退回只有标题的列表。
    return undefined
  }
}

async function platformWindows(): Promise<readonly PlatformWindow[] | undefined> {
  if (process.platform === 'win32') return windowsPlatformWindows()
  if (process.platform === 'darwin') return macPlatformWindows()
  return undefined
}

async function captureSources(): Promise<DesktopCapturerSource[]> {
  return desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: MAX_THUMBNAIL_EDGE, height: MAX_THUMBNAIL_EDGE },
    fetchWindowIcons: false,
  })
}

/** 把平台窗口信息合并进捕获源：优先按窗口句柄精确匹配，拿不到再退回标题。 */
export async function collectWindows(options?: PageCaptureServiceOptions): Promise<CaptureWindowList> {
  const own = excludedNativeIds(options)
  const sources = (await captureSources()).filter(source => !own.has(nativeIdOf(source.id)))
  const platform = await platformWindows()
  const byNative = new Map<string, PlatformWindow>()
  for (const row of platform ?? []) {
    if (row.nativeId !== undefined) byNative.set(row.nativeId, row)
  }
  const byTitle = new Map((platform ?? []).map(row => [row.title, row]))
  const windows = sources.map(source => {
    const hit = byNative.get(nativeIdOf(source.id)) ?? byTitle.get(source.name)
    return {
      id: source.id,
      title: source.name,
      ...(hit === undefined ? {} : {
        ...(hit.app === '' ? {} : { app: hit.app }),
        focused: hit.focused,
      }),
    }
  })
  // 平台枚举按前后遮挡顺序返回：排除本应用自己的窗口后，第一个就是面板下方
  // 用户刚在看的窗口，作为默认分析目标，避免用「调用时的前台」误判成本应用。
  const sourceIds = new Set(windows.map(window => nativeIdOf(window.id)))
  const stackTop = (platform ?? []).find(row =>
    row.nativeId !== undefined && !own.has(row.nativeId) && sourceIds.has(row.nativeId))
  const likelyTarget = stackTop === undefined
    ? undefined
    : windows.find(window => nativeIdOf(window.id) === stackTop.nativeId)
  const rest = windows.filter(window => window.id !== likelyTarget?.id)
  // 其余候选里把能确认的前台窗口排在前面，方便模型和用户先看到它。
  rest.sort((left, right) => Number(right.focused === true) - Number(left.focused === true))
  const ordered = likelyTarget === undefined ? rest : [likelyTarget, ...rest]
  const activeApp = platform?.find(row => row.focused)?.app || await activeApplicationName()
  return {
    windows: ordered,
    ...(likelyTarget === undefined ? {} : { likelyTarget }),
    ...(activeApp === undefined || activeApp === '' ? {} : { activeApp }),
  }
}

/** 多窗口且未指定时不要替用户猜：把候选交回去，由模型询问用户。 */
export class AmbiguousWindowError extends Error {
  constructor(
    readonly candidates: readonly CaptureWindowSummary[],
    readonly activeApp?: string,
    readonly likelyTarget?: CaptureWindowSummary,
  ) {
    super('存在多个候选窗口，需要用户确认要分析哪一个')
  }
}

/** 按窗口 id 取这一屏的图；窗口信息变化（已关闭）时返回 undefined。 */
async function windowImage(windowId: string): Promise<NativeImage | undefined> {
  const source = (await captureSources()).find(item => item.id === windowId)
  return source?.thumbnail
}

function captureResult(window: CaptureWindowSummary, image: NativeImage): CaptureResult {
  const size = image.getSize()
  return { window, width: size.width, height: size.height, png: image.toPNG().toString('base64') }
}

export async function captureWindow(
  windowId: string | undefined,
  options: PageCaptureServiceOptions,
): Promise<CaptureResult> {
  // 目标必须在隐藏任何界面之前锁定：一隐藏悬浮面板，系统会把本应用其它窗口（工作台）
  // 提到前台，窗口栈顺序就变了，之后枚举会把工作台误当作用户正看的页面。
  const listed = await collectWindows(options)
  const candidates = listed.windows
  if (candidates.length === 0) throw new Error('没有可截图的窗口，请确认目标页面没有被最小化')

  const selected = windowId === undefined || windowId === ''
    ? undefined
    : candidates.find(window => window.id === windowId)
      ?? candidates.find(window => nativeIdOf(window.id) === nativeIdOf(windowId))
  if (windowId !== undefined && windowId !== '' && selected === undefined) {
    throw new Error('指定的窗口已不可用，请重新列出窗口后再试')
  }
  if (selected === undefined && candidates.length > 1) {
    throw new AmbiguousWindowError(candidates, listed.activeApp, listed.likelyTarget)
  }
  const target = selected ?? candidates[0]
  if (target === undefined) throw new Error('没有可截图的窗口，请确认目标页面没有被最小化')

  // 按窗口取图只包含该窗口自己的内容，不含悬浮层，所以正常路径完全不隐藏面板：
  // 用户仍停留在原来的页面上，悬浮面板随后也回到原位，不会跳回客户端主窗口。
  const direct = await windowImage(target.id)
  if (direct !== undefined && !direct.isEmpty()) return captureResult(target, direct)

  // 兜底：个别平台按窗口取图可能拿到空图，这时才短暂隐藏悬浮界面再试一次。
  const restore = options.hideSurfaces()
  try {
    await delay(HIDE_SETTLE_MS)
    const retried = await windowImage(target.id)
    if (retried === undefined) throw new Error('指定的窗口已不可用，请重新列出窗口后再试')
    if (retried.isEmpty()) throw new Error('截图内容为空，请检查系统是否允许本应用录制屏幕')
    return captureResult(target, retried)
  } finally {
    restore()
  }
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function send(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

function authorized(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization ?? ''
  const prefix = 'Bearer '
  if (!header.startsWith(prefix)) return false
  const provided = Buffer.from(header.slice(prefix.length))
  const expected = Buffer.from(token)
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  options: PageCaptureServiceOptions,
): Promise<void> {
  if (!authorized(request, token)) {
    send(response, 401, { ok: false, error: '令牌无效' })
    return
  }
  const method = request.method ?? 'GET'
  const path = (request.url ?? '/').split('?')[0]
  try {
    if (method === 'GET' && path === '/windows') {
      send(response, 200, { ok: true, ...await collectWindows(options) })
      return
    }
    if (method === 'POST' && path === '/capture') {
      const raw = await readBody(request)
      let windowId: string | undefined
      if (raw.trim() !== '') {
        const parsed = JSON.parse(raw) as { windowId?: unknown }
        if (typeof parsed.windowId === 'string') windowId = parsed.windowId
      }
      const result = await captureWindow(windowId, options)
      options.log(`captured ${result.window.title} ${result.width}x${result.height}`)
      send(response, 200, { ok: true, result })
      return
    }
    send(response, 404, { ok: false, error: '接口不存在' })
  } catch (error) {
    if (error instanceof AmbiguousWindowError) {
      send(response, 409, {
        ok: false,
        error: error.message,
        candidates: error.candidates,
        ...(error.activeApp === undefined ? {} : { activeApp: error.activeApp }),
        ...(error.likelyTarget === undefined ? {} : { likelyTarget: error.likelyTarget }),
      })
      return
    }
    const message = error instanceof Error ? error.message : '截图失败'
    options.log(`capture failed: ${message}`)
    send(response, 500, { ok: false, error: message })
  }
}

/** 在 app ready 之后启动；令牌每次启动重新生成，不落盘。 */
export async function startPageCaptureService(options: PageCaptureServiceOptions): Promise<PageCaptureEndpoint> {
  const token = randomBytes(32).toString('hex')
  const server: Server = createServer((request, response) => {
    void route(request, response, token, options)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('无法确定截图服务的监听端口')
  }
  options.log(`page capture service listening on ${address.port}`)
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    stop: () => {
      server.close()
    },
  }
}

/** 面板渲染进程自动截图的返回：成功后带 PNG，失败时交出候选窗口供界面提示。 */
export type ClientCaptureOutcome =
  | { readonly ok: true; readonly result: CaptureResult }
  | { readonly ok: false; readonly error: string; readonly candidates?: readonly CaptureWindowSummary[] }

/**
 * 客户端自动截图：直接取窗口栈顶（likelyTarget），不需要模型判断截哪一屏。
 * 拿不到唯一目标时把候选交回去，由界面提示用户手动确认，绝不猜一个截图。
 */
export async function captureLikelyTarget(options: PageCaptureServiceOptions): Promise<ClientCaptureOutcome> {
  try {
    return { ok: true, result: await captureWindow(undefined, options) }
  } catch (error) {
    if (error instanceof AmbiguousWindowError && error.likelyTarget !== undefined) {
      try {
        return { ok: true, result: await captureWindow(error.likelyTarget.id, options) }
      } catch (retry) {
        return { ok: false, error: retry instanceof Error ? retry.message : '截图失败' }
      }
    }
    if (error instanceof AmbiguousWindowError) {
      return { ok: false, error: error.message, candidates: error.candidates }
    }
    return { ok: false, error: error instanceof Error ? error.message : '截图失败' }
  }
}
