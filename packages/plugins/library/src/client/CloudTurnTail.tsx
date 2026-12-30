/** 「本次产物」下方工具条：统计本次产物状态，并可批量选择文件上传到云端资料库。 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { TongyunConfirmModal } from 'workdsh-ui'
import { useDesktopAccount } from './cloud-account.js'
import { cloudLibraryStore, useCloudEntry, useCloudVersion, type CloudEntry, type CloudUploadOutcome } from './cloud-store.js'
import { cloudActionsCss } from './styles.js'

interface PresentedFile {
  readonly seq: number
  readonly index: number
  readonly path: string
}

interface TurnTailProps {
  readonly sessionId?: string
  readonly turn?: { readonly data?: { readonly get?: (key: string) => unknown } }
}

interface UploadResult {
  readonly done: number
  readonly skipped: number
  readonly failed: number
  readonly cancelled: number
}

interface RowView {
  readonly text: string
  readonly tone: 'muted' | 'ok' | 'danger'
  readonly percent: number
  readonly bar: 'idle' | 'done' | 'fail'
}

const PRESENT_OPEN_ROUTE = 'api/present.open'
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const

function basename(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

function actionUrlOf(sessionId: string, file: PresentedFile): string {
  return `${PRESENT_OPEN_ROUTE}?${new URLSearchParams({ sessionId, seq: String(file.seq), index: String(file.index) })}`
}

function describeType(name: string): string {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? ''
  const types: Record<string, string> = {
    doc: 'Word 文档', docx: 'Word 文档', xls: 'Excel 表格', xlsx: 'Excel 表格',
    ppt: '演示文稿', pptx: '演示文稿', pdf: 'PDF', md: 'Markdown', txt: '文本',
    zip: '压缩包', log: '日志文件', csv: 'CSV', json: 'JSON',
  }
  return types[extension] ?? '文件'
}

function formatSize(bytes: number | undefined): string | undefined {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return undefined
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

function rowView(entry: CloudEntry): RowView {
  if (entry.phase === 'loading') return { text: '校验中…', tone: 'muted', percent: 0, bar: 'idle' }
  if (entry.phase === 'uploading') {
    if (entry.stage === 'hashing') return { text: '正在校验…', tone: 'muted', percent: 6, bar: 'idle' }
    if (entry.stage === 'completing') return { text: '正在完成…', tone: 'muted', percent: 98, bar: 'idle' }
    return { text: `上传中 ${Math.round(entry.progress * 100)}%`, tone: 'muted', percent: Math.max(Math.round(entry.progress * 100), 2), bar: 'idle' }
  }
  if (entry.phase === 'uploaded') return { text: entry.already ? '云端已有' : '已上传', tone: 'ok', percent: 100, bar: 'done' }
  if (entry.phase === 'failed') {
    return entry.connected
      ? { text: '失败', tone: 'danger', percent: 100, bar: 'fail' }
      : { text: '未连接', tone: 'danger', percent: 0, bar: 'idle' }
  }
  if (!entry.connected) return { text: '未连接', tone: 'danger', percent: 0, bar: 'idle' }
  if (entry.overLimit) {
    return { text: entry.limitReason === 'total' ? '空间不足' : '超限', tone: 'danger', percent: 0, bar: 'idle' }
  }
  return { text: '待上传', tone: 'muted', percent: 0, bar: 'idle' }
}

/** 与工具条一致的候选判断：已上传/云端已有/超限/未连接都不再重复提交。 */
function isCandidate(entry: CloudEntry): boolean {
  if (entry.phase === 'loading') return false
  if (entry.phase === 'uploading') return true
  if (entry.phase === 'uploaded' || entry.phase === 'hidden') return false
  if (entry.phase === 'failed') return entry.connected
  if (entry.phase === 'ready') return entry.connected && !entry.overLimit
  return true
}

function summarize(entries: readonly CloudEntry[]): string {
  let uploadable = 0
  let uploading = 0
  let uploaded = 0
  let clouded = 0
  let failed = 0
  let overLimit = 0
  for (const entry of entries) {
    if (entry.phase === 'uploading') uploading += 1
    else if (entry.phase === 'uploaded') { if (entry.already) clouded += 1; else uploaded += 1 }
    else if (entry.phase === 'failed' || (!entry.connected && entry.phase !== 'loading')) failed += 1
    else if (entry.phase === 'ready' && entry.overLimit) overLimit += 1
    else if (entry.phase === 'ready') uploadable += 1
  }
  const parts: string[] = []
  if (uploadable) parts.push(`${uploadable} 个可上传`)
  if (uploading) parts.push(`${uploading} 个上传中`)
  if (uploaded) parts.push(`${uploaded} 个已上传`)
  if (clouded) parts.push(`${clouded} 个云端已有`)
  if (failed) parts.push(`${failed} 个异常`)
  if (overLimit) parts.push(`${overLimit} 个超限`)
  return parts.length > 0 ? parts.join(' · ') : '正在检查云端状态…'
}

function resultText(result: UploadResult): string {
  const parts: string[] = []
  if (result.done) parts.push(`成功 ${result.done}`)
  if (result.skipped) parts.push(`跳过 ${result.skipped}`)
  if (result.failed) parts.push(`失败 ${result.failed}`)
  if (result.cancelled) parts.push(`取消 ${result.cancelled}`)
  return `上传结果：${parts.length > 0 ? parts.join('，') : '无变化'}`
}

function FolderUpIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 7h5l2 2h9v9H4V7z" {...stroke} />
      <path d="M12 16v-4M10.3 13.3 12 11.6l1.7 1.7" {...stroke} />
    </svg>
  )
}

function CloudUpIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.3 4.4 4.4 0 0 0 7 18z" {...stroke} />
      <path d="M12 16v-5M9.8 13 12 10.8 14.2 13" {...stroke} />
    </svg>
  )
}

function PickerRow({ file, actionUrl, selected, disabled, onToggle }: {
  readonly file: PresentedFile
  readonly actionUrl: string
  readonly selected: boolean
  readonly disabled: boolean
  readonly onToggle: (next: boolean) => void
}) {
  const entry = useCloudEntry(actionUrl, true)
  const view = rowView(entry)
  const name = entry.name ?? basename(file.path)
  const meta = [formatSize(entry.size), describeType(name)].filter(Boolean).join(' · ')
  return (
    <div className="wd-cloud-file-row" data-workdsh-cloud-row data-state={view.bar}>
      <input
        className="wd-cloud-row-check"
        type="checkbox"
        checked={selected}
        disabled={disabled}
        aria-label={`选择 ${name}`}
        onChange={(event) => onToggle(event.target.checked)}
      />
      <div className="wd-cloud-row-main">
        <div className="wd-cloud-row-name"><span>{name}</span></div>
        <div className="wd-cloud-row-meta">{meta}</div>
      </div>
      <div className="wd-cloud-row-side">
        <div className={`wd-cloud-row-bar${view.bar === 'done' ? ' done' : view.bar === 'fail' ? ' fail' : ''}`}>
          <i style={{ width: `${view.percent}%` }} />
        </div>
        <span className={`wd-cloud-row-status${view.tone === 'ok' ? ' ok' : view.tone === 'danger' ? ' no' : ''}`}>{view.text}</span>
        {entry.phase === 'failed' && entry.connected && (
          <button type="button" className="wd-cloud-link" onClick={() => { void cloudLibraryStore.upload(actionUrl) }}>重试</button>
        )}
      </div>
    </div>
  )
}

/** 工具条入口；没有产物、非账号模式或非桌面时返回 null。 */
export function CloudTurnTail({ sessionId, turn }: TurnTailProps) {
  const desktop = useDesktopAccount()
  const files = useMemo<readonly PresentedFile[]>(() => {
    const value = turn?.data?.get?.('deliverables') as { presented?: readonly unknown[] } | undefined
    return (value?.presented ?? []).flatMap((raw) => {
      if (!raw || typeof raw !== 'object') return []
      const row = raw as Record<string, unknown>
      if (typeof row.seq !== 'number' || typeof row.index !== 'number' || typeof row.path !== 'string') return []
      return [{ seq: row.seq, index: row.index, path: row.path }]
    })
  }, [turn])
  const ready = typeof sessionId === 'string' && sessionId.length > 0 && files.length > 0
  const urls = useMemo(
    () => ready ? files.map((file) => actionUrlOf(sessionId!, file)) : [],
    [files, ready, sessionId],
  )
  useCloudVersion()
  useEffect(() => {
    if (desktop !== true || !ready) return
    for (const url of urls) cloudLibraryStore.ensureLoaded(url)
  }, [desktop, ready, urls])
  const entries = urls.map((url) => cloudLibraryStore.get(url))

  const [modalOpen, setModalOpen] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<UploadResult>()
  // 上传成功后暂存的汇总：先弹「上传成功」提示，点「确定」关闭后再执行原本的结果收尾逻辑。
  const [pendingSuccess, setPendingSuccess] = useState<UploadResult>()
  const [confirmAt, setConfirmAt] = useState<{ readonly left: number; readonly top: number }>()
  const selectAllRef = useRef<HTMLInputElement>(null)

  const keyOf = (file: PresentedFile): string => `${file.seq}:${file.index}`
  const chosen = files.filter((file) => selected.has(keyOf(file)))
  useEffect(() => {
    const node = selectAllRef.current
    if (node) node.indeterminate = chosen.length > 0 && chosen.length < files.length
  }, [chosen.length, files.length])
  useEffect(() => {
    if (!confirmAt) return
    const close = () => setConfirmAt(undefined)
    // 等触发这次点击冒泡结束再挂监听，避免确认气泡刚打开就被同一次点击关掉。
    const timer = window.setTimeout(() => window.addEventListener('click', close), 0)
    return () => { window.clearTimeout(timer); window.removeEventListener('click', close) }
  }, [confirmAt])

  if (desktop !== true || !ready || entries[0]?.phase === 'hidden') return null

  const urlOf = (file: PresentedFile): string => actionUrlOf(sessionId!, file)
  const connected = entries[0]?.phase !== 'loading' && entries[0]?.connected === true
  // 首次连接（还没有任何条目拿到后台结论）用灰色提示；确认失败后才显示红色「未连接」。
  const connecting = !connected && entries.some(entry => entry.phase === 'loading')
  const busy = running

  const openModal = (): void => {
    setSelected(new Set(files.map(keyOf)))
    setResult(undefined)
    setModalOpen(true)
  }
  const closeModal = (): void => { if (!running) setModalOpen(false) }
  const confirmSuccess = (): void => {
    if (pendingSuccess) setResult(pendingSuccess)
    setPendingSuccess(undefined)
  }
  const runUploads = async (targets: readonly PresentedFile[]): Promise<void> => {
    if (running || targets.length === 0) return
    const queue = targets.filter((file) => isCandidate(cloudLibraryStore.get(urlOf(file))))
    const skipped = targets.length - queue.length
    setRunning(true)
    setResult(undefined)
    setPendingSuccess(undefined)
    let done = 0
    let failed = 0
    let cancelled = 0
    for (const file of queue) {
      const outcome: CloudUploadOutcome = await cloudLibraryStore.upload(urlOf(file))
      if (outcome === 'done') done += 1
      else if (outcome === 'cancelled') cancelled += 1
      else failed += 1
    }
    setRunning(false)
    const final: UploadResult = { done, skipped, failed, cancelled }
    // 全部成功（无失败、无取消，且至少上传了一个）时先弹成功提示，点「确定」后再走原有的结果汇总逻辑。
    if (done > 0 && failed === 0 && cancelled === 0) setPendingSuccess(final)
    else setResult(final)
  }

  const allSelected = chosen.length === files.length && files.length > 0
  const summary = running ? '正在上传…' : result ? resultText(result) : undefined
  const modalSummary = running ? '正在上传，请稍候…' : result ? resultText(result) : '选择文件后开始上传'
  const stats = summarize(entries)
  const toggleConfirm = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    if (confirmAt) { setConfirmAt(undefined); return }
    const rect = event.currentTarget.getBoundingClientRect()
    setConfirmAt({ left: rect.right, top: rect.bottom + 8 })
  }
  return (
    <div className="wd-cloud-tail-wrap" data-workdsh-cloud-toolbar>
      <style>{cloudActionsCss}</style>
      <div className="wd-cloud-tail">
        <span className="wd-cloud-tail-label">本次产物 {files.length} 个文件<span>{stats}</span></span>
        <span className="wd-cloud-tail-spacer" />
        <button type="button" className="wd-cloud-mini" disabled={!connected || busy} onClick={openModal}>
          <FolderUpIcon />选择文件…
        </button>
        <button type="button" className="wd-cloud-mini primary" disabled={!connected || busy} onClick={toggleConfirm}>
          <CloudUpIcon />{running ? '上传中…' : '全部上传到云端'}
        </button>
        {!connected && <span className="wd-cloud-tail-note" data-state={connecting ? 'connecting' : 'unconnected'}>
          {connecting ? '正在连接云端资料库文件...' : '未连接云端资料库，请确认后台地址与登录状态。'}
        </span>}
      </div>
      {summary && <div className={`wd-cloud-tail-summary${result && result.failed > 0 ? ' no' : ''}`} data-workdsh-cloud-summary>{summary}</div>}
      {confirmAt ? createPortal(
        <div
          className="wd-cloud-confirm"
          style={{ left: confirmAt.left, top: confirmAt.top }}
          role="dialog"
          aria-label="确认全部上传"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="wd-cloud-confirm-title">上传全部文件</div>
          <div className="wd-cloud-confirm-text">{`确定把本次 ${files.length} 个文件上传到云端资料库？`}</div>
          <div className="wd-cloud-confirm-actions">
            <button type="button" className="wd-cloud-mini" onClick={() => setConfirmAt(undefined)}>取消</button>
            <button type="button" className="wd-cloud-mini primary" onClick={() => { setConfirmAt(undefined); void runUploads(files) }}>确定上传</button>
          </div>
        </div>,
        document.body,
      ) : null}
      <Modal
        headless
        open={modalOpen}
        onClose={closeModal}
        title="选择要上传的文件"
        className="wd-cloud-modal"
      >
        <div className="wd-cloud-modal-inner">
          <div className="wd-cloud-modal-head">
            <div>
              <h3>选择要上传的文件</h3>
              <p>列表默认全选本次产物；单文件上限 200 MB，sha256 命中的文件自动跳过。</p>
            </div>
            <button type="button" className="wd-cloud-modal-close" aria-label="关闭" disabled={running} onClick={closeModal}>✕</button>
          </div>
          <div className="wd-cloud-modal-tools">
            <label className="wd-cloud-check">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allSelected}
                disabled={running}
                onChange={(event) => setSelected(event.target.checked ? new Set(files.map(keyOf)) : new Set())}
              />
              全选
            </label>
            <span>已选 {chosen.length} / {files.length}</span>
            <span className="wd-cloud-tools-right">自动去重：开启</span>
          </div>
          <div className="wd-cloud-modal-rows">
            {files.map((file) => (
              <PickerRow
                key={keyOf(file)}
                file={file}
                actionUrl={urlOf(file)}
                selected={selected.has(keyOf(file))}
                disabled={running}
                onToggle={(next) => setSelected((current) => {
                  const updated = new Set(current)
                  if (next) updated.add(keyOf(file))
                  else updated.delete(keyOf(file))
                  return updated
                })}
              />
            ))}
          </div>
          <div className="wd-cloud-modal-foot">
            <span className="wd-cloud-foot-summary">{modalSummary}</span>
            <span className="wd-cloud-tail-spacer" />
            <button type="button" className="wd-cloud-mini" disabled={running} onClick={closeModal}>取消</button>
            <button
              type="button"
              className="wd-cloud-mini primary"
              disabled={chosen.length === 0 || running || !connected}
              onClick={() => { void runUploads(chosen) }}
            >
              {running ? '上传中…' : `上传选中 (${chosen.length})`}
            </button>
          </div>
        </div>
      </Modal>
      <TongyunConfirmModal
        open={pendingSuccess !== undefined}
        label="上传成功"
        title="上传成功"
        subtitle={pendingSuccess ? `已将 ${pendingSuccess.done} 个文件上传到云端资料库${pendingSuccess.skipped ? `，跳过 ${pendingSuccess.skipped} 个已上传文件` : ''}。` : undefined}
        width={400}
        closable={false}
        maskClosable={false}
        keyboard={false}
        onClose={confirmSuccess}
        buttons={[{ text: '确定', tone: 'primary', onClick: confirmSuccess }]}
      />
    </div>
  )
}
