/**
 * 中文 Chrome 远程调试开关。
 *
 * 官方 CUA 的 browser_prepare(existing_profile) 内部按英文 UI 标签
 * （"New Tab" / "Address and search bar"）定位浏览器界面，在中文 Chrome 上会失败。
 * 这里不复用它的 UI 定位逻辑，而是用通用桌面动作：
 *   1. 打开临时标签页；
 *   2. 通过地址栏访问 chrome://inspect/#remote-debugging；
 *   3. 在可访问性树中找到「Allow remote debugging...」复选框并切换；
 *   4. 关闭临时标签页；
 *   5. 读取 DevToolsActivePort 返回调试端口。
 * 页面文案本身通常是英文，但浏览器 UI 是中文也不影响本流程。
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  callCuaTool,
  delay,
  isChromiumBrowser,
  readWindowState,
  type CuaElement,
  type CuaWindowState,
  type ResolvedWindow,
} from './cua.js'

const run = promisify(execFile)

export const CHROME_REMOTE_DEBUG_URL = 'chrome://inspect/#remote-debugging'
const REMOTE_DEBUG_CHECKBOX_PATTERN = /remote\s*debugging|allow\s+remote\s+debugging|远程调试|远程調試|遠端偵錯|遠端除錯|远程偵錯/iu

export interface DevToolsPortInfo {
  readonly port: number
  readonly websocketPath: string
  readonly portFile: string
}

export interface ChromeDebugResult {
  readonly window: {
    readonly id: string
    readonly cuaWindowId: number
    readonly pid: number
    readonly app: string
    readonly title: string
  }
  readonly enabled: boolean
  readonly alreadyEnabled: boolean
  readonly debugPort?: number
  readonly endpoint?: string
  readonly websocketPath?: string
  readonly portFile?: string
  readonly tabClosed: boolean
  readonly warnings: readonly string[]
}

export class ChromeDebugError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ChromeDebugError'
  }
}

/** 匹配「允许远程调试」复选框；页面本地化时也兼容中文标签。 */
export function isRemoteDebuggingCheckbox(element: CuaElement): boolean {
  return element.role === 'AXCheckBox' && REMOTE_DEBUG_CHECKBOX_PATTERN.test(element.label ?? '')
}

/** 找到远程调试复选框：优先按标签匹配；页面只有一个复选框时兜底使用它。 */
export function findRemoteDebuggingCheckbox(elements: readonly CuaElement[]): CuaElement | undefined {
  const checkboxes = elements.filter(element => element.role === 'AXCheckBox')
  const matched = checkboxes.find(isRemoteDebuggingCheckbox)
  if (matched !== undefined) return matched
  return checkboxes.length === 1 ? checkboxes[0] : undefined
}

export function checkboxEnabled(element: CuaElement): boolean {
  if (element.selected === true) return true
  if (element.value === true || element.value === 1) return true
  return typeof element.value === 'string' && element.value.trim() === '1'
}

export function parseDevToolsActivePort(content: string, portFile = ''): DevToolsPortInfo | undefined {
  const lines = content.split(/\r?\n/u).map(line => line.trim())
  if (lines.length === 0) return undefined
  const port = Number(lines[0])
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  const websocketPath = lines[1] ?? ''
  return { port, websocketPath, portFile }
}

/** 从 Chrome 进程命令行中解析 --user-data-dir，用于自定义 Profile 的端口文件定位。 */
export function parseUserDataDirArg(commandLine: string | undefined): string | undefined {
  if (commandLine === undefined || commandLine === '') return undefined
  const match = /--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/iu.exec(commandLine)
  const value = match?.[1] ?? match?.[2] ?? match?.[3]
  return value === undefined || value === '' ? undefined : value
}

export interface ChromeUserDataDirOptions {
  readonly platform?: NodeJS.Platform
  readonly home?: string
  readonly env?: NodeJS.ProcessEnv
  readonly appName?: string
  readonly commandLine?: string
}

/** 按平台和浏览器产品列出候选用户数据目录；自定义 --user-data-dir 排在前面。 */
export function chromeUserDataDirs(options: ChromeUserDataDirOptions = {}): string[] {
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  const env = options.env ?? process.env
  const app = (options.appName ?? '').toLowerCase()
  const path = platform === 'win32' ? win32 : posix
  const dirs: string[] = []
  const custom = parseUserDataDirArg(options.commandLine)
  if (custom !== undefined) dirs.push(custom)
  const add = (dir: string | undefined): void => {
    if (dir !== undefined && dir !== '' && !dirs.includes(dir)) dirs.push(dir)
  }
  if (platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support')
    if (app.includes('edge')) add(path.join(support, 'Microsoft Edge'))
    if (app.includes('brave')) add(path.join(support, 'BraveSoftware', 'Brave-Browser'))
    if (app.includes('chromium')) add(path.join(support, 'Chromium'))
    add(path.join(support, 'Google', 'Chrome'))
    add(path.join(support, 'Google', 'Chrome Beta'))
    add(path.join(support, 'Google', 'Chrome Canary'))
    add(path.join(support, 'Chromium'))
    add(path.join(support, 'Microsoft Edge'))
    add(path.join(support, 'BraveSoftware', 'Brave-Browser'))
  } else if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    if (app.includes('edge')) add(path.join(local, 'Microsoft', 'Edge', 'User Data'))
    if (app.includes('brave')) add(path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'))
    if (app.includes('chromium')) add(path.join(local, 'Chromium', 'User Data'))
    add(path.join(local, 'Google', 'Chrome', 'User Data'))
    add(path.join(local, 'Google', 'Chrome Beta', 'User Data'))
    add(path.join(local, 'Chromium', 'User Data'))
    add(path.join(local, 'Microsoft', 'Edge', 'User Data'))
    add(path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data'))
  } else {
    const config = env.XDG_CONFIG_HOME ?? path.join(home, '.config')
    if (app.includes('edge')) add(path.join(config, 'microsoft-edge'))
    if (app.includes('brave')) add(path.join(config, 'BraveSoftware', 'Brave-Browser'))
    if (app.includes('chromium')) add(path.join(config, 'chromium'))
    add(path.join(config, 'google-chrome'))
    add(path.join(config, 'chromium'))
    add(path.join(config, 'microsoft-edge'))
    add(path.join(config, 'BraveSoftware', 'Brave-Browser'))
  }
  return dirs
}

async function readProcessCommandLine(pid: number): Promise<string | undefined> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ],
        { timeout: 3000 },
      )
      const line = stdout.trim()
      return line === '' ? undefined : line
    }
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'command='], { timeout: 3000 })
    const line = stdout.trim()
    return line === '' ? undefined : line
  } catch {
    return undefined
  }
}

async function readPortFile(portFile: string): Promise<DevToolsPortInfo | undefined> {
  try {
    const content = await readFile(portFile, 'utf8')
    return parseDevToolsActivePort(content, portFile)
  } catch {
    return undefined
  }
}

/** 轮询 DevToolsActivePort；切换复选框后 Chrome 可能需要短暂时间写出端口文件。 */
export async function findDevToolsActivePort(
  pid: number,
  appName: string,
  options: { attempts?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<DevToolsPortInfo | undefined> {
  const commandLine = await readProcessCommandLine(pid)
  const dirs = chromeUserDataDirs({ appName, commandLine })
  const attempts = options.attempts ?? 8
  const intervalMs = options.intervalMs ?? 250
  for (let attempt = 0; attempt < attempts; attempt++) {
    for (const dir of dirs) {
      const info = await readPortFile(join(dir, 'DevToolsActivePort'))
      if (info !== undefined) return info
    }
    if (attempt < attempts - 1) {
      try {
        await delay(intervalMs, options.signal)
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || /abort|cancel|取消/iu.test(error.message))
}

async function closeTemporaryTab(
  ctx: Context,
  exec: ToolRunContext,
  target: ResolvedWindow,
  modifier: 'cmd' | 'ctrl',
): Promise<{ closed: boolean; warning?: string }> {
  try {
    await callCuaTool(ctx, exec, 'hotkey', {
      pid: target.pid,
      window_id: target.cuaWindowId,
      keys: [modifier, 'w'],
      delivery_mode: 'foreground',
    })
    await delay(400, exec.signal)
    return { closed: true }
  } catch (error) {
    if (isAbortError(error)) throw error
    return {
      closed: false,
      warning: `关闭临时调试标签页失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

async function pollCheckbox(
  ctx: Context,
  exec: ToolRunContext,
  target: ResolvedWindow,
  attempts: number,
): Promise<{ state?: CuaWindowState; checkbox?: CuaElement }> {
  let state: CuaWindowState | undefined
  for (let attempt = 0; attempt < attempts; attempt++) {
    await delay(attempt === 0 ? 600 : 500, exec.signal)
    state = await readWindowState(ctx, exec, target, { maxElements: 1200, maxDepth: 30 })
    const checkbox = findRemoteDebuggingCheckbox(state.elements ?? [])
    if (checkbox !== undefined) return { state, checkbox }
  }
  return { state }
}

/**
 * 在已打开的 Chrome/Chromium 窗口中打开远程调试开关。
 * 会短暂把目标窗口置前并操作一个临时标签页，结束后关闭该标签页。
 */
export async function enableChromeRemoteDebugging(
  ctx: Context,
  exec: ToolRunContext,
  target: ResolvedWindow,
  options: { closeTab?: boolean } = {},
): Promise<ChromeDebugResult> {
  if (!isChromiumBrowser(target.app)) {
    throw new ChromeDebugError(`窗口「${target.title}」属于 ${target.app}，不是 Chrome/Chromium 浏览器，无法开启远程调试。`)
  }
  const closeTab = options.closeTab ?? true
  const modifier: 'cmd' | 'ctrl' = process.platform === 'darwin' ? 'cmd' : 'ctrl'
  const base = { pid: target.pid, window_id: target.cuaWindowId }
  const warnings: string[] = []
  let openedTab = false
  let tabClosed = false

  try {
    await callCuaTool(ctx, exec, 'bring_to_front', base)
    await delay(350, exec.signal)

    await callCuaTool(ctx, exec, 'hotkey', { ...base, keys: [modifier, 't'], delivery_mode: 'foreground' })
    openedTab = true
    await delay(700, exec.signal)

    await callCuaTool(ctx, exec, 'hotkey', { ...base, keys: [modifier, 'l'], delivery_mode: 'foreground' })
    await delay(200, exec.signal)
    await callCuaTool(ctx, exec, 'hotkey', { ...base, keys: [modifier, 'a'], delivery_mode: 'foreground' })
    await delay(120, exec.signal)
    await callCuaTool(ctx, exec, 'type_text', {
      ...base,
      text: CHROME_REMOTE_DEBUG_URL,
      delivery_mode: 'foreground',
    })
    await delay(200, exec.signal)
    await callCuaTool(ctx, exec, 'press_key', { ...base, key: 'return', delivery_mode: 'foreground' })

    const first = await pollCheckbox(ctx, exec, target, 16)
    if (first.state === undefined || first.checkbox === undefined) {
      const title = first.state?.window_title ?? target.title
      throw new ChromeDebugError(
        `未在窗口「${title}」的 chrome://inspect 页面中找到远程调试复选框；页面可能未加载完成或浏览器版本不支持该开关。`,
      )
    }

    let state = first.state
    let checkbox = first.checkbox
    const alreadyEnabled = checkboxEnabled(checkbox)
    let enabled = alreadyEnabled
    if (!enabled) {
      for (let attempt = 0; attempt < 2 && !enabled; attempt++) {
        await callCuaTool(ctx, exec, 'click', {
          ...base,
          ...(state.snapshot_id === undefined ? {} : { snapshot_id: state.snapshot_id }),
          ...(checkbox.element_token === undefined ? {} : { element_token: checkbox.element_token }),
          action: 'press',
          delivery_mode: 'foreground',
        })
        await delay(700, exec.signal)
        state = await readWindowState(ctx, exec, target, { maxElements: 1200, maxDepth: 30 })
        const next = findRemoteDebuggingCheckbox(state.elements ?? [])
        if (next === undefined) continue
        checkbox = next
        enabled = checkboxEnabled(next)
      }
    }
    if (!enabled) {
      throw new ChromeDebugError('已点击“允许远程调试”复选框，但开关状态没有变为开启；请检查浏览器是否弹出确认或策略限制。')
    }

    const portInfo = await findDevToolsActivePort(target.pid, target.app, { signal: exec.signal })
    if (closeTab) {
      const closed = await closeTemporaryTab(ctx, exec, target, modifier)
      tabClosed = closed.closed
      if (closed.warning !== undefined) warnings.push(closed.warning)
    }

    return {
      window: {
        id: target.carrierId ?? String(target.cuaWindowId),
        cuaWindowId: target.cuaWindowId,
        pid: target.pid,
        app: target.app,
        title: target.title,
      },
      enabled: true,
      alreadyEnabled,
      ...(portInfo === undefined ? {} : {
        debugPort: portInfo.port,
        endpoint: `http://127.0.0.1:${portInfo.port}`,
        websocketPath: portInfo.websocketPath,
        portFile: portInfo.portFile,
      }),
      tabClosed,
      warnings,
    }
  } catch (error) {
    if (openedTab && closeTab && !tabClosed) {
      const closed = await closeTemporaryTab(ctx, exec, target, modifier)
      if (!closed.closed && closed.warning !== undefined) warnings.push(closed.warning)
    }
    if (error instanceof ChromeDebugError) throw error
    if (isAbortError(error)) throw error
    throw new ChromeDebugError(
      `开启 Chrome 远程调试失败：${error instanceof Error ? error.message : String(error)}${warnings.length > 0 ? `（${warnings.join('；')}）` : ''}`,
    )
  }
}
