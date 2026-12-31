/** 悬浮球在 Windows 上的原生置顶看门狗。
 *
 * 公安内网等环境（终端安全管理 / 桌面水印 / 无 GPU 的云桌面）会摘除 Electron 窗口的
 * WS_EX_TOPMOST 位，且 Electron 的 `setAlwaysOnTop(true)` 在这些机器上调用后 `isAlwaysOnTop()`
 * 仍可能返回 false（日志里表现为 `topmost lost (...) -> restore failed` 每秒刷一次）。
 *
 * 本模块绕过 Electron 的置顶缓存，直接对悬浮球 HWND 调用 `SetWindowPos(HWND_TOPMOST)`，
 * 并回读 `GWL_EXSTYLE` 判定真实置顶位。看门狗每 500ms 巡检一次，丢位就立即重建，输出
 * `TOP_INIT` / `TOP_LOST then=...` / `TOP_RECOVERED` 三档事件，方便下一次直接用原生样式定位。
 */
import { spawn } from 'node:child_process'

type BallTopmostLog = (scope: string, detail: unknown) => void

let watchdog: ReturnType<typeof spawn> | undefined
let watchdogHwnd = ''
let watchdogLogThrottleAt = 0

const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WorkdshTopmost {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
}
'@
$hwnd = [long]%%HWND%%
$intervalMs = [int]%%INTERVAL_MS%%
$ptr = [IntPtr]$hwnd
$TOPMOST = [IntPtr](-1)
$SWP_NOSIZE = 0x0001
$SWP_NOMOVE = 0x0002
$SWP_NOREDRAW = 0x0008
$SWP_NOACTIVATE = 0x0010
$WS_EX_TOPMOST = 0x8
$WS_EX_LAYERED = 0x80000
$ex = [WorkdshTopmost]::GetWindowLongPtr($ptr, -20).ToInt64()
$isTop = ($ex -band $WS_EX_TOPMOST) -ne 0
$isLayered = ($ex -band $WS_EX_LAYERED) -ne 0
Write-Output ("TOP_INIT exStyle=0x" + $ex.ToString("X") + " topmost=" + $isTop + " layered=" + $isLayered)
$wasLost = $false
# 窗口销毁后 HWND 失效，IsWindow 归 false 时立即退出，避免孤儿进程把复用后的句柄误置顶。
while ([WorkdshTopmost]::IsWindow($ptr)) {
  $ex = [WorkdshTopmost]::GetWindowLongPtr($ptr, -20).ToInt64()
  $isTop = ($ex -band $WS_EX_TOPMOST) -ne 0
  if (-not $isTop) {
    [void][WorkdshTopmost]::SetWindowPos($ptr, $TOPMOST, 0, 0, 0, 0, ($SWP_NOSIZE -bor $SWP_NOMOVE -bor $SWP_NOREDRAW -bor $SWP_NOACTIVATE))
    $ex2 = [WorkdshTopmost]::GetWindowLongPtr($ptr, -20).ToInt64()
    $isTop2 = ($ex2 -band $WS_EX_TOPMOST) -ne 0
    if (-not $wasLost) {
      if ($isTop2) { Write-Output 'TOP_LOST then=RESTORED' } else { Write-Output 'TOP_LOST then=FAILED' }
    }
    $wasLost = $true
  } else {
    if ($wasLost) { Write-Output 'TOP_RECOVERED' }
    $wasLost = $false
  }
  Start-Sleep -Milliseconds $intervalMs
}
`

/** 从 BrowserWindow 取 Windows 原生 HWND 的十进制字符串；取不到时返回 undefined。 */
export function nativeWindowId(win: { getNativeWindowHandle(): Buffer }): string | undefined {
  try {
    const handle = win.getNativeWindowHandle()
    if (handle.length >= 8) return handle.readBigUInt64LE(0).toString()
    if (handle.length >= 4) return handle.readUInt32LE(0).toString()
  } catch {
    /* ignore */
  }
  return undefined
}

/** 输出原生置顶事件到日志：TOP_INIT 必落，其余按 2s 节流避免与安全软件来回拉锯时刷屏。 */
function reportNativeTopmostEvent(log: BallTopmostLog, line: string): void {
  if (!line.startsWith('TOP_')) return
  const now = Date.now()
  if (line.startsWith('TOP_INIT') || now - watchdogLogThrottleAt >= 2000) {
    watchdogLogThrottleAt = now
    log('mini-assistant-ball', `native ${line}`)
  }
}

/** 启动（或重启）悬浮球原生置顶看门狗；非 Windows 直接忽略。 */
export function startWindowsBallTopmostWatchdog(ball: { getNativeWindowHandle(): Buffer }, log: BallTopmostLog): void {
  if (process.platform !== 'win32') return
  stopWindowsBallTopmostWatchdog()
  const hwnd = nativeWindowId(ball)
  if (hwnd === undefined || hwnd === '0') return
  const script = SCRIPT.replace('%%HWND%%', hwnd).replace('%%INTERVAL_MS%%', '150')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  watchdog = child
  watchdogHwnd = hwnd
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    for (const raw of chunk.split(/\r?\n/u)) reportNativeTopmostEvent(log, raw.trim())
  })
  child.on('error', error => {
    log('mini-assistant-ball', `native watchdog error ${error instanceof Error ? error.message : String(error)}`)
    if (watchdog === child) {
      watchdog = undefined
      watchdogHwnd = ''
    }
  })
  child.on('exit', code => {
    if (watchdog === child) {
      watchdog = undefined
      watchdogHwnd = ''
      if (code !== 0) log('mini-assistant-ball', `native watchdog exited ${String(code)}`)
    }
  })
}

/** 悬浮球仍存活但看门狗进程已退出时，自愈式重启（由每秒巡检调用）。 */
export function ensureWindowsBallTopmostWatchdog(ball: { getNativeWindowHandle(): Buffer }, log: BallTopmostLog): void {
  if (process.platform !== 'win32') return
  if (watchdog !== undefined) {
    const hwnd = nativeWindowId(ball)
    if (hwnd !== undefined && hwnd === watchdogHwnd) return
  }
  startWindowsBallTopmostWatchdog(ball, log)
}

/** 停止看门狗进程。 */
export function stopWindowsBallTopmostWatchdog(): void {
  const child = watchdog
  watchdog = undefined
  watchdogHwnd = ''
  if (child === undefined) return
  try {
    child.kill()
  } catch {
    /* ignore */
  }
}
