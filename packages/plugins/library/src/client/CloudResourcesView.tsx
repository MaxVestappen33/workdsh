/** 资料库左侧「云端资料库」视图：表格列表、搜索、来源筛选、排序、分页、下载、重命名、删除、手动上传与配额。 */
import { useEffect, useRef, useState } from 'react';
import { Button, Select, TongyunConfirmModal, TongyunDatePicker } from 'workdsh-ui';
import type {
  CloudResourceFile, CloudResourceListValue, CloudResourceQuotaValue, CloudResourceSortField, CloudResourceSourceFilter,
} from '../cloud/contract.js';
import { CLOUD_LIBRARY_LIMITS } from '../cloud/limits.js';
import { CloudConnectionError, type CloudLibraryClient } from './cloud-client.js';
import { SearchField } from './SearchField.js';

const PAGE_SIZE = 20;

/** 单文件上限与 Host/后台保持一致。 */
const SINGLE_FILE_LIMIT = CLOUD_LIBRARY_LIMITS.singleFileBytes;

/** datetime-local 的 `YYYY-MM-DDTHH:mm[:ss]` 转后台要求的 `yyyy-MM-dd HH:mm:ss`。 */
const backendTime = (value: string): string => {
  if (!value) return '';
  const text = value.replace('T', ' ');
  return text.length === 16 ? `${text}:00` : text;
};

type SortKey = 'size' | 'uploadedAt';
type SortDirection = 'asc' | 'desc';
type UploadStatus = 'pending' | 'uploading' | 'done' | 'failed';

interface UploadTask {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  status: UploadStatus;
  progress: number;
  message?: string;
  retryable?: boolean;
}

/** 界面排序键 → 后台排序字段。 */
const SORT_FIELDS: Record<SortKey, CloudResourceSortField> = { size: 'fileSize', uploadedAt: 'createTime' };

const TYPE_LABELS: Record<string, string> = {
  doc: 'Word 文档', docx: 'Word 文档', xls: 'Excel 表格', xlsx: 'Excel 表格',
  ppt: 'PowerPoint', pptx: 'PowerPoint', pdf: 'PDF', md: 'Markdown', markdown: 'Markdown',
  txt: '文本', zip: '压缩包', csv: 'CSV', log: '日志文件', json: 'JSON', rar: '压缩包', '7z': '压缩包',
};

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  return `${size >= 10 || index === 0 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index > 0 && index < name.length - 1 ? name.slice(index + 1).toLowerCase() : '';
}

function formatTime(value: string): string {
  if (!value) return '—';
  const time = new Date(value.replace(' ', 'T'));
  if (Number.isNaN(time.getTime())) return value.slice(0, 16) || '—';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

function fileTypeLabel(file: CloudResourceFile): string {
  const extension = extensionOf(file.name);
  return TYPE_LABELS[extension] ?? (extension ? extension.toUpperCase() : '文件');
}

function tileLabel(file: CloudResourceFile): string {
  const extension = extensionOf(file.name);
  return (extension || 'FILE').slice(0, 4).toUpperCase();
}

const messageOf = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback;

/** 云端资料库整块视图；未登录账号或后台不可达时整块置灰并给出明确提示。 */
export function CloudResourcesView({ cloud }: { cloud: CloudLibraryClient }) {
  const [state, setState] = useState<CloudResourceListValue>();
  const [quota, setQuota] = useState<CloudResourceQuotaValue>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<CloudResourceSourceFilter>('all');
  const [fileType, setFileType] = useState('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<SortKey>('uploadedAt');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [renaming, setRenaming] = useState<CloudResourceFile>();
  const [renameValue, setRenameValue] = useState('');
  const [removing, setRemoving] = useState<CloudResourceFile>();
  const [downloading, setDownloading] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadTasks, setUploadTasks] = useState<readonly UploadTask[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteResult, setDeleteResult] = useState<{ readonly deleted: number; readonly failed: readonly { readonly fileId: string; readonly message: string }[] }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const pickedFiles = useRef(new Map<string, File>());
  const taskSeq = useRef(0);

  /** 排序、筛选、分页全部交给后台，界面按返回结果直接渲染。 */
  const load = async (
    nextPage = page, nextQuery = query, nextSource = source, nextKey = sortKey, nextDirection = sortDirection,
    nextType = fileType, nextFrom = startTime, nextTo = endTime,
  ) => {
    setLoading(true); setError(''); setSelected(new Set());
    try {
      const value = await cloud.list({
        query: nextQuery,
        source: nextSource,
        page: nextPage,
        pageSize: PAGE_SIZE,
        ...(nextType ? { fileType: nextType } : {}),
        ...(nextFrom ? { startTime: backendTime(nextFrom) } : {}),
        ...(nextTo ? { endTime: backendTime(nextTo) } : {}),
        sortField: SORT_FIELDS[nextKey],
        sortOrder: nextDirection,
      });
      setPage(nextPage);
      setState({ ...value, page: nextPage, pageSize: PAGE_SIZE });
      if (value.enabled && value.connected) setQuota(await cloud.quota().catch(() => undefined));
      else setQuota(undefined);
    } catch (cause) {
      // 网络不可达/超时：整块显示「未连接」，不让界面一直停在读取中。
      if (cause instanceof CloudConnectionError) {
        setState({ enabled: true, connected: false, items: [], total: 0, page: nextPage, pageSize: PAGE_SIZE });
        setQuota(undefined);
      } else {
        setError(messageOf(cause, '读取云端资料库失败。'));
      }
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(1, '', 'all', 'uploadedAt', 'desc'); }, []);

  const search = (nextSource = source) => {
    setQuery(input); setSource(nextSource);
    void load(1, input, nextSource, sortKey, sortDirection);
  };

  /** 类型 / 上传时间范围：任一变化都回到第 1 页重新查询后台。 */
  const changeType = (value: string) => {
    setFileType(value);
    void load(1, query, source, sortKey, sortDirection, value, startTime, endTime);
  };
  const changeRange = (from: string, to: string) => {
    setStartTime(from); setEndTime(to);
    void load(1, query, source, sortKey, sortDirection, fileType, from, to);
  };
  const toggleSelectMode = () => {
    if (selectMode) setSelected(new Set());
    setSelectMode(!selectMode);
  };

  /** 切换排序：换了列默认降序，同列再点则升降切换；页码回到第 1 页并重新请求后台。 */
  const changeSort = (key: SortKey) => {
    const direction: SortDirection = key === sortKey ? (sortDirection === 'asc' ? 'desc' : 'asc') : 'desc';
    setSortKey(key); setSortDirection(direction);
    void load(1, query, source, key, direction);
  };

  const goPage = (nextPage: number) => {
    setPage(nextPage);
    void load(nextPage, query, source, sortKey, sortDirection);
  };

  const download = async (file: CloudResourceFile) => {
    setError(''); setDownloading(file.fileId);
    try {
      // 只使用后台签发的预签名地址，客户端不拼接对象键；文件名由后台 response-content-disposition 决定。
      const url = await cloud.downloadUrl(file.fileId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (cause) {
      setError(messageOf(cause, '获取下载地址失败。'));
    } finally {
      setDownloading('');
    }
  };

  const beginRename = (file: CloudResourceFile) => {
    setRenaming(file); setRenameValue(file.name); setError('');
  };

  const submitRename = async () => {
    if (!renaming) return;
    const name = renameValue.trim();
    if (!name) return;
    setBusy(true); setError('');
    try {
      await cloud.rename(renaming.fileId, name);
      setRenaming(undefined);
      await load(page, query, source, sortKey, sortDirection);
    } catch (cause) {
      setError(messageOf(cause, '重命名失败。'));
    } finally { setBusy(false); }
  };

  const submitRemove = async () => {
    if (!removing) return;
    setBusy(true); setError('');
    try {
      await cloud.remove(removing.fileId);
      setRemoving(undefined);
      const nextPage = state && state.items.length === 1 && page > 1 ? page - 1 : page;
      await load(nextPage, query, source, sortKey, sortDirection);
    } catch (cause) {
      setError(messageOf(cause, '删除失败。'));
    } finally { setBusy(false); }
  };

  const items = state?.items ?? [];
  const totalPages = state ? Math.max(1, Math.ceil(state.total / Math.max(1, state.pageSize || PAGE_SIZE))) : 1;
  // 已用空间很小时也要看得见进度，至少给 2% 的可见宽度。
  const quotaPercent = quota && quota.usedBytes > 0
    ? Math.min(100, Math.max(2, (quota.usedBytes / Math.max(1, quota.limitBytes)) * 100))
    : 0;
  const uploadDone = uploadTasks.filter(task => task.status === 'done').length;
  const uploadCurrent = uploadTasks.find(task => task.status === 'uploading');
  const uploadPercent = uploadTasks.length === 0
    ? 0
    : Math.round(((uploadDone + (uploadCurrent?.progress ?? 0)) / uploadTasks.length) * 100);
  const selectedItems = items.filter(file => selected.has(file.fileId));
  const allSelected = items.length > 0 && selectedItems.length === items.length;
  useEffect(() => {
    const node = selectAllRef.current;
    if (node) node.indeterminate = selectedItems.length > 0 && selectedItems.length < items.length;
  }, [selectedItems.length, items.length]);
  const toggleAll = (checked: boolean) => setSelected(checked ? new Set(items.map(file => file.fileId)) : new Set());
  const toggleOne = (fileId: string, checked: boolean) => setSelected(old => {
    const next = new Set(old);
    if (checked) next.add(fileId); else next.delete(fileId);
    return next;
  });
  const openBatchDelete = () => { setDeleteError(''); setDeleteResult(undefined); setConfirmDelete(true); };
  const submitBatchDelete = async () => {
    if (deleting || selectedItems.length === 0) return;
    const ids = selectedItems.map(file => file.fileId);
    setDeleting(true); setDeleteError(''); setDeleteResult(undefined);
    try {
      const result = await cloud.deleteFiles(ids);
      setDeleteResult(result);
      setSelected(new Set());
      setSelectMode(false);
      await load(1, query, source, sortKey, sortDirection);
    } catch (cause) {
      setDeleteError(messageOf(cause, '批量删除失败。'));
    } finally { setDeleting(false); }
  };
  const patchTask = (id: string, patch: Partial<UploadTask>) =>
    setUploadTasks(old => old.map(row => row.id === id ? { ...row, ...patch } : row));
  const runUpload = async (task: UploadTask): Promise<boolean> => {
    const file = pickedFiles.current.get(task.id);
    if (!file) return false;
    patchTask(task.id, { status: 'uploading', progress: 0, message: undefined, retryable: undefined });
    try {
      await cloud.uploadFile(file, {
        onProgress: (loaded, total) => patchTask(task.id, { progress: total > 0 ? Math.min(1, loaded / total) : 0 }),
      });
      patchTask(task.id, { status: 'done', progress: 1 });
      return true;
    } catch (cause) {
      patchTask(task.id, { status: 'failed', retryable: true, message: messageOf(cause, '上传失败，请重试。') });
      return false;
    }
  };
  /** 多选文件先整体校验（单文件 200MB、剩余配额），再按队列逐个上传。 */
  const acceptFiles = async (list: FileList | null) => {
    // input.value 置空会清空原 FileList，先取出快照再重置输入框，方便重复选择同一文件。
    const files = list ? Array.from(list) : [];
    if (fileInput.current) fileInput.current.value = '';
    if (files.length === 0 || uploading) return;
    setError('');
    let currentQuota = quota;
    if (!currentQuota?.connected) currentQuota = await cloud.quota().catch(() => undefined);
    if (!currentQuota?.connected) { setError('无法获取云端剩余空间，请稍后重试。'); return; }
    setQuota(currentQuota);
    let remaining = Math.max(0, currentQuota.limitBytes - currentQuota.usedBytes);
    const tasks = files.map(file => {
      const id = `upload-${taskSeq.current += 1}`;
      const task: UploadTask = { id, name: file.name, size: file.size, status: 'pending', progress: 0 };
      if (file.size === 0) return { ...task, status: 'failed' as const, message: '文件为空，无法上传。' };
      if (file.size > SINGLE_FILE_LIMIT) return { ...task, status: 'failed' as const, message: '超过单文件 200MB 限制，不能上传。' };
      if (file.size > remaining) return { ...task, status: 'failed' as const, message: `超过剩余空间（剩余 ${formatBytes(remaining)}），请先清理云端文件。` };
      remaining -= file.size;
      pickedFiles.current.set(id, file);
      return task;
    });
    setUploadTasks(tasks);
    const queue = tasks.filter(task => task.status === 'pending');
    if (queue.length === 0) return;
    setUploading(true);
    let succeeded = 0;
    for (const task of queue) if (await runUpload(task)) succeeded += 1;
    setUploading(false);
    if (succeeded > 0) await load(1, query, source, sortKey, sortDirection);
  };
  const retryUpload = async (task: UploadTask) => {
    if (uploading || !pickedFiles.current.has(task.id)) return;
    setUploading(true);
    const succeeded = await runUpload(task);
    setUploading(false);
    if (succeeded) await load(1, query, source, sortKey, sortDirection);
  };
  const sortIcon = (key: SortKey) => {
    const active = sortKey === key;
    return <svg className="wd-sort-icon" width="10" height="12" viewBox="0 0 10 12" aria-hidden="true" focusable="false">
      <path className={active && sortDirection === 'asc' ? 'on' : ''} d="M5 1.5 8.1 4.9H1.9z" />
      <path className={active && sortDirection === 'desc' ? 'on' : ''} d="M5 10.5 1.9 7.1h6.2z" />
    </svg>;
  };

  return <div className="wd-library-list-view wd-cloud-view" data-workdsh-cloud-view>
    <div className="wd-cloud-head">
      <div>
        <h2>云端资料库</h2>
        <p>对话上传与人工上传文件统一存放在这里。</p>
      </div>
    </div>
    {quota?.connected ? <div className="wd-cloud-quota" data-workdsh-cloud-quota>
      <span>空间配额</span>
      <div className="wd-cloud-quota-track"><i style={{ width: `${quotaPercent}%`, minWidth: quota.usedBytes > 0 ? 6 : 0 }} /></div>
      <b>{formatBytes(quota.usedBytes)} / {formatBytes(quota.limitBytes)}</b>
    </div> : null}
    {uploadTasks.length > 0 ? <div className="wd-cloud-uploads" data-workdsh-cloud-uploads>
      <div className="wd-cloud-uploads-head">
        <span>上传文件</span>
        <span className="wd-cloud-uploads-count">已完成 {uploadDone} / {uploadTasks.length}</span>
        {!uploading ? <button type="button" className="wd-cloud-uploads-clear" onClick={() => { setUploadTasks([]); pickedFiles.current.clear(); }}>清除</button> : null}
      </div>
      <ul>
        {uploadTasks.map(task => <li key={task.id} data-status={task.status}>
          <span className="wd-cloud-uploads-name" title={task.name}>{task.name}</span>
          <span className="wd-cloud-uploads-size">{formatBytes(task.size)}</span>
          <span className="wd-cloud-uploads-status">
            {task.status === 'pending' ? '等待中'
              : task.status === 'uploading' ? `上传中 ${Math.round(task.progress * 100)}%`
              : task.status === 'done' ? '上传成功'
              : `失败：${task.message ?? '请重试'}`}
          </span>
          {task.status === 'failed' && task.retryable
            ? <button type="button" className="wd-cloud-uploads-retry" disabled={uploading} onClick={() => void retryUpload(task)}>重试</button>
            : null}
        </li>)}
      </ul>
      {uploading ? <div className="wd-cloud-uploads-track"><i style={{ width: `${uploadPercent}%` }} /></div> : null}
    </div> : null}
    {error ? <div className="wd-cloud-error" role="alert">{error}</div> : null}
    {!state && loading ? <div className="wd-library-state">正在查询云端资料库…</div>
      : !state ? <div className="wd-library-state"><p>云端资料库暂时不可用。</p><Button onClick={() => void load(1, query, source)}>重试</Button></div>
      : !state.enabled ? <div className="wd-library-state" data-workdsh-cloud-disabled="account">当前登录模式不支持云端资料库，请使用账号登录后重试。</div>
      : !state.connected ? <div className="wd-library-state" data-workdsh-cloud-disabled="unconnected"><p>未连接云端资料库，请检查后台地址与登录状态。</p><Button onClick={() => void load(page, query, source)}>重新连接</Button></div>
      : <>
        <div className="wd-cloud-toolbar">
          <form className="wd-search-form" onSubmit={event => { event.preventDefault(); search(); }}>
            <SearchField value={input} onChange={setInput} placeholder="请输入文件名进行搜索" />
            <button type="submit" className="wd-cloud-action-btn" disabled={loading}>搜索</button>
          </form>
          <input
            ref={fileInput}
            className="wd-cloud-file-input"
            type="file"
            multiple
            onChange={event => void acceptFiles(event.currentTarget.files)}
          />
          <button type="button" className="wd-cloud-action-btn" disabled={uploading} onClick={() => fileInput.current?.click()}>
            {uploading ? '上传中…' : '上传文件'}
          </button>
          <button type="button" className="wd-cloud-action-btn" disabled={uploading || loading} onClick={toggleSelectMode}>
            {selectMode ? '退出选择' : '批量删除'}
          </button>
          {selectMode && selected.size > 0 ? <button type="button" className="wd-cloud-action-btn" disabled={deleting} onClick={openBatchDelete}>删除选中 ({selected.size})</button> : null}
        </div>
        <div className="wd-library-filters">
          <label className="wd-cloud-field">
            <span className="wd-cloud-field-label">全部来源：</span>
            <Select aria-label="云端文件来源" value={source} onChange={event => search(event.currentTarget.value as CloudResourceSourceFilter)}>
              <option value="all">全部来源</option>
              <option value="chat">对话上传</option>
              <option value="library">人工上传</option>
            </Select>
          </label>
          <label className="wd-cloud-field">
            <span className="wd-cloud-field-label">全部类型：</span>
            <Select aria-label="云端文件类型" value={fileType} onChange={event => changeType(event.currentTarget.value)}>
              <option value="">全部类型</option>
              <option value="document">文档</option>
              <option value="image">图片</option>
              <option value="archive">压缩包</option>
              <option value="video">视频</option>
              <option value="audio">音频</option>
              <option value="other">其他</option>
            </Select>
          </label>
          <span className="wd-cloud-range">
            <span className="wd-cloud-field-label">上传时间：</span>
            <TongyunDatePicker
              value={startTime}
              placeholder="开始时间"
              ariaLabel="上传开始时间"
              onChange={value => changeRange(value, endTime)}
            />
            <span>至</span>
            <TongyunDatePicker
              value={endTime}
              placeholder="结束时间"
              ariaLabel="上传结束时间"
              onChange={value => changeRange(startTime, value)}
            />
            {startTime || endTime ? <button type="button" className="wd-cloud-range-clear" onClick={() => changeRange('', '')}>清空时间</button> : null}
          </span>
          {query ? <button type="button" className="wd-cloud-clear" onClick={() => { setInput(''); setQuery(''); void load(1, '', source, sortKey, sortDirection); }}>清除搜索</button> : null}
        </div>
        {loading ? <div className="wd-library-state">正在查询…</div> : null}
        {!loading && items.length === 0 ? <div className="wd-library-state">{query ? '没有找到匹配的云端文件。' : '云端资料库还没有文件。'}</div> : null}
        {!loading && items.length > 0 ? <div className="wd-cloud-panel">
          <div className="wd-cloud-table-wrap">
            <table className="wd-cloud-table" data-workdsh-cloud-table>
              <thead>
                <tr>
                  {selectMode ? <th className="col-check">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      className="wd-cloud-check"
                      checked={allSelected}
                      disabled={loading || deleting || items.length === 0}
                      aria-label="全选云端文件"
                      onChange={event => toggleAll(event.currentTarget.checked)}
                    />
                  </th> : null}
                  <th className="col-no">序号</th>
                  <th className="col-name">文件名</th>
                  <th className="col-type">类型</th>
                  <th className={`col-sort${sortKey === 'size' ? ' active' : ''}`}>
                    <button type="button" onClick={() => changeSort('size')} aria-label="按大小排序">大小{sortIcon('size')}</button>
                  </th>
                  <th className={`col-sort${sortKey === 'uploadedAt' ? ' active' : ''}`}>
                    <button type="button" onClick={() => changeSort('uploadedAt')} aria-label="按上传时间排序">上传时间{sortIcon('uploadedAt')}</button>
                  </th>
                  <th className="col-source">来源</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((file, index) => <tr key={file.fileId} data-workdsh-cloud-file data-source={file.source}>
                  {selectMode ? <td className="col-check">
                    <input
                      type="checkbox"
                      className="wd-cloud-check"
                      checked={selected.has(file.fileId)}
                      disabled={deleting}
                      aria-label={`选择 ${file.name}`}
                      onChange={event => toggleOne(file.fileId, event.currentTarget.checked)}
                    />
                  </td> : null}
                  <td className="col-no">{(page - 1) * PAGE_SIZE + index + 1}</td>
                  <td className="col-name">
                    <div className="wd-cloud-name">
                      <span className="wd-cloud-tile">{tileLabel(file)}</span>
                      {renaming?.fileId === file.fileId
                        ? <input
                          className="wd-cloud-rename-input"
                          autoFocus
                          value={renameValue}
                          onChange={event => setRenameValue(event.currentTarget.value)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') { event.preventDefault(); void submitRename(); }
                            if (event.key === 'Escape') setRenaming(undefined);
                          }}
                        />
                        : <span className="wd-cloud-filename" title={file.name}>{file.name}</span>}
                    </div>
                  </td>
                  <td className="col-type">{fileTypeLabel(file)}</td>
                  <td className="col-sort">{formatBytes(file.size)}</td>
                  <td className="col-sort">{formatTime(file.uploadedAt)}</td>
                  <td className="col-source">
                    <span className={`wd-cloud-src ${file.source === 'chat' ? 'chat' : 'lib'}`}>
                      {file.source === 'chat' ? '对话上传' : '人工上传'}
                    </span>
                  </td>
                  <td className="col-actions">
                    {renaming?.fileId === file.fileId
                      ? <div className="wd-cloud-row-actions">
                        <button type="button" className="primary" disabled={busy || !renameValue.trim()} onClick={() => void submitRename()}>确定</button>
                        <button type="button" disabled={busy} onClick={() => setRenaming(undefined)}>取消</button>
                      </div>
                      : <div className="wd-cloud-row-actions">
                        <button type="button" disabled={downloading === file.fileId} onClick={() => void download(file)}>{downloading === file.fileId ? '准备中…' : '下载'}</button>
                        <button type="button" onClick={() => beginRename(file)}>重命名</button>
                        <button type="button" className="danger" onClick={() => setRemoving(file)}>删除</button>
                      </div>}
                  </td>
                </tr>)}
              </tbody>
            </table>
          </div>
          <div className="wd-cloud-pager">
            <span>共 {state.total} 个文件 · 每页 {PAGE_SIZE} 个</span>
            <div>
              <button type="button" disabled={page <= 1} onClick={() => goPage(page - 1)} aria-label="上一页">‹</button>
              {Array.from({ length: totalPages }, (_, index) => index + 1)
                .filter(value => value === 1 || value === totalPages || Math.abs(value - page) <= 1)
                .map((value, index, list) => <span key={value} className="wd-cloud-pager-slot">
                  {index > 0 && value - list[index - 1]! > 1 ? <span className="wd-cloud-pager-gap">…</span> : null}
                  <button type="button" className={value === page ? 'active' : ''} onClick={() => goPage(value)}>{value}</button>
                </span>)}
              <button type="button" disabled={page >= totalPages} onClick={() => goPage(page + 1)} aria-label="下一页">›</button>
            </div>
          </div>
        </div> : null}
      </>}
    <TongyunConfirmModal
      open={confirmDelete}
      label="删除云端文件"
      title="删除云端文件"
      subtitle={deleteResult
        ? `成功删除 ${deleteResult.deleted} 条${deleteResult.failed.length > 0 ? `，失败 ${deleteResult.failed.length} 条` : ''}。`
        : `确定删除选中的 ${selectedItems.length} 个云端文件？删除后无法恢复。`}
      width={500}
      onClose={() => { if (!deleting) setConfirmDelete(false); }}
      buttons={deleteResult
        ? [{ text: '关闭', tone: 'secondary', onClick: () => setConfirmDelete(false) }]
        : [
            { text: '取消', tone: 'secondary', disabled: deleting, onClick: () => setConfirmDelete(false) },
            {
              text: deleting ? '删除中…' : '确认删除',
              tone: 'danger-outline',
              loading: deleting,
              disabled: selectedItems.length === 0,
              onClick: () => void submitBatchDelete(),
            },
          ]}
    >
      {deleteResult?.failed.map(row => <p key={row.fileId} className="wd-cloud-dialog-error">{row.message}</p>)}
      {deleteError ? <p className="wd-cloud-dialog-error">{deleteError}</p> : null}
    </TongyunConfirmModal>
    <TongyunConfirmModal
      open={Boolean(removing)}
      label={removing ? `删除“${removing.name}”` : '删除云端文件'}
      title="删除云端文件"
      subtitle={`删除“${removing?.name ?? ''}”后，云端文件将无法恢复。`}
      width={500}
      onClose={() => setRemoving(undefined)}
      buttons={[
        { text: '取消', tone: 'secondary', disabled: busy, onClick: () => setRemoving(undefined) },
        { text: '确认删除', tone: 'danger-outline', loading: busy, onClick: () => void submitRemove() },
      ]}
    />
  </div>;
}
