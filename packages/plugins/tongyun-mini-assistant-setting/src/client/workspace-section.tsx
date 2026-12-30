/**
 * 「工作区设置」页：内容与登录后的「设置工作区地址」弹窗一致。
 * 数据经桌面载体 workdshShell 桥接（workspace.json lx=1 工作区行），
 * 保存复用同一套 Host updateEnvironment + 会话目录迁移 + 后台登记流程。
 */
import * as React from 'react'
import { SETTING_STYLES } from './styles.js'

interface WorkspaceAddressItem {
  readonly workspaceId: string
  readonly workspacePath: string
  readonly name: string
}

/** 编辑态行：name 为输入框显示值（默认工作区显示「默认工作区」），originalName 为 Host 中存储的原始标题。 */
interface WorkspaceDraftRow {
  readonly workspaceId: string
  readonly workspacePath: string
  readonly name: string
  readonly originalName: string
}

interface WorkspaceShellBridge {
  pickWorkspaceDirectory?: (current: string) => Promise<string | undefined>
  loadWorkspaceSettings?: () => Promise<WorkspaceAddressItem[]>
  saveWorkspaceSettings?: (rows: WorkspaceAddressItem[]) => Promise<{ ok: boolean; error?: string }>
}

/** 与官方 workspaceDisplayTitle 一致：first-use 的 default-workspace 标题显示为「默认工作区」。 */
function displayWorkspaceTitle(name: string): string {
  if (name === 'default-workspace') return '默认工作区'
  return name || '工作区'
}

function toDraft(item: WorkspaceAddressItem): WorkspaceDraftRow {
  return {
    workspaceId: item.workspaceId,
    workspacePath: item.workspacePath,
    name: displayWorkspaceTitle(item.name),
    originalName: item.name || '工作区',
  }
}

/** 未改动时提交原始标题（默认工作区仍为 default-workspace），改动后提交新名称。 */
function submitName(row: WorkspaceDraftRow): string {
  const typed = row.name.trim()
  return typed === displayWorkspaceTitle(row.originalName) ? row.originalName : typed
}

export function WorkspaceSettingSection(props: { readonly onClose?: () => void }): React.ReactElement {
  const shell = (window as unknown as { workdshShell?: WorkspaceShellBridge }).workdshShell
  const [rows, setRows] = React.useState<WorkspaceDraftRow[]>([])
  const [savedRows, setSavedRows] = React.useState<WorkspaceDraftRow[]>([])
  const [loading, setLoading] = React.useState(true)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')

  const load = React.useCallback((): void => {
    if (shell?.loadWorkspaceSettings === undefined) {
      setLoading(false)
      setError('当前环境不支持工作区设置')
      return
    }
    setLoading(true)
    void shell.loadWorkspaceSettings().then((list) => {
      const next = (Array.isArray(list) ? list : []).map(toDraft)
      setRows(next)
      setSavedRows(next)
      setError('')
    }).catch((reason: unknown) => {
      setError(`加载工作区失败：${reason instanceof Error ? reason.message : String(reason)}`)
    }).finally(() => { setLoading(false) })
  }, [shell])

  React.useEffect(() => { load() }, [load])

  const pick = (workspaceId: string, current: string): void => {
    if (shell?.pickWorkspaceDirectory === undefined) {
      setError('当前环境不支持目录选择')
      return
    }
    setError('')
    setNotice('')
    void shell.pickWorkspaceDirectory(current).then((selected) => {
      if (selected === undefined || selected === '') return
      setRows(list => list.map(row => row.workspaceId === workspaceId ? { ...row, workspacePath: selected } : row))
    }).catch((reason: unknown) => {
      setError(`选择目录失败：${reason instanceof Error ? reason.message : String(reason)}`)
    })
  }

  const rename = (workspaceId: string, value: string): void => {
    setRows(list => list.map(row => row.workspaceId === workspaceId ? { ...row, name: value } : row))
  }

  const save = (): void => {
    if (saving) return
    if (rows.some(row => row.name.trim() === '')) {
      setError('工作区名称不能为空')
      return
    }
    if (rows.some(row => row.workspacePath.trim() === '')) {
      setError('工作区地址不能为空')
      return
    }
    if (shell?.saveWorkspaceSettings === undefined) {
      setError('当前环境不支持工作区设置')
      return
    }
    const payload: WorkspaceAddressItem[] = rows.map(row => ({
      workspaceId: row.workspaceId,
      workspacePath: row.workspacePath.trim(),
      name: submitName(row),
    }))
    setSaving(true)
    setError('')
    setNotice('')
    void shell.saveWorkspaceSettings(payload).then((result) => {
      if (result?.ok) {
        const next = payload.map(toDraft)
        setRows(next)
        setSavedRows(next)
        setNotice('已保存')
        return
      }
      setError(result?.error || '保存失败')
    }).catch((reason: unknown) => {
      setError(`保存失败：${reason instanceof Error ? reason.message : String(reason)}`)
    }).finally(() => { setSaving(false) })
  }

  const cancel = (): void => {
    setRows(savedRows)
    setError('')
    setNotice('')
    props.onClose?.()
  }

  return (
    <>
    <style>{SETTING_STYLES}</style>
    <section className="tset-page" data-testid="workdsh-workspace-setting">
      <h1 className="tset-title">工作区设置</h1>
      <div className="wset-hint">
        可修改各工作区的名称，并点击「选择」调整本地目录地址；保存后将同步更新后台登记与本机工作区配置，不影响当前正在使用的会话。
      </div>
      <div className="wset-list">
        {loading ? (
          <div className="wset-empty">正在读取工作区…</div>
        ) : rows.length === 0 ? (
          <div className="wset-empty">暂无工作区</div>
        ) : rows.map(row => (
          <div className="wset-row" key={row.workspaceId}>
            <label className="wset-name-row">
              <span className="wset-name-label">名称</span>
              <input
                type="text"
                className="wset-name-input"
                value={row.name}
                placeholder="工作区名称"
                maxLength={80}
                disabled={saving}
                aria-label="工作区名称"
                onChange={(event) => rename(row.workspaceId, event.target.value)}
              />
            </label>
            <div className="wset-path-row">
              <div className="wset-path" title={row.workspacePath || ''}>{row.workspacePath || ''}</div>
              <button
                type="button"
                className="wset-pick"
                disabled={saving}
                onClick={() => pick(row.workspaceId, row.workspacePath)}
              >
                选择…
              </button>
            </div>
          </div>
        ))}
      </div>
      {error !== '' && <div className="wset-error" role="alert">{error}</div>}
      {notice !== '' && <div className="wset-notice" role="status">{notice}</div>}
      <div className="wset-actions">
        <button type="button" className="wset-btn" disabled={saving || loading} onClick={cancel}>取消</button>
        <button
          type="button"
          className="wset-btn wset-btn-primary"
          disabled={saving || loading || rows.length === 0}
          onClick={save}
        >
          {saving ? '保存中…' : '保存'}
        </button>
      </div>
    </section>
    </>
  )
}

/** 设置导航图标：文件夹轮廓。 */
export function WorkspaceSettingsIcon({ size }: { readonly size: number }): React.ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path
        d="M2 4.4c0-.8.6-1.4 1.4-1.4h2.8l1.4 1.6h4.9c.8 0 1.4.6 1.4 1.4v5.6c0 .8-.6 1.4-1.4 1.4H3.4c-.8 0-1.4-.6-1.4-1.4Z"
        strokeLinejoin="round"
      />
    </svg>
  )
}
