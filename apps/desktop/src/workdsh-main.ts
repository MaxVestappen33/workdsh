import {composeInstalledEnterprisePlugins,installedEnterprisePlugins} from './enterprise-plugins.ts'
/** Minimal Electron carrier for the bundled WorkDSH release profile. */

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, powerMonitor, screen, shell, Tray, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import { exec, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as nodeOs from 'node:os'
import { enterpriseLoginHtml, connectionLoadingHtml, accountSplashHtml, accountLoginHtml } from './connection-entry.ts'
import { connectionPartition, enterpriseConnection, type DesktopConnection } from './connection-mode.ts'
import { parseDeploymentConfig } from './deployment-config.ts'
import { readModelCredentials } from './model-credentials.ts'
import { readAppConfig, type AppEnvironment, type ResolvedAppConfig } from './app-config.ts'
import { createDebugLog, pruneDebugLogs, type DebugLog } from './debug-log.ts'
import { AccountLogin, AccountStore, restoreAccountLogin, startAccountAuthority, type AccountAuthority } from './member-auth.ts'
import { EnterpriseLogin, startEnterpriseAuthority, type Authority } from './enterprise-auth.ts'
import { desktopEnterprisePatch, desktopAccountPatch, desktopConnectorMarketPatch, desktopSkillMarketPatch, desktopAccountSsoPatch, desktopPromptPatch, desktopKnowledgePatch, desktopModelMarketPatch, desktopExpertMarketPatch, desktopAssetGatePatch, desktopCloudLibraryPatch, accountSpace, accountModelStateDirectory, accountAssetGateStateDirectory, assetGatePolicyDirectory, enterpriseEnvironment, enterpriseSpace, materializeRuntimeProfile, markProfileUpdated, officialLauncher, officialHostLauncher, quarantineCredentialsResidue, type AccountActor } from './local-runtime.ts'
import { manageCommand } from './command-management.ts'
import { ACCOUNT_ONLY } from './carrier-policy.ts'
import { createRuntimeOutputRedactor, findDshReadyUrl, identityActivationFailure, isIncompleteAccountStartup, planRuntimeRestart, RUNTIME_RESTART_LIMIT, redactRuntimeLogText, redactRuntimeOutput, retryStartupAfterHandleExhaustion, runtimeCrashDetail, runtimeCrashLog, runtimeCrashLogName, runtimeFailureDetail, runtimeFailureLog, startupFailureLogName, startupTimeoutDetail, startupTimeoutLog } from './runtime-diagnostics.ts'
import { hostDiagnosticsNodeOptions, prepareHostDiagnostics } from './host-diagnostics.ts'
import { cleanOwnedProcessTree, reclaimOrphanedToolProcesses, stopOwnedProcess, stopOwnedProcessNow, terminateOwnedProcessImmediately, trackOwnedProcess } from './owned-process.ts'
import { prepareRuntimePort, runtimePortConflict } from './runtime-port.ts'
import { hostNodeArguments, runSessionPreflight, sessionPreflightEnabled, sessionPreflightSummary } from './session-preflight.ts'
import { buildRuntimeLogBundle } from './runtime-log-export.ts'
import { runOfficialCommand } from './official-command.ts'
import { renderMarkdown } from './update-markdown.ts'
import type { UpdateCandidate } from './update-release.ts'
import { UpdateService } from './update-service.ts'
import type { UpdateSnapshot } from './update-state.ts'
import type { UpdateView } from './update-view.ts'
import { verifyWindowsInstaller } from './update-install.ts'
import { launchMacInstaller } from './update-install-mac.ts'
import { launchLinuxInstaller } from './update-install-linux.ts'
import { updateWindowHtml } from './update-window.ts'
import { updateToastHtml } from './update-toast.ts'
import { centerWindowBounds, fitBoundsIntoWorkAreas, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, readWindowState, writeWindowState } from './window-state.ts'
import { normalizePanelMode } from './mini-assistant-state.ts'
import { beginMiniAssistantBallDrag, closeMiniAssistantPanel, closeMiniAssistantWindow, endMiniAssistantBallDrag, getMiniAssistantBallScale, getMiniAssistantPanelMode, getMiniAssistantPanelPinned, hasMiniAssistantWindow, hideMiniAssistantSurfacesForCapture, isMiniAssistantBallEnabled, miniAssistantBallHealth, miniAssistantPanelNativeId, miniAssistantSurfaceNativeIds, isMiniAssistantPanelForeground, moveMiniAssistantBallDrag, noteMiniAssistantBallPointer, setMiniAssistantBallEnabled, setMiniAssistantBallScale, setMiniAssistantPanelMode, setMiniAssistantPanelPinned, setMiniAssistantTaskCount, showMiniAssistantBall, showMiniAssistantWindow } from './mini-assistant-window.ts'

import { captureLikelyTarget } from './page-capture-service.ts'
import { ClientWorkspaceSync } from './client-workspace-sync.ts'

/** 页面分析会话登记文件：Host 侧据此只向页面分析面板自动注入页面分析技能。 */
function pageAnalysisSessionsFile(): string {
  return join(app.getPath('userData'), 'page-analysis-sessions.json')
}

function registerPageAnalysisSession(sessionId: string): void {
  const file = pageAnalysisSessionsFile()
  let ids: string[] = []
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (Array.isArray(parsed)) ids = parsed.filter((item): item is string => typeof item === 'string')
  } catch { /* 首次写入或文件损坏时按空列表重建 */ }
  if (!ids.includes(sessionId)) ids.push(sessionId)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(ids), 'utf8')
  } catch (error) {
    recordCarrier('page-analysis', `register session failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const PROFILE_NAME = 'workdsh'
/**
 * 等待 Host 就绪的上限。正常机器（含首次安装依赖后）在几秒内就绪；
 * 给慢磁盘/安全软件扫描留出余量，但不无限等待，超时会带着 Host 原始原因回到登录页。
 */
const READY_TIMEOUT_MS = 120_000

let runtime: ChildProcess | undefined
let runtimeStarting = false
/**
 * 退出登录时在后台结束的本机进程树。下一次拉起 Host 前必须先等它收尾：旧 Host 还没死就
 * 重新探测端口，会把「刚刚退出」误判成「被其它应用占用」而拒绝启动。
 */
let pendingRuntimeStop: Promise<unknown> | undefined
/** 运行中崩溃后已经自动重启的次数；Host 稳定运行一段时间后清零。 */
let runtimeRestarts = 0
/** 崩溃记录序号：只增不减，避免一次重启把上一次的现场覆盖掉。 */
let crashRecords = 0
let window: BrowserWindow | undefined
let quitting = false
let switching = false
let quitRequested = false
let returnRequested = false
/** 切换中收到的“退回登录”请求是否要保留登录态（运行中崩溃等非登出场景）。 */
let returnKeepSession = false
let installer: ChildProcess | undefined
const enterpriseWindows = new Set<BrowserWindow>()
let enterprisePortal = process.env.WORKDSH_ENTERPRISE_PORTAL ?? ''
let managedBackend: string | undefined
let entrySurface = false
/** M0-1：个人账号工作台地址；仅当账号已登录且工作台已打开时才允许打开悬浮窗。 */
let miniAssistantWorkbenchUrl: string | undefined
let pendingConnection: ReturnType<typeof enterpriseConnection> | undefined
let enterprise: { login: EnterpriseLogin, root: string, home: string, deviceId: string, authority?: Authority, authFile?: string } | undefined
let verifyTimer: ReturnType<typeof setInterval> | undefined
let verifying = false
/** 运行日志导出在途：保存对话框是模态的，但仍挡住重复触发。 */
let exportingRuntimeLogs = false
/** 登录后工作区与会话的后台同步器（含地址设置弹窗），退出登录时停止。 */
let clientWorkspaceSync: ClientWorkspaceSync | undefined

/** 退出清理的总预算：本机进程已立即结束，剩下的收尾（后台登出、存储清理）不应再拖住退出。 */
const QUIT_CLEANUP_DEADLINE_MS = 3_000

// ── 客户端在线更新（仅 win32-x64）──────────────────────────────────────────
let updater: UpdateService | undefined
let updateWindow: BrowserWindow | undefined
let updateView: UpdateView = { phase: 'idle' }
let updateWindowPhase: UpdateView['phase'] | undefined
let updaterInstalling = false
/** 「重启升级」确认框是否正在显示：防止提醒条与更新窗口各弹一次。 */
let upgradeConfirming = false
/** 因升级交接被主动停止的 Host 进程：它的退出事件不是故障，不能再提示“本机运行已停止”。 */
const updaterStoppedRuntimes = new WeakSet<ChildProcess>()
let updateLog: DebugLog | undefined
let trayUpdateLabel: string | undefined
let lastAutoCheckAt = 0

// Account (replaces personal identity) session state.
let appConfig: ResolvedAppConfig | undefined
let account: { login: AccountLogin, store: AccountStore, deviceId: string, authority?: AccountAuthority, authFile?: string, stopSync?: () => void, stopProbe?: () => void } | undefined

// ── 启动耗时打点（纯观测，不改变任何启动行为）──────────────────────────────
// 双击到主界面之间可能有一段“一个窗口都没有”的空窗期。此打点把各阶段耗时写入
// userData/startup-timing.log，用于区分两段不同性质的耗时：
//   1) whenReady 之前 —— Electron/系统冷启动（含 asar 完整性校验、系统首扫等）；
//   2) whenReady 之后 —— 过场页展示与 DSH 运行环境准备（物化 profile、装依赖、起本机服务）。
// 局限：无法覆盖操作系统在“进程创建之前”的校验耗时（如 macOS Gatekeeper 首次打开），
// 那一段只能用秒表从“双击”量到“首个窗口出现”，再与日志里的总耗时对比。
const startupOrigin = Date.now()
const startupPreJsMs = Math.round(process.uptime() * 1000)
const startupMarks: { label: string, elapsedMs: number }[] = []
let startupLogFile: string | undefined
/** 账号登录发起时刻；用于统计“从登录到主界面”的总耗时，undefined 表示当前不在登录流程中。 */
let loginStartedAt: number | undefined

/** 整体覆盖写入日志（内容很小）；失败绝不影响启动。 */
function flushStartupTiming(): void {
  if (startupLogFile === undefined) return
  const lines = [
    `[startup] +0ms  主进程 JS 开始执行（进程此前已运行 ${startupPreJsMs}ms）`,
    ...startupMarks.map(mark => `[startup] +${mark.elapsedMs}ms  ${mark.label}`),
  ]
  try { writeFileSync(startupLogFile, lines.join('\n') + '\n', { mode: 0o600 }) } catch { /* 打点写入失败不影响启动 */ }
}

/** 记录一个启动节点：写入内存并同步刷新日志与 stderr。 */
function markStartup(label: string): void {
  const elapsedMs = Date.now() - startupOrigin
  startupMarks.push({ label, elapsedMs })
  process.stderr.write(`[startup] +${elapsedMs}ms ${label}\n`)
  flushStartupTiming()
  recordCarrier('startup', `+${elapsedMs}ms ${label}`)
}

/**
 * 打包标识与显示环境：把现场日志包对齐到「具体哪次构建、什么屏幕/GPU」，
 * 而不是只看版本号——同一版本号在不同构建或不同显示器缩放下行为可能不同。
 */
function readReleaseMarker(): { sourceCommit?: string, releaseMarkerAt?: string } {
  try {
    const file = join(runtimeHome(), 'profiles', 'workdsh', '.workdsh-desktop-release.json')
    if (!existsSync(file)) return {}
    const value = JSON.parse(readFileSync(file, 'utf8')) as { release?: { sourceCommit?: unknown } }
    const sourceCommit = value?.release?.sourceCommit
    return {
      ...(typeof sourceCommit === 'string' && sourceCommit ? { sourceCommit } : {}),
      releaseMarkerAt: statSync(file).mtime.toISOString(),
    }
  } catch { return {} }
}

/** 显示器与 GPU 状态：透明置顶窗口的呈现问题与显卡/缩放强相关，日志包里必须有这份现场。 */
function displayAndGpuSnapshot(): Record<string, unknown> {
  try {
    const displays = screen.getAllDisplays()
    const primary = screen.getPrimaryDisplay()
    return {
      display: {
        count: displays.length,
        primary: `${primary.bounds.width}x${primary.bounds.height}@${primary.scaleFactor}`,
        all: displays.map(display => `${display.bounds.width}x${display.bounds.height}@${display.scaleFactor}`),
      },
      gpu: {
        featureStatus: app.getGPUFeatureStatus(),
        hardwareAccelerationEnabled: app.isReady() ? !app.commandLine.hasSwitch('disable-gpu') : undefined,
      },
    }
  } catch (error) {
    return { displayError: error instanceof Error ? error.message : String(error) }
  }
}

// ── 载体运行日志（排查「整个软件」的问题，不依赖 Host）──────────────────────
// 打包后的 GUI 没有终端：主进程异常、错误弹窗、渲染进程/GPU 崩溃原本只到 stderr，
// 关掉窗口就再也找不回来。这里统一追加到 userData/logs/carrier-YYYY-MM-DD.log，
// 与 Host 侧的 host-output-*.log 一起构成可导出的现场。
let carrierLog: DebugLog | undefined

const safeJson = (value: unknown): string => {
  try { return JSON.stringify(value) } catch { return String(value) }
}

/** 官方前端 KaTeX 的排版警告：同一段内容会重复几十条，对排查运行错误没有价值。 */
const NOISY_CONSOLE = /unicodeTextInMathMode|LaTeX-incompatible input and strict mode/u

/**
 * 退出登录分段计时（纯观测）：把一段收尾操作的耗时写入载体日志，用于区分
 * 「关闭回环授权 / 停止本机进程树 / 后台登出 / 清空缓存 / 切登录页」各占多少。
 * 只在退出路径调用，不改变任何退出行为。
 */
function exitTimingStep(label: string, since: number, origin: number): number {
  const now = Date.now()
  recordCarrier('exit-timing', `${label} ${now - since}ms（累计 ${now - origin}ms）`)
  return now
}

/** 追加一条载体日志；任何失败都静默降级，绝不影响软件运行。 */
function recordCarrier(scope: string, detail: unknown): void {
  const text = detail instanceof Error
    ? (detail.stack ?? `${detail.name}: ${detail.message}`)
    : typeof detail === 'string' ? detail : safeJson(detail)
  try {
    carrierLog ??= createDebugLog(join(app.getPath('userData'), 'logs'), 'carrier')
    carrierLog.write(`[${new Date().toISOString()}] [${scope}] ${redactRuntimeLogText(text).slice(0, 16_384)}\n`)
  } catch { /* 日志不可用不影响运行 */ }
}

/**
 * 安装载体级诊断：必须早于 app.whenReady，才能捕获 Chromium 的启动期告警。
 * - Chromium/GPU/渲染器日志落到 logs/chromium.log（只收 warning 及以上）；
 * - 主进程未捕获异常、未处理的 Promise；
 * - 所有 dialog.showErrorBox 的标题与详情（现场只能看到弹窗，关掉即丢失）；
 * - 渲染进程/工具子进程崩溃。
 */
function installCarrierDiagnostics(): void {
  carrierLog ??= createDebugLog(join(app.getPath('userData'), 'logs'), 'carrier')
  const appName = typeof app.getName === 'function' ? app.getName() : 'PoliceAssistant'
  const appVersion = typeof app.getVersion === 'function' ? app.getVersion() : 'unknown'
  recordCarrier('boot', `${appName} ${appVersion} ${process.platform}/${process.arch} `
    + `electron ${process.versions.electron} chrome ${process.versions.chrome} node ${process.versions.node}`)
  // 只记录 warning/error，避免把正常网络请求细节写进客户机。
  app.commandLine?.appendSwitch?.('enable-logging', 'file')
  app.commandLine?.appendSwitch?.('log-file', join(app.getPath('userData'), 'logs', 'chromium.log'))
  app.commandLine?.appendSwitch?.('log-level', '1')
  // uncaughtExceptionMonitor 只观察，不改变原有退出行为。
  process.on('uncaughtExceptionMonitor', (error, origin) => recordCarrier('uncaught-exception', `${origin}\n${error.stack ?? error.message}`))
  process.on('unhandledRejection', reason => recordCarrier('unhandled-rejection', reason))
  app.on('render-process-gone', (_event, contents, details) => {
    let url = ''
    try { url = contents.getURL() } catch { /* 已销毁 */ }
    recordCarrier('render-process-gone', `${url}\n${safeJson(details)}`)
  })
  app.on('child-process-gone', (_event, details) => recordCarrier('child-process-gone', safeJson(details)))
  const showErrorBox = dialog.showErrorBox.bind(dialog)
  dialog.showErrorBox = (title: string, content: string): void => {
    recordCarrier('error-dialog', `${title}\n${content}`)
    showErrorBox(title, content)
  }
}

/** 运行日志默认文件名：按时间排序，避免多次导出互相覆盖。 */
function runtimeLogFileName(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `警务助手运行日志-${app.getVersion()}-${stamp}.zip`
}

/**
 * 导出运行日志。由菜单、托盘、登录/加载页和账号菜单（workdsh://runtime-logs）共同调用，
 * 全程在载体主进程完成，因此 Host 没起来时也能用。
 */
async function exportRuntimeLogs(): Promise<void> {
  if (exportingRuntimeLogs) return
  exportingRuntimeLogs = true
  try {
    recordCarrier('runtime-log-export', '开始导出运行日志')
    const userData = app.getPath('userData')
    const logDirectory = join(userData, 'logs')
    let crashDumps: string | undefined
    try { crashDumps = app.getPath('crashDumps') } catch { crashDumps = undefined }
    const profileDirectory = join(runtimeHome(), 'profiles', PROFILE_NAME)
    const bundle = buildRuntimeLogBundle({
      logDirectory,
      userDataDirectory: userData,
      profileDirectory: existsSync(profileDirectory) ? profileDirectory : undefined,
      crashDumpDirectory: crashDumps !== undefined && existsSync(crashDumps) ? crashDumps : undefined,
      homeDirectory: runtimeHome(),
      metadata: {
        app: {
          name: app.getName(),
          version: app.getVersion(),
          packaged: app.isPackaged,
          locale: app.getLocale(),
        },
        system: {
          platform: process.platform,
          arch: process.arch,
          type: nodeOs.type(),
          release: nodeOs.release(),
        },
        runtime: {
          electron: process.versions.electron,
          chrome: process.versions.chrome,
          node: process.versions.node,
          v8: process.versions.v8,
        },
        paths: { userData, logDirectory, profileDirectory, crashDumps },
        build: readReleaseMarker(),
        ...displayAndGpuSnapshot(),
        deployment: appConfig === undefined ? undefined : {
          environment: appConfig.environment,
          server: {
            baseUrl: appConfig.server.baseUrl,
            adminSsoUrl: appConfig.server.adminSsoUrl,
            appId: appConfig.server.appId,
            updateEnabled: appConfig.server.updateEnabled,
            updateCheckIntervalMinutes: appConfig.server.updateCheckIntervalMinutes,
          },
        },
      },
    })
    const now = new Date()
    const defaultPath = join(app.getPath('downloads'), runtimeLogFileName(now))
    const options = {
      title: '保存运行日志',
      defaultPath,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    }
    const owner = window !== undefined && !window.isDestroyed() ? window : undefined
    const result = owner === undefined ? await dialog.showSaveDialog(options) : await dialog.showSaveDialog(owner, options)
    if (result.canceled || !result.filePath) {
      recordCarrier('runtime-log-export', '用户取消保存')
      return
    }
    writeFileSync(result.filePath, bundle.data)
    recordCarrier('runtime-log-export', `已保存 ${result.filePath}（${bundle.data.length} 字节，缺失 ${bundle.missing.length}）`)
    shell.showItemInFolder(result.filePath)
  } catch (error) {
    recordCarrier('runtime-log-export-failed', error)
    dialog.showErrorBox('导出运行日志失败', error instanceof Error ? error.message : '请稍后重试。')
  } finally {
    exportingRuntimeLogs = false
  }
}

/** 进程回收失败的落盘记录：现场只能看到弹窗，底层原因需要留在 userData/logs 里可查。 */
let cleanupLog: DebugLog | undefined
function recordCleanupFailure(scope: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error)
  process.stderr.write(`[cleanup] ${scope}: ${detail}\n`)
  try {
    cleanupLog ??= createDebugLog(join(app.getPath('userData'), 'logs'), 'process-cleanup')
    cleanupLog.write(`[${new Date().toISOString()}] ${scope}: ${detail}\n`)
  } catch { /* 记录失败不影响退出 */ }
}

function bundledProfileDirectory(): string {
  const overridden = process.env.WORKDSH_BUNDLED_PROFILE
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(process.resourcesPath, 'workdsh-runtime', 'profiles', PROFILE_NAME)
}

function runtimeHome(): string {
  const overridden = process.env.WORKDSH_DSH_HOME
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(app.getPath('userData'), 'dsh-home')
}

function bundledNodeExecutable(): string {
  const overridden = process.env.WORKDSH_NODE_EXECUTABLE
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(
    bundledPrimaryRuntime(),
    'dependencies',
    'node',
    'bin',
    process.platform === 'win32' ? 'node.exe' : 'node',
  )
}

function bundledPrimaryRuntime(): string {
  const overridden = process.env.WORKDSH_PRIMARY_RUNTIME
  if (overridden !== undefined && overridden.length > 0) return overridden
  return join(process.resourcesPath, 'workdsh-runtime', 'primary-runtime')
}

function browserWorkerRequest(): { port: number, profile: string } | undefined {
  const portArg = process.argv.find(arg => arg.startsWith('--workdsh-browser-worker-port='))
  if (portArg === undefined) return undefined
  const port = Number(portArg.slice('--workdsh-browser-worker-port='.length))
  const profile = process.argv.find(arg => arg.startsWith('--workdsh-browser-worker-profile='))
    ?.slice('--workdsh-browser-worker-profile='.length)
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !profile || !isAbsolute(profile) || !existsSync(profile)) {
    throw new Error('Invalid WorkDSH browser worker arguments')
  }
  return { port, profile }
}

function startBrowserWorker(request: { port: number, profile: string }): void {
  // Set this before Electron becomes ready: hiding the Dock afterwards briefly
  // registers every task's browser worker as another foreground application.
  // Accessory permits the hidden browser window without a Dock icon or menu bar.
  if (process.platform === 'darwin') app.setActivationPolicy('accessory')
  // 浏览器 worker 只承载这一个隐藏窗口；窗口关闭 / 渲染器崩溃时主动退出，让宿主侧
  // 通过 worker 进程 exit（lost 信号）重建会话浏览器，而不是留下无页面的僵尸 CDP 端点。
  app.on('window-all-closed', () => { app.exit(0) })
  app.setPath('userData', request.profile)
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1')
  app.commandLine.appendSwitch('remote-debugging-port', String(request.port))
  if (process.platform === 'linux') {
    // 浏览器 worker 由载体单独拉起、Playwright 通过 connectOverCDP 接入，拿不到 Playwright
    // 自行启动 Chromium 时附带的默认开关。麒麟 arm64 等 Linux 环境下，旧版 CDP 截图路径会让
    // Page.captureScreenshot 卡住/失败（MCP 的 DOM 导航仍成功，但右侧任务浏览器取图报
    // 「浏览器操作失败，请重试。」、画面黑屏、地址栏留空）。对齐 Playwright 的新截图 surface 开关。
    app.commandLine.appendSwitch('enable-features', 'CDPScreenshotNewSurface')
    // 信创服务器 /dev/shm 通常较小，避免 Chromium 因共享内存不足导致渲染或截图失败。
    app.commandLine.appendSwitch('disable-dev-shm-usage')
  }
  void app.whenReady().then(async () => {
    const page = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: {
        offscreen: true,
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    })
    disableSpellcheckDictionaryDownloads(page)
    page.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await page.loadURL('about:blank')
    // Linux（银河麒麟 arm64 等）上 CDP 的 Page.captureScreenshot 会挂起或失败，导致右侧
    // 任务浏览器取图超时（signal timed out / 黑屏 / 地址栏留空），而 MCP 的 DOM 导航与
    // 快照仍正常。这里额外提供基于 Electron 原生 webContents.capturePage() 的回环绕图服务，
    // 走合成器离屏缓冲而非 CDP 截图路径；端点与一次性令牌写入 profile 目录供宿主读取。
    if (process.platform === 'linux') {
      const token = randomBytes(24).toString('hex')
      const capture = createServer(async (req, res) => {
        const reply = (status: number, body: unknown): void => {
          res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
        }
        if (req.method !== 'POST' || req.headers['x-workdsh-token'] !== token) {
          reply(403, { error: 'forbidden' })
          return
        }
        try {
          const image = await page.webContents.capturePage()
          if (image.isEmpty()) {
            reply(500, { error: 'empty capture' })
            return
          }
          const { width, height } = image.getSize()
          reply(200, {
            url: page.webContents.getURL(),
            title: page.webContents.getTitle(),
            width,
            height,
            jpegBase64: image.toJPEG(65).toString('base64'),
          })
        } catch (error) {
          reply(500, { error: String(error) })
        }
      })
      await new Promise<void>(resolve => capture.listen(0, '127.0.0.1', resolve))
      const address = capture.address()
      const port = address !== null && typeof address !== 'string' ? address.port : 0
      writeFileSync(join(request.profile, 'workdsh-capture-endpoint'), JSON.stringify({ port, token }))
    }
    process.stdout.write('WORKDSH_BROWSER_WORKER_READY\n')
  }).catch(error => {
    process.stderr.write(`WorkDSH browser worker failed: ${String(error)}\n`)
    app.exit(1)
  })
}

/** 系统托盘（右下角通知区域）：提供「显示主界面」与「退出软件」两个入口。 */
let tray: Tray | undefined

/** 叉号关闭行为偏好：用户勾选「不再提醒」后记住的选择。 */
type CloseAction = 'minimize' | 'quit'
const CLOSE_PREFERENCE_FILENAME = 'close-behavior.json'

function closePreferenceFile(): string { return join(app.getPath('userData'), CLOSE_PREFERENCE_FILENAME) }

function readClosePreference(): CloseAction | undefined {
  try {
    const value = JSON.parse(readFileSync(closePreferenceFile(), 'utf8')) as { action?: unknown }
    return value.action === 'minimize' || value.action === 'quit' ? value.action : undefined
  } catch { return undefined }
}

function writeClosePreference(action: CloseAction): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(closePreferenceFile(), JSON.stringify({ action }), { mode: 0o600 })
  } catch { /* 写入失败不阻断关闭流程 */ }
}

/** 恢复并聚焦主窗口（托盘图标点击 / 二次启动）。 */
function revealMainWindow(): void {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

async function applyCloseAction(page: BrowserWindow, action: CloseAction): Promise<void> {
  if (action === 'quit') { app.quit(); return }
  if (!page.isDestroyed()) page.hide()
}

let closePromptOpen = false

/**
 * 叉号关闭请求：默认弹窗让用户选择「最小化到托盘」或「退出软件」，可勾选「不再提醒」记住选择。
 * 永远阻止默认关闭，避免直接结束进程；真正的退出统一走 app.quit()。
 */
async function resolveCloseRequest(page: BrowserWindow): Promise<void> {
  const remembered = readClosePreference()
  if (remembered) { await applyCloseAction(page, remembered); return }
  if (closePromptOpen) return
  closePromptOpen = true
  try {
    const { response, checkboxChecked } = await dialog.showMessageBox(page, {
      type: 'question',
      title: '关闭警务助手',
      message: '关闭窗口还是最小化到系统托盘？',
      detail: '选择「最小化到托盘」后程序继续在后台运行，双击右下角托盘图标即可恢复。',
      buttons: ['最小化到托盘', '退出软件'],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: '不再提醒',
      checkboxChecked: false,
      noLink: true,
    })
    const action: CloseAction = response === 1 ? 'quit' : 'minimize'
    if (checkboxChecked) writeClosePreference(action)
    await applyCloseAction(page, action)
  } finally { closePromptOpen = false }
}

/** 托盘菜单是唯一常驻入口：更新状态变化时只重建这一份菜单。 */
function refreshTrayMenu(): void {
  if (!tray) return
  const items: MenuItemConstructorOptions[] = [
    { label: '显示主界面', click: () => revealMainWindow() },
  ]
  if (updater !== undefined) {
    items.push({
      // 无更新状态时把当前版本号带在菜单上：托盘是常驻入口，用户不用打开工作台就能确认装的是哪一版。
      // 有新版本/下载/安装进度时仍用动态文案（本身就含目标版本）。
      label: trayUpdateLabel ?? `检查更新 v${app.getVersion()}`,
      click: () => {
        // 有更新时只保证左下角提醒条可见（已显示则不重复）；更新窗口只由提醒条的
        // “更新日志”打开。无更新或检查失败才用窗口告知结果。
        if (trayUpdateLabel !== undefined) {
          syncUpdateToast()
          return
        }
        checkForUpdatesManually()
      },
    })
  }
  items.push(
    { label: '下载运行日志', click: () => { void exportRuntimeLogs() } },
    { type: 'separator' },
    { label: '退出软件', click: () => app.quit() },
  )
  tray.setContextMenu(Menu.buildFromTemplate(items))
}

function installTray(): void {
  if (tray) return
  try {
    const icon = fileURLToPath(new URL(process.platform === 'darwin' ? '../build/tray-iconTemplate.png' : '../build/tray-icon-blue.png', import.meta.url))
    tray = new Tray(icon)
    tray.setToolTip('警务助手')
    refreshTrayMenu()
    tray.on('click', () => revealMainWindow())
    tray.on('double-click', () => revealMainWindow())
  } catch { tray = undefined }
}

/** M0-1：仅个人账号已登录且工作台已打开时提供入口。 */
function openMiniAssistantWindow(): void {
  if (account === undefined || miniAssistantWorkbenchUrl === undefined) {
    recordCarrier('mini-assistant', 'ignored: personal account or workbench url unavailable')
    return
  }
  showMiniAssistantWindow(miniAssistantWorkbenchUrl, {
    preloadPath: fileURLToPath(new URL('./mini-assistant-preload.cjs', import.meta.url)),
    ballPreloadPath: fileURLToPath(new URL('./mini-assistant-ball-preload.cjs', import.meta.url)),
    log: recordCarrier,
  })
}

/** 悬浮球是装饰入口；创建失败不能阻断工作台或设置页。 */
function showMiniAssistantBallIfEnabled(): void {
  if (!isMiniAssistantBallEnabled()) return
  try {
    showMiniAssistantBall({
      ballPreloadPath: fileURLToPath(new URL('./mini-assistant-ball-preload.cjs', import.meta.url)),
      log: recordCarrier,
    })
  } catch (error) {
    recordCarrier('mini-assistant', `ball unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 设置页切换悬浮球：关闭时收掉球、面板与托盘入口，开启时按登录状态恢复。 */
function applyMiniAssistantBallEnabled(enabled: boolean): void {
  if (enabled === isMiniAssistantBallEnabled()) {
    refreshTrayMenu()
    return
  }
  setMiniAssistantBallEnabled(enabled)
  recordCarrier('mini-assistant', `floating ball ${enabled ? 'enabled' : 'disabled'}`)
  if (!enabled) {
    // 不清理工作台地址：用户重新开启后还能直接恢复入口。
    closeMiniAssistantWindow('floating-ball-disabled', recordCarrier)
  } else if (account !== undefined && miniAssistantWorkbenchUrl !== undefined) {
    showMiniAssistantBallIfEnabled()
  }
  refreshTrayMenu()
}

/** 退出账号、切换入口或退出软件时统一收掉悬浮窗与托盘入口。 */
function closeMiniAssistant(reason: string): void {
  if (miniAssistantWorkbenchUrl === undefined && !hasMiniAssistantWindow()) return
  miniAssistantWorkbenchUrl = undefined
  closeMiniAssistantWindow(reason, recordCarrier)
  refreshTrayMenu()
}

// ── 在线更新 ────────────────────────────────────────────────────────────────

function updateSkippedFile(): string {
  return join(app.getPath('userData'), 'update-skipped.json')
}

/** 用户点过“稍后”的版本；自动检查据此不再重复弹窗。 */
function readSkippedVersion(): string | undefined {
  try {
    const value = JSON.parse(readFileSync(updateSkippedFile(), 'utf8')) as { version?: unknown }
    return typeof value.version === 'string' && value.version.length > 0 ? value.version : undefined
  } catch { return undefined }
}

function rememberSkippedVersion(version: string): void {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true })
    writeFileSync(updateSkippedFile(), JSON.stringify({ version }), { mode: 0o600 })
  } catch { /* 记住忽略版本失败只会多提示一次，不阻断更新 */ }
}

function viewForUpdate(snapshot: UpdateSnapshot): UpdateView {
  const candidate = snapshot.candidate
  const notesHtml = candidate?.notes === undefined ? undefined : renderMarkdown(candidate.notes)
  return {
    phase: snapshot.phase,
    ...(candidate === undefined ? {} : {
      version: candidate.version,
      releaseType: candidate.releaseType,
      mandatory: candidate.mandatory,
      size: candidate.size,
      ...(candidate.publishedAt === undefined ? {} : { publishedAt: candidate.publishedAt }),
    }),
    currentVersion: app.getVersion(),
    ...(snapshot.percent === undefined ? {} : { percent: snapshot.percent }),
    ...(notesHtml === undefined ? {} : { notesHtml }),
    ...(snapshot.failure === undefined ? {} : {
      failure: { operation: snapshot.failure.operation, code: snapshot.failure.code },
    }),
  }
}

/** 更新窗口尺寸：宽度固定，高度随状态收缩，避免“一片空白里嵌一张小卡片”。 */
const UPDATE_WINDOW_WIDTH = 560
function updateWindowHeight(phase: UpdateView['phase']): number {
  switch (phase) {
    case 'checking': return 300
    case 'idle': return 320
    case 'available': return 520
    case 'ready': return 340
    case 'downloading': return 340
    case 'verifying': return 340
    case 'installing': return 340
    case 'error': return 360
  }
}

/** 更新状态只通过这一处同步到托盘、更新窗口与系统通知。 */
function handleUpdateState(snapshot: UpdateSnapshot): void {
  updateView = viewForUpdate(snapshot)
  const phaseChanged = snapshot.phase !== updateWindowPhase
  updateWindowPhase = snapshot.phase
  if (updateWindow !== undefined && !updateWindow.isDestroyed()) {
    updateWindow.webContents.send('workdsh:update-view', updateView)
    try { updateWindow.setClosable(snapshot.phase !== 'installing') } catch { /* 平台不支持时忽略 */ }
    // 用户手动拖动过尺寸时不再干预；最大化期间也不改，避免把用户的操作顶掉。
    if (phaseChanged && !updateWindow.isMaximized()) {
      try { updateWindow.setContentSize(UPDATE_WINDOW_WIDTH, updateWindowHeight(snapshot.phase)) } catch { /* 忽略尺寸调整失败 */ }
    }
  }

  const label = snapshot.phase === 'available' || snapshot.phase === 'ready'
    ? `新版本 ${snapshot.candidate?.version ?? ''}（点击更新）`
    : snapshot.phase === 'downloading' ? '正在下载更新…'
      : snapshot.phase === 'installing' ? '正在安装更新…'
        : undefined
  if (label !== trayUpdateLabel) {
    trayUpdateLabel = label
    refreshTrayMenu()
  }

  const candidate = snapshot.candidate
  if (snapshot.phase === 'available' && candidate?.mandatory === true) {
    // 强制更新直接展示窗口，用户不能只关闭提示。
    showUpdateWindow()
  }
  syncUpdateToast()
}

function showUpdateWindow(): void {
  if (updater === undefined) return
  if (updateWindow !== undefined && !updateWindow.isDestroyed()) {
    updateWindow.show()
    updateWindow.focus()
    return
  }
  // 强制更新使用模态窗口阻止继续操作主界面；普通更新保持独立窗口。
  const parent = window !== undefined && !window.isDestroyed() ? window : undefined
  const modal = updateView.mandatory === true && parent !== undefined
  updateWindow = new BrowserWindow({
    width: UPDATE_WINDOW_WIDTH,
    height: updateWindowHeight(updateView.phase),
    minWidth: 480,
    minHeight: 260,
    ...(modal && parent !== undefined ? { parent, modal: true } : {}),
    title: '软件更新',
    // 自绘标题栏：系统蓝色标题条与观感不一致，这里只保留我们自己的控件。
    frame: false,
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    show: false,
    autoHideMenuBar: true,
    minimizable: !modal,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#101216' : '#f6f8fb',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL('./update-preload.cjs', import.meta.url)),
    },
  })
  const page = updateWindow
  page.setMenuBarVisibility(false)
  const sendMaximized = (): void => {
    if (!page.isDestroyed()) page.webContents.send('workdsh:update-maximized', page.isMaximized())
  }
  page.on('maximize', sendMaximized)
  page.on('unmaximize', sendMaximized)
  page.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//u.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  page.on('close', event => {
    if (quitting || updaterInstalling) return
    event.preventDefault()
    // 强制更新不允许只关闭提示；普通更新关闭即隐藏，下载中关闭等同取消。
    if (updateView.mandatory !== true) {
      cancelActiveDownload()
      page.hide()
    }
  })
  page.on('closed', () => {
    if (updateWindow === page) {
      updateWindow = undefined
      updateWindowPhase = undefined
    }
  })
  void page.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(updateWindowHtml())).then(() => {
    if (page.isDestroyed()) return
    page.webContents.send('workdsh:update-view', updateView)
    page.show()
  }).catch(() => { if (!page.isDestroyed()) page.destroy() })
}

// ── 左下角“新版本可用”提醒条 ────────────────────────────────────────────────
/** 提醒条固定尺寸；高度含透明窗口的留白，实际可见条更矮。 */
const UPDATE_TOAST_WIDTH = 396
const UPDATE_TOAST_HEIGHT = 64
const UPDATE_TOAST_MARGIN = 12

let updateToast: BrowserWindow | undefined
let updateToastParent: BrowserWindow | undefined
let toastParentHandlers: {
  move: () => void
  resize: () => void
  minimize: () => void
  restore: () => void
  hide: () => void
  show: () => void
} | undefined

/** 只有“可更新”才提示；强制更新走独立窗口，已最新不打扰。 */
function toastVisibleFor(view: UpdateView): boolean {
  if (view.mandatory === true) return false
  return view.phase === 'available' || view.phase === 'ready'
}

function positionUpdateToast(): void {
  const toast = updateToast
  const parent = updateToastParent
  if (toast === undefined || parent === undefined || toast.isDestroyed() || parent.isDestroyed()) return
  const bounds = parent.getContentBounds()
  toast.setPosition(
    bounds.x + UPDATE_TOAST_MARGIN,
    bounds.y + bounds.height - UPDATE_TOAST_HEIGHT - UPDATE_TOAST_MARGIN,
  )
}

function detachToastParent(): void {
  const parent = updateToastParent
  const handlers = toastParentHandlers
  if (parent !== undefined && !parent.isDestroyed() && handlers !== undefined) {
    parent.off('move', handlers.move)
    parent.off('resize', handlers.resize)
    parent.off('minimize', handlers.minimize)
    parent.off('restore', handlers.restore)
    parent.off('hide', handlers.hide)
    parent.off('show', handlers.show)
  }
  toastParentHandlers = undefined
}

function destroyUpdateToast(): void {
  detachToastParent()
  const toast = updateToast
  updateToast = undefined
  updateToastParent = undefined
  if (toast !== undefined && !toast.isDestroyed()) toast.destroy()
}

function hideUpdateToast(): void {
  if (updateToast !== undefined && !updateToast.isDestroyed()) updateToast.hide()
}

/**
 * 提醒条挂在当前应用窗口下：登录页也能看到，主窗口移动/缩放/最小化时跟随。
 * 登录页与工作台会切换窗口对象，这时按新的父窗口重建一次。
 */
function ensureUpdateToast(): void {
  const parent = window
  if (parent === undefined || parent.isDestroyed()) return
  if (updateToast !== undefined && !updateToast.isDestroyed() && updateToastParent === parent) {
    positionUpdateToast()
    if (!updateToast.isVisible()) updateToast.showInactive()
    return
  }
  destroyUpdateToast()
  updateToastParent = parent
  const toast = new BrowserWindow({
    width: UPDATE_TOAST_WIDTH,
    height: UPDATE_TOAST_HEIGHT,
    parent,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL('./update-toast-preload.cjs', import.meta.url)),
    },
  })
  updateToast = toast
  toast.setMenuBarVisibility(false)
  const drop = (): void => {
    if (updateToast !== toast) return
    updateToast = undefined
    updateToastParent = undefined
    toastParentHandlers = undefined
  }
  toast.on('closed', drop)
  parent.once('closed', drop)
  const show = (): void => {
    if (!toastVisibleFor(updateView) || toast.isDestroyed()) return
    positionUpdateToast()
    toast.showInactive()
  }
  const handlers = {
    move: positionUpdateToast,
    resize: positionUpdateToast,
    minimize: () => { if (!toast.isDestroyed()) toast.hide() },
    restore: show,
    hide: () => { if (!toast.isDestroyed()) toast.hide() },
    show,
  }
  toastParentHandlers = handlers
  parent.on('move', handlers.move)
  parent.on('resize', handlers.resize)
  parent.on('minimize', handlers.minimize)
  parent.on('restore', handlers.restore)
  parent.on('hide', handlers.hide)
  parent.on('show', handlers.show)
  void toast.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(updateToastHtml())).then(() => {
    if (toast.isDestroyed()) return
    toast.webContents.send('workdsh:update-view', updateView)
    show()
  }).catch(() => { if (!toast.isDestroyed()) toast.destroy() })
}

function syncUpdateToast(): void {
  if (!toastVisibleFor(updateView)) {
    hideUpdateToast()
    return
  }
  ensureUpdateToast()
  if (updateToast !== undefined && !updateToast.isDestroyed()) {
    updateToast.webContents.send('workdsh:update-view', updateView)
  }
}

/** 下载/校验阶段关闭窗口等同取消下载：否则用户以为取消了，装完仍会自动重启。 */
function cancelActiveDownload(): void {
  if (updateView.phase === 'downloading' || updateView.phase === 'verifying') void updater?.cancel()
}

/** “重启升级”：先提醒会重启，确认后自动下载、安装并重启。 */
async function confirmAndRestartUpgrade(parentWindow?: BrowserWindow): Promise<void> {
  // 防重入：确认框打开期间忽略再次触发，避免两个确认框叠加后「取消」只关掉其中一个。
  if (updater === undefined || upgradeConfirming) return
  const phase = updateView.phase
  if (phase === 'installing' || phase === 'downloading' || phase === 'verifying') return
  const version = updateView.version ?? '新版本'
  const options = {
    type: 'question' as const,
    title: '重启升级',
    message: `升级到 ${version} 需要重启软件`,
    detail: '升级过程中软件会自动关闭并重新启动，请先保存正在编辑的内容。',
    buttons: ['取消', '确定'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  }
  // 弹窗挂在触发它的窗口上：提醒条的按钮挂在主窗口，更新窗口的按钮挂在更新窗口。
  const owner = parentWindow !== undefined && !parentWindow.isDestroyed() ? parentWindow : undefined
  const parent = owner ?? (window !== undefined && !window.isDestroyed() ? window : undefined)
  upgradeConfirming = true
  let response: number
  try {
    const result = parent === undefined
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(parent, options)
    response = result.response
  } finally {
    upgradeConfirming = false
  }
  if (response !== 1) return
  hideUpdateToast()
  showUpdateWindow()
  // 已下载完成时只需要安装；否则下载完成后再安装。
  if (updateView.phase === 'ready') void updater.install()
  else void updater.downloadAndInstall()
}

function assertUpdateSender(event: IpcMainInvokeEvent): void {
  if (updateWindow === undefined || updateWindow.isDestroyed() || event.sender !== updateWindow.webContents) {
    throw new Error('更新窗口来源无效')
  }
}

function assertToastSender(event: IpcMainInvokeEvent): void {
  if (updateToast === undefined || updateToast.isDestroyed() || event.sender !== updateToast.webContents) {
    throw new Error('更新提醒来源无效')
  }
}

function installUpdateHandlers(): void {
  ipcMain.handle('workdsh:update-ready', (event) => {
    assertUpdateSender(event)
    return updateView
  })
  ipcMain.handle('workdsh:update-action', async (event, action: unknown) => {
    assertUpdateSender(event)
    if (typeof action !== 'string' || updater === undefined) return
    switch (action) {
      case 'download': void updater.download(); return
      case 'install': void updater.install(); return
      case 'upgrade':
        // 与提醒条的“重启升级”一致：先确认会重启，再开始下载安装。
        await confirmAndRestartUpgrade(updateWindow)
        return
      case 'cancel': void updater.cancel(); return
      case 'retry': void updater.retry(); return
      case 'check': void updater.check(true); return
      case 'dismiss':
        await updater.dismiss()
        updateWindow?.hide()
        return
      case 'close':
        // 关闭即隐藏；下载中关闭等同取消，避免用户以为取消了却在装完自动重启。
        if (updateView.phase !== 'installing') {
          if (updateView.mandatory !== true) cancelActiveDownload()
          updateWindow?.hide()
        }
        return
      default:
        return
    }
  })
  ipcMain.handle('workdsh:update-window', (event, action: unknown) => {
    assertUpdateSender(event)
    const page = updateWindow
    if (page === undefined || page.isDestroyed() || typeof action !== 'string') return false
    switch (action) {
      case 'minimize':
        page.minimize()
        break
      case 'maximize':
        if (page.isMaximized()) page.unmaximize()
        else page.maximize()
        break
      case 'close':
        // 强制更新不能只关掉提示；安装阶段窗口也不允许自行关闭。
        if (updateView.mandatory !== true && updateView.phase !== 'installing') {
          cancelActiveDownload()
          page.hide()
        }
        break
      default:
        break
    }
    return page.isMaximized()
  })
  ipcMain.handle('workdsh:update-toast-ready', (event) => {
    assertToastSender(event)
    return updateView
  })
  ipcMain.handle('workdsh:update-toast-action', async (event, action: unknown) => {
    assertToastSender(event)
    if (typeof action !== 'string' || updater === undefined) return
    switch (action) {
      case 'notes':
        showUpdateWindow()
        return
      case 'restart':
        await confirmAndRestartUpgrade()
        return
      case 'dismiss':
        await updater.dismiss()
        hideUpdateToast()
        return
      default:
        return
    }
  })
}

function checkForUpdatesManually(): void {
  if (updater === undefined) return
  lastAutoCheckAt = Date.now()
  // 有更新时只显示左下角提醒条；已最新或失败才用独立窗口告知。
  void updater.check(true).then(() => {
    if (updateView.phase === 'idle' || updateView.phase === 'error') showUpdateWindow()
  })
}

function scheduleUpdateChecks(minutes: number): void {
  const intervalMs = Math.max(5, minutes) * 60_000
  const jitter = (value: number): number => Math.round(value * (0.9 + Math.random() * 0.2))
  const tick = (): void => {
    if (updater === undefined) return
    lastAutoCheckAt = Date.now()
    void updater.check(false)
    setTimeout(tick, jitter(intervalMs))
  }
  // 启动即检查：强制更新必须在用户登录 / 进入工作区之前就拦下来。旧实现首个检查延后 30 秒，
  // 用户有充足时间完成登录并进入工作区，强制更新反而出现在“环境准备中”的过场页上。
  tick()
  powerMonitor.on('resume', () => {
    if (updater === undefined || Date.now() - lastAutoCheckAt < 5 * 60_000) return
    lastAutoCheckAt = Date.now()
    void updater.check(false)
  })
}

/**
 * 强制更新尚未装好时禁止进入工作区：旧版本不能继续使用。
 * 只拦截“已确认存在强制更新并在下载 / 安装”的阶段；下载失败（error）仍保留窗口与重试入口，
 * 避免一次网络故障把用户彻底锁在软件之外。
 */
function mandatoryUpdateBlocksEntry(): boolean {
  if (updateView.mandatory !== true) return false
  switch (updateView.phase) {
    case 'available':
    case 'downloading':
    case 'verifying':
    case 'ready':
    case 'installing':
      return true
    default:
      return false
  }
}

/** 更新前停止本机运行，但保留登录态与用户数据。 */
async function stopRuntimeForUpdate(): Promise<void> {
  account?.stopSync?.()
  await account?.authority?.close()
  account?.login.cancelRequests()
  if (enterprise !== undefined) {
    await enterprise.authority?.close()
    enterprise.login.cancelRequests()
  }
  const child = runtime
  if (child !== undefined) {
    updaterStoppedRuntimes.add(child)
    await stopOwnedProcess(child)
    if (runtime === child) {
      runtime = undefined
      runtimeStarting = false
    }
  }
}

/** 安装阶段进度进程的命令行参数：主程序退出后由它接管同一张进度页。 */
interface UpdateProgressRequest {
  readonly installer: string
  readonly version: string
  /** 进度页显示完成后写入的标记文件：主程序据此在交接时不留空白。 */
  readonly readyFlag: string
  /** 主程序更新窗口当前的位置与尺寸，交接后进度页停留在原处。 */
  readonly bounds?: { readonly x: number, readonly y: number, readonly width: number, readonly height: number }
}

function parseWindowBounds(value: string | undefined): UpdateProgressRequest['bounds'] {
  if (value === undefined || value.length === 0) return undefined
  const parts = value.split(',').map(part => Number.parseInt(part, 10))
  if (parts.length !== 4) return undefined
  const [x, y, width, height] = parts
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined
  return { x, y, width, height }
}

function updateProgressRequest(): UpdateProgressRequest | undefined {
  const flag = process.argv.find(argument => argument.startsWith('--update-progress='))
  if (flag === undefined) return undefined
  const installer = flag.slice('--update-progress='.length)
  if (installer.length === 0) return undefined
  const target = process.argv.find(argument => argument.startsWith('--update-target='))
  const ready = process.argv.find(argument => argument.startsWith('--update-ready='))
  const bounds = process.argv.find(argument => argument.startsWith('--update-bounds='))
  const parsedBounds = parseWindowBounds(bounds === undefined ? undefined : bounds.slice('--update-bounds='.length))
  return {
    installer,
    version: target === undefined ? '' : target.slice('--update-target='.length),
    readyFlag: ready === undefined ? '' : ready.slice('--update-ready='.length),
    ...(parsedBounds === undefined ? {} : { bounds: parsedBounds }),
  }
}

/** 等标记文件出现；超时返回 false，让主程序照常退出，不至于卡在安装页。 */
async function waitForMarker(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return true
    await new Promise(resolve => setTimeout(resolve, 60))
  }
  return false
}

/**
 * 安装阶段的“同一张进度页”：主程序先退出（文件才能被替换），由这个独立进程继续
 * 展示“正在安装更新”，静默跑完安装器后再一并退出，避免中途跳出 NSIS 安装界面。
 */
async function startUpdateProgressWindow(request: UpdateProgressRequest): Promise<void> {
  await app.whenReady()
  const view: UpdateView = {
    phase: 'installing',
    ...(request.version.length === 0 ? {} : { version: request.version }),
    currentVersion: '',
  }
  const page = new BrowserWindow({
    ...(request.bounds === undefined
      ? { width: UPDATE_WINDOW_WIDTH, height: updateWindowHeight('installing') }
      : request.bounds),
    frame: false,
    resizable: false,
    // 安装期间允许最小化，并且出现在任务栏：用户随时能把进度页找回来。
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#101216' : '#f6f8fb',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL('./update-preload.cjs', import.meta.url)),
    },
  })
  page.setMenuBarVisibility(false)
  ipcMain.handle('workdsh:update-ready', () => view)
  ipcMain.handle('workdsh:update-action', () => undefined)
  ipcMain.handle('workdsh:update-window', (_event, action: unknown) => {
    if (action === 'minimize' && !page.isDestroyed()) page.minimize()
    return false
  })
  try {
    await page.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(updateWindowHtml({ progressOnly: true })))
    if (page.isDestroyed()) return
    // 加载文档会覆盖标题，这里在加载完成后再设一次，任务栏显示的是安装进度。
    page.setTitle('警务助手 · 正在安装更新')
    page.webContents.send('workdsh:update-view', view)
    page.show()
    // 告诉主程序“进度页已经显示出来了”，它再关掉自己那张，避免闪一下再消失。
    if (request.readyFlag.length > 0) {
      try { writeFileSync(request.readyFlag, '1') } catch { /* 标记失败只会多一次窗口切换 */ }
    }
    // 等主程序完全退出，避免安装器认为应用仍在运行而先杀进程。
    await new Promise(resolve => setTimeout(resolve, 1500))
    await new Promise<void>(resolve => {
      // Linux 的 installer 是 install.sh 脚本：等它执行完（含提权 dpkg 与重新拉起应用）。
      // Windows 仍是 NSIS 安装器，需要 /S --updated 静默参数。
      const child = process.platform === 'linux'
        ? spawn('/bin/sh', [request.installer], { stdio: 'ignore' })
        : spawn(request.installer, ['/S', '--updated'], { stdio: 'ignore', windowsHide: true })
      child.once('error', () => resolve())
      child.once('exit', () => resolve())
    })
    // Linux 的 install.sh 在末尾已 nohup 拉起新版本，这里给新进程一点时间接管界面再退出进度页。
    if (process.platform === 'linux') await new Promise(resolve => setTimeout(resolve, 1500))
  } finally {
    if (!page.isDestroyed()) page.destroy()
    app.quit()
  }
}

/** Linux 升级重启后读取安装结果标记；失败时弹窗告知用户，避免静默停在旧版本。 */
function reportLinuxInstallStatus(): void {
  if (process.platform !== 'linux' || !app.isPackaged) return
  const statusFile = join(app.getPath('userData'), 'logs', 'install-status.json')
  if (!existsSync(statusFile)) return
  let ok = false
  let reason = 'unknown'
  let version = ''
  try {
    const parsed = JSON.parse(readFileSync(statusFile, 'utf8')) as { ok?: unknown, reason?: unknown, version?: unknown }
    ok = parsed.ok === true
    if (typeof parsed.reason === 'string') reason = parsed.reason
    if (typeof parsed.version === 'string') version = parsed.version
  } catch { /* 标记损坏时按失败处理 */ }
  try { rmSync(statusFile, { force: true }) } catch { /* 清理失败不影响提示 */ }
  if (ok) {
    const log = createDebugLog(join(app.getPath('userData'), 'logs'), 'update')
    log.write(`[${new Date().toISOString()}] linux install confirmed version=${version}\n`)
    return
  }
  const detail = reason === 'no-privilege'
    ? '安装程序未能获得管理员权限（需要 root、PolicyKit 授权或免密 sudo）。'
    : reason === 'dpkg-failed'
      ? 'dpkg 安装失败，可能是包名冲突、依赖缺失或磁盘空间不足。'
      : '安装过程异常中断。'
  void dialog.showMessageBox({
    type: 'error',
    title: '更新未成功',
    message: '新版本未能完成安装，当前仍为旧版本',
    detail: `${detail}\n\n详细日志：${join(app.getPath('userData'), 'logs', 'update-install.log')}`,
    buttons: ['知道了'],
    noLink: true,
  })
}

/** 安装阶段进度页的工作目录：必须是安装目录之外的副本，安装器才能覆盖 $INSTDIR。 */
const PROGRESS_HELPER_DIRECTORY = 'workdsh-update-progress-app'

function progressHelperDirectory(): string {
  return join(app.getPath('temp'), PROGRESS_HELPER_DIRECTORY)
}

/** 用系统命令删除目录：Electron 的 fs 把 app.asar 当目录，fs.rm 删除整棵副本会报 EPERM。 */
function removeDirectory(target: string): Promise<void> {
  return new Promise(resolve => {
    exec(`rd /s /q "${target}"`, { windowsHide: true }, () => resolve())
  })
}

/** 清掉上一次升级留下的进度页副本与缓存；新版本启动时调用（仅 Windows 使用 robocopy/rd 副本）。 */
async function cleanProgressHelper(): Promise<void> {
  if (process.platform !== 'win32') return
  const helperDirectory = progressHelperDirectory()
  const dataDirectory = join(app.getPath('temp'), 'workdsh-update-progress')
  if (existsSync(helperDirectory)) await removeDirectory(helperDirectory)
  if (existsSync(dataDirectory)) await removeDirectory(dataDirectory)
}

/**
 * 安装器要覆盖 $INSTDIR 下的 exe 与 app.asar，从安装目录启动的进度进程会把文件锁住，
 * 所以进度页必须来自副本。Electron 把 app.asar 当目录读，fs.cp 无法复制它；
 * 交给 robocopy 在系统层复制，并跳过 resources/workdsh-runtime（约 900MB）。
 */
function copyShellForProgress(installDirectory: string, helperDirectory: string, runtimeDirectory: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('robocopy', [
      installDirectory,
      helperDirectory,
      '/E',
      '/XD', runtimeDirectory,
      '/NFL', '/NDL', '/NJH', '/NJS', '/NP',
    ], { windowsHide: true })
    child.once('error', reject)
    // robocopy 以 0–7 表示成功（0 为无变化、1 为已复制），8 及以上才是失败。
    child.once('exit', code => {
      if (code !== null && code < 8) resolve()
      else reject(new Error(`无法准备更新进度页（robocopy ${String(code)}）`))
    })
  })
}

async function prepareProgressHelper(): Promise<string> {
  const installDirectory = dirname(process.resourcesPath)
  const helperDirectory = progressHelperDirectory()
  const runtimeDirectory = join(installDirectory, 'resources', 'workdsh-runtime')
  await cleanProgressHelper()
  try {
    await copyShellForProgress(installDirectory, helperDirectory, runtimeDirectory)
  } catch (error) {
    await cleanProgressHelper()
    throw error
  }
  return join(helperDirectory, basename(process.execPath))
}

async function installUpdate(candidate: UpdateCandidate, installerPath: string): Promise<void> {
  updaterInstalling = true
  updateLog?.write(`[${new Date().toISOString()}] install ${candidate.version}\n`)
  try {
    await stopRuntimeForUpdate()
    if (process.platform === 'darwin') {
      // macOS：解压校验后交给助手脚本，等本进程退出再原地替换 .app 并重新拉起。
      await launchMacInstaller({
        archivePath: installerPath,
        stagingDirectory: join(app.getPath('userData'), 'updates', 'staging', candidate.version),
        executablePath: app.getPath('exe'),
        pid: process.pid,
        logFile: join(app.getPath('userData'), 'logs', 'update-install.log'),
      })
      quitForUpdate()
      return
    }
    if (process.platform === 'linux') {
      // Linux：等本进程退出后由独立助手脚本提权执行 dpkg -i 并重新拉起应用。
      // 同时启动独立进度进程持续显示“正在安装更新”窗口，与 Windows 体验一致：
      // 主程序退出后进度页仍停留，直到 dpkg 安装完成、新版本拉起才自行退出。
      const statusFile = join(app.getPath('userData'), 'logs', 'install-status.json')
      const stagingDirectory = join(app.getPath('userData'), 'updates', 'staging', candidate.version)
      const installScript = await launchLinuxInstaller({
        debPath: installerPath,
        executablePath: app.getPath('exe'),
        pid: process.pid,
        stagingDirectory,
        logFile: join(app.getPath('userData'), 'logs', 'update-install.log'),
        statusFile,
        // install.sh 由进度助手进程在进度页显示后执行，避免重复执行两次。
        launch: false,
      })
      const helperUserData = join(app.getPath('temp'), 'workdsh-update-progress')
      const readyFlag = join(app.getPath('temp'), `workdsh-update-ready-${String(process.pid)}.flag`)
      try { rmSync(readyFlag, { force: true }) } catch { /* 旧标记删不掉不影响本次交接 */ }
      const bounds = updateWindow !== undefined && !updateWindow.isDestroyed() && !updateWindow.isMinimized()
        ? updateWindow.getBounds()
        : undefined
      const args = [
        `--user-data-dir=${helperUserData}`,
        `--update-progress=${installScript}`,
        `--update-target=${candidate.version}`,
        `--update-ready=${readyFlag}`,
        ...(bounds === undefined ? [] : [`--update-bounds=${bounds.x},${bounds.y},${bounds.width},${bounds.height}`]),
      ]
      const helper = spawn(process.execPath, args, { detached: true, stdio: 'ignore' })
      helper.unref()
      updateLog?.write(`[${new Date().toISOString()}] linux-helper-spawned ${String(helper.pid)}\n`)
      if (!await waitForMarker(readyFlag, 20_000)) {
        // 进度页未能启动：回退为独立执行安装脚本，仍保证升级能进行。
        updateLog?.write(`[${new Date().toISOString()}] linux-progress-timeout, direct-install\n`)
        const fallback = spawn('/bin/sh', [installScript], { detached: true, stdio: 'ignore' })
        fallback.unref()
      }
      try { rmSync(readyFlag, { force: true }) } catch { /* 标记清理失败无影响 */ }
      quitForUpdate()
      return
    }
    if (!await verifyWindowsInstaller(installerPath)) throw new Error('安装包不是有效的 Windows 安装程序')
    // 交给独立进度进程：它先展示同一张进度页，再静默运行安装器，装完自行退出。
    // 进度进程从安装目录之外的副本启动，避免锁住待覆盖的文件；
    // 独立 userData 目录，避免与主程序共用 Chromium 单例锁而无法显示窗口。
    const helperExecutable = app.isPackaged ? await prepareProgressHelper() : process.execPath
    const helperUserData = join(app.getPath('temp'), 'workdsh-update-progress')
    // 交接不闪：把当前进度页的位置/尺寸交给新进程，等它显示出来后再关掉本进程的窗口。
    const bounds = updateWindow !== undefined && !updateWindow.isDestroyed() && !updateWindow.isMinimized()
      ? updateWindow.getBounds()
      : undefined
    const readyFlag = join(app.getPath('temp'), `workdsh-update-ready-${String(process.pid)}.flag`)
    try { rmSync(readyFlag, { force: true }) } catch { /* 旧标记删不掉不影响本次交接 */ }
    const args = [
      `--user-data-dir=${helperUserData}`,
      `--update-progress=${installerPath}`,
      `--update-target=${candidate.version}`,
      `--update-ready=${readyFlag}`,
      ...(bounds === undefined ? [] : [`--update-bounds=${bounds.x},${bounds.y},${bounds.width},${bounds.height}`]),
    ]
    if (!app.isPackaged) args.unshift(app.getAppPath())
    // 不能加 windowsHide：它会让进度进程的首个窗口以隐藏状态创建，show() 也显示不出来。
    const helper = spawn(helperExecutable, args, { detached: true, stdio: 'ignore' })
    helper.unref()
    updateLog?.write(`[${new Date().toISOString()}] helper-spawned ${String(helper.pid)}\n`)
    await waitForMarker(readyFlag, 20_000)
    try { rmSync(readyFlag, { force: true }) } catch { /* 标记清理失败无影响 */ }
  } catch (error) {
    // 安装交接失败时本机 Host 已被主动停止：回到登录页，避免用户停在一个已停止的工作区。
    updaterInstalling = false
    void returnToLogin()
    throw error
  }
  // 进度页由独立进程接管：主程序只负责退出，由安装器覆盖文件后重新拉起应用。
  quitForUpdate()
}

/** 交接完成后关闭所有窗口并退出；安装器/助手进程负责重新拉起应用。 */
function quitForUpdate(): void {
  quitting = true
  for (const page of BrowserWindow.getAllWindows()) {
    if (!page.isDestroyed()) page.destroy()
  }
  app.quit()
}

function startUpdater(): void {
  // Windows x64 走 NSIS 静默升级；macOS 只在打包版本上启用原地替换，开发态不触碰自身应用；
  // Linux（麒麟 / 统信，arm64 与 c86/x64）打包版本走 deb 提权升级，同样只在打包态启用。
  const windows = process.platform === 'win32' && process.arch === 'x64'
  const macos = process.platform === 'darwin' && app.isPackaged
  const linux = process.platform === 'linux' && app.isPackaged
  if (!windows && !macos && !linux) return
  const config = loadConfig()
  if (!config.server.updateEnabled) return

  updateLog = createDebugLog(join(app.getPath('userData'), 'logs'), 'update')
  updater = new UpdateService({
    baseUrl: config.server.baseUrl,
    appId: config.server.appId,
    platform: process.platform,
    arch: process.arch,
    currentVersion: app.getVersion(),
    latestVersionPath: config.server.latestVersionPath,
    downloadDirectory: join(app.getPath('userData'), 'updates'),
    // net.fetch 复用 Chromium 网络栈：系统代理、证书库与内网自建 CA 都能生效。
    fetch: net.fetch as unknown as typeof fetch,
    onState: handleUpdateState,
    onInstall: installUpdate,
    onJournal: (event, detail) => updateLog?.write(`[${new Date().toISOString()}] ${event}${detail === undefined ? '' : ` ${detail}`}\n`),
    skippedVersion: readSkippedVersion,
    rememberSkipped: rememberSkippedVersion,
  })
  installUpdateHandlers()
  scheduleUpdateChecks(config.server.updateCheckIntervalMinutes)
  refreshTrayMenu()
}

/**
 * Chromium 会在页面出现可编辑元素时到 Google CDN 拉取拼写词典
 * (https://redirector.gvt1.com/edgedl/chrome/dict/...)。该域名在部分网络下不可达，
 * TLS 握手会被对端关闭 (net_error -100)，启动期因此出现重试停顿与报错刷屏。
 * 清空词典语言列表即不会发起该下载；仅设置 webPreferences.spellcheck: false 无法阻止。
 */
function disableSpellcheckDictionaryDownloads(page: BrowserWindow): void {
  page.webContents.session.setSpellCheckerLanguages([])
}

/** 解析 workdsh:// 窄通道的目标主机名；非该协议或无效 URL 一律返回 undefined。 */
function workdshCommand(target: string): string | undefined {
  if (!target.startsWith('workdsh://')) return undefined
  try { return new URL(target).hostname } catch { return undefined }
}

/**
 * 优先浏览器的启动命令：找到 Google Chrome 时返回拉起方式，否则返回 undefined，
 * 由系统默认浏览器接管。仅做存在性判断，不写注册表、不改用户默认浏览器设置。
 */
function chromeLauncher(): { command: string; args: readonly string[] } | undefined {
  if (process.platform === 'darwin') {
    const installed = ['/Applications/Google Chrome.app', join(app.getPath('home'), 'Applications/Google Chrome.app')].some(existsSync)
    // 用 open -a 走 LaunchServices，不直接执行 App 包内的二进制。
    return installed ? { command: 'open', args: ['-a', 'Google Chrome'] } : undefined
  }
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    const executable = roots
      .flatMap(root => (typeof root === 'string' && root ? [join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []))
      .find(existsSync)
    return executable ? { command: executable, args: [] } : undefined
  }
  const executable = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'].find(existsSync)
  return executable ? { command: executable, args: [] } : undefined
}

/**
 * 尝试用 Chrome 打开；没有安装、拉起失败或进程非正常退出时返回 false。
 * Chrome 是常驻应用，已运行时不会退出，因此超时后按成功处理。
 */
function openInChrome(target: string): Promise<boolean> {
  const launcher = chromeLauncher()
  if (!launcher) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    let settled = false
    const settle = (opened: boolean): void => { if (!settled) { settled = true; resolve(opened) } }
    try {
      const child = spawn(launcher.command, [...launcher.args, target], { detached: true, stdio: 'ignore' })
      child.unref()
      child.once('error', () => settle(false))
      child.once('exit', code => settle(code === 0))
      setTimeout(() => settle(true), 1500)
    } catch {
      resolve(false)
    }
  })
}

/** 系统浏览器不可用时的兜底：用独立的内置窗口加载同一地址，仍失败则给出可复制的链接。 */
function openInBuiltinWindow(target: string): void {
  try {
    const fallback = new BrowserWindow({
      width: 1180,
      height: 820,
      minWidth: 900,
      minHeight: 600,
      title: '后台管理系统',
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    // 内置窗口里再次弹出的链接仍交给外部浏览器，避免层层嵌套。
    fallback.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url)
      return { action: 'deny' }
    })
    void fallback.loadURL(target).catch(() => {
      dialog.showErrorBox('无法打开后台管理系统', `请手动复制以下链接到浏览器打开：\n${target}`)
      fallback.destroy()
    })
  } catch {
    dialog.showErrorBox('无法打开后台管理系统', `请手动复制以下链接到浏览器打开：\n${target}`)
  }
}

/**
 * 外部链接的打开顺序：已安装的 Google Chrome → 系统默认浏览器 → 内置窗口兜底。
 */
function openExternalWithFallback(target: string): void {
  void openInChrome(target).then(opened => {
    if (opened) return
    void shell.openExternal(target).catch(() => openInBuiltinWindow(target))
  })
}

/**
 * 等待主界面的工作台真正挂载：官方前端在插件加载完成前会显示「Loading plugins…」过场页，
 * 这里轮询该文案是否消失。检测失败或超时都直接返回，行为退回「加载完成即显示」。
 */
async function waitForWorkbenchMount(page: BrowserWindow, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && !page.isDestroyed()) {
    try {
      const loading = await page.webContents.executeJavaScript(
        "(() => { const body = document.body; return body ? body.innerText.includes('Loading plugins') : true; })()", true)
      if (loading === false) return
    } catch { return }
    await new Promise(resolve => setTimeout(resolve, 120))
  }
}

/**
 * 记录窗口的位置、尺寸与最大化状态，供下次启动恢复。
 * 拖动/缩放事件高频，做 400ms 防抖；最大化切换与关闭时立即落盘。
 */
function trackWindowState(page: BrowserWindow): void {
  const directory = app.getPath('userData')
  let timer: ReturnType<typeof setTimeout> | undefined
  const save = (): void => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined }
    if (page.isDestroyed()) return
    const maximized = page.isMaximized()
    // 最大化时记录还原尺寸：否则下次「还原」会得到一整块工作区，而不是用户原来的窗口大小。
    writeWindowState(directory, { bounds: maximized ? page.getNormalBounds() : page.getBounds(), maximized })
  }
  const schedule = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(save, 400)
    timer.unref?.()
  }
  page.on('resize', schedule)
  page.on('move', schedule)
  page.on('maximize', save)
  page.on('unmaximize', save)
  page.on('close', save)
  page.on('closed', () => { if (timer !== undefined) { clearTimeout(timer); timer = undefined } })
}

function openWindow(url: string, connection: DesktopConnection = { mode: 'personal' }, carrier = false, reveal = true, backgroundColor = '#111113'): void {
  const previous = window
  const previousEntrySurface = entrySurface
  const icon = fileURLToPath(new URL('../build/app-icon.png', import.meta.url))
  const firstWindow = previous === undefined || previous.isDestroyed()
  // 上一个窗口若最大化，新窗口沿用最大化状态；首次启动沿用上次退出前的状态，没有记录时默认最大化。
  const wasMaximized = !firstWindow && previous!.isMaximized()
  const saved = firstWindow ? readWindowState(app.getPath('userData')) : undefined
  const maximize = firstWindow ? saved?.maximized ?? true : wasMaximized
  // 入口页与工作台是两个窗口：切换时整体沿用上一个窗口的位置与尺寸（最大化时用还原尺寸），
  // 不能只复制位置再用固定宽高建窗，否则登录后窗口会变小。
  const bounds = firstWindow
    ? fitBoundsIntoWorkAreas(saved?.bounds ?? centerWindowBounds(screen.getPrimaryDisplay().workArea), screen.getAllDisplays().map(display => display.workArea))
      ?? centerWindowBounds(screen.getPrimaryDisplay().workArea)
    : wasMaximized ? previous!.getNormalBounds() : previous!.getBounds()
  window = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    title: '警务助手',
    icon,
    backgroundColor,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL(carrier ? './connection-preload.cjs' : './mini-assistant-observer-preload.cjs', import.meta.url)),
      ...(connectionPartition(connection) === undefined ? {} : { partition: connectionPartition(connection)! }),
    },
  })
  const page = window
  disableSpellcheckDictionaryDownloads(page)
  trackWindowState(page)
  // 页面层错误同样落盘：白屏、插件脚本报错、页面根本没加载出来时，这里是唯一现场。
  page.webContents.on('did-fail-load', (_event, code, description, target, isMainFrame) => {
    if (isMainFrame) recordCarrier('did-fail-load', `${code} ${description} ${target}`)
  })
  page.webContents.on('render-process-gone', (_event, details) => {
    let url = ''
    try { url = page.webContents.getURL() } catch { /* 已销毁 */ }
    recordCarrier('web-contents-gone', `${url}\n${safeJson(details)}`)
  })
  page.webContents.on('preload-error', (_event, path, error) => {
    recordCarrier('preload-error', `${path}\n${error.stack ?? error.message}`)
  })
  page.webContents.on('unresponsive', () => {
    let url = ''
    try { url = page.webContents.getURL() } catch { /* 已销毁 */ }
    recordCarrier('unresponsive', url)
  })
  page.webContents.on('console-message', details => {
    if (details.level !== 'error' && details.level !== 'warning') return
    // 过滤 KaTeX 排版警告，避免几十条无害噪声淹掉真正的错误。
    if (NOISY_CONSOLE.test(details.message)) return
    recordCarrier('console', `${details.level} ${details.sourceId}:${details.lineNumber} ${details.message}`)
  })
  entrySurface = carrier
  window.on('page-title-updated', event => {
    event.preventDefault()
    page.setTitle('警务助手')
  })
  if (connection.mode === 'enterprise') enterpriseWindows.add(page)
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://') || target.startsWith('http://')) openExternalWithFallback(target)
    return { action: 'deny' }
  })
  if (!carrier && account !== undefined) {
    // 工作台重开时旧悬浮窗可能仍连着旧 Host：先收掉，托盘入口保留，用户可重新打开。
    closeMiniAssistantWindow('workbench-open', recordCarrier)
    miniAssistantWorkbenchUrl = url
    refreshTrayMenu()
    showMiniAssistantBallIfEnabled()
  }
  if (!carrier) {
    const origin = new URL(url).origin
    page.webContents.on('will-navigate', (event, target) => {
      if (target === 'workdsh://entry' && window === page && !switching) {
        event.preventDefault()
        if (!enterprisePluginAvailable()) { dialog.showErrorBox('企业插件不可用', '请先安装兼容的企业账号插件。'); return }
        void returnToLogin()
        return
      }
      // 工作台账号菜单的「检查更新」：沿用 workdsh:// 窄通道，不往官方页面注入任何桥。
      if (workdshCommand(target) === 'check-update') {
        event.preventDefault()
        if (window === page) checkForUpdatesManually()
        return
      }
      // 账号菜单的「下载运行日志」：同样走窄通道，由载体直接收集载体 + Host 日志。
      if (workdshCommand(target) === 'runtime-logs') {
        event.preventDefault()
        if (window === page) void exportRuntimeLogs()
        return
      }
      try { if (new URL(target).origin === origin) return } catch { /* invalid navigation is refused */ }
      event.preventDefault()
    })
  }
  void page.loadURL(url).then(() => {
    if (page.isDestroyed()) return
    /** 显示新窗口并收尾（迁移更新窗口、销毁入口窗口）。 */
    const revealPage = () => {
      if (page.isDestroyed()) return
      // 先收掉入口窗口再显示主界面：两个同屏窗口叠加时 macOS 会做一次焦点/层级切换，
      // 看起来就是过场之后闪一下；先销毁旧窗口可以避免这次切换。
      if (previous && !previous.isDestroyed()) {
        // 强制更新窗口是入口窗口的模态子窗口：父窗口销毁会把它一并带走，用户就绕过了强制更新。
        // 换主界面窗口之前先把父窗口迁移到新窗口，更新窗口与模态拦截都保留。
        let migrated = true
        if (updateWindow !== undefined && !updateWindow.isDestroyed() && updateWindow.getParentWindow() === previous) {
          try { updateWindow.setParentWindow(page) } catch { migrated = false }
        }
        previous.destroy()
        // 迁移失败时更新窗口会随父窗口一起销毁：按当前状态重建，不能让强制更新在换窗时消失。
        if (!migrated && mandatoryUpdateBlocksEntry()) showUpdateWindow()
      }
      if (reveal) {
        if (carrier) markStartup('入口页面已显示')
        else {
          markStartup(loginStartedAt === undefined
            ? '工作台窗口已显示（主界面就绪）'
            : `工作台窗口已显示（登录到主界面总耗时 ${Date.now() - loginStartedAt}ms）`)
          loginStartedAt = undefined
        }
        // 窗口全程 show:false，先最大化再显示：既拿到真正的最大化状态（标题栏按钮、任务栏行为），
        // 也不会出现可见的缩放跳变。
        if (maximize) page.maximize()
        page.show()
      }
    }
    // 主界面在插件加载完成前会先显示官方的「Loading plugins…」过场页；入口窗口继续挡在前面，
    // 等主界面的工作台真正挂载后再切，避免过场动画之后又闪一次加载页。
    if (carrier) revealPage()
    else void waitForWorkbenchMount(page).then(() => {
      revealPage()
      // 兜底：账号模式下工作台必须能读到登录账号。Host 侧身份插件缺失（/api/auth/me 404）时
      // 界面不会报错，只会悄悄退化成「只有设置、没有退出入口」，用户就再也退不出去；
      // 这里在挂载完成后持续探测，连续读不到账号信息就退回登录页。
      if (page.isDestroyed() || account === undefined || enterprise !== undefined) return
      account.stopProbe?.()
      account.stopProbe = startAccountProbe(page)
    })
  }).catch((error: unknown) => {
    // 失败原因是区分「本地服务未就绪」「端口/进程冲突」「被安全软件拦截」的唯一线索，
    // 必须随提示一起给出。失败 URL 带一次性 token，展示前先抹掉。
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\?token=[^\s']+/gu, '?token=[redacted]')
    // ERR_ABORTED(-3) 不是加载失败：它表示这次导航被同一窗口的后一次导航取代（过场页还没加载完就切到
    // 登录页／工作区页），或窗口已被用户关闭。此时该窗口的内容以后一次导航为准，既不销毁窗口，
    // 也不能退回入口页——旧实现把这种取代当成"工作区打不开"，首次启动即弹错并拆掉整个流程。
    if (/ERR_ABORTED\s*\(-3\)/u.test(reason)) {
      process.stderr.write(`[startup] 页面导航被后一次导航取代，忽略：${reason}\n`)
      return
    }
    // 入口页（登录页 / 过场页）是内嵌 base64 logo 的 data: URL，编码后极长；超时后
    // returnToLogin 与过场页争用同一窗口时，Chromium 会以 ERR_FAILED(-2) 拒绝这次导航。
    // 这不是「工作区打不开」：不弹错、不销毁窗口，把同一份 HTML 落到本地文件再加载。
    if (url.startsWith('data:text/html')) {
      try {
        const html = decodeURIComponent(url.slice(url.indexOf(',') + 1))
        const directory = join(app.getPath('userData'), 'entry-pages')
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        // 多个入口面（登录页 / 过场页 / 企业门户）共用这条兜底：每次用唯一文件名，
        // 避免并发双失败时互相覆盖，加载到错的入口页；同时清掉历史残留的旧兜底文件。
        try {
          for (const stale of readdirSync(directory)) {
            if (stale.startsWith('entry-') && stale.endsWith('.html')) rmSync(join(directory, stale), { force: true })
          }
        } catch { /* 清理失败不影响本次兜底 */ }
        const file = join(directory, `entry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`)
        writeFileSync(file, html, { mode: 0o600 })
        if (!page.isDestroyed()) void page.loadFile(file).catch(fallbackError => {
          process.stderr.write(`[startup] 入口页本地文件重试仍失败：${String(fallbackError)}\n`)
        })
        process.stderr.write(`[startup] 入口页 data URL 加载失败，已改用本地文件重试：${reason.slice(0, 160)}\n`)
        return
      } catch (fallbackError) {
        process.stderr.write(`[startup] 入口页本地文件兜底失败：${String(fallbackError)}\n`)
      }
    }
    if (!page.isDestroyed()) page.destroy()
    if (previous && !previous.isDestroyed()) { window = previous; entrySurface = previousEntrySurface }
    dialog.showErrorBox('无法打开工作区', `请检查企业地址、网络或本地运行状态。\n\n${reason}`)
    if (runtime) void returnToLogin()
  })
  page.on('closed', () => { enterpriseWindows.delete(page); if (window === page) window = undefined })
  // 点叉号不再直接退出：交给关闭确认弹窗（隐藏到托盘 / 退出软件）。真正的退出/切换流程不受影响。
  page.on('close', event => {
    if (quitting || switching || updaterInstalling) return
    event.preventDefault()
    void resolveCloseRequest(page)
  })
}

/**
 * 载体之外注入的 Node 预加载钩子（例如沙箱运行时的 broker shim）不能进宿主：
 * 它会接管 fs，把每次 open/readdir 转成 IPC 请求，扫描会话目录时就会 EMFILE /
 * 队列打满，`@deepseek-ai/dsh-workspace` 激活失败，依赖它的 session-controller、
 * workspace-controller 全部停在 pending —— 前端拿不到会话就是「暂无会话」。
 */
const FOREIGN_NODE_PRELOAD = /sandbox-center-runtime-kit|node-language-shim|brokered-fs-shim|codebuddy/iu

/** 宿主可用的 NODE_OPTIONS：保留证书信任等常规开关，剔除上面那类外部预加载。 */
function hostNodeOptions(preload: string | undefined): string {
  const inherited = (process.env.NODE_OPTIONS ?? '').split(/\s+/).filter(Boolean)
  const kept = inherited.filter(token => !FOREIGN_NODE_PRELOAD.test(token))
  if (kept.length !== inherited.length) {
    process.stderr.write('[startup] 已剔除宿主 NODE_OPTIONS 中的外部 Node 预加载钩子\n')
  }
  return ['--use-system-ca', ...hostDiagnosticsNodeOptions(preload), ...kept].join(' ')
}

/**
 * 宿主启动命令：macOS / Linux 下先用 sh 抬一次 fd 软上限再 `exec` 原进程。
 * 打包应用从 Finder 启动时继承的是 launchd 的 maxfiles 软限制（常见 256），
 * 而启动阶段要并发扫描所有会话目录，fd 不够会 EMFILE 直接打断 workspace 激活；
 * `exec` 之后 pid 不变，进程跟踪与信号处理都不受影响。Windows 保持原样。
 */
function hostLaunchCommand(executable: string, args: readonly string[]): { command: string, args: string[] } {
  if (process.platform === 'win32') return { command: executable, args: [...args] }
  const script = 'if [ "$(ulimit -n)" -lt 65535 ] 2>/dev/null; then ulimit -n 65535 2>/dev/null || true; fi; exec "$0" "$@"'
  return { command: '/bin/sh', args: ['-c', script, executable, ...args] }
}

function runtimeEnvironment(home: string): NodeJS.ProcessEnv {
  const inherited = enterprise ? enterpriseEnvironment(enterprise.root, bundledNodeExecutable(), process.env) : process.env
  return {
    ...inherited,
    // WorkDSH 定制：把随包 Python 目录放在 PATH 最前。
    // Office 技能要求用随包解释器（load_workspace_dependencies 返回的 python.exe），但工作区里的
    // Office 命令是按 `python` 这种名字执行的：PATH 里没有随包 Python 时，Windows 会命中
    // 「应用执行别名」——%LOCALAPPDATA%\Microsoft\WindowsApps\python.exe 实际是
    // AppInstallerPythonRedirector.exe（打开商店的转发器）。隔离内网上它无法初始化，
    // 直接弹出「AppInstallerPythonRedirector.exe - 应用程序无法正常启动(0xc0000142)」。
    // 前置随包目录后，`python` 命令稳定命中随包解释器，不再经过商店转发器。
    PATH: [join(bundledPrimaryRuntime(), 'dependencies', 'python'), inherited.PATH]
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .join(process.platform === 'win32' ? ';' : ':'),
    DSH_HOME: home,
    DSH_AGENTS_HOME: enterprise ? join(enterprise.root, 'agents') : join(home, 'agents'),
    DSH_BUNDLED_PRIMARY_RUNTIME: bundledPrimaryRuntime(),
    DSH_ELECTRON_EXECUTABLE: process.execPath,
    // 调试开关（workdsh-app.json 的 environment）：dev 时 Host 侧把出站 HTTP 请求与响应
    // 写入 WORKDSH_LOG_DIR；prod 下 Host 不产生这些日志。读取失败按 prod 处理。
    WORKDSH_ENVIRONMENT: debugEnvironment(),
    WORKDSH_LOG_DIR: debugLogDirectory(),
    // 客户端身份：反馈上报等后台接口按客户端维度归档，Host 侧读这两个变量。
    WORKDSH_APP_ID: carrierAppId(),
    WORKDSH_APP_VERSION: app.getVersion(),
    // 打包态标记：Host 侧据此启用内置资产完整性校验；开发态跳过，避免本地改技能被误判。
    // 使用进程环境而非可改动的配置文件，不能让用户通过改配置绕过或伪造。
    // 只能用 process.defaultApp 判断：开发态（Electron 二进制 + app 目录）下 app.isPackaged
    // 也会报成 true，误开校验会让随包技能卡片显示「技能文件或安装清单缺失」。
    WORKDSH_PACKAGED: process.defaultApp ? '0' : '1',
    // 客户端自带技能（随包文件技能 + 官方运行时技能）的基线与原始副本：
    // 基线随安装包资源发布，不依赖用户数据目录里的清单，也不依赖技能市场。
    WORKDSH_PROFILE_ROOT: join(home, 'profiles', 'workdsh'),
    WORKDSH_CLIENT_SKILLS_BASELINE: join(bundledProfileDirectory(), 'workdsh-client-skills.json'),
    WORKDSH_CLIENT_SKILLS_PRISTINE: join(bundledProfileDirectory(), 'workdsh-client-skills-pristine'),
    // A packaged carrier embeds the WorkDSH entry point, but a development
    // Electron binary needs the app directory as the worker's first argument.
    // 这里只能用 process.defaultApp 判断：当前 Electron 在开发态（二进制 + app 目录）
    // 也会把 app.isPackaged 报成 true，用它判断会漏掉 app 目录，浏览器 worker 便以裸
    // Electron 启动，弹出官方的默认欢迎窗口（标题为 Electron 的那个窗口）。
    WORKDSH_ELECTRON_APP: process.defaultApp ? app.getAppPath() : undefined,
    // WorkDSH 定制：注入随包交付的模型访问凭据（安装包 Resources 下的 model-credentials.json）。
    // 载体不再预置模型或默认模型，这些变量只供用户自建 provider 的 apiKeyEnv 引用时使用。
    // 仅个人工作区注入：企业运行的模型配置由企业侧提供，载体不代注入（enterpriseEnvironment 走白名单）。
    // 启动环境显式提供的同名变量优先，文件值只作兜底（见 readModelCredentials）。
    ...(enterprise ? {} : readModelCredentials(process.resourcesPath ?? '', process.env)),
    // 页面分析会话登记文件：Host 侧只向页面分析面板自动注入页面分析技能。
    WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE: pageAnalysisSessionsFile(),
    ELECTRON_RUN_AS_NODE: undefined,
    // WorkDSH 定制：让载体打包的 Node 信任系统证书库（--use-system-ca）。
    // 环境对 GitHub 系域名做 TLS 拦截，Node 默认只信内置 CA 导致安装插件时
    // fetch 报 UNABLE_TO_VERIFY_LEAF_SIGNATURE（前端只见 "fetch failed"）。
    // 其余继承选项原样保留，但外部预加载钩子会被剔除（见 hostNodeOptions）。
    NODE_OPTIONS: hostNodeOptions(prepareHostDiagnostics(debugLogDirectory())),
  }
}

async function officialCommand(home: string, args: string[], timeoutMs = 240_000): Promise<void> {
  const executable = bundledNodeExecutable()
  const launcher = officialLauncher(bundledProfileDirectory(), home, executable, join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'))
  await runOfficialCommand({ executable, launcher, args, home, env: runtimeEnvironment(home), timeoutMs,
    logDirectory: join(app.getPath('userData'), 'logs'), cancelled: () => quitRequested,
    onProcess: child => { installer = child },
  })
}

async function prepareProfile(home: string, onLoading?: (message: string, index: number) => Promise<void> | void): Promise<{ profile: string, existingHome: boolean }> {
  markStartup('prepareProfile 开始（物化运行时 Profile）')
  // Capture this before materialization creates the new Home's Profile files.
  const existingHome = [join(home, 'profiles', PROFILE_NAME, 'package.json'), join(home, 'profiles', PROFILE_NAME, 'cordis.yml'), join(home, 'cordis.yml'), join(home, '.workdsh-host.mjs')].some(existsSync)
  const source = bundledProfileDirectory()
  const result = materializeRuntimeProfile(source, home)
  markStartup(result.changed ? 'prepareProfile：依赖有变化，需要安装/更新' : 'prepareProfile：依赖无变化，无需安装')
  if (result.changed) {
    const entry = window
    if (entry && !entry.isDestroyed()) {
      if (onLoading) await onLoading('正在更新工作区插件依赖', 2)
      else await entry.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml('正在更新工作区插件依赖')))
    }
    await officialCommand(home, ['plugin', '--profile', PROFILE_NAME, 'install'])
    markProfileUpdated(source, result.profile)
    markStartup('插件依赖安装完成')
    if (entry && !entry.isDestroyed()) {
      if (onLoading) await onLoading(enterprise ? '正在启动企业工作区' : '正在启动个人工作区', 3)
      else await entry.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml(enterprise ? '正在启动企业工作区' : '正在启动个人工作区')))
    }
  }
  officialLauncher(source, home, bundledNodeExecutable(), join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'))
  return { profile: result.profile, existingHome }
}

function rememberCommandSpace(home?: string): void {
  const active = home
    ? { mode: enterprise ? 'enterprise' as const : (account ? 'account' as const : 'personal' as const), home, ...(enterprise ? { root: enterprise.root } : {}),
        label: enterprise ? `${enterprise.login.actor.organizationName ?? '企业'} / ${enterprise.login.actor.displayName}` : (account ? `${account.login.user.displayName}（账号）` : '个人工作区') }
    : undefined
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(join(app.getPath('userData'), 'command-context.json'), JSON.stringify({ personalHome: runtimeHome(), active }), { mode: 0o600 })
}

/**
 * 把载体配置里的 MCP / 技能市场接口路径与本机包安装参数作为补丁层交给对应插件（缺配置时它们用内置默认值）。
 * 配置读取失败不阻断工作区启动：账号流程在启动前已读取并校验过同一份配置，这里退化为内置默认值。
 */
function marketPatchLayers(home: string, modelStateDir?: string, assetGateStateDir?: string, assetGatePolicyDir?: string): string[] {
  try {
    const config = loadConfig()
    const server = config.server
    const connector = desktopConnectorMarketPatch(home, server, { node: bundledNodeExecutable(), pnpm: join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs') })
    const skill = desktopSkillMarketPatch(home, server)
    const accountSso = desktopAccountSsoPatch(home, server)
    const prompt = desktopPromptPatch(home, server)
    const knowledge = desktopKnowledgePatch(home, server)
    const model = desktopModelMarketPatch(home, server, modelStateDir)
    const expert = desktopExpertMarketPatch(home, server)
    const assetGate = desktopAssetGatePatch(home, server, assetGateStateDir, assetGatePolicyDir)
    const cloudLibrary = desktopCloudLibraryPatch(home, server, account?.login.showUploadButton === true)
    return [connector, skill, accountSso, prompt, knowledge, model, expert, assetGate, cloudLibrary].filter((patch): patch is string => patch !== undefined)
  } catch (error) {
    process.stderr.write(`[startup] 市场接口路径与本机包安装配置未注入，插件将使用内置默认值：${error instanceof Error ? error.message : String(error)}\n`)
    return []
  }
}

/** 默认模型首次处理的最长等待：超时直接放行，剩余补齐在后台完成。 */
const MODEL_DEFAULTS_WAIT_MS = 15_000

/**
 * 首次登录时等模型市场把默认模型装好再进入主界面，省去用户手动安装。
 * 已完成过的账号（标记文件已存在）、未按账号启动（没有 stateDir）都不等待；超时或启动被取消同样放行。
 */
function waitModelDefaults(stateDir: string | undefined, cancelled: () => boolean): Promise<void> {
  if (!stateDir) return Promise.resolve()
  const marker = join(stateDir, 'defaults-ready.json')
  if (existsSync(marker)) return Promise.resolve()
  return new Promise(resolve => {
    const deadline = Date.now() + MODEL_DEFAULTS_WAIT_MS
    const timer = setInterval(() => {
      if (existsSync(marker) || cancelled()) {
        clearInterval(timer)
        resolve()
        return
      }
      if (Date.now() < deadline) return
      // 超时兜底：写入标记，插件没装好时也不会每次启动都等满超时；插件随后完成会用真实标记覆盖。
      try {
        mkdirSync(stateDir, { recursive: true, mode: 0o700 })
        writeFileSync(marker, JSON.stringify({ version: 1, completedAt: new Date().toISOString(), timedOut: true }, null, 2) + '\n', { mode: 0o600 })
      } catch {}
      clearInterval(timer)
      resolve()
    }, 250)
    timer.unref?.()
  })
}

/** 最近一次 Host 启动的诊断输出（脱敏后）：账号探针失败时用来给出真实原因，而不是只报「身份插件未加载」。 */
let lastRuntimeDiagnostic = ''

async function startRuntime(home: string, connection: DesktopConnection, patches: string[] = [], existingHome = false, onReady?: () => void, modelStateDir?: string, assetGateStateDir?: string, assetGatePolicyDir?: string, attempt = 0): Promise<void> {
  rememberCommandSpace(home)
  if (quitRequested) throw new Error('启动已取消')
  // 退出登录的进程树回收在后台收尾：拉起新 Host 前必须等它结束，否则旧 Host 仍占着
  // Home 记录的地址，端口探测会把「刚刚退出」误判成「被其它应用占用」而拒绝启动。
  await awaitPendingRuntimeStop()
  if (quitRequested) throw new Error('启动已取消')
  const executable = bundledNodeExecutable()
  if (!existsSync(executable)) throw new Error(`Bundled Node.js runtime is missing: ${executable}`)
  const basePatch = join(bundledProfileDirectory(), 'cordis.patch.yml')
  // 兜底回收必须早于端口探测：上次被强杀（任务管理器 / 系统终止）遗留的 Host 仍占着
  // Home 记录的地址时，端口检查会判定“被其它应用占用”而直接拒绝启动，看起来就是永远卡在过场页。
  reclaimOrphanedToolProcesses(join(home, '.workdsh-host.mjs'))
  // 上一轮异常退出/外部工具可能留下凭据的 .bak、.tmp 或死锁；先隔离再拉起 Host，
  // 用户不必手工清 dsh-home，残留文件也不会一直堆积。
  const residue = quarantineCredentialsResidue(home)
  if (residue.length > 0) process.stderr.write(`[startup] 凭据目录残留已隔离：${residue.join('、')}\n`)
  // 会话状态预检：超长会话/病态投影缓存会让官方 Host 在恢复时栈溢出并致命退出。
  // 这里只搬可重建的缓存、只记录超长会话现场，绝不删除用户数据；失败也不阻断启动。
  const preflight = runSessionPreflight(home, { relocate: sessionPreflightEnabled() })
  const preflightLine = sessionPreflightSummary(preflight)
  if (preflightLine !== undefined) {
    // 打包应用没有终端：预检做了什么必须同时进载体日志，否则现场只能看到“启动慢”。
    process.stderr.write(`[startup] ${preflightLine}\n`)
    recordCarrier('session-preflight', preflightLine)
  }
  // upstream 的端口管理：把空闲端口作为补丁层交给官方 Web 内核，替代原来的 --port 0。
  const port = await prepareRuntimePort(home, [join(home, 'profiles', PROFILE_NAME, 'cordis.yml'), join(home, 'profiles', PROFILE_NAME, 'cordis.patch.yml'), join(home, 'cordis.yml'), join(home, 'cordis.patch.yml'), ...patches], { existingHome })
  if (quitRequested) throw new Error('启动已取消')
  const layers = [...(existsSync(basePatch) ? [basePatch] : []), ...patches, ...marketPatchLayers(home, modelStateDir, assetGateStateDir, assetGatePolicyDir), ...(port.managed ? [port.patch] : [])]
  const launcher = officialHostLauncher(bundledProfileDirectory(), home, executable, join(bundledPrimaryRuntime(), 'dependencies', 'pnpm', 'bin', 'pnpm.cjs'), layers)
  const hostSpawnedAt = Date.now()
  const host = hostLaunchCommand(executable, hostNodeArguments(launcher))
  const child = spawn(host.command, host.args, {
    env: runtimeEnvironment(home),
    cwd: enterprise ? join(enterprise.root, 'workspace') : home,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  trackOwnedProcess(child, hostSpawnedAt)
  runtime = child
  runtimeStarting = true
  markStartup('DSH Host 进程已拉起（等待就绪）')
  let ready = false
  // 就绪标记缓冲：不受 switching / runtime 归属影响，stdout 与 stderr 都累积，且不脱敏
  // （URL 里的 token 要原样交给 openWindow）。官方 dsh web 广播依赖 loader.await() 与
  // auditStartupEntries()：插件 pending 时它可能被推迟到超时之后，甚至被 .catch(() => {}) 吞掉。
  // 旧实现只在 consume 里、且必须先过 switching 门控才累积输出，于是「Host 其实已经起来了」
  // 会被误判成「官方 DSH 尚未就绪」；超时后又留下一个仍在占用句柄的 Host，形成恶性循环。
  let output = ''
  /** 就绪超时由载体主动停止 Host，区别于运行中崩溃，避免 exit 回调再弹一次「本机运行已停止」。 */
  let startupTimedOut = false
  /** 已广播 dsh web 但关键插件未激活：判定为「假就绪」，主动停止并重启一次，避免打开工作台后死循环。 */
  let startupIncomplete = false
  // Host 的原始输出始终落到 userData/logs：打包应用没有终端，官方插件记录的真实错误原因
  // （例如插件导入失败、MCP 连接失败的 warn）原本完全看不到。
  // 原始输出里含启动令牌这类明文，落盘前按既有规则脱敏；redactor 按行缓冲，避免 token 被分片割裂。
  const hostOutputLog: DebugLog | undefined = createDebugLog(debugLogDirectory(), 'host-output')
  const writeHostOutput = (text: string): void => { hostOutputLog?.write(text) }
  const stdoutFileRedactor = createRuntimeOutputRedactor(writeHostOutput)
  const stderrFileRedactor = createRuntimeOutputRedactor(writeHostOutput)
  let diagnosticOutput = ''
  const recordOutput = (safe: string): void => {
    diagnosticOutput = `${diagnosticOutput}${safe}`.slice(-16_384)
    lastRuntimeDiagnostic = diagnosticOutput
    process.stderr.write(safe)
  }
  const stdoutRedactor = createRuntimeOutputRedactor(recordOutput)
  const stderrRedactor = createRuntimeOutputRedactor(recordOutput)
  /** 就绪后要做的唯一一件事，供即时识别与超时兜底复用。 */
  const completeReady = (url: string, late = false): void => {
    if (ready || runtime !== child) return
    // 「假就绪」：官方 dsh web 广播只说明 Web 内核起来了，不代表账号身份插件已激活。现场日志里
    // Host 明确写着「N entries did not activate / workdsh-account-desktop: EMFILE」，此时
    // /api/auth/me 必然读不到，打开工作台只会在约 25 秒后被账号探针弹「账号信息不可用」并
    // 退回登录页；而重新登录又拉起一个同样 EMFILE 的 Host，形成反反复复的死循环。
    // 只在账号模式、首次启动且确属句柄耗尽时自愈一次，其它原因保持原行为，避免掩盖真正的插件故障。
    if (account !== undefined && enterprise === undefined && isIncompleteAccountStartup(diagnosticOutput, attempt)) {
      startupIncomplete = true
      const reason = identityActivationFailure(diagnosticOutput) ?? '账号身份插件未激活'
      process.stderr.write(`[startup] 启动不完整：${reason}；停止本机进程并重启一次\n`)
      recordCarrier('startup', `启动不完整（账号身份插件未激活），停止并重启一次：${reason}`)
      terminateOwnedProcessImmediately(child)
      if (runtime === child) { runtime = undefined; runtimeStarting = false }
      void retryStartupAfterHandleExhaustion(diagnosticOutput, attempt, () => startRuntime(
        home, connection, patches, existingHome, onReady, modelStateDir, assetGateStateDir, assetGatePolicyDir, attempt + 1,
      ).catch(error => {
        process.stderr.write(`[startup] 启动不完整后的重启失败：${error instanceof Error ? error.message : String(error)}\n`)
        if (!quitting && !switching) {
          dialog.showErrorBox('启动失败', `${reason}\n\n重启本机运行时失败，请退出软件、结束残留进程后重试，并导出运行日志反馈。`)
          void returnToLogin()
        }
      }), { log: line => process.stderr.write(`${line}\n`) })
      return
    }
    ready = true
    runtimeStarting = false
    if (attempt > 0) process.stderr.write(`[startup] 句柄耗尽重试成功：第 ${attempt + 1} 次启动已就绪\n`)
    markStartup(`DSH 已就绪，开始打开主界面（主机启动 ${Date.now() - hostSpawnedAt}ms）${late ? '（超时前兜底识别）' : ''}`)
    onReady?.()
    // 首次登录：过场页继续覆盖这段时间，等默认模型装好再换成主界面；日常启动标记已存在，直接放行。
    void waitModelDefaults(modelStateDir, () => quitRequested || switching || runtime !== child).then(() => {
      if (quitRequested || switching || runtime !== child) return
      // 工作台界面是浅色：窗口背景必须同为白色，否则首帧会先闪一下深色底。
      openWindow(url, connection, false, true, LIGHT_ENTRY_BACKGROUND)
    })
  }
  const consume = (chunk: Buffer): void => {
    const text = chunk.toString('utf8')
    stdoutFileRedactor.push(chunk)
    stdoutRedactor.push(chunk)
    // 先无条件累积：switching 只应推迟「打开主界面」，不应吞掉就绪标记本身。
    if (!ready && runtime === child) output = `${output}${text}`.slice(-16_384)
    if (ready || switching || runtime !== child) return
    const url = findDshReadyUrl(output)
    if (url !== undefined) completeReady(url)
  }
  const failureDetail = (code: number | null, cleanupFailed = false): string => {
    const detail = [!ready ? runtimePortConflict(port, diagnosticOutput) : undefined, runtimeFailureDetail(ready, code, diagnosticOutput, cleanupFailed)].filter(Boolean).join('\n\n')
    try {
      const directory = join(app.getPath('userData'), 'logs')
      mkdirSync(directory, { recursive: true })
      const path = join(directory, startupFailureLogName(attempt))
      writeFileSync(path, runtimeFailureLog(ready, code, diagnosticOutput, cleanupFailed, attempt), { mode: 0o600 })
      // 新记录写入后立刻执行一次限额清理，避免下次启动前短暂超过 50 份。
      pruneDailyLogs()
      return `${detail}\n\n错误记录：${path}`
    } catch { return detail }
  }
  child.stdout.on('data', consume)
  child.stderr.on('data', chunk => {
    stderrFileRedactor.push(chunk)
    stderrRedactor.push(chunk)
    // 官方部分诊断（含 dsh web 的兜底输出路径）可能落在 stderr，一并纳入就绪匹配。
    if (!ready && runtime === child) output = `${output}${chunk.toString('utf8')}`.slice(-16_384)
  })
  child.stdout.once('end', () => { stdoutFileRedactor.end(); stdoutRedactor.end() })
  child.stderr.once('end', () => { stderrFileRedactor.end(); stderrRedactor.end() })
  child.once('error', cause => {
    if (!quitting && runtime === child) { dialog.showErrorBox('启动失败', redactRuntimeOutput(cause.message)); void returnToLogin() }
  })
  child.once('exit', code => {
    // 就绪超时 / 假就绪都由载体主动停止 Host：不要再当成运行中崩溃弹第二次「本机运行已停止」，
    // 也不要在 exit 回调里再触发一次重启（假就绪的重试已在 completeReady 中发起）。
    if (startupTimedOut || startupIncomplete) {
      if (runtime === child) { runtime = undefined; runtimeStarting = false }
      return
    }
    if (runtime !== child) return
    const handleExit = (cleanupFailed: boolean): void => {
      if (runtime === child) { runtime = undefined; runtimeStarting = false }
      if (quitting || switching || updaterInstalling || updaterStoppedRuntimes.has(child)) return
      const report = (): void => {
        if (attempt > 0) process.stderr.write(`[startup] 句柄耗尽重试仍失败（第 ${attempt + 1} 次）；两次失败记录已分别保存\n`)
        dialog.showErrorBox('本机运行已停止', failureDetail(code, cleanupFailed))
        void returnToLogin()
      }
      if (ready) {
        // 就绪后退出＝运行中崩溃（长会话恢复、代理/调用链过深导致的 RangeError 等）。
        // 先把现场写成独立记录，再按预算自动重启：一次异步异常不该让整台机器停用，
        // 重启后客户端会按官方会话状态恢复对话，用户只看到界面重新加载。
        crashRecords += 1
        let crashLogPath: string | undefined
        const decision = planRuntimeRestart(Date.now() - hostSpawnedAt, runtimeRestarts)
        try {
          const directory = join(app.getPath('userData'), 'logs')
          mkdirSync(directory, { recursive: true })
          crashLogPath = join(directory, runtimeCrashLogName(crashRecords))
          writeFileSync(crashLogPath, runtimeCrashLog(code, diagnosticOutput, crashRecords, decision === 'give-up' ? runtimeRestarts : decision.restart, RUNTIME_RESTART_LIMIT), { mode: 0o600 })
          // 新记录写入后立刻执行一次限额清理，避免下次启动前短暂超过 50 份。
          pruneDailyLogs()
        } catch { crashLogPath = undefined }
        if (decision === 'give-up') {
          process.stderr.write(`[runtime] 自动重启已达上限（${runtimeRestarts} 次），交回用户处理\n`)
          dialog.showErrorBox('本机运行已停止', runtimeCrashDetail(code, diagnosticOutput, crashLogPath))
          // 本机崩溃不是用户退出登录：保留加密登录态，避免一次异常把用户踢成必须重新输密码。
          void returnToLogin({ keepSession: true })
          return
        }
        runtimeRestarts = decision.restart
        process.stderr.write(`[runtime] 官方 DSH 进程运行中异常退出，${decision.delayMs}ms 后自动重启（第 ${decision.restart} / ${RUNTIME_RESTART_LIMIT} 次）\n`)
        setTimeout(() => {
          if (quitting || switching || updaterInstalling) return
          void startRuntime(home, connection, patches, existingHome, onReady, modelStateDir, assetGateStateDir, assetGatePolicyDir, 0).catch(error => {
            process.stderr.write(`[runtime] 自动重启无法拉起 Host：${error instanceof Error ? error.message : String(error)}\n`)
            if (quitting || switching || updaterInstalling) return
            dialog.showErrorBox('本机运行已停止', runtimeCrashDetail(code, diagnosticOutput, crashLogPath))
            void returnToLogin({ keepSession: true })
          })
        }, decision.delayMs)
        return
      }
      // 句柄耗尽多为系统级瞬时压力：首次失败等一小段时间再拉起一次，第二次仍失败才报错。
      // 重试动作自己兜住拉起异常，避免被误判成“进程回收未确认”。
      void retryStartupAfterHandleExhaustion(diagnosticOutput, attempt, () => startRuntime(home, connection, patches, existingHome, onReady, modelStateDir, assetGateStateDir, assetGatePolicyDir, attempt + 1).catch(error => {
        process.stderr.write(`[startup] 重试启动无法拉起 Host：${error instanceof Error ? error.message : String(error)}\n`)
        if (!quitting && !switching) report()
      }), { log: line => process.stderr.write(`${line}\n`) }).then(outcome => { if (outcome === 'stop' && !quitting && !switching) report() })
    }
    void cleanOwnedProcessTree(child).then(
      () => handleExit(false),
      error => {
        // 进程树回收失败（低配现场常见 PowerShell 快照查询超时）不能改变退出性质：
        // 先记录原因并立即强杀，再走与回收成功时相同的处理。
        // 旧实现落到这里就直接弹阻塞弹窗并退回登录页，于是「运行中崩溃」被当成「启动失败」，
        // 既没有崩溃记录也不会自动重启——现场表现为软件整晚停在错误弹窗上。
        recordCleanupFailure(ready ? 'runtime-exit' : 'startup-exit', error)
        terminateOwnedProcessImmediately(child)
        handleExit(true)
      },
    )
  })
  const readyTimeout = setTimeout(() => {
    if (ready || startupIncomplete || runtime !== child) return
    // 兜底识别：Host 可能早就广播过 dsh web，只是被 switching 门控漏判、或输出来得比超时更晚。
    // 这时应直接完成就绪，而不是把用户踢回登录页——现场里「Host 有 dsh web 却报尚未就绪」正是这条路径。
    const lateUrl = findDshReadyUrl(output)
    if (lateUrl !== undefined) { completeReady(lateUrl, true); return }
    // 真正失败：先停止本机进程。旧实现只弹窗、不停止，残留 Host 继续占用端口与大量文件句柄，
    // 下一次启动立刻再次 EMFILE，这就是「好几个版本反反复复出错」的放大器；弹窗文案也才名副其实。
    startupTimedOut = true
    terminateOwnedProcessImmediately(child)
    if (runtime === child) { runtime = undefined; runtimeStarting = false }
    // 超时也要留下现场：Host 输出里通常已经写明真实原因（如 EMFILE），
    // 只报「尚未就绪」会让每次现场都只能猜。
    markStartup(`DSH 就绪超时（${Math.round(READY_TIMEOUT_MS / 1000)} 秒），停止本机进程`)
    let detail = startupTimeoutDetail(diagnosticOutput, READY_TIMEOUT_MS)
    try {
      const directory = join(app.getPath('userData'), 'logs')
      mkdirSync(directory, { recursive: true })
      const path = join(directory, startupFailureLogName(attempt))
      writeFileSync(path, startupTimeoutLog(diagnosticOutput, READY_TIMEOUT_MS), { mode: 0o600 })
      pruneDailyLogs()
      detail = `${detail}\n\n错误记录：${path}`
    } catch { /* 记录写入失败不影响提示 */ }
    dialog.showErrorBox('启动超时', detail)
    void returnToLogin()
  }, READY_TIMEOUT_MS)
  child.once('exit', () => clearTimeout(readyTimeout))
}

/**
 * 退出登录时把「结束本机进程树」移到后台。
 *
 * Windows 上 stopOwnedProcess 的校验要反复冷启动 PowerShell（现场实测 14~58 秒），而用户
 * 点「退出登录」只该等待清账号态。这里同步发出 taskkill 结束整棵树、后台做有界确认，
 * 结论写进 [exit-timing]，现场据此判断是否需要人工清理残留进程。
 */
function trackRuntimeStop(child: ChildProcess, scope: string): void {
  const startedAt = Date.now()
  pendingRuntimeStop = stopOwnedProcessNow(child).then(
    result => recordCarrier('exit-timing', `本机进程树后台回收：${result.confirmed ? '已确认停止' : '未确认停止'}（${result.detail}，${result.waitedMs}ms，距发起 ${Date.now() - startedAt}ms）`),
    error => recordCleanupFailure(scope, error),
  )
}

/** 拉起新 Host 前等待上一次退出登录的进程树回收收尾；没有待处理任务时开销为零。 */
async function awaitPendingRuntimeStop(): Promise<void> {
  const pending = pendingRuntimeStop
  if (pending === undefined) return
  pendingRuntimeStop = undefined
  try { await pending } catch { /* trackRuntimeStop 已记录失败原因 */ }
}

function stopRuntime(): void {
  quitting = true
  // 退出途中的二次回收也用立即结束，避免关窗时再起一轮 PowerShell 校验。
  if (runtime !== undefined) terminateOwnedProcessImmediately(runtime)
  runtime = undefined
  runtimeStarting = false
}

async function leaveWorkspace(options: { quitting?: boolean } = {}): Promise<void> {
  const page = window
  if (verifyTimer) { clearInterval(verifyTimer); verifyTimer = undefined }
  const session = enterprise
  // Shut admission before waiting for any graceful process exit.
  await session?.authority?.close()
  session?.login.cancelRequests()
  const child = runtime
  if (child) {
    if (options.quitting === true) terminateOwnedProcessImmediately(child)
    // 回收未确认不能阻断切换/退出：记录原因后继续清理状态，遗留进程由下次启动按启动器路径回收。
    else await stopOwnedProcess(child).catch(error => recordCleanupFailure('leave-workspace', error))
    if (runtime === child) { runtime = undefined; runtimeStarting = false }
  }
  enterprise = undefined
  stopClientWorkspaceSync()
  rememberCommandSpace()
  if (session) {
    if (session.authFile) rmSync(session.authFile, { force: true })
    const revoked = await session.login.logout()
    if (!revoked) dialog.showErrorBox('本机已退出', '本机企业运行和登录已停止；后台连接失败，远端撤销尚未确认。')
    if (page && !page.isDestroyed()) {
      await page.webContents.session.closeAllConnections()
      await page.webContents.session.clearStorageData()
      await page.webContents.session.clearCache()
    }
  }
  for (const enterprisePage of [...enterpriseWindows]) if (!enterprisePage.isDestroyed()) enterprisePage.destroy()
  enterpriseWindows.clear()
  if (page && !page.isDestroyed()) page.destroy()
  pendingConnection = undefined; entrySurface = false
}

/**
 * Clear the account session, stop the bound runtime and put the app back to the login page.
 *
 * `keepSession` is for「凭据已验证、但本机没能进入工作区」：那种情况属于本机运行失败，
 * 不是用户退出登录，清掉本地加密登录态会让下一次打开又回登录页，还会顺带撤销远端会话。
 */
async function leaveAccountWorkspace(options: { keepSession?: boolean } = {}): Promise<void> {
  const page = window
  // 退出耗时打点（纯观测）：结果写入载体日志 [exit-timing]，用于定位「退出登录慢」的具体环节。
  const exitOrigin = Date.now()
  let stepAt = exitOrigin
  account?.stopSync?.()
  account?.stopProbe?.()
  const session = account
  await session?.authority?.close()
  stepAt = exitTimingStep('关闭回环授权', stepAt, exitOrigin)
  session?.login.cancelRequests()
  const child = runtime
  // 退出登录不等进程树校验：Windows 那套 PowerShell 快照在现场机器上要 14~58 秒，用户点完
  // 「退出登录」会一直停在原工作台。这里同步发出 taskkill 结束整棵树，确认动作放后台；
  // 下一次拉起 Host 前由 awaitPendingRuntimeStop 兜口，避免与旧 Host 争端口和 Home。
  if (child) { trackRuntimeStop(child, 'leave-account-workspace'); if (runtime === child) { runtime = undefined; runtimeStarting = false } }
  stepAt = exitTimingStep('派发本机进程树终止', stepAt, exitOrigin)
  account = undefined
  closeMiniAssistant('leave-account-workspace')
  stopClientWorkspaceSync()
  rememberCommandSpace()
  if (session) {
    if (options.keepSession !== true) {
      session.store.clear()
      const revoked = await session.login.logout()
      stepAt = exitTimingStep('后台登出确认', stepAt, exitOrigin)
      if (!revoked) dialog.showErrorBox('已退出登录', '本机账号登录已停止；后台连接失败，远端登出尚未确认。')
    }
    if (page && !page.isDestroyed()) {
      await page.webContents.session.closeAllConnections()
      await page.webContents.session.clearStorageData()
      stepAt = exitTimingStep('清空渲染器存储', stepAt, exitOrigin)
      await page.webContents.session.clearCache()
      stepAt = exitTimingStep('清空磁盘缓存', stepAt, exitOrigin)
    }
  }
  for (const enterprisePage of [...enterpriseWindows]) if (!enterprisePage.isDestroyed()) enterprisePage.destroy()
  enterpriseWindows.clear()
  if (page && !page.isDestroyed()) page.destroy()
  exitTimingStep('销毁工作台窗口', stepAt, exitOrigin)
  entrySurface = false
  recordCarrier('exit-timing', `退出收尾完成，总计 ${Date.now() - exitOrigin}ms`)
}

/**
 * 关闭软件时的账号收尾：只停止本机运行与回环授权，保留本地加密登录态。
 * 与「退出账号」刻意区分：不清除 account-session.bin、不调用后台登出、不清空渲染器存储，
 * 否则每次关软件都会变成一次登出，下次打开必然回到登录页。
 */
async function stopAccountForQuit(): Promise<void> {
  account?.stopSync?.()
  account?.stopProbe?.()
  const session = account
  await session?.authority?.close()
  session?.login.cancelRequests()
  const child = runtime
  // 关闭软件必须立即响应：直接结束进程树，不做 PowerShell 校验；遗漏进程由下次启动兜底回收。
  if (child) { terminateOwnedProcessImmediately(child); if (runtime === child) { runtime = undefined; runtimeStarting = false } }
  account = undefined
  closeMiniAssistant('quit')
  rememberCommandSpace()
  entrySurface = false
}

/**
 * 回到登录页：先离开当前工作区（企业或个人账号），再展示登录页。
 * 「选择使用方式」入口页已下线——启动、异常、退出登录一律落到登录页，任何时候都不再出现该页面。
 */
async function returnToLogin(options: { keepSession?: boolean } = {}): Promise<void> {
  if (quitting) return
  if (switching) { returnRequested = true; returnKeepSession ||= options.keepSession === true; return }
  switching = true
  // 退出耗时打点：终点取登录页真正加载完成（窗口可见），与 leaveAccountWorkspace 的分段合计对照。
  const returnStartedAt = Date.now()
  try {
    if (enterprise) await leaveWorkspace()
    else await leaveAccountWorkspace(options.keepSession === true ? { keepSession: true } : {})
    recordCarrier('exit-timing', `开始显示登录页（距离收到返回登录请求 ${Date.now() - returnStartedAt}ms）`)
    showAccountLogin()
    const loginPage = window
    loginPage?.webContents.once('did-finish-load', () => {
      recordCarrier('exit-timing', `登录页加载完成（距离收到返回登录请求 ${Date.now() - returnStartedAt}ms）`)
    })
  }
  catch (error) { recordCleanupFailure('return-to-login', error); dialog.showErrorBox('暂时无法返回登录', error instanceof Error ? error.message : '请稍后重试') }
  finally { endSwitch() }
}

function endSwitch(): void {
  switching = false
  if (quitRequested) app.quit()
  else if (returnRequested) {
    returnRequested = false
    const keepSession = returnKeepSession
    returnKeepSession = false
    void returnToLogin({ keepSession })
  }
}

function savedBackendFile(): string { return join(app.getPath('userData'), 'enterprise-backend.json') }
function rememberBackend(backend: string): void {
  if (managedBackend) return
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(savedBackendFile(), JSON.stringify({ backend }), { mode: 0o600 })
}

/** The account splash, starting state and login surfaces are light; match the window background so there is no dark flash. */
const LIGHT_ENTRY_BACKGROUND = '#ffffff'

/**
 * “环境就绪”标记（内容为环境身份串）。过场页只在环境需要准备时出现：
 * 首次启动、或应用 / 捆绑运行时版本变化（升级）后标记失配；此后每次打开都跳过过场页。
 */
const ENV_READY_FILE = '.workdsh-env-ready'

/** 当前捆绑运行时版本；读不到时返回空串（不参与身份判定）。 */
function bundledRuntimeVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(bundledProfileDirectory(), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version ?? '')
  } catch { return '' }
}

/** 环境身份串：应用版本 + 捆绑运行时版本，任一变化都会使标记失配、重新准备一次环境。 */
function environmentSignature(): string {
  return `${String(app.getVersion())}|${bundledRuntimeVersion()}`
}

/** 环境是否已准备就绪：标记存在且与当前环境身份一致。 */
function isEnvironmentReady(): boolean {
  try {
    const marker = readFileSync(join(app.getPath('userData'), ENV_READY_FILE), 'utf8').trim()
    return marker.length > 0 && marker === environmentSignature()
  } catch { return false }
}

/** 环境准备成功后落标记；写入失败不影响启动，下次会重新准备。 */
function markEnvironmentReady(): void {
  try { writeFileSync(join(app.getPath('userData'), ENV_READY_FILE), `${environmentSignature()}\n`, { mode: 0o600 }) } catch { /* 下次重新准备 */ }
}

/**
 * Directory holding the carrier's own packaged extras (workdsh-app.json, logo files).
 * A packaged run reads them from Resources; `scripts/start-workdsh.mjs` points the
 * development run at the source `resources/` folder with WORKDSH_RESOURCES.
 */
function carrierResources(): string {
  const overridden = process.env.WORKDSH_RESOURCES
  if (overridden !== undefined && overridden.length > 0) return overridden
  return process.resourcesPath ?? ''
}

function loadConfig(): ResolvedAppConfig {
  if (!appConfig) appConfig = readAppConfig(carrierResources(), app.getPath('userData'))
  return appConfig
}

/** 调试开关的取值；配置读取失败按 prod 处理，绝不影响启动。 */
function debugEnvironment(): AppEnvironment {
  try { return loadConfig().environment } catch { return 'prod' }
}

/** 调试日志目录：与启动耗时日志同处 userData/logs，便于一次性收集。 */
function debugLogDirectory(): string {
  return join(app.getPath('userData'), 'logs')
}

/** 日志保留清理周期：启动时清一次，运行期每 6 小时再清一次（24 小时保留期在 pruneDebugLogs 内）。 */
const LOG_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000

/** 删除 24 小时前的按天日志；目录仍超 32 MB 时按最旧继续删。失败只记录，绝不阻断启动。 */
function pruneDailyLogs(): void {
  const { failed, remainingBytes, budgetExceeded } = pruneDebugLogs(debugLogDirectory())
  for (const item of failed) recordCleanupFailure('日志过期清理', `${item.file}: ${item.error}`)
  if (budgetExceeded) {
    recordCleanupFailure('日志总量兜底', `清理后仍有 ${remainingBytes} 字节，超过 32 MB 预算（剩余为非受管文件）`)
  }
}

function scheduleLogRetention(): void {
  pruneDailyLogs()
  const timer = setInterval(pruneDailyLogs, LOG_RETENTION_INTERVAL_MS)
  timer.unref()
}

/** 客户端标识：配置读取失败时不下发，由后台按缺省处理，绝不影响启动。 */
function carrierAppId(): string | undefined {
  try { return loadConfig().server.appId } catch { return undefined }
}

/** Read the configured logo and return a base64 data URI for embedding (CSP keeps img-src data:). */
function logoDataUri(path: string): string | undefined {
  try {
    const data = readFileSync(path)
    if (data.length === 0 || data.length > 4 * 1024 * 1024) return undefined
    const mime = /\.png$/iu.test(path) ? 'image/png' : 'image/png'
    return `data:${mime};base64,${data.toString('base64')}`
  } catch { return undefined }
}

function accountSplashUrl(): string {
  const config = loadConfig()
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(accountSplashHtml(logoDataUri(config.splashLogoPath), config.splash))
}
function accountLoginUrl(): string {
  const config = loadConfig()
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(accountLoginHtml(logoDataUri(config.loginLogoPath), '警务助手，面向公安业务场景的智能工作台'))
}

function accountActor(login: AccountLogin): AccountActor {
  return {
    principalId: login.user.userId,
    organizationId: login.user.organizationId,
    organizationName: login.user.organizationName,
    displayName: login.user.displayName,
  }
}

/** 连续连不上账号服务超过该时长即退回登录页（短暂网络抖动用退避容忍）。 */
const ACCOUNT_UNREACHABLE_GRACE_MS = 10 * 60 * 1000

/**
 * 账号模式会话校验 + 用户信息同步循环。
 * 间隔 baseDelay（默认 30s，含 ±10% 抖动）；失败按 30s→60s→120s… 退避，上限 15min，成功即复位。
 * 仅「本地 exp 已过期」或「后台明确 401」才登出；网络错误/超时/5xx/服务端异常一律容忍重试，
 * 但连续连不上超过 ACCOUNT_UNREACHABLE_GRACE_MS 时退回登录页兜底，避免停在无账号状态。
 * 返回停止函数，随登出/切换调用，内部会解绑 powerMonitor 监听。
 */
function startAccountSync(session: { login: AccountLogin, store: AccountStore }): () => void {
  const baseDelay = Math.max(1, session.login.config.syncIntervalSeconds) * 1000
  const maxDelay = 15 * 60 * 1000
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  /** 本轮连续失败的起始时间；成功后清空。 */
  let firstFailureAt: number | undefined
  let stopped = false

  // 抖动：100 名员工约 28.8 万次/天，无抖动会形成整齐的请求尖峰。
  const jitter = (delay: number): number => Math.round(delay * (0.9 + Math.random() * 0.2))
  const schedule = (delay: number): void => { if (!stopped) timer = setTimeout(() => { void run() }, delay) }

  const run = async (): Promise<void> => {
    // 防重入：沿用现有 verifying 标志；正在登录/切换时不打断，顺延一个间隔。
    if (stopped) return
    if (verifying || switching) { schedule(jitter(baseDelay)); return }
    verifying = true
    try {
      const result = await session.login.syncProfile()
      if (stopped) return
      if (result.outcome === 'unauthorized') {
        // ① 仅后台明确 401：弹提示并退回登录页。会话是否过期以后台为准，
        //    本地不再按 JWT exp 提前判定（后台会在 token 字符串不变的前提下持续续期）。
        stopped = true
        dialog.showErrorBox('账号登录已失效', result.message)
        void returnToLogin()
        return
      }
      if (result.outcome === 'ok') {
        failures = 0
        firstFailureAt = undefined
        // 落盘节流：只有快照内容确实变化时才写回，绝不次次写盘。
        if (result.changed) session.store.write(session.login.seal())
        schedule(jitter(baseDelay))
        return
      }
      // ② 其他失败（网络/超时/5xx/服务端异常）：容忍并退避。
      failures += 1
      const now = Date.now()
      firstFailureAt ??= now
      // 兜底：长时间连不上账号服务时不再无限重试，退回登录页，避免停在一个取不到账号的工作区。
      if (now - firstFailureAt >= ACCOUNT_UNREACHABLE_GRACE_MS) {
        stopped = true
        process.stderr.write(`[account] 连续 ${failures} 次校验失败，累计 ${Math.round((now - firstFailureAt) / 1000)}s，退回登录页：${result.message}\n`)
        dialog.showErrorBox('无法连接账号服务', '长时间无法连接账号服务，即将退回登录页。请检查网络或后台地址后重新登录。')
        void returnToLogin()
        return
      }
      schedule(Math.min(baseDelay * 2 ** (failures - 1), maxDelay))
    } finally {
      verifying = false
    }
  }

  // 启动即校验：登录恢复后立刻打一次，不必等满一个间隔。
  void run()
  // 睡眠唤醒补偿：macOS 合盖期间定时器被冻结，唤醒后立即补一次。
  const onResume = (): void => { if (timer) { clearTimeout(timer); timer = undefined } void run() }
  powerMonitor.on('resume', onResume)

  return () => {
    stopped = true
    if (timer) { clearTimeout(timer); timer = undefined }
    powerMonitor.off('resume', onResume)
  }
}

/** 账号信息探针：工作台必须能读到账号，否则用户既看不到账号也没有退出入口。 */
const ACCOUNT_PROBE_INTERVAL_MS = 8_000
const ACCOUNT_PROBE_STEADY_MS = 60_000
const ACCOUNT_PROBE_MAX_FAILURES = 3

/**
 * 账号模式下从工作台页面读取 `/api/auth/me`：连续读不到就退回登录页。
 * 只在工作台挂载完成后启动，读到账号信息即视为正常（之后改为低频巡检）；页面销毁、切换、退出时自动停止。
 */
function startAccountProbe(page: BrowserWindow): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let confirmed = false
  const readAccount = "fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })"
    + '.then(response => response.ok'
    + "  ? response.json().then(body => ({ name: body && typeof body.displayName === 'string' ? body.displayName : null }))"
    + '  : { status: response.status })'
    + '.catch(() => null)'
  const stillLoading = "(() => { const body = document.body; return body ? body.innerText.includes('Loading plugins') : true })()"
  const schedule = (): void => {
    if (stopped) return
    timer = setTimeout(() => { void run() }, confirmed ? ACCOUNT_PROBE_STEADY_MS : ACCOUNT_PROBE_INTERVAL_MS)
  }
  const run = async (): Promise<void> => {
    if (stopped) return
    if (page.isDestroyed() || window !== page || switching || quitting || enterprise !== undefined || account === undefined) {
      stopped = true
      return
    }
    // Host 正在重启（崩溃自愈）时页面暂时读不到账号是预期内的，不能据此退回登录页；
    // 否则自动重启会和账号探针互相打断，软件仍会停在登录页。
    if (runtime === undefined || runtimeStarting) { schedule(); return }
    // 仍在官方「Loading plugins…」过场时插件尚未注册，不能算失败。
    let loading = false
    try { loading = (await page.webContents.executeJavaScript(stillLoading, true)) === true } catch { loading = false }
    if (stopped) return
    if (loading) { schedule(); return }
    let result: unknown = null
    try { result = await page.webContents.executeJavaScript(readAccount, true) } catch { result = null }
    if (stopped) return
    const name = (result as { name?: unknown } | null)?.name
    if (typeof name === 'string' && name.length > 0) { failures = 0; confirmed = true; schedule(); return }
    const status = (result as { status?: unknown } | null)?.status
    // 只有「明确的账号/身份问题」（401/403）或身份插件缺失（404）才累计失败；
    // 5xx/网关错误/请求本身失败属于本机服务瞬时异常，按可恢复处理。
    if (typeof status === 'number') {
      if (status !== 401 && status !== 403 && status !== 404) { schedule(); return }
    } else if (name !== null) { schedule(); return }
    failures += 1
    if (failures < ACCOUNT_PROBE_MAX_FAILURES) { schedule(); return }
    stopped = true
    // 现场最常见的真实原因不是「账号失效」，而是 Host 侧身份插件因 EMFILE 未激活：
    // 把 Host 输出里的证据带进日志与弹窗，避免每次现场都只能看到模糊的兜底文案。
    const reason = identityActivationFailure(lastRuntimeDiagnostic)
    process.stderr.write(`[account] 连续 ${failures} 次读取 /api/auth/me 失败，退回登录页${reason !== undefined ? `（真实原因：${reason}）` : ''}\n`)
    recordCarrier('account-probe', `连续 ${failures} 次读取 /api/auth/me 失败：${reason ?? '身份插件未加载或本地服务异常'}`)
    dialog.showErrorBox('账号信息不可用', reason !== undefined
      ? `本机运行时的账号身份插件未能加载，工作台读不到登录账号：\n${reason}\n\n这通常是本机文件句柄耗尽（EMFILE）导致，并非账号或网络问题。已退回登录页；若反复出现，请退出软件、结束残留的 PoliceAssistant / DSH 进程后重新打开，并导出运行日志反馈。`
      : '本机未能读取登录账号信息（身份插件未加载或本地服务异常），即将退回登录页重新登录。')
    void returnToLogin()
  }
  schedule()
  return () => { stopped = true; if (timer) { clearTimeout(timer); timer = undefined } }
}

/** 登录成功后启动工作区/会话后台同步与地址设置弹窗。 */
function startClientWorkspaceSync(login: AccountLogin, home: string): void {
  stopClientWorkspaceSync()
  try {
    const config = loadConfig()
    const sync = new ClientWorkspaceSync({
      home,
      origin: login.origin,
      token: login.token,
      syncPath: config.server.clientWorkspaceSyncPath,
      parentWindow: () => (entrySurface ? undefined : window),
      log: message => recordCarrier('client-workspace', message),
    })
    clientWorkspaceSync = sync
    sync.start()
  } catch (error) {
    recordCarrier('client-workspace', `start failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function stopClientWorkspaceSync(): void {
  clientWorkspaceSync?.stop()
  clientWorkspaceSync = undefined
}

/** Start the DSH runtime bound to the logged-in account identity. */
async function startAccountRuntime(home: string): Promise<void> {
  const session = account
  if (!session) throw new Error('请先登录账号')
  const entry = window
  // 等待 DSH 就绪期间保持入口窗口可见（过场页或“正在启动”加载态），避免出现无窗口空档。
  if (entry && !entry.isDestroyed()) entry.show()
  const actor = accountActor(session.login)
  const space = accountSpace(app.getPath('userData'), actor.principalId)
  session.deviceId = space.deviceId
  // A restored session restarts its loopback authority here; a fresh login already bound one.
  if (!session.authority) {
    session.authority = await startAccountAuthority(session.login, () => { void returnToLogin() }, abandonAccountSession)
  }
  const { authority } = session
  if (!authority) throw new Error('账号授权未就绪')
  const patch = desktopAccountPatch(home, authority, actor, space.deviceId, session.login.origin)
  session.authFile = patch.authFile
  entrySurface = false
  // “环境已就绪”标记只在 DSH 真正起来后才落盘：避免“标记已写、依赖却没装成”导致后续启动跳过准备。
  // 模型市场的安装记录与默认模型标记跟随登录账号，避免不同账号互相影响补齐结果。
  await startRuntime(home, { mode: 'personal' }, [patch.patch], false, () => {
    markEnvironmentReady()
    startClientWorkspaceSync(session.login, home)
  }, accountModelStateDirectory(home, actor.principalId), accountAssetGateStateDirectory(home, actor.principalId), assetGatePolicyDirectory(home))
  // 会话校验 + 用户信息同步：随运行时启动，随登出/切换停止（重复启动先停旧的）。
  session.stopSync?.()
  session.stopSync = startAccountSync(session)
}

/** 环境已就绪（再次打开）时的启动：先用过场页覆盖本机 DSH 启动等待，再物化/按需更新 Profile 并启动。 */
async function launchAccountRuntime(): Promise<void> {
  const home = runtimeHome()
  await showSplashForRuntimeBoot()
  await prepareProfile(home, keepEntryPage)
  await startAccountRuntime(home)
}

/**
 * 成员身份的请求（如连接器市场）被后台判定为未授权时的收尾。
 * 与 startAccountSync 轮询拿到 unauthorized 时完全一致：弹「账号登录已失效」提示并退回登录页，
 * 不必等最多一个轮询间隔。重复通知由回环桥保证只收尾一次。
 */
function abandonAccountSession(): void {
  dialog.showErrorBox('账号登录已失效', '登录已过期，请重新登录。')
  void returnToLogin()
}

/** 首次启动 / 升级后的“环境准备中”过场页：创建即显示，不再隐藏等待。 */
function showAccountSplash(): BrowserWindow {
  openWindow(accountSplashUrl(), { mode: 'personal' }, true, true, LIGHT_ENTRY_BACKGROUND)
  const entry = window!
  connectEntryNavigation(entry)
  return entry
}

/**
 * 用过场页覆盖本机 DSH 的启动等待：复用当前入口窗口（登录页），必要时新建。
 * 过场页只展示标题/副标题与进度条，不含阶段文案。
 */
async function showSplashForRuntimeBoot(): Promise<void> {
  const entry = window
  if (entry && !entry.isDestroyed()) {
    await entry.loadURL(accountSplashUrl())
    entry.show()
    return
  }
  showAccountSplash()
}

/** 保持当前入口页面不动（过场页不含阶段文案，无需再切换加载页）。 */
function keepEntryPage(): void {}

function showAccountLogin(): void {
  closeMiniAssistant('show-account-login')
  markStartup('切换到登录页')
  if (window && !window.isDestroyed()) {
    // 复用窗口时也要恢复入口标记：登录页必须能通过 workdsh:account-login 提交。
    entrySurface = true
    window.setBackgroundColor(LIGHT_ENTRY_BACKGROUND)
    void window.loadURL(accountLoginUrl())
    window.show()
    markStartup('登录页已显示')
  } else {
    openWindow(accountLoginUrl(), { mode: 'personal' }, true, true, LIGHT_ENTRY_BACKGROUND)
  }
}

/**
 * 账号启动门禁。顺序固定为：环境准备优先 → 登录门禁 → 主界面。
 * - 环境未就绪（首次启动 / 升级后）：显示“环境准备中”过场页并物化 Profile 后进入登录门禁；
 *   依赖安装由官方主机在启动时完成，“环境已就绪”标记在主机就绪后才落盘；
 * - 环境已就绪（再次打开）：不走过场流程，直接进入登录门禁；已登录则直接启动（启动等待由过场页覆盖）；
 * - 已登录且未过期：启动本机 DSH 进入主界面；未登录 / 已过期：显示登录页。
 */
async function autoStartAccountWorkspace(): Promise<void> {
  try {
    const config = loadConfig()
    // 开发辅助：WORKDSH_SPLASH_PREVIEW=1 时与登录态无关，只把过场页显示一小会儿再进入登录页，供本地肉眼验证样式。
    if (process.env.WORKDSH_SPLASH_PREVIEW === '1' || process.env.WORKDSH_SPLASH_PREVIEW === 'true') {
      showAccountSplash()
      await new Promise(resolve => setTimeout(resolve, 2000))
      showAccountLogin()
      return
    }

    // 先查本地加密登录态（廉价、同步），再按环境状态决定展示哪个入口页面。
    const store = new AccountStore(app.getPath('userData'))
    const restored = store.read()
    if (restored) {
      // 会话有效性交给后台判定（后台以 Redis 白名单为准）：本地不再按 JWT exp 丢弃登录态，
      // 否则活跃用户的会话会在 token 的 exp 到期时被误清，而后台其实仍然认这个 token。
      const login = restoreAccountLogin(config.server, restored.user, restored.token, restored.session.rawUserInfo, restored.session.showUploadButton === true)
      account = { login, store, deviceId: '' }
    }

    if (!isEnvironmentReady()) {
      // 首次启动 / 升级后：显示过场页并物化 Profile。依赖安装由官方主机在启动时按 installAnchor 完成，
      // “环境已就绪”标记只在主机真正就绪后落盘（见 startAccountRuntime），避免标记早于安装。
      showAccountSplash()
      await prepareProfile(runtimeHome(), keepEntryPage)
      if (!account) { showAccountLogin(); return }
      // 环境准备期间可能已经判定出强制更新：停在过场页，由更新窗口拦截，不进入工作区。
      if (mandatoryUpdateBlocksEntry()) { showUpdateWindow(); return }
      // 过场页继续作为本机 DSH 启动等待的界面，主机就绪后直接换成主界面。
      await startAccountRuntime(runtimeHome())
      return
    }

    // 环境已就绪（再次打开）：不显示“环境准备中”的过场流程；已登录则直接启动（启动等待由过场页覆盖）。
    if (account) {
      if (mandatoryUpdateBlocksEntry()) {
        await showSplashForRuntimeBoot()
        showUpdateWindow()
        return
      }
      await launchAccountRuntime()
      return
    }
    showAccountLogin()
  } catch (error) {
    dialog.showErrorBox('无法进入', error instanceof Error ? error.message : '请检查运行环境')
    showAccountLogin()
  }
}

function connectEntryNavigation(entry: BrowserWindow): void {
  entry.webContents.on('will-navigate', (event, target) => {
    event.preventDefault()
    if (switching || window !== entry || !entrySurface) return
    void (async () => {
      switching = true
      try {
        const command = new URL(target)
        if (command.protocol !== 'workdsh:') return
        if (command.hostname === 'enterprise') {
          // 账号专用产品：企业登录入口在逻辑层拒绝，保留实现以便回退；不信任外部传入的 portal。
          if (ACCOUNT_ONLY) throw new Error('本产品仅支持账号登录，企业登录入口不可用')
          if (enterprise) throw new Error('请先退出当前企业账号再修改后台地址')
          const connection = enterpriseConnection(managedBackend ?? '')
          pendingConnection = connection
          enterprisePortal = connection.portalOrigin
          rememberBackend(enterprisePortal)
          openWindow('data:text/html;charset=utf-8,' + encodeURIComponent(enterpriseLoginHtml(enterprisePortal)), { mode: 'personal' }, true)
          connectEntryNavigation(window!)
        } else if (command.hostname === 'personal') {
          // 账号专用产品：个人工作区入口在逻辑层拒绝，保留实现以便回退。
          if (ACCOUNT_ONLY) throw new Error('本产品仅支持账号登录，个人工作区不可用，请登录账号后使用')
          if (enterprise) await leaveWorkspace()
          const home = runtimeHome()
          await entry.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml('正在启动个人工作区')))
          const prepared = await prepareProfile(home)
          entrySurface = false
          await startRuntime(home, { mode: 'personal' }, [], prepared.existingHome)
        } else if (command.hostname === 'entry') {
          await leaveWorkspace(); showAccountLogin()
        }
      } catch (error) {
        dialog.showErrorBox('无法进入', error instanceof Error ? error.message : '请检查入口配置')
        showAccountLogin()
      } finally { endSwitch() }
    })()
  })
}

function enterprisePluginAvailable():boolean {
 try{return installedEnterprisePlugins(join(runtimeHome(),'profiles',PROFILE_NAME),JSON.parse(readFileSync(join(bundledProfileDirectory(),'node_modules','@deepseek-ai','dsh','package.json'),'utf8')).version).includes('workdsh-provider-identity-enterprise')}
 catch{return false}
}

async function activateEnterprise(existingHome: boolean): Promise<void> {
  const session = enterprise
  if (!session) throw new Error('请重新登录企业账号')
  await session.login.verify()
  if (quitRequested) throw new Error('启动已取消')
  const pluginNames=await composeInstalledEnterprisePlugins(join(runtimeHome(),'profiles',PROFILE_NAME),join(session.home,'profiles',PROFILE_NAME),JSON.parse(readFileSync(join(bundledProfileDirectory(),'node_modules','@deepseek-ai','dsh','package.json'),'utf8')).version,bundledNodeExecutable(),join(bundledPrimaryRuntime(),'dependencies','pnpm','bin','pnpm.cjs'))
  if(quitRequested||enterprise!==session)throw new Error('企业启动已取消')
  const manifest = join(session.home, 'profiles', PROFILE_NAME, 'package.json')
  const selected = JSON.parse(readFileSync(manifest, 'utf8')) as { dsh?: { profile?: { bundles?: string[] } } }
  selected.dsh ??= {}; selected.dsh.profile ??= {}; selected.dsh.profile.bundles ??= []
  const bundles = selected.dsh.profile.bundles
  // Disable personal identity at composition, rather than allow an identity fallback.
  selected.dsh.profile.bundles = bundles.filter(name => name !== 'workdsh-provider-identity-local')
  for (const name of pluginNames) {
    if (!selected.dsh.profile.bundles.includes(name)) selected.dsh.profile.bundles.push(name)
  }
  writeFileSync(manifest, JSON.stringify(selected, null, 2) + '\n', { mode: 0o600 })
  session.authority = await startEnterpriseAuthority(session.login, session.deviceId, () => { void returnToLogin() }, () => { void returnToLogin() })
  // Record before writing either file, so a partial patch failure is also cleaned.
  session.authFile = join(session.home, 'enterprise-auth.json')
  const patch = desktopEnterprisePatch(session.home, session.authority, session.login.actor, session.login.backendUrl, session.deviceId, pluginNames.includes('workdsh-plugin-enterprise-collaboration'))
  session.authFile = patch.authFile
  const connection: DesktopConnection = { mode: 'enterprise', portalOrigin: session.login.backendUrl, organizationId: session.login.actor.organizationId, principalId: session.login.actor.id }
  if (window) await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(connectionLoadingHtml('正在启动企业工作区')))
  entrySurface = false
  await startRuntime(session.home, connection, [patch.patch], existingHome, undefined, undefined, accountAssetGateStateDirectory(session.home, session.login.actor.id), assetGatePolicyDirectory(session.home))
  verifyTimer = setInterval(() => {
    if (verifying || switching) return
    verifying = true
    void session.login.verify().then(()=>{
      const current=installedEnterprisePlugins(join(runtimeHome(),'profiles',PROFILE_NAME),JSON.parse(readFileSync(join(bundledProfileDirectory(),'node_modules','@deepseek-ai','dsh','package.json'),'utf8')).version)
      if(pluginNames.some(name=>!current.includes(name)))throw new Error('企业插件已卸载，请重新安装后登录')
    }).catch(() => {
      dialog.showErrorBox('企业认证不可用', '企业账号已过期、被撤销、后台不可达或企业插件已卸载。本机企业运行将停止，请检查后重新登录。')
      void returnToLogin()
    }).finally(() => { verifying = false })
  }, 30_000)
}

function focusMainWindow(): void {
  const page = window
  if (page === undefined || page.isDestroyed()) return
  if (page.isMinimized()) page.restore()
  page.show()
  page.focus()
  if (process.platform === 'darwin') app.focus({ steal: true })
}

function installMiniAssistantHandlers(): void {
  const toggleMiniAssistantPanel = (): void => {
    // 面板在前台时点击球才收起；被其他窗口遮挡时先置前，避免第一次点击误收起。
    if (isMiniAssistantPanelForeground()) {
      closeMiniAssistantPanel(recordCarrier, 'ball-toggle')
      return
    }
    openMiniAssistantWindow()
  }
  /**
   * 球 IPC 的来源与球窗口状态。
   *
   * 输入失效时靠这条日志区分两种完全不同的故障：事件根本没到主进程（球窗口丢了鼠标），
   * 还是到了但处理逻辑有问题（球窗口正常但面板没开）。
   */
  const logBallIpc = (channel: string, event: Electron.IpcMainEvent, extra?: unknown): void => {
    recordCarrier('mini-assistant-ball', `${channel} sender=${event.sender.id}${extra === undefined ? '' : ` ${safeJson(extra)}`} ${miniAssistantBallHealth()}`)
  }
  ipcMain.on('workdsh:mini-assistant-open', () => toggleMiniAssistantPanel())
  ipcMain.on('workdsh:mini-assistant-close', () => closeMiniAssistantPanel(recordCarrier, 'panel-button'))
  ipcMain.on('workdsh:mini-assistant-open-main', (_event, sessionId?: unknown) => {
    recordCarrier('mini-assistant', `open main session ${typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : 'none'}`)
    focusMainWindow()
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      window?.webContents.send('workdsh:open-session', sessionId)
    }
    closeMiniAssistantPanel(recordCarrier, 'panel-button')
  })
  ipcMain.on('workdsh:mini-assistant-ball-drag-start', (event, point: { x: number, y: number }) => {
    logBallIpc('ball-drag-start', event, point)
    beginMiniAssistantBallDrag(point)
  })
  ipcMain.on('workdsh:mini-assistant-ball-drag-move', (_event, point: { x: number, y: number }) => {
    moveMiniAssistantBallDrag(point)
  })
  ipcMain.on('workdsh:mini-assistant-ball-drag-end', (event, payload: { moved?: boolean }) => {
    logBallIpc('ball-drag-end', event, payload)
    endMiniAssistantBallDrag()
    if (payload?.moved !== true) toggleMiniAssistantPanel()
  })
  // 指针链路心跳：hover 能到、press 长期不到，就是按下事件在浏览器层丢了。
  ipcMain.on('workdsh:mini-assistant-ball-pointer', (_event, kind: unknown) => {
    noteMiniAssistantBallPointer(kind)
  })
  ipcMain.on('workdsh:mini-assistant-task-count', (_event, count: number) => {
    setMiniAssistantTaskCount(count, recordCarrier)
  })
  // 通用设置里的「悬浮球」开关：读取与写入都落在载体侧，重启后继续生效。
  ipcMain.handle('workdsh:mini-assistant-ball-enabled', () => isMiniAssistantBallEnabled())
  ipcMain.handle('workdsh:mini-assistant-ball-set-enabled', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return isMiniAssistantBallEnabled()
    applyMiniAssistantBallEnabled(enabled)
    return isMiniAssistantBallEnabled()
  })
  // 悬浮球显示比例（60%–150%）：窗口、圆形与图标由载体按同一比例同步重建。
  ipcMain.handle('workdsh:mini-assistant-ball-scale', () => getMiniAssistantBallScale())
  ipcMain.handle('workdsh:mini-assistant-ball-set-scale', (_event, scale: unknown) => {
    if (typeof scale !== 'number' || !Number.isFinite(scale)) return getMiniAssistantBallScale()
    return setMiniAssistantBallScale(scale)
  })
  // 面板置顶：默认关闭，可从面板 header 切换并记住用户选择。
  ipcMain.handle('workdsh:mini-assistant-panel-pinned', () => getMiniAssistantPanelPinned())
  ipcMain.handle('workdsh:mini-assistant-panel-set-pinned', (_event, pinned: unknown) => {
    if (typeof pinned !== 'boolean') return getMiniAssistantPanelPinned()
    return setMiniAssistantPanelPinned(pinned)
  })
  // 面板模式：三种模式共用同一窗口与同一默认尺寸，这里只持久化当前模式。
  ipcMain.handle('workdsh:mini-assistant-panel-mode', () => getMiniAssistantPanelMode())
  ipcMain.handle('workdsh:mini-assistant-panel-set-mode', (_event, mode: unknown) =>
    setMiniAssistantPanelMode(normalizePanelMode(mode)))
  // 页面分析模式的客户端自动截图：进入模式时直接截窗口栈顶那屏，用户不用先让模型判断截哪一屏。
  // 与工具走同一套「隐藏悬浮界面 → 截图 → 恢复」，返回 PNG 由面板作为附件随消息发出。
  ipcMain.handle('workdsh:mini-assistant-page-capture', async () => {
    const outcome = await captureLikelyTarget({
      hideSurfaces: hideMiniAssistantSurfacesForCapture,
      excludeNativeIds: miniAssistantSurfaceNativeIds,
      panelNativeId: miniAssistantPanelNativeId,
      log: message => recordCarrier('page-capture', `client ${message}`),
    })
    recordCarrier('page-capture', outcome.ok
      ? `client captured ${outcome.result.window.title} ${outcome.result.width}x${outcome.result.height}`
      : `client capture skipped: ${outcome.error}`)
    return outcome
  })
  // 页面分析会话登记：只记录 sessionId，Host 侧据此只向页面分析面板自动注入页面分析技能。
  ipcMain.handle('workdsh:mini-assistant-register-page-analysis-session', (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') return false
    registerPageAnalysisSession(sessionId.trim())
    return true
  })
  // 预置工作区统一放在 userData 下的英文目录：渲染进程拿不到 userData，
  // 只能由载体提供路径并保证目录存在。目录名做白名单校验，避免任意路径创建。
  const presetWorkspaceDirectories = ['floating-ball', 'skills-workspace', 'mcp-workspace']
  const presetWorkspaceDir = (name: string): string | undefined => {
    if (!presetWorkspaceDirectories.includes(name)) return undefined
    const directory = join(app.getPath('userData'), name)
    mkdirSync(directory, { recursive: true })
    return directory
  }
  ipcMain.handle('workdsh:floating-workspace-dir', () => presetWorkspaceDir('floating-ball'))
  ipcMain.handle('workdsh:preset-workspace-dir', (_event, name: unknown) =>
    typeof name === 'string' ? presetWorkspaceDir(name) : undefined)
}

function installLoginHandlers(): void {
  /**
   * 登录页状态推送：认证成功与后续切过场页几乎同时发生，invoke 的返回值会落在已被替换的
   * 页面上，所以成功提示必须在这里主动送达，并短暂停留让用户看到。
   */
  const notifyLoginState = (kind: 'ok', text: string): void => {
    const contents = window?.webContents
    if (contents === undefined || contents.isDestroyed()) return
    contents.send('workdsh:account-login-state', { kind, text })
  }
  ipcMain.handle('workdsh:account-login', async (event, input: unknown) => {
    if (!entrySurface || event.sender !== window?.webContents || switching || enterprise) return { error: '此页面不能发起登录' }
    switching = true
    loginStartedAt = Date.now()
    markStartup('收到账号登录请求')
    let admitted: AccountLogin | undefined
    try {
      // 强制更新未完成时不允许进入工作区：把登录页留在原地，更新窗口继续以模态方式拦截。
      if (mandatoryUpdateBlocksEntry()) {
        showUpdateWindow()
        return { error: '请先完成强制更新，安装完成后软件会自动重启' }
      }
      const value = input as { username?: unknown, password?: unknown }
      if (!value || typeof value.username !== 'string' || typeof value.password !== 'string') throw new Error('请输入账号和密码')
      const config = loadConfig()
      const login = await AccountLogin.login(config.server, value.username.trim(), value.password)
      admitted = login
      markStartup(`账号服务登录成功（耗时 ${Date.now() - loginStartedAt}ms）`)
      // 先给登录页一个明确的成功反馈；过场页随后接管本机 DSH 的启动等待。
      notifyLoginState('ok', '登录成功，正在进入工作台…')
      await new Promise(resolve => setTimeout(resolve, 400))
      const store = new AccountStore(app.getPath('userData'))
      store.write(login.seal())
      account = { login, store, deviceId: '' }
      // Bind the account identity to a loopback authority held in Main.
      const authority = await startAccountAuthority(login, () => { void returnToLogin() }, abandonAccountSession)
      account.authority = authority
      // 登录成功：把入口窗口切到过场页，用它的展示时间覆盖本机 DSH 的启动等待；主机就绪后直接换成主界面。
      const home = runtimeHome()
      await showSplashForRuntimeBoot()
      await prepareProfile(home, keepEntryPage)
      // 更新检查可能在登录与环境准备期间才判定为强制更新：停在过场页，由更新窗口接管，
      // 不启动本机运行，安装完成后随重启自动回到工作区（登录态已保存）。
      if (mandatoryUpdateBlocksEntry()) {
        showUpdateWindow()
        return { error: '请先完成强制更新，安装完成后软件会自动重启' }
      }
      await startAccountRuntime(home)
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : '登录失败'
      markStartup(`账号登录失败（耗时 ${loginStartedAt === undefined ? '?' : `${Date.now() - loginStartedAt}ms`}）：${message}`)
      loginStartedAt = undefined
      // 凭据已经验证并落盘：这里只是本机没进入工作区（运行时/主机启动失败）。
      // 保留已保存的登录态，否则每次启动失败都会额外丢掉一次登录。
      if (account) { await leaveAccountWorkspace({ keepSession: true }); showAccountLogin(); dialog.showErrorBox('无法进入', message) }
      else if (admitted && !await admitted.logout()) dialog.showErrorBox('登录未完成', '后台连接失败，远端登录撤销尚未确认。')
      return { error: message }
    } finally { endSwitch() }
  })
  ipcMain.handle('workdsh:enterprise-login', async (event, input: unknown) => {
    if (!entrySurface || event.sender !== window?.webContents || switching || !pendingConnection || enterprise) return { error: '此页面不能发起企业登录' }
    switching = true
    let admittedLogin: EnterpriseLogin | undefined
    try {
      const value = input as { account?: unknown, password?: unknown }
      if (!value || typeof value.account !== 'string' || typeof value.password !== 'string') throw new Error('请输入账号和密码')
      const login = await EnterpriseLogin.login(pendingConnection.portalOrigin, value.account, value.password)
      admittedLogin = login
      const space = enterpriseSpace(app.getPath('userData'), login.backendUrl, login.actor)
      enterprise = { login, ...space }
      const prepared = await prepareProfile(space.home)
      await activateEnterprise(prepared.existingHome)
      return {}
    } catch (error) {
      const message = error instanceof Error ? error.message : '企业登录失败'
      if (enterprise) { await leaveWorkspace(); showAccountLogin(); dialog.showErrorBox('无法进入企业', message) }
      else if (admittedLogin && !await admittedLogin.logout()) dialog.showErrorBox('企业启动未完成', '本机未进入企业运行；后台连接失败，远端登录撤销尚未确认。')
      return { error: message }
    } finally { endSwitch() }
  })
}

function installConnectionMenu(): void {
  // 全中文菜单：内置 role 菜单的默认标签是英文，会造成中英混排，因此显式给出中文标签与中文子项。
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: '工具', submenu: [
      // 账号专用产品：终端命令属于个人/企业工作区入口，不对外暴露；保留实现以便回退。
      ...(ACCOUNT_ONLY ? [] : [{ label: '终端命令 dsh（可选）…', click: () => { void manageCommand(join(process.resourcesPath, 'workdsh-runtime'), enterprise ? `${enterprise.login.actor.organizationName ?? '企业'} / ${enterprise.login.actor.displayName}` : (account ? `${account.login.user.displayName}（账号）` : '个人工作区')) } }]),
      { type: 'separator' as const },
      // 运行日志菜单不依赖 Host：主界面没起来、只有一个入口页时也能导出。
      { label: '下载运行日志', click: () => { void exportRuntimeLogs() } },
    ] },
    { label: '编辑', submenu: [
      { role: 'undo' as const, label: '撤销' },
      { role: 'redo' as const, label: '重做' },
      { type: 'separator' as const },
      { role: 'cut' as const, label: '剪切' },
      { role: 'copy' as const, label: '复制' },
      { role: 'paste' as const, label: '粘贴' },
      { type: 'separator' as const },
      { role: 'selectAll' as const, label: '全选' },
    ] },
    { label: '视图', submenu: [
      { role: 'reload' as const, label: '重新加载' },
      { role: 'forceReload' as const, label: '强制重新加载' },
      { role: 'toggleDevTools' as const, label: '切换开发者工具' },
      { type: 'separator' as const },
      { role: 'resetZoom' as const, label: '实际大小' },
      { role: 'zoomIn' as const, label: '放大' },
      { role: 'zoomOut' as const, label: '缩小' },
      { type: 'separator' as const },
      { role: 'togglefullscreen' as const, label: '全屏' },
    ] },
    { label: '窗口', submenu: [
      { role: 'minimize' as const, label: '最小化' },
      { role: 'close' as const, label: '关闭' },
    ] },
  ]))
}

const worker = browserWorkerRequest()
const updateProgress = updateProgressRequest()
if (worker !== undefined) {
  startBrowserWorker(worker)
} else if (updateProgress !== undefined) {
  // 安装阶段由独立进程接管进度页：主程序退出后这一页仍然在，装完再自行退出。
  void startUpdateProgressWindow(updateProgress)
} else {
// The native bundle starts without a Dock icon so spawned browser workers cannot
// flash one before JavaScript runs. Only the primary application becomes foreground.
if (process.platform === 'darwin') app.setActivationPolicy('regular')
const desktopUserData = process.env.WORKDSH_DESKTOP_USER_DATA
if (desktopUserData) {
  if (!isAbsolute(desktopUserData)) throw new Error('Desktop user data override must be absolute')
  app.setPath('userData', desktopUserData)
}
app.setName('PoliceAssistant')
// Windows 通知需要稳定的 AppUserModelId，与安装包 appId 保持一致。
if (process.platform === 'win32') app.setAppUserModelId('io.techflag.dsh.ssh')
// 诊断必须早于 whenReady：Chromium 启动期告警也才能落到 logs/chromium.log。
installCarrierDiagnostics()
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    // 安装器覆盖安装前会以该参数请求有序退出；走既有 before-quit 清理路径。
    if (commandLine.includes('--dsh-installer-quit')) {
      app.quit()
      return
    }
    if (window === undefined) return
    revealMainWindow()
  })
  // 终端 Ctrl+C / 系统终止信号下的有序退出。本机工具进程是 detached 启动的（自成进程组），
  // 不主动回收就会在载体被杀后成为孤儿并继续占用端口；这里同步回收进程树后立即退出。
  let terminating = false
  const terminateOnSignal = (signal: NodeJS.Signals): void => {
    if (terminating) return
    terminating = true
    quitting = true
    if (runtime !== undefined) void cleanOwnedProcessTree(runtime).catch(() => {})
    if (installer !== undefined) void stopOwnedProcess(installer).catch(() => {})
    process.stderr.write(`[startup] 收到 ${signal}，正在回收本机进程…\n`)
    // cleanOwnedProcessTree 在 POSIX 上是同步 SIGKILL；Windows 走 taskkill，需要一点执行时间。
    setTimeout(() => app.exit(0), process.platform === 'win32' ? 1500 : 0)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => terminateOnSignal(signal))
  app.on('before-quit', event => {
    if (quitting) { stopRuntime(); return }
    // 安装器交接期间不再接受普通退出请求，避免清理与安装并发。
    if (updaterInstalling) { event.preventDefault(); return }
    event.preventDefault()
    if (switching) {
      quitRequested = true
      if (installer) void stopOwnedProcess(installer).catch(() => dialog.showErrorBox('进程清理失败', '插件安装进程停止尚未确认，请稍后检查。'))
      return
    }
    switching = true
    // 退出清理的总预算：进程已是立即结束，这里只兜住其余收尾（后台登出、渲染器存储清理）
    // 在后台不可达或磁盘慢时不要拖住退出。
    const quitCleanup = enterprise ? leaveWorkspace({ quitting: true }) : account ? stopAccountForQuit() : Promise.resolve()
    let quitDeadline: NodeJS.Timeout | undefined
    const timedOut = new Promise<'timeout'>(resolve => { quitDeadline = setTimeout(() => resolve('timeout'), QUIT_CLEANUP_DEADLINE_MS) })
    void Promise.race([quitCleanup, timedOut]).then(result => {
      if (result === 'timeout') recordCleanupFailure('quit', new Error(`退出清理超过 ${QUIT_CLEANUP_DEADLINE_MS}ms 未完成，直接结束载体；遗留进程由下次启动回收`))
      quitting = true
      app.quit()
    }).catch(error => {
      // 退出绝不能因为进程回收未确认而卡死：记录原因、提示一次后强制退出。
      // 残留的本机进程由下次启动的 reclaimOrphanedToolProcesses 按启动器路径兜底回收。
      recordCleanupFailure('quit', error)
      dialog.showErrorBox('退出时未能确认本机进程已停止', `${error instanceof Error ? error.message : '请稍后重试'}\n\n软件将直接退出；残留的本机进程会在下次启动时自动回收。`)
      quitting = true
      app.exit(0)
    }).finally(() => { if (quitDeadline !== undefined) clearTimeout(quitDeadline); switching = false })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !switching && !updaterInstalling) app.quit()
  })
  app.on('activate', () => {
    // The entry closes before the official Host is ready. Activating the app
    // during that window must not relaunch and cancel the pending workspace.
    if (switching || runtimeStarting || installer || quitting || quitRequested || updaterInstalling) return
    if (window === undefined) {
      // A healthy runtime always owns a window. Relaunching keeps the profile
      // lifecycle simple after the last macOS window was closed.
      app.relaunch()
      app.quit()
    }
  })
  void app.whenReady().then(() => {
    // 安装器请求退出：不创建窗口，直接走退出清理。
    if (process.argv.includes('--dsh-installer-quit')) { app.quit(); return }
    // 上一次升级留下的进度页副本；安装刚结束时可能仍被旧进度进程占用，稍后再清一次。
    void cleanProgressHelper()
    setTimeout(() => { void cleanProgressHelper() }, 60_000)
    startupLogFile = join(app.getPath('userData'), 'startup-timing.log')
    markStartup('app.whenReady 触发')
    // 启动即落一条环境快照：现场报告「版本号相同但行为不同」时，先看这里对不对得上。
    recordCarrier('environment', safeJson({ ...readReleaseMarker(), ...displayAndGpuSnapshot() }))
    // 以 ready 之后的声明为准：部分 macOS 启动路径会忽略 ready 前的 activation policy。
    if (process.platform === 'darwin') {
      app.setActivationPolicy('regular')
      void app.dock?.show()
    }
    // 客户机上不累积历史诊断日志：启动清一次，之后每 6 小时一次（失败只记录，不影响启动）。
    scheduleLogRetention()
    const deploymentFile = join(process.resourcesPath ?? '', 'workdsh-config.json')
    if (existsSync(deploymentFile)) {
      managedBackend = parseDeploymentConfig(JSON.parse(readFileSync(deploymentFile, 'utf8'))).enterprise?.backendUrl
      if (managedBackend) enterprisePortal = managedBackend
    }
    if (!enterprisePortal && existsSync(savedBackendFile())) {
      try { enterprisePortal = enterpriseConnection(JSON.parse(readFileSync(savedBackendFile(), 'utf8')).backend).portalOrigin } catch { /* stale invalid preference is not trusted */ }
    }
    installConnectionMenu()
    // 先创建更新服务，托盘菜单才能包含“检查更新/新版本”入口。
    startUpdater()
    // Linux 升级重启后：若安装失败则弹窗告知，避免静默停留在旧版本。
    reportLinuxInstallStatus()
    installTray()
    installLoginHandlers()
    installMiniAssistantHandlers()
    // 「选择使用方式」入口页已下线：无论是否预置企业后台，启动一律走账号登录门禁——
    // 已登录则直接进工作区，未登录（或登录失效、运行异常）则停在登录页。
    void autoStartAccountWorkspace()
  }).catch(cause => {
    process.stderr.write(`WorkDSH failed to start: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}\n`)
    app.quit()
  })
}
}
