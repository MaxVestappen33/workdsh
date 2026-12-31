/**
 * 桌面端「工作区与会话」后台同步 + 工作区地址设置弹窗。
 *
 * - 登录成功后读取官方 DSH 的 storages/workspace.json，按 lx=1(workspace) / lx=2(session)
 *   上报到后台 ai_client_workspace（已存在则修改，不存在则新增）。
 * - 保存成功后弹出地址设置窗口；用户调整的地址写入后台并同步修改 workspace.json，
 *   全程不重启 Host、不清理运行态会话，因此不影响本次使用。
 * - 持续监听 workspace.json：新增会话、新增工作区或地址变化都会增量同步（后台按主键判重）。
 */
import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, dialog, ipcMain } from 'electron'

export interface ClientWorkspaceRow {
  lx: '1' | '2'
  workspaceId: string
  workspacePath: string
  sessionId: string
  name: string
}

interface WorkspaceJson {
  global?: { defaultWorkspaceId?: string, workspaceIds?: string[] }
  tables?: {
    workspaces?: Record<string, {
      title?: string
      defaultEnvironmentId?: string
      sessionIds?: string[]
      createdAt?: string
      updatedAt?: string
    }>
    environments?: Record<string, {
      resources?: Array<{ kind?: string, path?: string }>
    }>
  }
}

type AddressMap = Record<string, string>

export interface ClientWorkspaceSyncOptions {
  /** runtimeHome()：dsh-home 目录，workspace.json 位于其 storages/ 下。 */
  readonly home: string
  /** 账号服务 origin（login.origin）。 */
  readonly origin: string
  /** 登录令牌（login.token），仅在主进程使用。 */
  readonly token: string
  /** 同步接口相对路径（config.server.clientWorkspaceSyncPath）。 */
  readonly syncPath: string
  readonly parentWindow: () => BrowserWindow | undefined
  readonly log: (message: string) => void
}

const SYNC_TIMEOUT_MS = 10_000
const APPLY_TIMEOUT_MS = 10_000
const WATCH_DEBOUNCE_MS = 600
const POLL_INTERVAL_MS = 15_000
const DIALOG_WIDTH = 680
const DIALOG_HEIGHT = 500

function workspaceJsonPath(home: string): string {
  return join(home, 'storages', 'workspace.json')
}

function readWorkspaceJson(home: string): WorkspaceJson | undefined {
  const path = workspaceJsonPath(home)
  if (!existsSync(path)) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed && typeof parsed === 'object') return parsed as WorkspaceJson
  } catch { /* 读取或解析失败时等待下一次同步 */ }
  return undefined
}

function workspacePath(state: WorkspaceJson, workspaceId: string): string {
  const ws = state.tables?.workspaces?.[workspaceId]
  const envId = ws?.defaultEnvironmentId
  const resources = envId === undefined ? undefined : state.tables?.environments?.[envId]?.resources
  const dir = resources?.find(item => item.kind === 'dir') ?? resources?.[0]
  return typeof dir?.path === 'string' ? dir.path : ''
}

interface SessionProjectionCache {
  record?: { rows?: Record<string, { val?: unknown }> }
}

/** 读取会话标题：优先官方 title 投影，其次 titleSnapshot，取不到时返回空串。 */
function sessionName(home: string, sessionId: string): string {
  if (sessionId === '') return ''
  const path = join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
  if (!existsSync(path)) return ''
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as SessionProjectionCache
    const rows = parsed.record?.rows
    if (rows === undefined) return ''
    const title = rows.title?.val
    if (typeof title === 'string' && title.trim() !== '') return title.trim()
    const snapshot = rows.titleSnapshot?.val as { title?: unknown } | undefined
    if (typeof snapshot?.title === 'string' && snapshot.title.trim() !== '') return snapshot.title.trim()
  } catch { /* 缓存缺失或损坏时留空，等待下一次轮询 */ }
  return ''
}

/**
 * 以 Host 权威的 workspace.json 为准采集行：每个工作区一条 lx=1 行，其下每个会话一条 lx=2 行，
 * 均使用该工作区 environment 的主目录地址。编辑工作区（改名/改目录）后 Host 会写入 workspace.json，
 * 这里随监听/轮询把新地址同时同步到工作区行与它的全部会话行；保存时用 overrides / nameOverrides
 * 立即反映本次提交的新地址与新名称，避免等待 Host 落盘。
 */
function collectRows(home: string, overrides: AddressMap = {}, nameOverrides: AddressMap = {}): ClientWorkspaceRow[] {
  const state = readWorkspaceJson(home)
  const workspaces = state?.tables?.workspaces
  if (state === undefined || workspaces === undefined) return []
  const rows: ClientWorkspaceRow[] = []
  for (const [workspaceId, ws] of Object.entries(workspaces)) {
    const path = overrides[workspaceId] ?? workspacePath(state, workspaceId)
    const name = nameOverrides[workspaceId] ?? (typeof ws.title === 'string' ? ws.title : '')
    rows.push({ lx: '1', workspaceId, workspacePath: path, name, sessionId: '' })
    for (const sessionId of ws.sessionIds ?? []) {
      if (typeof sessionId !== 'string' || sessionId === '') continue
      rows.push({ lx: '2', workspaceId, workspacePath: path, name: sessionName(home, sessionId), sessionId })
    }
  }
  return rows
}

export class ClientWorkspaceSync {
  private readonly options: ClientWorkspaceSyncOptions
  private watcher: FSWatcher | undefined
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private debounceTimer: ReturnType<typeof setTimeout> | undefined
  private initialTimer: ReturnType<typeof setTimeout> | undefined
  private dialog: BrowserWindow | undefined
  private lastSynced = ''
  private syncing = false
  private stopped = false
  private dialogShown = false
  private pendingDialog = false

  constructor(options: ClientWorkspaceSyncOptions) {
    this.options = options
  }

  start(): void {
    this.stopped = false
    // 单路径编辑工作区弹窗复用系统目录选择器，与登录后地址设置一致（不用可编辑输入框）。
    ipcMain.handle('workdsh:workspace-directory-pick', async (_event, current: unknown) => {
      const parent = this.options.parentWindow()
      if (parent === undefined || parent.isDestroyed()) return undefined
      const defaultPath = typeof current === 'string' && current !== '' && existsSync(current) ? current : undefined
      const result = await dialog.showOpenDialog(parent, {
        title: '选择工作区目录',
        buttonLabel: '选择',
        properties: ['openDirectory', 'createDirectory'],
        ...(defaultPath !== undefined ? { defaultPath } : {}),
      })
      return result.canceled ? undefined : result.filePaths[0]
    })
    // 设置弹窗「工作区设置」页的桥接：与登录弹窗共用同一份行数据与保存逻辑。
    ipcMain.handle('workdsh:workspace-settings-load', () => this.addressRows())
    ipcMain.handle('workdsh:workspace-settings-save', (_event, rows: unknown) => this.saveAddressRows(rows))
    this.watch()
    // 主界面与预置工作区在 Host 就绪后才落盘，稍等再首次同步，避免漏报或过早弹窗。
    const initial = setTimeout(() => {
      if (!this.stopped) void this.syncNow(true)
    }, 2_500)
    this.initialTimer = initial
  }

  stop(): void {
    this.stopped = true
    this.watcher?.close()
    this.watcher = undefined
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer)
    if (this.initialTimer !== undefined) clearTimeout(this.initialTimer)
    if (this.pollTimer !== undefined) clearInterval(this.pollTimer)
    this.debounceTimer = undefined
    this.initialTimer = undefined
    this.pollTimer = undefined
    if (this.dialog !== undefined && !this.dialog.isDestroyed()) this.dialog.destroy()
    this.dialog = undefined
    ipcMain.removeHandler('workdsh:workspace-address-load')
    ipcMain.removeHandler('workdsh:workspace-address-save')
    ipcMain.removeHandler('workdsh:workspace-address-pick')
    ipcMain.removeHandler('workdsh:workspace-address-close')
    ipcMain.removeHandler('workdsh:workspace-address-applied')
    ipcMain.removeHandler('workdsh:workspace-directory-pick')
    ipcMain.removeHandler('workdsh:workspace-settings-load')
    ipcMain.removeHandler('workdsh:workspace-settings-save')
  }

  /** 主动同步一次（首次会允许弹出地址设置窗口）。 */
  async syncNow(allowDialog = false): Promise<boolean> {
    if (this.stopped || this.syncing) return false
    if (allowDialog) this.pendingDialog = true
    const rows = collectRows(this.options.home)
    if (rows.length === 0) return false
    const snapshot = JSON.stringify(rows)
    if (snapshot === this.lastSynced) {
      this.maybeShowDialog()
      return true
    }
    this.syncing = true
    try {
      const ok = await this.postRows(rows)
      if (ok) {
        this.lastSynced = snapshot
        this.options.log(`synced ${rows.length} workspace/session rows`)
        this.maybeShowDialog()
      }
      return ok
    } finally {
      this.syncing = false
    }
  }

  private maybeShowDialog(): void {
    if (this.pendingDialog && !this.dialogShown) {
      this.dialogShown = true
      this.pendingDialog = false
      this.showAddressDialog()
    }
  }

  private async postRows(rows: ClientWorkspaceRow[]): Promise<boolean> {
    const target = `${this.options.origin}${this.options.syncPath}`
    try {
      const response = await fetch(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'X-Access-Token': this.options.token,
        },
        body: JSON.stringify({ rows }),
        redirect: 'error',
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      })
      if (response.status === 401) {
        this.options.log('sync rejected with 401')
        return false
      }
      if (!response.ok) {
        this.options.log(`sync failed with HTTP ${response.status}`)
        return false
      }
      const body: unknown = await response.json()
      const code = (body as { code?: unknown })?.code
      if (code !== undefined && code !== 200) {
        this.options.log(`sync rejected with code ${String(code)}`)
        return false
      }
      return true
    } catch (error) {
      this.options.log(`sync error: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  private watch(): void {
    const dir = join(this.options.home, 'storages')
    if (this.watcher === undefined && existsSync(dir)) {
      try {
        this.watcher = watch(dir, () => this.scheduleSync())
      } catch (error) {
        this.options.log(`watch failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (this.pollTimer === undefined) {
      this.pollTimer = setInterval(() => {
        if (this.watcher === undefined) this.watch()
        void this.syncNow(false)
      }, POLL_INTERVAL_MS)
    }
  }

  private scheduleSync(): void {
    if (this.stopped) return
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined
      void this.syncNow(false)
    }, WATCH_DEBOUNCE_MS)
  }

  /** 弹窗：展示各工作区地址，允许调整并保存。 */
  showAddressDialog(): void {
    if (this.stopped) return
    if (this.dialog !== undefined && !this.dialog.isDestroyed()) {
      this.dialog.show()
      this.dialog.focus()
      return
    }
    const parent = this.options.parentWindow()
    const popup = new BrowserWindow({
      width: DIALOG_WIDTH,
      height: DIALOG_HEIGHT,
      ...(parent !== undefined ? { parent, modal: true } : {}),
      frame: false,
      show: false,
      backgroundColor: '#ffffff',
      resizable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: fileURLToPath(new URL('./workspace-address-preload.cjs', import.meta.url)),
      },
    })
    this.dialog = popup
    ipcMain.handle('workdsh:workspace-address-load', () => this.addressRows())
    ipcMain.handle('workdsh:workspace-address-save', (_event, rows: unknown) => this.saveAddressRows(rows))
    ipcMain.handle('workdsh:workspace-address-pick', async (_event, current: unknown) => {
      if (popup.isDestroyed()) return undefined
      const defaultPath = typeof current === 'string' && current !== '' && existsSync(current) ? current : undefined
      const result = await dialog.showOpenDialog(popup, {
        title: '选择工作区目录',
        buttonLabel: '选择',
        properties: ['openDirectory', 'createDirectory'],
        ...(defaultPath !== undefined ? { defaultPath } : {}),
      })
      return result.canceled ? undefined : result.filePaths[0]
    })
    ipcMain.handle('workdsh:workspace-address-close', () => {
      if (!popup.isDestroyed()) popup.close()
    })
    popup.on('closed', () => {
      if (this.dialog === popup) this.dialog = undefined
      ipcMain.removeHandler('workdsh:workspace-address-load')
      ipcMain.removeHandler('workdsh:workspace-address-save')
      ipcMain.removeHandler('workdsh:workspace-address-pick')
      ipcMain.removeHandler('workdsh:workspace-address-close')
    })
    void popup.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(workspaceAddressDialogHtml())).then(() => {
      if (!popup.isDestroyed()) popup.show()
    })
  }

  private addressRows(): Array<{ workspaceId: string, workspacePath: string, name: string }> {
    const rows = collectRows(this.options.home).filter(row => row.lx === '1')
    return rows.map(row => ({ workspaceId: row.workspaceId, workspacePath: row.workspacePath, name: row.name }))
  }

  /**
   * 通过主窗口渲染进程调用官方 updateEnvironment / rename，让运行中的 Host 内存注册表
   * 立即反映新地址与新名称（侧栏与悬浮提示读的都是 Host 内存态），且不改动任何会话。
   */
  private applyAddressesInHost(updates: Array<{ workspaceId: string, workspacePath: string, name?: string }>): Promise<{ ok: boolean, error?: string }> {
    if (updates.length === 0) return Promise.resolve({ ok: true })
    const target = this.options.parentWindow()
    if (target === undefined || target.isDestroyed() || target.webContents.isDestroyed()) {
      return Promise.resolve({ ok: false, error: '主界面未就绪，请稍后重试' })
    }
    return new Promise(resolve => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (result: { ok: boolean, error?: string }): void => {
        if (done) return
        done = true
        if (timer !== undefined) clearTimeout(timer)
        ipcMain.removeHandler('workdsh:workspace-address-applied')
        resolve(result)
      }
      ipcMain.handle('workdsh:workspace-address-applied', (_event, result: unknown) => {
        const value = result as { ok?: unknown, error?: unknown } | undefined
        if (value?.ok === true) finish({ ok: true })
        else finish({ ok: false, error: typeof value?.error === 'string' ? value.error : '更新运行中的工作区设置失败' })
      })
      timer = setTimeout(() => finish({ ok: false, error: '更新运行中的工作区设置超时' }), APPLY_TIMEOUT_MS)
      target.webContents.send('workdsh:workspace-address-apply', updates)
    })
  }

  private async saveAddressRows(input: unknown): Promise<{ ok: boolean, error?: string }> {
    if (!Array.isArray(input)) return { ok: false, error: '地址数据无效' }
    const paths: AddressMap = {}
    const names: AddressMap = {}
    const updates: Array<{ workspaceId: string, workspacePath: string, name?: string }> = []
    for (const item of input) {
      if (!item || typeof item !== 'object') continue
      const row = item as { workspaceId?: unknown, workspacePath?: unknown, name?: unknown }
      if (typeof row.workspaceId !== 'string' || row.workspaceId === '') continue
      if (typeof row.workspacePath !== 'string' || row.workspacePath.trim() === '') {
        return { ok: false, error: '工作区地址不能为空' }
      }
      const workspacePath = row.workspacePath.trim()
      paths[row.workspaceId] = workspacePath
      const update: { workspaceId: string, workspacePath: string, name?: string } = { workspaceId: row.workspaceId, workspacePath }
      if (typeof row.name === 'string') {
        const name = row.name.trim()
        if (name === '') return { ok: false, error: '工作区名称不能为空' }
        update.name = name
        names[row.workspaceId] = name
      }
      updates.push(update)
    }
    const workspaces = collectRows(this.options.home).filter(row => row.lx === '1')
    if (workspaces.length === 0) return { ok: false, error: '没有可保存的工作区' }
    // 通过官方 updateEnvironment / rename 更新运行中的 Host 内存注册表与 workspace.json：
    // 界面立即反映新地址与新名称，且 Host 会把新目录同步给该工作区下的全部会话。
    const applied = await this.applyAddressesInHost(updates)
    if (!applied.ok) return { ok: false, error: applied.error ?? '更新运行中的工作区设置失败' }
    // Host 落盘后，把工作区行与它下面所有会话行都按新地址/新名称写入后台表。
    const rows = collectRows(this.options.home, paths, names)
    const ok = await this.postRows(rows)
    if (!ok) return { ok: false, error: '保存到后台失败，请稍后重试' }
    this.lastSynced = JSON.stringify(rows)
    return { ok: true }
  }
}

/** 地址设置窗口的静态文档；内容由 workspace-address-preload 填充。 */
export function workspaceAddressDialogHtml(): string {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>设置工作区地址</title>
<style>
:root{color-scheme:light;--bg:#f6f8fb;--surface:#fff;--muted:#f5f7fa;--border:#e2e7ef;--text:#151a23;--dim:#6c7686;--brand:#2f6bff;--on:#fff;--danger:#d93a3f}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--text);font:14px/20px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;overflow:hidden}
.titlebar{-webkit-app-region:drag;flex:none;display:flex;align-items:center;gap:8px;height:44px;padding:0 8px 0 16px;background:var(--surface);border-bottom:1px solid var(--border);user-select:none}
.mark{width:22px;height:22px;border-radius:7px;background:var(--brand);color:var(--on);font-weight:600;font-size:12px;line-height:22px;text-align:center;flex:none}
.name{font-size:13px;font-weight:600;flex:1}
.ctl{-webkit-app-region:no-drag;flex:none;width:32px;height:28px;border:0;border-radius:8px;background:transparent;color:var(--dim);font:14px/1 sans-serif;cursor:pointer}
.ctl:hover{background:var(--muted);color:var(--text)}
main{flex:1;min-height:0;padding:20px 24px;display:flex;flex-direction:column;gap:12px}
.h1{font-weight:600;font-size:16px;line-height:24px}
.hint{font-size:12px;color:var(--dim);line-height:18px}
.list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px}
.row{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.row-title{font-weight:600;font-size:13px}
.name-row{display:flex;align-items:center;gap:8px}
.name-label{flex:none;font-size:12px;color:var(--dim)}
.name-input{flex:1;min-width:0;padding:7px 10px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font:500 13px/18px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.name-input::placeholder{color:var(--dim);font-weight:400}
.name-input:focus-visible{outline:2px solid var(--brand);outline-offset:-1px;border-color:var(--brand)}
.path-row{display:flex;align-items:center;gap:8px}
.path{flex:1;min-width:0;padding:7px 10px;border:1px solid var(--border);border-radius:6px;background:var(--muted);color:var(--text);font:12px/18px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pick{flex:none;padding:7px 12px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font:500 12px/18px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer}
.pick:hover{border-color:var(--brand);color:var(--brand)}
.pick:focus-visible{outline:2px solid var(--brand);outline-offset:-1px}
.error{color:var(--danger);font-size:12px;line-height:18px;min-height:18px}
.error.ok{color:#14663e}
.spinner{display:inline-block;width:14px;height:14px;margin-right:6px;vertical-align:-2px;border:2px solid rgba(255,255,255,.45);border-top-color:#fff;border-radius:50%;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
footer{flex:none;padding:0 24px 20px;display:flex;justify-content:flex-end;align-items:center;gap:8px}
button.btn{font:500 14px/20px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;padding:8px 20px;border-radius:8px;border:1px solid var(--border);background:var(--surface);color:var(--text);cursor:pointer}
button.btn:hover{border-color:var(--dim)}
button.btn.primary{background:var(--brand);border-color:var(--brand);color:var(--on)}
button.btn.primary:hover{filter:brightness(1.05)}
button.btn:disabled{opacity:.5;cursor:default}
.empty{color:var(--dim);font-size:13px;padding:24px;text-align:center;background:var(--surface);border:1px solid var(--border);border-radius:8px}
</style>
<body>
<div class="titlebar"><div class="mark">工</div><div class="name">设置工作区地址</div>
<button class="ctl" id="close" title="关闭">✕</button></div>
<main>
<div class="h1">工作区地址</div>
<div class="hint">可修改各工作区的名称，并点击「选择」调整本地目录地址；保存后将同步更新后台登记与本机工作区配置，不影响当前正在使用的会话。</div>
<div class="list" id="list"></div>
<div class="error" id="error"></div>
</main>
<footer><button class="btn" id="cancel">取消</button><button class="btn primary" id="save">保存</button></footer>
</body></html>`
}
