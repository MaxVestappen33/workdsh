/** M0-1/M1: floating assistant windows (ball + workbench panel). */
import { app, BrowserWindow, screen, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type MiniAssistantLog = (scope: string, detail: unknown) => void

export interface MiniAssistantWindowOptions {
  readonly preloadPath: string
  readonly ballPreloadPath: string
  readonly log: MiniAssistantLog
}

let miniAssistantWindow: BrowserWindow | undefined
let miniAssistantBall: BrowserWindow | undefined
let miniAssistantTaskPill: BrowserWindow | undefined
let miniAssistantTaskCount = 0
let miniAssistantTaskCountSeen = false
let miniAssistantLog: MiniAssistantLog | undefined
let miniAssistantBallDrag: { pointerX: number, pointerY: number, windowX: number, windowY: number } | undefined
let destroyingMiniAssistant = false

/** 悬浮球与面板的位置、悬浮球开关单独落盘，重启后继续生效。 */
const POSITION_STATE_FILENAME = 'mini-assistant-state.json'

interface Point {
  readonly x: number
  readonly y: number
}

interface MiniAssistantState {
  readonly ball?: Point
  readonly panel?: Point
  /** 用户是否启用悬浮球；缺省视为启用，兼容旧版状态文件。 */
  readonly ballEnabled?: boolean
}

function parsePoint(value: unknown): Point | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  if (
    typeof raw.x !== 'number' || !Number.isFinite(raw.x)
    || typeof raw.y !== 'number' || !Number.isFinite(raw.y)
  ) return undefined
  return { x: Math.round(raw.x), y: Math.round(raw.y) }
}

function readState(): MiniAssistantState {
  try {
    const file = join(app.getPath('userData'), POSITION_STATE_FILENAME)
    if (!existsSync(file)) return {}
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null) return {}
    const record = raw as Record<string, unknown>
    const ball = parsePoint(record.ball)
    const panel = parsePoint(record.panel)
    return {
      ...(ball === undefined ? {} : { ball }),
      ...(panel === undefined ? {} : { panel }),
      ...(typeof record.ballEnabled === 'boolean' ? { ballEnabled: record.ballEnabled } : {}),
    }
  } catch {
    return {}
  }
}

function writeState(state: MiniAssistantState): void {
  try {
    const directory = app.getPath('userData')
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, POSITION_STATE_FILENAME), `${JSON.stringify(state)}\n`)
  } catch { /* 写入失败只影响下次恢复，不影响本次运行 */ }
}

function rememberPosition(kind: 'ball' | 'panel', point: Point): void {
  writeState({ ...readState(), [kind]: point })
}

/** 悬浮球默认开启；只有用户明确关闭过才隐藏。 */
export function isMiniAssistantBallEnabled(): boolean {
  return readState().ballEnabled !== false
}

/** 持久化悬浮球开关；调用方负责实际的显示与销毁。 */
export function setMiniAssistantBallEnabled(enabled: boolean): void {
  writeState({ ...readState(), ballEnabled: enabled })
}

/** 换屏或改分辨率后把保存的位置收敛到最近的显示器可见范围。 */
function clampToDisplay(point: Point, width: number, height: number): Point {
  const bounds = screen.getDisplayNearestPoint(point).bounds
  return {
    x: Math.min(Math.max(bounds.x, point.x), bounds.x + bounds.width - width),
    y: Math.min(Math.max(bounds.y, point.y), bounds.y + bounds.height - height),
  }
}

/** 应用内品牌标识（packages/ui LogoMark），不依赖安装包 logo 文件。 */
const LOGO_MARK = `<svg viewBox="22 22 214 214" width="30" height="30" aria-hidden="true" focusable="false"><defs><linearGradient id="mini-cool" x1="0.12" y1="0.02" x2="0.5" y2="1"><stop offset="0" stop-color="#D6F8FE"/><stop offset="0.26" stop-color="#8FDBFA"/><stop offset="0.58" stop-color="#3E82F8"/><stop offset="1" stop-color="#2138CE"/></linearGradient><linearGradient id="mini-warm" x1="0.85" y1="0.06" x2="0.22" y2="0.94"><stop offset="0" stop-color="#FBB8F7"/><stop offset="0.38" stop-color="#D97BF7"/><stop offset="0.72" stop-color="#9B3FEE"/><stop offset="1" stop-color="#6B27D6"/></linearGradient><linearGradient id="mini-warm-top" x1="0.55" y1="0.2" x2="1" y2="0.8"><stop offset="0" stop-color="#F9AEF6"/><stop offset="0.6" stop-color="#C86BF4"/><stop offset="1" stop-color="#7B34E4"/></linearGradient></defs><circle cx="128" cy="128" r="106" fill="url(#mini-cool)"/><path d="M174 126C178 130 188 136 191 152C194 174 178 200 152 216C138 226 122 230 116 226C100 224 76 214 56 198C40 185 30 168 31 166C45 178 68 192 90 195C116 197 142 184 158 165C170 150 173 133 174 126Z" fill="url(#mini-warm)"/><path d="M177 63C196 62 218 72 228 90C238 108 238 132 227 142C218 149 204 148 201 158C199 148 196 128 180 106C168 90 160 88 157 88C162 82 170 72 177 63Z" fill="url(#mini-warm-top)"/><path d="M148 53C170 48 196 54 210 68C198 61 178 59 166 61C150 64 134 76 127 88C140 92 166 96 178 107C189 118 185 142 175 158C165 174 146 183 129 184C109 185 88 171 78 149C68 127 72 101 90 81C108 61 128 56 148 53Z" fill="#050B22"/></svg>`

function ballHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{outline:none!important;box-sizing:border-box}
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;border:0}
.stage{width:100%;height:100%;display:flex;align-items:center;justify-content:center;cursor:grab;-webkit-user-select:none;user-select:none}
.stage:active{cursor:grabbing}
.tile{width:42px;height:42px;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#fff;border:1px solid rgba(15,18,30,.06);box-shadow:0 2px 6px rgba(20,20,40,.16)}
.icon{width:30px;height:30px;display:flex;align-items:center;justify-content:center;pointer-events:none;animation:mini-spin 14s linear infinite}
@keyframes mini-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.icon{animation:none}}
</style></head><body><div class="stage"><div class="tile"><div class="icon">${LOGO_MARK}</div></div></div><script>
const stage=document.querySelector('.stage');
let active=false,startX=0,startY=0,moved=false,frame=0,lastX=0,lastY=0;
stage.addEventListener('pointerdown',e=>{if(e.button!==0)return;active=true;moved=false;startX=e.screenX;startY=e.screenY;lastX=e.screenX;lastY=e.screenY;stage.setPointerCapture(e.pointerId);window.workdshMiniBall.beginDrag(e.screenX,e.screenY);});
stage.addEventListener('pointermove',e=>{if(!active)return;lastX=e.screenX;lastY=e.screenY;if(Math.abs(e.screenX-startX)>3||Math.abs(e.screenY-startY)>3)moved=true;if(!frame)frame=requestAnimationFrame(()=>{frame=0;window.workdshMiniBall.moveDrag(lastX,lastY);});});
const finish=()=>{if(!active)return;active=false;if(frame){cancelAnimationFrame(frame);frame=0;}window.workdshMiniBall.endDrag(moved);};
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
    focusable: false,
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
    if (!pill.isDestroyed()) syncMiniAssistantTaskPillText()
  })
  void pill.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(taskPillHtml())}`).catch(error => {
    log('mini-assistant', `task pill load failed ${error instanceof Error ? error.message : String(error)}`)
  })
  return pill
}

function updateMiniAssistantTaskPillPosition(): void {
  const pill = miniAssistantTaskPill
  const ball = miniAssistantBall
  if (pill === undefined || pill.isDestroyed() || ball === undefined || ball.isDestroyed()) return
  const ballBounds = ball.getBounds()
  const displayBounds = screen.getDisplayNearestPoint({ x: ballBounds.x, y: ballBounds.y }).bounds
  const pillBounds = pill.getBounds()
  const x = Math.min(
    Math.max(displayBounds.x, Math.round(ballBounds.x + ballBounds.width / 2 - pillBounds.width / 2)),
    displayBounds.x + displayBounds.width - pillBounds.width,
  )
  const below = ballBounds.y + ballBounds.height + 6
  const above = ballBounds.y - pillBounds.height - 6
  const y = below + pillBounds.height <= displayBounds.y + displayBounds.height
    ? below
    : Math.max(displayBounds.y, above)
  pill.setPosition(x, Math.round(y))
}

function syncMiniAssistantTaskPillText(): void {
  const pill = miniAssistantTaskPill
  if (pill === undefined || pill.isDestroyed()) return
  void pill.webContents.executeJavaScript(`window.setTaskCount(${miniAssistantTaskCount})`).catch(() => {})
}

function syncMiniAssistantTaskPill(): void {
  const log = miniAssistantLog ?? (() => {})
  const ball = miniAssistantBall
  const panel = miniAssistantWindow
  const ballVisible = ball !== undefined && !ball.isDestroyed() && ball.isVisible()
  const panelVisible = panel !== undefined && !panel.isDestroyed() && panel.isVisible()
  if (miniAssistantTaskCount <= 0 || !ballVisible || panelVisible) {
    miniAssistantTaskPill?.hide()
    return
  }
  const pill = ensureMiniAssistantTaskPill(log)
  if (pill === undefined || pill.isDestroyed()) return
  updateMiniAssistantTaskPillPosition()
  syncMiniAssistantTaskPillText()
  if (!pill.isVisible()) pill.showInactive()
}

/** 主窗口里的插件把运行中的会话数量同步到这里，用于悬浮球下方的任务提示。 */
export function setMiniAssistantTaskCount(count: number, log: MiniAssistantLog): void {
  const next = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0
  miniAssistantLog = log
  if (!miniAssistantTaskCountSeen || next !== miniAssistantTaskCount) {
    miniAssistantTaskCountSeen = true
    log('mini-assistant', `task count ${next}`)
  }
  miniAssistantTaskCount = next
  syncMiniAssistantTaskPill()
}

/** 悬浮球：白底圆形、应用内品牌标识、整颗图标慢速旋转。 */
export function showMiniAssistantBall(options: { ballPreloadPath: string, log: MiniAssistantLog }): void {
  ensureAppRegular()
  miniAssistantLog = options.log
  const existing = miniAssistantBall
  if (existing !== undefined && !existing.isDestroyed()) {
    existing.showInactive()
    syncMiniAssistantTaskPill()
    return
  }
  const ball = new BrowserWindow({
    width: 52,
    height: 52,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    roundedCorners: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: options.ballPreloadPath,
    },
  })
  miniAssistantBall = ball
  if (process.platform === 'darwin') {
    // screen-saver 级别高于菜单栏和程序坞，悬浮球才能像 Trae 一样移动到它们上方。
    ball.setAlwaysOnTop(true, 'screen-saver')
    ball.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  const { workArea } = screen.getPrimaryDisplay()
  const savedBall = readState().ball
  const ballPosition = savedBall === undefined
    ? {
        x: Math.round(workArea.x + workArea.width - 52 - 24),
        y: Math.round(workArea.y + (workArea.height - 52) / 2),
      }
    : clampToDisplay(savedBall, 52, 52)
  ball.setPosition(ballPosition.x, ballPosition.y)
  ball.once('ready-to-show', () => {
    if (ball.isDestroyed()) return
    ball.showInactive()
    syncMiniAssistantTaskPill()
  })
  ball.on('closed', () => {
    if (miniAssistantBall === ball) miniAssistantBall = undefined
    options.log('mini-assistant', 'ball closed')
  })
  ball.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  void ball.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(ballHtml())}`).catch(error => {
    options.log('mini-assistant', `ball load failed ${error instanceof Error ? error.message : String(error)}`)
  })
}

/** 悬浮球整颗可拖动：按下时记录指针与窗口位置，移动时按屏幕坐标换算。 */
export function beginMiniAssistantBallDrag(point: { x: number, y: number }): void {
  const ball = miniAssistantBall
  if (ball === undefined || ball.isDestroyed()) return
  const { x: windowX, y: windowY } = ball.getBounds()
  miniAssistantBallDrag = { pointerX: point.x, pointerY: point.y, windowX, windowY }
}

export function moveMiniAssistantBallDrag(point: { x: number, y: number }): void {
  const ball = miniAssistantBall
  const drag = miniAssistantBallDrag
  if (ball === undefined || ball.isDestroyed() || drag === undefined) return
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
  const saved = readState().ball
  if (saved?.x === x && saved?.y === y) return
  rememberPosition('ball', { x, y })
}

/** 打开或聚焦悬浮面板。M0-1 使用普通带边框窗口，不做置顶、拖动与透明。 */
export function showMiniAssistantWindow(workbenchUrl: string, options: MiniAssistantWindowOptions): void {
  ensureAppRegular()
  miniAssistantLog = options.log
  const existing = miniAssistantWindow
  if (existing !== undefined && !existing.isDestroyed()) {
    miniAssistantTaskPill?.hide()
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    existing.webContents.send('workdsh:mini-assistant-shown')
    options.log('mini-assistant', 'reused existing window')
    return
  }

  miniAssistantTaskPill?.hide()
  const target = miniAssistantTargetUrl(workbenchUrl)
  const icon = fileURLToPath(new URL('../build/app-icon.png', import.meta.url))
  const page = new BrowserWindow({
    width: 420,
    height: 720,
    minWidth: 360,
    minHeight: 480,
    title: '悬浮助手',
    icon,
    frame: false,
    transparent: true,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#00000000',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: options.preloadPath,
    },
  })
  miniAssistantWindow = page
  const savedPanel = readState().panel
  if (savedPanel !== undefined) {
    const position = clampToDisplay(savedPanel, 420, 720)
    page.setPosition(position.x, position.y)
  } else {
    const { workArea } = screen.getPrimaryDisplay()
    page.setPosition(
      Math.round(workArea.x + (workArea.width - 420) / 2),
      Math.round(workArea.y + (workArea.height - 720) / 2),
    )
  }
  options.log('mini-assistant', `create ${target}`)

  page.on('page-title-updated', event => {
    event.preventDefault()
    if (!page.isDestroyed()) page.setTitle('悬浮助手')
  })
  page.once('ready-to-show', () => {
    if (page.isDestroyed()) return
    miniAssistantTaskPill?.hide()
    page.show()
    page.focus()
    page.webContents.send('workdsh:mini-assistant-shown')
    // 悬浮球刻意不抢焦点；面板打开时才把应用切回前台，恢复 Dock 激活态和自身菜单。
    if (process.platform === 'darwin') app.focus({ steal: true })
  })
  page.on('close', event => {
    if (destroyingMiniAssistant) return
    // 收起面板时保留窗口和会话引用，避免重新打开丢失历史或触发已释放的会话引用。
    event.preventDefault()
    if (page.isDestroyed()) return
    const bounds = page.getBounds()
    rememberPosition('panel', { x: bounds.x, y: bounds.y })
    page.hide()
    syncMiniAssistantTaskPill()
  })
  page.on('closed', () => {
    if (miniAssistantWindow === page) miniAssistantWindow = undefined
    options.log('mini-assistant', 'closed')
    if (!destroyingMiniAssistant) showMiniAssistantBall({ ballPreloadPath: options.ballPreloadPath, log: options.log })
  })
  page.webContents.on('did-finish-load', () => {
    if (page.isDestroyed()) return
    options.log('mini-assistant', `did-finish-load ${page.webContents.getURL()}`)
  })
  page.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) options.log('mini-assistant', `did-fail-load ${code} ${description} ${url}`)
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
  return page !== undefined && !page.isDestroyed() && page.isVisible()
}

/** 收起面板：隐藏窗口但保留渲染进程和会话引用，再次打开时原样恢复。 */
export function closeMiniAssistantPanel(log: MiniAssistantLog): void {
  const page = miniAssistantWindow
  if (page === undefined || page.isDestroyed()) return
  log('mini-assistant', 'hide panel')
  const bounds = page.getBounds()
  rememberPosition('panel', { x: bounds.x, y: bounds.y })
  page.hide()
  syncMiniAssistantTaskPill()
}

/** 退出账号、切换入口或退出软件时销毁悬浮球和面板；面板关闭按钮只销毁面板并回到悬浮球。 */
export function closeMiniAssistantWindow(reason: string, log: MiniAssistantLog): void {
  destroyingMiniAssistant = true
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
