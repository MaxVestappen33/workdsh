/** M0-1/M1: floating assistant windows (ball + workbench panel). */
import { app, BrowserWindow, screen, shell } from 'electron'
import { fileURLToPath } from 'node:url'
import { clampToBounds, ballMetrics, defaultBallPosition, fitPanelSize, isMiniAssistantBallEnabled as readBallEnabled, normalizeBallScale, normalizePanelMode, placeTaskPill, readBallScale, readMiniAssistantState, readPanelMode, readPanelPinned, updateMiniAssistantState, type BallMetrics, type PanelMode, type Point, type Size } from './mini-assistant-state.ts'
import { ensureWindowsBallTopmostWatchdog, startWindowsBallTopmostWatchdog, stopWindowsBallTopmostWatchdog } from './windows-ball-topmost.ts'

export type MiniAssistantLog = (scope: string, detail: unknown) => void

export interface MiniAssistantWindowOptions {
  readonly preloadPath: string
  readonly ballPreloadPath: string
  readonly log: MiniAssistantLog
}

let miniAssistantWindow: BrowserWindow | undefined
let miniAssistantBall: BrowserWindow | undefined
/** 记住悬浮球的创建参数，改尺寸时按同一参数原地重建。 */
let miniAssistantBallOptions: { ballPreloadPath: string, log: MiniAssistantLog } | undefined
let miniAssistantTaskPill: BrowserWindow | undefined
/** 面板逻辑可见状态：用于同步显示/隐藏生命周期；是否处于前台仍以窗口 isVisible/isFocused 为准。 */
let miniAssistantPanelVisible = false
/** 面板最近一次失焦时间：球可聚焦后，点球会先把焦点从面板转走，这里用来识别「刚才是面板在前台」。 */
let miniAssistantPanelBlurredAt = 0
/** 面板失焦到判定之间的宽限：覆盖一次点击内 mousedown→IPC 的耗时。 */
const PANEL_BLUR_GRACE_MS = 600
let miniAssistantTaskCount = 0
let miniAssistantTaskCountSeen = false
let miniAssistantLog: MiniAssistantLog | undefined
let miniAssistantBallDrag: { pointerX: number, pointerY: number, windowX: number, windowY: number } | undefined
let miniAssistantBallRaiseTimer: NodeJS.Timeout | undefined
let destroyingMiniAssistant = false
/**
 * Windows 上「透明 + 置顶」窗口的原生脆弱点：
 * 一、`focusable:false` 与 `backgroundThrottling:false` 同时启用时，窗口 hide/show 之后
 *     顶层仍可见、动画仍在跑，但鼠标按下不再投递到渲染进程（Electron #56379）；
 *     因此球改用可聚焦窗口 + `showInactive()` 显示，两者都不再触发该缺陷。
 * 二、本进程不在前台或前台切到其它应用时，topmost 标记可能被系统/内网安全策略摘掉；
 *     此时只能重新调用 `setAlwaysOnTop(true)` 声明置顶，禁止用 `moveTop()` 或先关后开兜底：
 *     内网环境下 `moveTop()` 会反手摘掉 topmost，`setAlwaysOnTop(false)` 会把球压到主窗口后面。
 * 三、内网机器上 Electron 的 `setAlwaysOnTop(true)` 调用后 `isAlwaysOnTop()` 仍可能是 false
 *     （缓存与原生位不一致），因此 Windows 上另起一个原生看门狗直接对 HWND 调 SetWindowPos，
 *     见 windows-ball-topmost.ts；它同时回读 GWL_EXSTYLE 输出 TOP_INIT/TOP_LOST/TOP_RECOVERED。
 */
let miniAssistantBallHooksInstalled = false
/** 置顶丢失后重建失败日志的节流时间戳，避免每秒刷屏。 */
let miniAssistantBallTopmostFailureLoggedAt = 0
/** 球最近一次悬停/按下的时间：只用于日志现场，不参与任何自动修复。 */
let miniAssistantBallLastHoverAt = 0
let miniAssistantBallLastPressAt = 0
/** 当前这次拖拽里收到的 moveDrag 次数：用于诊断「球不跟手、松开才到终点」是 IPC 没到还是合成被节流。 */
let miniAssistantBallMoveCount = 0

function miniAssistantUserData(): string {
  return app.getPath('userData')
}

function rememberPosition(kind: 'ball' | 'panel', point: Point): void {
  updateMiniAssistantState(miniAssistantUserData(), kind === 'ball' ? { ball: point } : { panel: point })
}

/** 面板隐藏/重新显示时 Electron 会恢复上次聚焦的按钮，导致回车误触「收起」等头部按钮。 */
function clearMiniAssistantHeaderFocus(page: BrowserWindow): void {
  if (page.isDestroyed()) return
  void page.webContents.executeJavaScript(
    "(() => { const active = document.activeElement; if (active instanceof HTMLElement && active.closest('[data-workdsh-mini-header]')) active.blur(); })()",
  ).catch(() => {})
}

/** 悬浮球默认关闭；只有用户显式开启过才显示。 */
export function isMiniAssistantBallEnabled(): boolean {
  return readBallEnabled(readMiniAssistantState(miniAssistantUserData()))
}

/** 持久化悬浮球开关；调用方负责实际的显示与销毁。 */
export function setMiniAssistantBallEnabled(enabled: boolean): void {
  updateMiniAssistantState(miniAssistantUserData(), { ballEnabled: enabled })
}

/** 换屏或改分辨率后把保存的位置收敛到最近的显示器可见范围。 */
function clampToDisplay(point: Point, width: number, height: number): Point {
  return clampToBounds(point, width, height, screen.getDisplayNearestPoint(point).bounds)
}

/** 面板保持在工作区内，避免被菜单栏/任务栏遮住；ball 允许压住菜单栏和程序坞。 */
function clampPanelToWorkArea(point: Point, width: number, height: number): Point {
  return clampToBounds(point, width, height, screen.getDisplayNearestPoint(point).workArea)
}

const PANEL_MIN_SIZE = { width: 400, height: 480 }
/** 三种面板模式统一尺寸：顶部图标与控制已压缩，任务面板不再需要额外宽度。 */
const PANEL_DEFAULT_SIZE: Size = { width: 500, height: 720 }

/**
 * 透明窗口没有跨平台一致的原生阴影；统一用页面内 12px 圆角 + 1px 描边勾勒面板边界。
 * 圆角裁剪放在 body 上、描边挂在 html::after 上，避免描边被同一个裁剪路径切掉圆角弧线。
 */
const PANEL_FRAME_CSS = `
html{background:transparent!important}
body{clip-path:inset(0 round 12px)}
html::after{content:'';position:fixed;inset:0;pointer-events:none;z-index:2147483647;border-radius:12px;box-shadow:inset 0 0 0 1px rgba(15,23,42,.14)}
`

/**
 * Windows 的前台激活受系统限制，moveTop 只调整 z 序，避免面板被主窗口盖住；
 * macOS 用 app.focus({ steal: true }) 恢复 Dock 激活态，Linux 依赖窗口管理器的常规激活。
 */
function raiseMiniAssistantPanel(page: BrowserWindow): void {
  if (process.platform === 'win32') page.moveTop()
}

/**
 * 置顶状态巡检。注意这里绝不调用 `moveTop()`：
 * 公安内网等环境的安全策略下，`moveTop()` 的普通 z 序调整会把刚设置的 `WS_EX_TOPMOST`
 * 摘掉，且 `setAlwaysOnTop(false)` 会把悬浮球压到主窗口后面（表现为球彻底看不到）。
 *
 * 球的置顶完全交给原生看门狗（windows-ball-topmost.ts）每 150ms 直接 SetWindowPos 兜底；
 * 这里不再用 Electron 的 setAlwaysOnTop 重复声明——内网环境下它在焦点切换瞬间必失败，
 * 反而制造多余的 z 序抖动（表现为悬浮球闪一下）。这里只负责任务胶囊与看门狗自愈。
 */
function raiseMiniAssistantBallOverTaskbar(): void {
  if (process.platform !== 'win32') return
  const pill = miniAssistantTaskPill
  if (pill !== undefined && !pill.isDestroyed() && pill.isVisible() && !pill.isAlwaysOnTop()) pill.setAlwaysOnTop(true)
  const ball = miniAssistantBall
  if (ball === undefined || ball.isDestroyed() || !ball.isVisible()) return
  ensureWindowsBallTopmostWatchdog(ball, ballLog())
}

function startMiniAssistantBallRaiseTimer(): void {
  if (process.platform !== 'win32' || miniAssistantBallRaiseTimer !== undefined) return
  // 任务栏在点击/开始菜单等场景会重新置顶，用轻量定时器持续抢回 topmost 首位。
  miniAssistantBallRaiseTimer = setInterval(raiseMiniAssistantBallOverTaskbar, 1000)
}

function stopMiniAssistantBallRaiseTimer(): void {
  if (miniAssistantBallRaiseTimer === undefined) return
  clearInterval(miniAssistantBallRaiseTimer)
  miniAssistantBallRaiseTimer = undefined
}

const ballLog = (): MiniAssistantLog => miniAssistantLog ?? (() => {})

/**
 * 重新声明置顶并校验结果。
 *
 * 只调用 `setAlwaysOnTop(true)`：不再调用 `moveTop()`（内网环境下会把 topmost 摘掉），
 * 也不调用 `setAlwaysOnTop(false)`（会把球降回普通窗口层，压到主窗口后面）。
 */
function reapplyMiniAssistantBallTopmost(ball: BrowserWindow, reason: string): boolean {
  const wasTopmost = ball.isAlwaysOnTop()
  if (!wasTopmost) ball.setAlwaysOnTop(true)
  const restored = ball.isAlwaysOnTop()
  if (!wasTopmost) {
    if (restored) {
      ballLog()('mini-assistant-ball', `topmost lost (${reason}) -> restored`)
    } else {
      const now = Date.now()
      if (now - miniAssistantBallTopmostFailureLoggedAt >= 5000) {
        miniAssistantBallTopmostFailureLoggedAt = now
        ballLog()('mini-assistant-ball', `topmost lost (${reason}) -> restore failed`)
      }
    }
  }
  return restored
}

/** 显式重断言置顶（显示、显示器变化以及截图恢复时调用）。 */
function assertMiniAssistantBallTopmost(reason: string): void {
  const ball = miniAssistantBall
  if (ball === undefined || ball.isDestroyed()) return
  if (process.platform === 'darwin') {
    ball.setAlwaysOnTop(true, 'screen-saver')
    ball.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    return
  }
  reapplyMiniAssistantBallTopmost(ball, reason)
}

/** 记录球页面的指针链路心跳，只用于日志现场：不据此触发任何自动修复。 */
export function noteMiniAssistantBallPointer(kind: unknown): void {
  if (kind !== 'hover' && kind !== 'press' && kind !== 'release') return
  const now = Date.now()
  if (kind === 'hover') {
    miniAssistantBallLastHoverAt = now
    return
  }
  if (kind === 'press') miniAssistantBallLastPressAt = now
  ballLog()('mini-assistant-ball', `pointer ${kind}`)
}

/** 球的健康快照：只记录能直接区分「不可见 / 丢了 topmost / 移出屏幕」的字段。 */
export function miniAssistantBallHealth(): string {
  const ball = miniAssistantBall
  if (ball === undefined || ball.isDestroyed()) return 'ball=absent'
  const bounds = ball.getBounds()
  const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
  return [
    `visible=${String(ball.isVisible())}`,
    `topmost=${String(ball.isAlwaysOnTop())}`,
    `focused=${String(ball.isFocused())}`,
    `minimized=${String(ball.isMinimized())}`,
    `bounds=${bounds.x},${bounds.y},${bounds.width}x${bounds.height}`,
    `display=${display.bounds.width}x${display.bounds.height}@${display.scaleFactor}`,
    `displays=${screen.getAllDisplays().length}`,
    `hoverAgo=${miniAssistantBallLastHoverAt === 0 ? 'never' : `${Date.now() - miniAssistantBallLastHoverAt}ms`}`,
    `pressAgo=${miniAssistantBallLastPressAt === 0 ? 'never' : `${Date.now() - miniAssistantBallLastPressAt}ms`}`,
  ].join(' ')
}

/**
 * 球窗口的进程级环境钩子：只在显示器变化时重新声明置顶。
 * 焦点切换（browser-window-focus/blur）不再触发 Electron 的 setAlwaysOnTop：
 * 内网环境在焦点切换瞬间会摘掉 WS_EX_TOPMOST，此刻 setAlwaysOnTop 必然失败，
 * 且会引发一次 z 序抖动（悬浮球闪一下）；真正的置顶恢复由原生看门狗每 150ms 兜底完成。
 */
function installMiniAssistantBallEnvironmentHooks(): void {
  if (miniAssistantBallHooksInstalled) return
  miniAssistantBallHooksInstalled = true
  screen.on('display-added', () => assertMiniAssistantBallTopmost('display-added'))
  screen.on('display-removed', () => assertMiniAssistantBallTopmost('display-removed'))
  screen.on('display-metrics-changed', () => assertMiniAssistantBallTopmost('display-metrics-changed'))
}

/**
 * 球窗口的诊断监听：补齐面板已有、球缺失的一整套事件。
 *
 * 输入失效时最关键的判据是「`pointer hover` 有日志、`before-input-event` 与 `pointer press` 都没有」，
 * 说明按下事件在浏览器层就没进来，而不是面板/IPC 逻辑的问题。
 */
function installMiniAssistantBallDiagnostics(ball: BrowserWindow, log: MiniAssistantLog): void {
  const contents = ball.webContents
  contents.on('before-input-event', (_event, input) => {
    if (input.type !== 'mouseDown') return
    log('mini-assistant-ball', 'before-input-event mouseDown')
  })
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return
    log('mini-assistant-ball', `did-fail-load ${code} ${description} ${url}`)
  })
  contents.on('preload-error', (_event, path, error) => {
    log('mini-assistant-ball', `preload-error ${path} ${error.stack ?? error.message}`)
  })
  contents.on('unresponsive', () => log('mini-assistant-ball', 'unresponsive'))
  contents.on('responsive', () => log('mini-assistant-ball', 'responsive'))
  contents.on('render-process-gone', (_event, details) => {
    log('mini-assistant-ball', `render-process-gone ${JSON.stringify(details)}`)
    // 渲染进程已死，内容不会自己回来：走与改尺寸相同的重建路径。
    if (destroyingMiniAssistant || miniAssistantBall !== ball) return
    setTimeout(() => {
      if (destroyingMiniAssistant || miniAssistantBall !== ball || ball.isDestroyed()) return
      const saved = miniAssistantBallOptions
      if (saved === undefined) return
      miniAssistantBall = undefined
      ball.destroy()
      showMiniAssistantBall(saved)
    }, 500)
  })
}

/** 应用内品牌标识（packages/ui LogoMark），不依赖安装包 logo 文件。 */
const LOGO_MARK = `<svg viewBox="22 22 214 214" width="30" height="30" aria-hidden="true" focusable="false"><defs><linearGradient id="mini-cool" x1="0.12" y1="0.02" x2="0.5" y2="1"><stop offset="0" stop-color="#D6F8FE"/><stop offset="0.26" stop-color="#8FDBFA"/><stop offset="0.58" stop-color="#3E82F8"/><stop offset="1" stop-color="#2138CE"/></linearGradient><linearGradient id="mini-warm" x1="0.85" y1="0.06" x2="0.22" y2="0.94"><stop offset="0" stop-color="#FBB8F7"/><stop offset="0.38" stop-color="#D97BF7"/><stop offset="0.72" stop-color="#9B3FEE"/><stop offset="1" stop-color="#6B27D6"/></linearGradient><linearGradient id="mini-warm-top" x1="0.55" y1="0.2" x2="1" y2="0.8"><stop offset="0" stop-color="#F9AEF6"/><stop offset="0.6" stop-color="#C86BF4"/><stop offset="1" stop-color="#7B34E4"/></linearGradient></defs><circle cx="128" cy="128" r="106" fill="url(#mini-cool)"/><path d="M174 126C178 130 188 136 191 152C194 174 178 200 152 216C138 226 122 230 116 226C100 224 76 214 56 198C40 185 30 168 31 166C45 178 68 192 90 195C116 197 142 184 158 165C170 150 173 133 174 126Z" fill="url(#mini-warm)"/><path d="M177 63C196 62 218 72 228 90C238 108 238 132 227 142C218 149 204 148 201 158C199 148 196 128 180 106C168 90 160 88 157 88C162 82 170 72 177 63Z" fill="url(#mini-warm-top)"/><path d="M148 53C170 48 196 54 210 68C198 61 178 59 166 61C150 64 134 76 127 88C140 92 166 96 178 107C189 118 185 142 175 158C165 174 146 183 129 184C109 185 88 171 78 149C68 127 72 101 90 81C108 61 128 56 148 53Z" fill="#050B22"/></svg>`

function ballHtml(metrics: BallMetrics): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{outline:none!important;box-sizing:border-box}
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;border:0}
.stage{width:100%;height:100%;display:flex;align-items:center;justify-content:center;cursor:grab;-webkit-user-select:none;user-select:none}
.stage:active{cursor:grabbing}
.tile{width:${metrics.tile}px;height:${metrics.tile}px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#fff;border:1px solid rgba(15,18,30,.06);box-shadow:0 2px 6px rgba(20,20,40,.16)}
.icon{width:${metrics.icon}px;height:${metrics.icon}px;display:flex;align-items:center;justify-content:center;pointer-events:none;animation:mini-spin 14s linear infinite}
.icon svg{width:100%;height:100%;display:block}
@keyframes mini-spin{to{transform:rotate(360deg)}}
</style></head><body><div class="stage"><div class="tile"><div class="icon">${LOGO_MARK}</div></div></div><script>
const stage=document.querySelector('.stage');
let active=false,startX=0,startY=0,moved=false,lastX=0,lastY=0,lastHover=0,lastMove=0;
// 指针链路心跳：悬停能到、按下到不了，就是窗口输入失效的现场证据。
const note=kind=>{console.log('[ball] '+kind);try{window.workdshMiniBall.pointer(kind);}catch(e){}};
stage.addEventListener('pointerenter',()=>{lastHover=Date.now();note('hover');});
stage.addEventListener('pointerdown',e=>{if(e.button!==0)return;active=true;moved=false;startX=e.screenX;startY=e.screenY;lastX=e.screenX;lastY=e.screenY;note('press');stage.setPointerCapture(e.pointerId);window.workdshMiniBall.beginDrag(e.screenX,e.screenY);});
// 拖动移动直接同步上报（16ms 节流），不依赖 requestAnimationFrame：
// 球被遮挡时 rAF 会被 backgroundThrottling 降频，导致第一次拖拽窗口不动。
stage.addEventListener('pointermove',e=>{const now=Date.now();if(now-lastHover>3000){lastHover=now;note('hover');}if(!active)return;lastX=e.screenX;lastY=e.screenY;if(Math.abs(e.screenX-startX)>3||Math.abs(e.screenY-startY)>3)moved=true;if(moved&&now-lastMove>=16){lastMove=now;window.workdshMiniBall.moveDrag(lastX,lastY);}});
const finish=()=>{if(!active)return;active=false;note('release');window.workdshMiniBall.endDrag(moved);};
stage.addEventListener('pointerup',finish);stage.addEventListener('pointercancel',finish);
</script></body></html>`
}


/**
 * 悬浮窗只加载同源工作台，并附带一个仅渲染层可见的标记。
 * 启动 token 被刻意丢弃：主窗口已经用 token 换取了持久 cookie，第二窗口直接复用 cookie。
 */
export function miniAssistantTargetUrl(workbenchUrl: string): string {
  const target = new URL(workbenchUrl)
  target.search = ''
  target.hash = '#workdsh-mini'
  return target.toString()
}

export function hasMiniAssistantWindow(): boolean {
  return miniAssistantWindow !== undefined && !miniAssistantWindow.isDestroyed()
}

/**
 * 浏览器 worker 进程会把自己设为 accessory 以免闪现第二个应用；
 * 但主应用必须重新声明 regular，否则 Dock 图标和自身菜单会被一并收走。
 */
function ensureAppRegular(): void {
  if (process.platform !== 'darwin') return
  app.setActivationPolicy('regular')
  void app.dock?.show()
}

const TASK_PILL_WIDTH = 136
const TASK_PILL_HEIGHT = 34

function taskPillHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}
.pill{position:absolute;inset:2px;display:none;align-items:center;justify-content:center;gap:6px;border-radius:15px;background:#fff;border:1px solid rgba(15,18,30,.07);box-shadow:0 1px 4px rgba(20,20,40,.16);font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#202634;white-space:nowrap}
.dot{width:6px;height:6px;border-radius:50%;background:#ff8a00;box-shadow:0 0 0 2px rgba(255,138,0,.16);animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.45}}
</style></head><body><div class="pill" id="pill"><span class="dot"></span><span id="text">1 个任务进行中</span></div><script>
window.setTaskCount=(count)=>{const pill=document.getElementById('pill');const text=document.getElementById('text');if(count>0){text.textContent=count+' 个任务进行中';pill.style.display='flex';}else{pill.style.display='none';}};
</script></body></html>`
}

function ensureMiniAssistantTaskPill(log: MiniAssistantLog): BrowserWindow | undefined {
  const existing = miniAssistantTaskPill
  if (existing !== undefined && !existing.isDestroyed()) return existing
  const pill = new BrowserWindow({
    width: TASK_PILL_WIDTH,
    height: TASK_PILL_HEIGHT,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    roundedCorners: false,
    // 与悬浮球同一套根因修复：可聚焦 + 不设 backgroundThrottling:false，
    // 避免 Windows 上 `focusable:false` 与它同时启用导致窗口在非前台时整块不呈现（Electron #56379）。
    // 胶囊用 setIgnoreMouseEvents(true) 点击穿透、用 showInactive() 显示，所以仍然不抢焦点、不可点击。
    focusable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
  })
  miniAssistantTaskPill = pill
  if (process.platform === 'darwin') {
    pill.setAlwaysOnTop(true, 'screen-saver')
    pill.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  pill.setIgnoreMouseEvents(true)
  pill.on('closed', () => {
    if (miniAssistantTaskPill === pill) miniAssistantTaskPill = undefined
  })
  pill.webContents.on('did-finish-load', () => {
    log('mini-assistant', 'task pill did-finish-load')
    if (!pill.isDestroyed()) syncMiniAssistantTaskPillText()
  })
  void pill.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(taskPillHtml())}`).catch(error => {
    log('mini-assistant', `task pill load failed ${error instanceof Error ? error.message : String(error)}`)
  })
  log('mini-assistant', `task pill created focusable=${String(pill.isFocusable())} topmost=${String(pill.isAlwaysOnTop())}`)
  return pill
}

function updateMiniAssistantTaskPillPosition(): void {
  const pill = miniAssistantTaskPill
  const ball = miniAssistantBall
  if (pill === undefined || pill.isDestroyed() || ball === undefined || ball.isDestroyed()) return
  const ballBounds = ball.getBounds()
  const displayBounds = screen.getDisplayNearestPoint({ x: ballBounds.x, y: ballBounds.y }).bounds
  const pillBounds = pill.getBounds()
  const panel = miniAssistantWindow
  const obstacle = panel !== undefined && !panel.isDestroyed() && panel.isVisible() ? panel.getBounds() : undefined
  const point = placeTaskPill({
    ball: ballBounds,
    pill: { width: pillBounds.width, height: pillBounds.height },
    display: displayBounds,
    obstacle,
  })
  pill.setPosition(point.x, point.y)
}

function syncMiniAssistantTaskPillText(): void {
  const pill = miniAssistantTaskPill
  if (pill === undefined || pill.isDestroyed()) return
  void pill.webContents.executeJavaScript(`window.setTaskCount(${miniAssistantTaskCount})`).catch(() => {})
}

function syncMiniAssistantTaskPill(): void {
  const log = miniAssistantLog ?? (() => {})
  const ball = miniAssistantBall
  const ballVisible = ball !== undefined && !ball.isDestroyed() && ball.isVisible()
  if (miniAssistantTaskCount <= 0 || !ballVisible) {
    miniAssistantTaskPill?.hide()
    return
  }
  const pill = ensureMiniAssistantTaskPill(log)
  if (pill === undefined || pill.isDestroyed()) return
  updateMiniAssistantTaskPillPosition()
  syncMiniAssistantTaskPillText()
  if (!pill.isVisible()) {
    pill.showInactive()
    const bounds = pill.getBounds()
    log('mini-assistant', `task pill shown count=${miniAssistantTaskCount} bounds=${bounds.x},${bounds.y},${bounds.width}x${bounds.height} topmost=${String(pill.isAlwaysOnTop())}`)
  }
  raiseMiniAssistantBallOverTaskbar()
}

/** 主窗口里的插件把运行中的会话数量同步到这里，用于悬浮球下方的任务提示。 */
export function setMiniAssistantTaskCount(count: number, log: MiniAssistantLog): void {
  const next = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  const wasRunning = miniAssistantTaskCount > 0
  miniAssistantLog = log
  if (!miniAssistantTaskCountSeen || next !== miniAssistantTaskCount) {
    miniAssistantTaskCountSeen = true
    log('mini-assistant', `task count ${next}`)
  }
  miniAssistantTaskCount = next
  syncMiniAssistantTaskPill()
  if (wasRunning && next === 0) restoreMiniAssistantPanelAfterTask(log)
}

/**
 * 任务结束（运行数 1→0）时把被浏览器等窗口遮挡的面板带回前台并恢复置顶。
 * 只在面板逻辑上仍处于打开状态时执行；用户主动收起（miniAssistantPanelVisible=false）不会弹回。
 */
function restoreMiniAssistantPanelAfterTask(log: MiniAssistantLog): void {
  const page = miniAssistantWindow
  if (page === undefined || page.isDestroyed() || !miniAssistantPanelVisible) return
  if (page.isMinimized()) page.restore()
  // 重新声明置顶并按用户配置恢复，避免被抢占 z 序的浏览器继续盖住。
  page.setAlwaysOnTop(readPanelPinned(readMiniAssistantState(miniAssistantUserData())))
  page.show()
  page.focus()
  raiseMiniAssistantPanel(page)
  if (process.platform === 'darwin') app.focus({ steal: true })
  syncMiniAssistantTaskPill()
  raiseMiniAssistantBallOverTaskbar()
  log('mini-assistant', 'restore panel after task')
}

/** 悬浮球：白底圆形、应用内品牌标识、整颗图标慢速旋转。 */
export function showMiniAssistantBall(options: { ballPreloadPath: string, log: MiniAssistantLog }): void {
  ensureAppRegular()
  miniAssistantLog = options.log
  miniAssistantBallOptions = options
  const existing = miniAssistantBall
  if (existing !== undefined && !existing.isDestroyed()) {
    existing.showInactive()
    startMiniAssistantBallRaiseTimer()
    assertMiniAssistantBallTopmost('show:existing')
    syncMiniAssistantTaskPill()
    return
  }
  const metrics = ballMetrics(readBallScale(readMiniAssistantState(miniAssistantUserData())))
  const ball = new BrowserWindow({
    width: metrics.window,
    height: metrics.window,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    roundedCorners: false,
    // alpha=1 的近透明底：视觉上等同全透明，但让窗口保持一个非空 surface，
    // 避免 DWM 在非前台时把它判成「空窗口」而整颗不呈现。
    backgroundColor: '#01000000',
    // 球可以聚焦，但显示走 showInactive()，所以出现时不抢当前前台应用的输入焦点；
    // 只有用户主动点击球时才激活它。
    // 这是「点击/拖拽失效」的根因修复：Windows 上 focusable:false 与 backgroundThrottling:false
    // 同时启用会让窗口在 hide/show 后收不到鼠标按下（Electron #56379），去掉任一即可消除。
    focusable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: options.ballPreloadPath,
      // backgroundThrottling:false 让球在被遮挡时（内网环境把 topmost 摘掉、球落到主窗口后面）
      // 渲染进程仍照常合成。否则透明窗口被遮挡时 DWM 不重绘，拖拽会「球不跟手、松开才闪现到终点」。
      // 这里 focusable 已是 true，不会触发 Electron #56379（该 bug 需 focusable:false 同时成立）。
      backgroundThrottling: false,
    },
  })
  miniAssistantBall = ball
  installMiniAssistantBallEnvironmentHooks()
  installMiniAssistantBallDiagnostics(ball, options.log)
  // 指针基线：以创建时刻为起点，仅用于日志里换算「距上次按下多久」。
  miniAssistantBallLastPressAt = Date.now()
  ball.webContents.on('did-finish-load', () => {
    options.log('mini-assistant', 'ball did-finish-load')
  })
  if (process.platform === 'darwin') {
    // screen-saver 级别高于菜单栏和程序坞，悬浮球才能像 Trae 一样移动到它们上方。
    ball.setAlwaysOnTop(true, 'screen-saver')
    ball.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  const { workArea } = screen.getPrimaryDisplay()
  const savedBall = readMiniAssistantState(miniAssistantUserData()).ball
  const ballPosition = savedBall === undefined
    ? defaultBallPosition(workArea, metrics.window, metrics.window)
    : clampToDisplay(savedBall, metrics.window, metrics.window)
  ball.setPosition(ballPosition.x, ballPosition.y)
  ball.once('ready-to-show', () => {
    if (ball.isDestroyed()) return
    ball.showInactive()
    startMiniAssistantBallRaiseTimer()
    assertMiniAssistantBallTopmost('show:ready-to-show')
    startWindowsBallTopmostWatchdog(ball, options.log)
    syncMiniAssistantTaskPill()
  })
  ball.on('closed', () => {
    stopWindowsBallTopmostWatchdog()
    if (miniAssistantBall === ball) {
      miniAssistantBall = undefined
      stopMiniAssistantBallRaiseTimer()
    }
    syncMiniAssistantTaskPill()
    options.log('mini-assistant', 'ball closed')
  })
  ball.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  void ball.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(ballHtml(metrics))}`).catch(error => {
    options.log('mini-assistant', `ball load failed ${error instanceof Error ? error.message : String(error)}`)
  })
}

/** 面板是否置顶。 */
export function getMiniAssistantPanelPinned(): boolean {
  return readPanelPinned(readMiniAssistantState(miniAssistantUserData()))
}

/** 切换面板置顶：立即生效并落盘，下次打开沿用。 */
export function setMiniAssistantPanelPinned(pinned: boolean): boolean {
  updateMiniAssistantState(miniAssistantUserData(), { panelPinned: pinned })
  const page = miniAssistantWindow
  if (page !== undefined && !page.isDestroyed()) {
    page.setAlwaysOnTop(pinned)
    // 取消置顶不能让面板立刻掉到主窗口后面：那看起来像窗口消失了。
    // 这里把面板保持在同层 z 序首位，用户点主窗口后它才会正常被盖住。
    raiseMiniAssistantPanel(page)
    miniAssistantLog?.('mini-assistant', `panel pinned ${pinned ? 'on' : 'off'}`)
  }
  return pinned
}

/** 读取上次使用的面板模式。 */
export function getMiniAssistantPanelMode(): PanelMode {
  return readPanelMode(readMiniAssistantState(miniAssistantUserData()))
}

/**
 * 切换面板模式：三种模式共用同一窗口与同一默认尺寸，这里只记录模式，
 * 用户手动调整过的窗口大小不会被切换模式重置。
 */
export function setMiniAssistantPanelMode(mode: PanelMode): PanelMode {
  const next = normalizePanelMode(mode)
  updateMiniAssistantState(miniAssistantUserData(), { panelMode: next })
  return next
}

/** 读取用户设置的悬浮球显示比例（百分比）。 */
export function getMiniAssistantBallScale(): number {
  return readBallScale(readMiniAssistantState(miniAssistantUserData()))
}

/**
 * 设置悬浮球比例：落盘后按新尺寸原地重建窗口（圆形、窗口、图标同步变化），
 * 并保持球的中心点不跳位。悬浮球未显示时只记录，下次显示生效。
 */
export function setMiniAssistantBallScale(scale: number): number {
  const next = normalizeBallScale(scale)
  updateMiniAssistantState(miniAssistantUserData(), { ballScale: next })
  const ball = miniAssistantBall
  const saved = miniAssistantBallOptions
  if (ball === undefined || ball.isDestroyed() || saved === undefined) return next
  const bounds = ball.getBounds()
  // 尺寸没变就不重建窗口，避免无谓闪烁。
  if (bounds.width === ballMetrics(next).window) return next
  const centerX = Math.round(bounds.x + bounds.width / 2)
  const centerY = Math.round(bounds.y + bounds.height / 2)
  ball.destroy()
  showMiniAssistantBall(saved)
  const created = miniAssistantBall
  if (created === undefined || created.isDestroyed()) return next
  const nextWindow = ballMetrics(next).window
  created.setPosition(centerX - Math.round(nextWindow / 2), centerY - Math.round(nextWindow / 2))
  return next
}

/** 悬浮球整颗可拖动：按下时记录指针与窗口位置，移动时按屏幕坐标换算。 */
export function beginMiniAssistantBallDrag(point: { x: number, y: number }): void {
  const ball = miniAssistantBall
  if (ball === undefined || ball.isDestroyed()) return
  miniAssistantBallMoveCount = 0
  const { x: windowX, y: windowY } = ball.getBounds()
  miniAssistantBallDrag = { pointerX: point.x, pointerY: point.y, windowX, windowY }
}

export function moveMiniAssistantBallDrag(point: { x: number, y: number }): void {
  const ball = miniAssistantBall
  const drag = miniAssistantBallDrag
  if (ball === undefined || ball.isDestroyed() || drag === undefined) return
  miniAssistantBallMoveCount += 1
  const windowBounds = ball.getBounds()
  const displayBounds = screen.getDisplayNearestPoint({ x: point.x, y: point.y }).bounds
  const nextX = Math.round(drag.windowX + point.x - drag.pointerX)
  const nextY = Math.round(drag.windowY + point.y - drag.pointerY)
  ball.setPosition(
    Math.min(Math.max(displayBounds.x, nextX), displayBounds.x + displayBounds.width - windowBounds.width),
    Math.min(Math.max(displayBounds.y, nextY), displayBounds.y + displayBounds.height - windowBounds.height),
  )
  updateMiniAssistantTaskPillPosition()
}

export function endMiniAssistantBallDrag(): void {
  const ball = miniAssistantBall
  const drag = miniAssistantBallDrag
  miniAssistantBallDrag = undefined
  if (drag === undefined || ball === undefined || ball.isDestroyed()) return
  const { x, y } = ball.getBounds()
  ballLog()('mini-assistant-ball', `drag-moves=${miniAssistantBallMoveCount}`)
  raiseMiniAssistantBallOverTaskbar()
  const saved = readMiniAssistantState(miniAssistantUserData()).ball
  if (saved?.x === x && saved?.y === y) return
  rememberPosition('ball', { x, y })
}

/** 打开或聚焦悬浮面板；默认不置顶（用户开启过置顶才保持），面板存在但被遮挡时重新 show/focus/moveTop 置前。 */
export function showMiniAssistantWindow(workbenchUrl: string, options: MiniAssistantWindowOptions): void {
  ensureAppRegular()
  miniAssistantLog = options.log
  const existing = miniAssistantWindow
  if (existing !== undefined && !existing.isDestroyed()) {
    miniAssistantPanelVisible = true
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    clearMiniAssistantHeaderFocus(existing)
    raiseMiniAssistantPanel(existing)
    existing.webContents.send('workdsh:mini-assistant-shown')
    syncMiniAssistantTaskPill()
    raiseMiniAssistantBallOverTaskbar()
    options.log('mini-assistant', 'reused existing window')
    return
  }

  const target = miniAssistantTargetUrl(workbenchUrl)
  const icon = fileURLToPath(new URL('../build/app-icon.png', import.meta.url))
  const { workArea } = screen.getPrimaryDisplay()
  // 小屏/低分辨率机器（如 1024×600 的信创笔记本）不撑出工作区。
  const size = fitPanelSize(workArea, PANEL_DEFAULT_SIZE, PANEL_MIN_SIZE)
  const page = new BrowserWindow({
    width: size.width,
    height: size.height,
    minWidth: PANEL_MIN_SIZE.width,
    minHeight: PANEL_MIN_SIZE.height,
    title: '悬浮球',
    icon,
    frame: false,
    transparent: true,
    hasShadow: false,
    roundedCorners: false,
    backgroundColor: '#00000000',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: options.preloadPath,
      backgroundThrottling: false,
    },
  })
  miniAssistantWindow = page
  const savedState = readMiniAssistantState(miniAssistantUserData())
  const savedPanel = savedState.panel
  // 三种模式共用同一默认尺寸；面板默认不置顶，用户点击置顶后才保持置顶。
  page.setAlwaysOnTop(readPanelPinned(savedState))
  if (savedPanel !== undefined) {
    const position = clampPanelToWorkArea(savedPanel, size.width, size.height)
    page.setPosition(position.x, position.y)
  } else {
    page.setPosition(
      Math.round(workArea.x + (workArea.width - size.width) / 2),
      Math.round(workArea.y + (workArea.height - size.height) / 2),
    )
  }
  options.log('mini-assistant', `create ${target}`)

  page.on('page-title-updated', event => {
    event.preventDefault()
    if (!page.isDestroyed()) page.setTitle('悬浮球')
  })
  let shown = false
  // 球是可聚焦窗口：点球会先把焦点从面板转走。记录失焦时刻，供点球 toggle 判断「刚才是不是面板在前台」。
  page.on('blur', () => { miniAssistantPanelBlurredAt = Date.now() })
  page.on('focus', () => { miniAssistantPanelBlurredAt = 0 })
  const showPanel = (): void => {
    if (page.isDestroyed() || shown) return
    shown = true
    miniAssistantPanelVisible = true
    page.show()
    page.focus()
    clearMiniAssistantHeaderFocus(page)
    raiseMiniAssistantPanel(page)
    syncMiniAssistantTaskPill()
    raiseMiniAssistantBallOverTaskbar()
    page.webContents.send('workdsh:mini-assistant-shown')
    // 悬浮球刻意不抢焦点；面板打开时才把应用切回前台，恢复 Dock 激活态和自身菜单。
    if (process.platform === 'darwin') app.focus({ steal: true })
  }
  page.on('close', event => {
    if (destroyingMiniAssistant) return
    // 收起面板时保留窗口和会话引用，避免重新打开丢失历史或触发已释放的会话引用。
    event.preventDefault()
    if (page.isDestroyed()) return
    const bounds = page.getBounds()
    rememberPosition('panel', { x: bounds.x, y: bounds.y })
    miniAssistantPanelVisible = false
    clearMiniAssistantHeaderFocus(page)
    page.hide()
    syncMiniAssistantTaskPill()
    raiseMiniAssistantBallOverTaskbar()
  })
  page.on('closed', () => {
    miniAssistantPanelVisible = false
    if (miniAssistantWindow === page) miniAssistantWindow = undefined
    options.log('mini-assistant', 'closed')
    if (!destroyingMiniAssistant) showMiniAssistantBall({ ballPreloadPath: options.ballPreloadPath, log: options.log })
  })
  page.webContents.on('did-finish-load', () => {
    if (page.isDestroyed()) return
    options.log('mini-assistant', `did-finish-load ${page.webContents.getURL()}`)
    void page.webContents.insertCSS(PANEL_FRAME_CSS).catch(error => {
      options.log('mini-assistant', `panel frame css failed ${error instanceof Error ? error.message : String(error)}`)
    })
    showPanel()
  })
  page.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame) return
    options.log('mini-assistant', `did-fail-load ${code} ${description} ${url}`)
    showPanel()
  })
  page.webContents.on('preload-error', (_event, path, error) => {
    options.log('mini-assistant', `preload-error ${path} ${error.stack ?? error.message}`)
  })
  page.webContents.on('render-process-gone', (_event, details) => {
    options.log('mini-assistant', `render-process-gone ${JSON.stringify(details)}`)
  })
  page.webContents.on('unresponsive', () => {
    options.log('mini-assistant', 'unresponsive')
  })
  page.webContents.on('console-message', details => {
    if (details.level !== 'error' && details.level !== 'warning') return
    options.log('mini-assistant', `console ${details.level} ${details.sourceId}:${details.lineNumber} ${details.message}`)
  })
  page.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const origin = new URL(target).origin
  page.webContents.on('will-navigate', (event, url) => {
    try { if (new URL(url).origin === origin) return } catch { /* invalid navigation is refused */ }
    event.preventDefault()
    options.log('mini-assistant', `navigation blocked ${url}`)
  })
  void page.loadURL(target).catch(error => {
    options.log('mini-assistant', `load failed ${error instanceof Error ? error.message : String(error)}`)
  })
}

/** 面板当前是否可见；隐藏但仍保留窗口时返回 false。 */
export function isMiniAssistantPanelVisible(): boolean {
  const page = miniAssistantWindow
  return page !== undefined && !page.isDestroyed() && miniAssistantPanelVisible && page.isVisible()
}

/** 面板是否已显示且处于前台；被其他应用遮挡或未聚焦时返回 false。 */
export function isMiniAssistantPanelForeground(): boolean {
  const page = miniAssistantWindow
  if (page === undefined || page.isDestroyed() || !miniAssistantPanelVisible || !page.isVisible()) return false
  if (page.isFocused()) return true
  // 球是可聚焦窗口：用户点球时焦点会先从面板转到球，此时 panel.isFocused() 已经是 false。
  // 如果焦点刚刚才从面板离开（同一次点击），仍应算「面板在前台」，点击球的语义是收起而不是重新置前。
  return miniAssistantPanelBlurredAt > 0 && Date.now() - miniAssistantPanelBlurredAt < PANEL_BLUR_GRACE_MS
}

/** 取得悬浮面板窗口，供载体向面板推送确认卡片等事件。 */
export function getMiniAssistantPanelWindow(): BrowserWindow | undefined {
  const page = miniAssistantWindow
  return page !== undefined && !page.isDestroyed() ? page : undefined
}

/** 面板收起的调用来源：两条入口（点球 / 点面板按钮）在日志里必须能区分。 */
export type MiniAssistantCloseSource = 'ball-toggle' | 'panel-button' | 'workbench-open'

/** 收起面板：隐藏窗口但保留渲染进程和会话引用，再次打开时原样恢复。 */
export function closeMiniAssistantPanel(log: MiniAssistantLog, source: MiniAssistantCloseSource = 'panel-button'): void {
  const page = miniAssistantWindow
  if (page === undefined || page.isDestroyed()) return
  log('mini-assistant', `hide panel (${source})`)
  const bounds = page.getBounds()
  rememberPosition('panel', { x: bounds.x, y: bounds.y })
  miniAssistantPanelVisible = false
  clearMiniAssistantHeaderFocus(page)
  page.hide()
  syncMiniAssistantTaskPill()
  raiseMiniAssistantBallOverTaskbar()
}

/**
 * 截图前临时隐藏悬浮球、任务胶囊和面板，返回恢复函数。
 * 与 closeMiniAssistantPanel 不同，这里不写位置记忆、不改任务胶囊状态，
 * 保证截图结束后界面和截图前完全一致。
 */
export function hideMiniAssistantSurfacesForCapture(): () => void {
  const windows = [miniAssistantWindow, miniAssistantBall, miniAssistantTaskPill].filter(
    (window): window is BrowserWindow => window !== undefined && !window.isDestroyed() && window.isVisible(),
  )
  for (const window of windows) window.hide()
  return () => {
    for (const window of windows) {
      if (!window.isDestroyed()) window.showInactive()
    }
    assertMiniAssistantBallTopmost('capture:restore')
    syncMiniAssistantTaskPill()
    raiseMiniAssistantBallOverTaskbar()
  }
}

/**
 * 截图时要排除的本应用窗口：只有悬浮球、任务胶囊和面板本身。
 * 主工作台窗口必须留在候选里——用户常常就是在客户端里看页面，截成别的应用就错了。
 */
export function miniAssistantSurfaceNativeIds(): string[] {
  return [miniAssistantWindow, miniAssistantBall, miniAssistantTaskPill].flatMap((window) => {
    if (window === undefined || window.isDestroyed()) return []
    const nativeId = window.getMediaSourceId()?.split(':')[1]
    return nativeId === undefined || nativeId === '' ? [] : [nativeId]
  })
}

/**
 * 面板自身的窗口句柄（Windows 的 HWND）。截图服务用它定位「面板正下方」
 * 用户正在看的那个窗口；面板未创建时返回 undefined。
 */
export function miniAssistantPanelNativeId(): string | undefined {
  const page = miniAssistantWindow
  if (page === undefined || page.isDestroyed()) return undefined
  const nativeId = page.getMediaSourceId()?.split(':')[1]
  return nativeId === undefined || nativeId === '' ? undefined : nativeId
}

/** 退出账号、切换入口或退出软件时销毁悬浮球和面板；面板关闭按钮只销毁面板并回到悬浮球。 */
export function closeMiniAssistantWindow(reason: string, log: MiniAssistantLog): void {
  destroyingMiniAssistant = true
  miniAssistantPanelVisible = false
  miniAssistantPanelBlurredAt = 0
  stopMiniAssistantBallRaiseTimer()
  stopWindowsBallTopmostWatchdog()
  const ball = miniAssistantBall
  miniAssistantBall = undefined
  if (ball !== undefined && !ball.isDestroyed()) ball.destroy()
  const page = miniAssistantWindow
  miniAssistantWindow = undefined
  if (page !== undefined && !page.isDestroyed()) {
    log('mini-assistant', `close ${reason}`)
    page.destroy()
  }
  const pill = miniAssistantTaskPill
  miniAssistantTaskPill = undefined
  if (pill !== undefined && !pill.isDestroyed()) pill.destroy()
  setImmediate(() => { destroyingMiniAssistant = false })
}
