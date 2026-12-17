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
/** 缩略图与窗口实际尺寸的宽高比容差：真实缩略图按窗口等比缩放，超出这个比例视为占位图。 */
const PLACEHOLDER_ASPECT_TOLERANCE = 0.06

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

/** 写操作确认请求：由 Host 侧页面分析工具发起，载体负责弹窗并等待用户选择。 */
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

export interface PageCaptureServiceOptions {
  /** 隐藏悬浮球、任务胶囊和面板，返回恢复函数。 */
  hideSurfaces(): () => void
  log(message: string): void
  /** 写操作确认回调；未提供时一律拒绝写操作。 */
  confirm?(request: PageConfirmRequest): Promise<boolean>
  /**
   * 截图中要排除的本应用窗口（窗口句柄）。
   * 默认排除本进程全部窗口；载体传入时只排除悬浮球/面板，主工作台窗口仍可被分析。
   */
  excludeNativeIds?(): readonly string[]
  /**
   * 悬浮面板的窗口句柄。Windows 用它沿 Z 序找「面板正下方」那个窗口；
   * 拿不到时退回按枚举顺序取第一个候选（macOS 一直走这条路径）。
   */
  panelNativeId?(): string | undefined
}

interface PlatformWindow {
  readonly app: string
  readonly title: string
  readonly focused: boolean
  /** 平台层的窗口句柄（CGWindowID / HWND），用于与捕获源精确对应。 */
  readonly nativeId?: string
  /** 平台给出的窗口尺寸，仅用于和捕获到的缩略图比对宽高比（目前只有 Windows 提供）。 */
  readonly rect?: PlatformRect
}

interface PlatformRect {
  /** 屏幕坐标下的左上角与尺寸，用于遮挡判断与占位图识别。 */
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * 一次平台窗口枚举的结果。
 * - rows 按平台自己的顺序返回，macOS 是前后遮挡顺序，Windows 只是 Z 序。
 * - underPanel 是 Windows 专用的「面板正下方那个窗口」句柄：Windows 的 Z 序把
 *   TOPMOST 浮标、别的应用的小工具窗口都排在栈顶，不能直接当遮挡顺序用。
 * - dropUnmatched 为 true 时，桌面捕获源里对不上平台枚举的窗口一律丢弃，
 *   用来剔除 Windows 上那些只能返回图标占位图的浮标/辅助窗口。
 */
interface PlatformSnapshot {
  readonly rows: readonly PlatformWindow[]
  readonly underPanel?: string
  readonly dropUnmatched: boolean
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
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr handle);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr handle, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr handle, out int processId);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr handle, int index);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr handle, uint command);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr handle, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr handle, out RECT rect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
'@
# 悬浮层与工具窗口在 macOS 上本来就被 CGWindowList 的 layer==0 / optionOnScreenOnly 排除，
# Windows 的 EnumWindows 不做这个区分，必须按扩展样式自己剔除，否则会枚举到别的应用的浮标。
$overlayMask = 0x80 -bor 0x20 -bor 0x80000 -bor 0x08000000
$foreground = [WorkdshWin]::GetForegroundWindow()
$rows = New-Object System.Collections.ArrayList
$byHandle = @{}
$callback = [WorkdshWin+EnumProc]{
  param($handle, $param)
  if ([WorkdshWin]::IsWindowVisible($handle) -and (-not [WorkdshWin]::IsIconic($handle)) -and ([WorkdshWin]::GetWindowTextLength($handle) -gt 0)) {
    $exStyle = [WorkdshWin]::GetWindowLong($handle, -20)
    $bounds = New-Object WorkdshWin+RECT
    $measured = [WorkdshWin]::GetWindowRect($handle, [ref]$bounds)
    if (($exStyle -band $overlayMask) -eq 0 -and $measured -and ($bounds.Right -gt $bounds.Left) -and ($bounds.Bottom -gt $bounds.Top)) {
      $text = New-Object System.Text.StringBuilder 512
      [void][WorkdshWin]::GetWindowText($handle, $text, 512)
      $processId = 0
      [void][WorkdshWin]::GetWindowThreadProcessId($handle, [ref]$processId)
      $process = Get-Process -Id $processId
      $key = $handle.ToInt64().ToString()
      $row = [pscustomobject]@{
        handle = $key
        app = if ($process) { $process.ProcessName } else { '' }
        title = $text.ToString()
        focused = ($handle -eq $foreground)
        left = $bounds.Left
        top = $bounds.Top
        width = ($bounds.Right - $bounds.Left)
        height = ($bounds.Bottom - $bounds.Top)
        underPanel = $false
      }
      [void]$rows.Add($row)
      $byHandle[$key] = $row
    }
  }
  return $true
}
[void][WorkdshWin]::EnumWindows($callback, [IntPtr]::Zero)

# 面板正下方那个窗口：从面板自身沿 Z 序往下走，第一个覆盖面板中心点、且已经通过上面筛选的窗口。
# 不能直接取 Z 序第一个——TOPMOST 浮标和其它进程的小工具窗口常年压在栈顶；
# 按「是否覆盖面板中心点」筛选才等价于 macOS 的「前后遮挡顺序」。
$underPanel = ''
$panelHandle = 0L
if ([long]::TryParse('%%PANEL_HANDLE%%', [ref]$panelHandle) -and $panelHandle -ne 0) {
  $panelPtr = [IntPtr]$panelHandle
  $panelBounds = New-Object WorkdshWin+RECT
  if ([WorkdshWin]::GetWindowRect($panelPtr, [ref]$panelBounds)) {
    $centerX = [int](($panelBounds.Left + $panelBounds.Right) / 2)
    $centerY = [int](($panelBounds.Top + $panelBounds.Bottom) / 2)
    $cursor = [WorkdshWin]::GetWindow($panelPtr, 2)
    while ($cursor -ne [IntPtr]::Zero) {
      $root = [WorkdshWin]::GetAncestor($cursor, 2)
      if ($root -eq [IntPtr]::Zero) { $root = $cursor }
      $key = $root.ToInt64().ToString()
      if ($byHandle.ContainsKey($key)) {
        $hit = $byHandle[$key]
        if ($centerX -ge $hit.left -and $centerX -le ($hit.left + $hit.width) -and $centerY -ge $hit.top -and $centerY -le ($hit.top + $hit.height)) {
          $underPanel = $key
          break
        }
      }
      $cursor = [WorkdshWin]::GetWindow($cursor, 2)
    }
  }
}
foreach ($row in $rows) {
  if ($underPanel -ne '' -and $row.handle -eq $underPanel) { $row.underPanel = $true }
}
[pscustomobject]@{ windows = @($rows); underPanel = $underPanel } | ConvertTo-Json -Compress -Depth 4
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
  let bounds = window[kCGWindowBounds as String] as? [String: Any] ?? [:]
  let width = ((bounds["Width"] as? NSNumber)?.doubleValue ?? 0)
  let height = ((bounds["Height"] as? NSNumber)?.doubleValue ?? 0)
  let left = ((bounds["X"] as? NSNumber)?.doubleValue ?? 0)
  let top = ((bounds["Y"] as? NSNumber)?.doubleValue ?? 0)
  out.append(["app": owner, "title": name, "pid": pid, "wid": wid, "focused": pid == frontPid, "width": width, "height": height, "left": left, "top": top])
}
print(String(data: try! JSONSerialization.data(withJSONObject: out), encoding: .utf8)!)
`

/** 面板句柄只接受十进制数字：它会被拼进 PowerShell 脚本，不能让外部内容变成表达式。 */
function panelHandleArgument(options?: PageCaptureServiceOptions): string {
  const raw = options?.panelNativeId?.() ?? ''
  return /^\d+$/u.test(raw) ? raw : ''
}

function platformRow(row: unknown): PlatformWindow | undefined {
  if (!row || typeof row !== 'object') return undefined
  const item = row as Record<string, unknown>
  if (typeof item.title !== 'string' || item.title === '') return undefined
  const width = typeof item.width === 'number' ? item.width : 0
  const height = typeof item.height === 'number' ? item.height : 0
  const x = typeof item.left === 'number' ? item.left : 0
  const y = typeof item.top === 'number' ? item.top : 0
  return {
    app: typeof item.app === 'string' ? item.app : '',
    title: item.title,
    focused: item.focused === true,
    ...(typeof item.handle === 'string' && item.handle !== '' ? { nativeId: item.handle } : {}),
    ...(width > 0 && height > 0 ? { rect: { x, y, width, height } } : {}),
  }
}

async function windowsPlatformWindows(options?: PageCaptureServiceOptions): Promise<PlatformSnapshot | undefined> {
  try {
    const script = WINDOWS_ENUM_SCRIPT.replace('%%PANEL_HANDLE%%', panelHandleArgument(options))
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const { stdout } = await run(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
    )
    // 输出为空或结构不对时按枚举失败处理：宁可退回「只有标题」的列表，
    // 也不要拿着空结果把全部捕获源都当成不可信窗口剔除掉。
    const raw = stdout.trim()
    if (raw === '') return undefined
    const parsed: unknown = JSON.parse(raw)
    const entry = (Array.isArray(parsed) ? { windows: parsed } : parsed) as {
      windows?: unknown
      underPanel?: unknown
    } | null
    if (entry === null || typeof entry !== 'object' || !('windows' in entry)) return undefined
    const listed = entry.windows
    const list = Array.isArray(listed) ? listed : listed === undefined || listed === null ? [] : [listed]
    return {
      rows: list.flatMap(row => platformRow(row) ?? []),
      ...(typeof entry.underPanel === 'string' && entry.underPanel !== ''
        ? { underPanel: entry.underPanel }
        : {}),
      // 枚举成功时以平台结果为准：对不上的捕获源正是那些只能给出图标占位图的浮标窗口。
      dropUnmatched: true,
    }
  } catch {
    // 枚举失败时退化为「只有标题」的列表，仍然可以询问用户，不影响可用性。
    return undefined
  }
}

async function macPlatformWindows(): Promise<PlatformSnapshot | undefined> {
  try {
    const { stdout } = await run('swift', ['-e', MAC_WINDOW_SCRIPT], { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })
    const parsed: unknown = JSON.parse(stdout.trim() || '[]')
    if (!Array.isArray(parsed)) return undefined
    const rows = parsed.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      if (typeof row.title !== 'string' || row.title === '') return []
      const width = typeof row.width === 'number' ? row.width : 0
      const height = typeof row.height === 'number' ? row.height : 0
      const left = typeof row.left === 'number' ? row.left : 0
      const top = typeof row.top === 'number' ? row.top : 0
      return [{
        app: typeof row.app === 'string' ? row.app : '',
        title: row.title,
        pid: typeof row.pid === 'number' ? row.pid : -1,
        nativeId: typeof row.wid === 'number' && row.wid > 0 ? String(row.wid) : undefined,
        focused: row.focused === true,
        ...(width > 0 && height > 0 ? { rect: { x: left, y: top, width, height } } : {}),
      }]
    })
    // 同一应用开着多个窗口时无法判断用户在看哪一个，只有唯一窗口才标前台。
    const perProcess = new Map<number, number>()
    for (const row of rows) perProcess.set(row.pid, (perProcess.get(row.pid) ?? 0) + 1)
    return {
      rows: rows.map(row => ({
        app: row.app,
        title: row.title,
        ...(row.nativeId === undefined ? {} : { nativeId: row.nativeId }),
        ...(row.rect === undefined ? {} : { rect: row.rect }),
        focused: row.focused && (perProcess.get(row.pid) ?? 0) === 1,
      })),
      // macOS 的枚举顺序本身就是前后遮挡关系，捕获源可以原样保留。
      dropUnmatched: false,
    }
  } catch {
    // 未安装 Command Line Tools 时没有 swift，退回只有标题的列表。
    return undefined
  }
}

async function platformWindows(options?: PageCaptureServiceOptions): Promise<PlatformSnapshot | undefined> {
  if (process.platform === 'win32') return windowsPlatformWindows(options)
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

/** 候选窗口加上平台尺寸：几何信息只在本模块内部用于识别占位图，不交给调用方和模型。 */
interface CandidateSet {
  readonly list: CaptureWindowList
  /** 捕获源 id → 平台给出的窗口尺寸；只有 Windows 会填。 */
  readonly geometry: ReadonlyMap<string, PlatformRect>
}

/**
 * 把平台窗口信息合并进捕获源：优先按窗口句柄精确匹配，拿不到再退回标题。
 * Windows 上对不上平台枚举的捕获源直接丢弃——那些只能返回图标占位图的浮标窗口就在这里被剔除。
 */
async function collectCandidates(options?: PageCaptureServiceOptions): Promise<CandidateSet> {
  const own = excludedNativeIds(options)
  const sources = (await captureSources()).filter(source => !own.has(nativeIdOf(source.id)))
  const platform = await platformWindows(options)
  const rows = platform?.rows ?? []
  const byNative = new Map<string, PlatformWindow>()
  for (const row of rows) {
    if (row.nativeId !== undefined) byNative.set(row.nativeId, row)
  }
  const byTitle = new Map(rows.map(row => [row.title, row]))
  const rowOf = (window: { readonly id: string, readonly title: string }): PlatformWindow | undefined =>
    byNative.get(nativeIdOf(window.id)) ?? byTitle.get(window.title)
  const geometry = new Map<string, PlatformRect>()
  // 只有枚举真的给出了窗口时才敢按平台结果剔除捕获源：空结果代表枚举不可信，不能把候选全删掉。
  const trustEnumeration = platform?.dropUnmatched === true && rows.length > 0
  const windows = sources.flatMap(source => {
    const hit = rowOf({ id: source.id, title: source.name })
    if (hit === undefined && trustEnumeration) return []
    if (hit?.rect !== undefined) geometry.set(source.id, hit.rect)
    return [{
      id: source.id,
      title: source.name,
      ...(hit === undefined ? {} : {
        ...(hit.app === '' ? {} : { app: hit.app }),
        focused: hit.focused,
      }),
    }]
  })

  const isOwnRow = (row: PlatformWindow): boolean => row.nativeId !== undefined && own.has(row.nativeId)
  // 这套「按面板下方窗口定位」的判定要靠真实窗口矩形才成立：拿不到矩形时（枚举失败或平台不提供）
  // 保持原有行为，直接按平台枚举顺序取第一个候选。
  const geometryTargeting = process.platform === 'win32' && rows.some(row => row.rect !== undefined)
  const panelTarget = geometryTargeting ? platform?.underPanel : undefined
  // 「前台应用」：优先取面板正下方那个窗口所属应用（用户正在看的页面通常就是它），
  // 没有面板时退回系统前台窗口。拿不到应用名就不按应用过滤，避免把唯一候选也删掉。
  const underPanelRow = panelTarget === undefined ? undefined : rows.find(row => row.nativeId === panelTarget)
  const focusedRow = geometryTargeting ? rows.find(row => row.focused && !isOwnRow(row)) : undefined
  const focusApp = [underPanelRow?.app, focusedRow?.app]
    .find(app => app !== undefined && app !== '')
  // 其它应用的窗口即使没被最小化，也不在用户当前视线里：只保留前台应用的窗口。
  const sameApp = focusApp === undefined
    ? windows
    : windows.filter(window => rowOf(window)?.app === focusApp)
  const scoped = sameApp.length > 0 ? sameApp : windows
  // 剔除被更高层窗口遮住的候选：rows 由前到后，窗口中心点落在更靠前的窗口里就说明用户看不到它。
  // 本应用自己的悬浮窗不参与遮挡判断（它们本来就压在用户页面上），否则会把真正的目标窗全判成被遮挡。
  const rowOrder = new Map(rows.map((row, index) => [row, index]))
  const isCovered = (target: PlatformWindow): boolean => {
    const targetRect = target.rect
    const index = rowOrder.get(target)
    if (targetRect === undefined || index === undefined) return false
    const centerX = targetRect.x + targetRect.width / 2
    const centerY = targetRect.y + targetRect.height / 2
    for (const higher of rows.slice(0, index)) {
      if (isOwnRow(higher) || higher.rect === undefined) continue
      const rect = higher.rect
      if (centerX >= rect.x && centerX <= rect.x + rect.width
        && centerY >= rect.y && centerY <= rect.y + rect.height) return true
    }
    return false
  }
  const visible = geometryTargeting
    ? scoped.filter(window => {
      const row = rowOf(window)
      return row === undefined || !isCovered(row)
    })
    : scoped
  // 全部被判定为遮挡时不返回空列表：保留应用过滤后的结果，交给用户确认更稳妥。
  const candidates = visible.length > 0 ? visible : scoped

  // 默认分析目标：面板正下方、用户刚在看的那个窗口。
  // Windows 由平台枚举按「覆盖面板中心点」给出句柄；macOS 的枚举顺序本身就是前后遮挡
  // 顺序，排除本应用自己的窗口后第一个就是它，避免用「调用时的前台」误判成本应用。
  const underPanelMatch = panelTarget === undefined
    ? undefined
    : candidates.find(window => nativeIdOf(window.id) === panelTarget)
  // 平台给出的目标不在捕获源里（已关闭或被排除）时，按枚举顺序兜底，避免候选顺序变得随意。
  const sourceIds = new Set(candidates.map(window => nativeIdOf(window.id)))
  const stackTop = underPanelMatch !== undefined
    ? undefined
    : rows.find(row => row.nativeId !== undefined && !own.has(row.nativeId) && sourceIds.has(row.nativeId))
  const likelyTarget = underPanelMatch
    ?? (stackTop === undefined ? undefined : candidates.find(window => nativeIdOf(window.id) === stackTop.nativeId))
  const rest = candidates.filter(window => window.id !== likelyTarget?.id)
  // 其余候选里把能确认的前台窗口排在前面，方便模型和用户先看到它。
  rest.sort((left, right) => Number(right.focused === true) - Number(left.focused === true))
  const ordered = likelyTarget === undefined ? rest : [likelyTarget, ...rest]
  // 前台应用取「正在分析的那个应用」：面板聚焦时系统前台是本应用，直接看前台会误报。
  const activeApp = focusApp
    ?? (rows.find(row => row.focused)?.app || await activeApplicationName())
  return {
    list: {
      windows: ordered,
      ...(likelyTarget === undefined ? {} : { likelyTarget }),
      ...(activeApp === undefined || activeApp === '' ? {} : { activeApp }),
    },
    geometry,
  }
}

export async function collectWindows(options?: PageCaptureServiceOptions): Promise<CaptureWindowList> {
  return (await collectCandidates(options)).list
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

/**
 * 判断拿到的图是不是「图标 + 纯色底」的占位图。
 * Windows 的桌面捕获对个别窗口（浮标、没有内容的辅助窗口）会返回正方形图标占位图，
 * isEmpty() 却是 false，因此不能只凭 isEmpty 判断成功；真实缩略图按窗口尺寸等比缩放，
 * 宽高比对不上就说明这不是该窗口的画面。macOS 不提供窗口尺寸，这里自然不生效。
 */
function looksLikePlaceholder(image: NativeImage, rect: PlatformRect | undefined): boolean {
  if (rect === undefined || rect.width <= 0 || rect.height <= 0) return false
  const size = image.getSize()
  if (size.width <= 0 || size.height <= 0) return false
  const expected = rect.width / rect.height
  return Math.abs(size.width / size.height - expected) > expected * PLACEHOLDER_ASPECT_TOLERANCE
}

export async function captureWindow(
  windowId: string | undefined,
  options: PageCaptureServiceOptions,
): Promise<CaptureResult> {
  // 目标必须在隐藏任何界面之前锁定：一隐藏悬浮面板，系统会把本应用其它窗口（工作台）
  // 提到前台，窗口栈顺序就变了，之后枚举会把工作台误当作用户正看的页面。
  const { list: listed, geometry } = await collectCandidates(options)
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
  const rect = geometry.get(target.id)

  // 按窗口取图只包含该窗口自己的内容，不含悬浮层，所以正常路径完全不隐藏面板：
  // 用户仍停留在原来的页面上，悬浮面板随后也回到原位，不会跳回客户端主窗口。
  const direct = await windowImage(target.id)
  if (direct !== undefined && !direct.isEmpty() && !looksLikePlaceholder(direct, rect)) {
    return captureResult(target, direct)
  }

  // 兜底：个别平台按窗口取图可能拿到空图或占位图，这时才短暂隐藏悬浮界面再试一次。
  const restore = options.hideSurfaces()
  try {
    await delay(HIDE_SETTLE_MS)
    const retried = await windowImage(target.id)
    if (retried === undefined) throw new Error('指定的窗口已不可用，请重新列出窗口后再试')
    if (retried.isEmpty()) throw new Error('截图内容为空，请检查系统是否允许本应用录制屏幕')
    if (looksLikePlaceholder(retried, rect)) {
      throw new Error(`「${target.title}」没有可截取的真实画面（系统只返回了图标占位图），请换一个窗口再试`)
    }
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
    if (method === 'POST' && path === '/confirm') {
      const raw = await readBody(request)
      const parsed = raw.trim() === '' ? {} : JSON.parse(raw) as Partial<PageConfirmRequest>
      const confirmRequest: PageConfirmRequest = {
        action: typeof parsed.action === 'string' ? parsed.action : 'unknown',
        ...(typeof parsed.risk === 'string' ? { risk: parsed.risk } : {}),
        ...(typeof parsed.intent === 'string' ? { intent: parsed.intent } : {}),
        ...(typeof parsed.detail === 'string' ? { detail: parsed.detail } : {}),
        ...(parsed.window !== undefined && typeof parsed.window === 'object' && parsed.window !== null
          ? { window: parsed.window }
          : {}),
      }
      if (options.confirm === undefined) {
        send(response, 200, { ok: true, approved: false, error: '当前环境不支持写操作确认，已拒绝执行。' })
        return
      }
      const approved = await options.confirm(confirmRequest)
      options.log(`confirm ${confirmRequest.action}: ${approved ? 'approved' : 'denied'}`)
      send(response, 200, { ok: true, approved })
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
