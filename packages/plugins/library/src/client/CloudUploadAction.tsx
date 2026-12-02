/** 结果物卡片右侧动作：上传当前文件到云端资料库；已上传后点图标可查看/删除云端文件。 */
import { useEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { TongyunConfirmModal } from 'workdsh-ui'
import { useDesktopAccount } from './cloud-account.js'
import { cloudLibraryStore, requestCloudLibraryView, useCloudEntry, type CloudEntry } from './cloud-store.js'
import { cloudActionsCss } from './styles.js'

export interface CloudUploadActionProps {
  readonly actionUrl?: unknown
}

type ActionState = 'loading' | 'uploadable' | 'uploading' | 'uploaded' | 'clouded' | 'failed' | 'overlimit' | 'offline'

interface ActionView {
  readonly state: ActionState
  readonly tip: string
  readonly disabled: boolean
  readonly action?: 'upload' | 'cancel'
}

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

function UploadIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.3 4.4 4.4 0 0 0 7 18z" {...stroke} />
      <path d="M12 16v-5M9.8 13 12 10.8 14.2 13" {...stroke} />
    </svg>
  )
}

function CheckIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12.5 4.2 4.2L19 7" {...stroke} strokeWidth={2} />
    </svg>
  )
}

function CloudCheckIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.3 4.4 4.4 0 0 0 7 18z" {...stroke} />
      <path d="m9.5 12.5 2 2 3.4-3.6" {...stroke} />
    </svg>
  )
}

function RetryIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19 12a7 7 0 1 1-2.1-5" {...stroke} strokeWidth={1.9} />
      <path d="M19 4v4h-4" {...stroke} />
    </svg>
  )
}

function CloudOffIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.3 4.4 4.4 0 0 0 7 18z" {...stroke} />
      <path d="M4 4l16 16" {...stroke} />
    </svg>
  )
}

const VIEW: Record<ActionState, Omit<ActionView, 'tip'>> = {
  loading: { state: 'loading', disabled: true },
  uploadable: { state: 'uploadable', disabled: false, action: 'upload' },
  uploading: { state: 'uploading', disabled: false, action: 'cancel' },
  uploaded: { state: 'uploaded', disabled: false },
  clouded: { state: 'clouded', disabled: false },
  failed: { state: 'failed', disabled: false, action: 'upload' },
  overlimit: { state: 'overlimit', disabled: true },
  offline: { state: 'offline', disabled: true },
}

function actionView(entry: CloudEntry): ActionView {
  if (entry.phase === 'loading') return { ...VIEW.loading, tip: '正在检查云端状态…' }
  if (entry.phase === 'uploading') {
    const percent = Math.round(entry.progress * 100)
    const text = entry.stage === 'hashing' ? '正在校验文件…' : entry.stage === 'completing' ? '正在完成上传…' : `上传中 ${percent}%`
    return { ...VIEW.uploading, tip: `${text}，点击取消` }
  }
  if (entry.phase === 'uploaded') {
    return entry.already
      ? { ...VIEW.clouded, tip: '云端已有该文件，点击管理' }
      : { ...VIEW.uploaded, tip: '已上传到云端资料库，点击管理' }
  }
  if (entry.phase === 'failed') {
    if (!entry.connected) return { ...VIEW.offline, tip: '后台未连接，恢复后可上传' }
    return { ...VIEW.failed, tip: entry.error ? `上次上传失败：${entry.error}，点击重试` : '上次上传失败，点击重试' }
  }
  if (!entry.connected) return { ...VIEW.offline, tip: '后台未连接，恢复后可上传' }
  if (entry.overLimit) {
    return {
      ...VIEW.overlimit,
      tip: entry.limitReason === 'total' ? '云端空间不足，无法继续上传' : '文件超过单文件 200 MB 上限',
    }
  }
  return { ...VIEW.uploadable, tip: '上传到云端资料库' }
}

/** 兼容既有选择器的动作值；样式与交互另有 data-state。 */
function actionName(entry: CloudEntry, view: ActionView): string {
  if (view.state === 'loading') return 'loading'
  if (view.state === 'uploading') return 'uploading'
  if (view.state === 'uploaded' || view.state === 'clouded') return 'uploaded'
  if (view.state === 'failed') return 'failed'
  if (view.state === 'offline') return entry.phase === 'failed' ? 'failed' : 'unconnected'
  if (view.state === 'overlimit') return 'over-limit'
  return 'upload'
}

function glyphOf(view: ActionView, percent: number): ReactNode {
  if (view.state === 'loading') return <span className="wd-cua-spin" aria-hidden="true" />
  if (view.state === 'uploading') {
    return (
      <>
        <span className="wd-cua-ring" style={{ '--p': percent } as CSSProperties} aria-hidden="true" />
        <span className="wd-cua-cancel" aria-hidden="true">×</span>
      </>
    )
  }
  if (view.state === 'uploadable') return <UploadIcon />
  if (view.state === 'uploaded') return <CheckIcon />
  if (view.state === 'clouded') return <CloudCheckIcon />
  if (view.state === 'failed') return <RetryIcon />
  return <CloudOffIcon />
}

/** 单个结果物卡片动作；不可用或非账号模式时返回 null。 */
export function CloudUploadAction({ actionUrl }: CloudUploadActionProps) {
  const desktop = useDesktopAccount()
  const url = typeof actionUrl === 'string' ? actionUrl : undefined
  const entry = useCloudEntry(url, desktop === true)
  const [tipAt, setTipAt] = useState<{ readonly left: number; readonly top: number }>()
  const [menuAt, setMenuAt] = useState<{ readonly left: number; readonly top: number }>()
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  useEffect(() => {
    if (!menuAt) return
    const close = () => setMenuAt(undefined)
    // 延后一帧再挂外部点击监听：否则触发弹层的这次真实点击会冒泡到 window 把菜单立刻关掉。
    const timer = window.setTimeout(() => window.addEventListener('click', close), 0)
    return () => { window.clearTimeout(timer); window.removeEventListener('click', close) }
  }, [menuAt])

  if (desktop !== true || !url || entry.phase === 'hidden') return null
  // 首次连接尚未拿到后台状态时完全不渲染图标；只有确认已连接后才按真实状态展示。
  // 已上传文件的 check 校验也处于 loading，但那是连接成功后的真实状态，保留图标。
  if (!entry.connected || (entry.phase === 'loading' && !entry.verifying)) return null

  const view = actionView(entry)
  const percent = Math.round(entry.progress * 100)
  const managed = view.state === 'uploaded' || view.state === 'clouded'
  const openMenu = (event: ReactMouseEvent<HTMLElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    setMenuAt({ left: rect.right, top: rect.bottom + 6 })
    // 点击已上传图标时复检 fileId：后台或存储侧被手动删掉就回落为「未上传」。
    void cloudLibraryStore.verify(url).then(next => { if (!next.uploaded) setMenuAt(undefined) })
  }
  const onClick = managed
    ? undefined
    : view.action === 'cancel'
      ? () => { void cloudLibraryStore.cancel(url) }
      : view.action === 'upload'
        ? () => { void cloudLibraryStore.upload(url) }
        : undefined

  const closeConfirm = (): void => { if (!deleting) setConfirming(false) }
  const removeCloud = async (): Promise<void> => {
    if (deleting) return
    setDeleting(true); setDeleteError('')
    const result = await cloudLibraryStore.deleteCloud(url)
    setDeleting(false)
    if (result.ok) { setConfirming(false); return }
    setDeleteError(result.error ?? '删除失败。')
  }

  return (
    <>
      <style>{cloudActionsCss}</style>
      <span
        className="wd-cua"
        data-disabled={view.disabled ? 'true' : 'false'}
        onClick={managed ? openMenu : undefined}
        onMouseEnter={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          setTipAt({ left: rect.right, top: rect.top - 7 })
        }}
        onMouseLeave={() => setTipAt(undefined)}
      >
        <button
          type="button"
          className="wd-cua-btn"
          data-state={view.state}
          data-tip={view.tip}
          aria-label={view.tip}
          data-workdsh-cloud-action={actionName(entry, view)}
          disabled={view.disabled}
          onClick={onClick}
        >
          {glyphOf(view, percent)}
        </button>
        {tipAt && <span className="wd-cua-tip" style={{ left: tipAt.left, top: tipAt.top }}>{view.tip}</span>}
      </span>
      {menuAt ? createPortal(
        <div className="wd-cua-menu" style={{ left: menuAt.left, top: menuAt.top }} onClick={(event) => event.stopPropagation()}>
          <button type="button" onClick={() => { setMenuAt(undefined); requestCloudLibraryView() }}>在云端资料库中查看</button>
          <button type="button" className="danger" disabled={deleting} onClick={() => { setMenuAt(undefined); setDeleteError(''); setConfirming(true) }}>删除云端文件</button>
        </div>,
        document.body,
      ) : null}
      <TongyunConfirmModal
        open={confirming}
        label="删除云端文件"
        title="删除云端文件"
        subtitle={`删除“${entry.name ?? '该文件'}”后，云端文件将无法恢复。`}
        width={420}
        onClose={closeConfirm}
        buttons={[
          { text: '取消', tone: 'secondary', disabled: deleting, onClick: closeConfirm },
          { text: deleting ? '删除中…' : '确认删除', tone: 'danger-outline', loading: deleting, onClick: () => void removeCloud() },
        ]}
      >
        {deleteError ? <div className="wd-cua-confirm-error" role="alert">{deleteError}</div> : null}
      </TongyunConfirmModal>
    </>
  )
}
