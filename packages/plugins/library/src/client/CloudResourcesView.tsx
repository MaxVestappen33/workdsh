/** 资料库左侧「云端资料库」视图：表格列表、搜索、来源筛选、排序、分页、下载、重命名、删除、手动上传与配额。 */
import { useEffect, useRef, useState } from 'react';
import { Button, Select, TongyunConfirmModal, TongyunDatePicker, TongyunTagSingle } from 'workdsh-ui';
import type { LibraryAssetKind, LibraryOriginalPreviewRegistry } from 'workdsh-contracts/library';
import type {
  CloudResourceFile, CloudResourceListValue, CloudResourceQuotaValue, CloudResourceSortField, CloudResourceSourceFilter,
} from '../cloud/contract.js';
import { CLOUD_LIBRARY_LIMITS, CLOUD_PREVIEW_BYTES, cloudMediaType } from '../cloud/limits.js';
import { CloudConnectionError, type CloudLibraryClient } from './cloud-client.js';
import { MarkdownDocument } from './markdown.js';
import { SearchField } from './SearchField.js';

const PAGE_SIZE = 20;

/** 单文件上限与 Host/后台保持一致。 */
const SINGLE_FILE_LIMIT = CLOUD_LIBRARY_LIMITS.singleFileBytes;

/** 纯文本预览最多渲染这么多字符，超出后提示下载查看，避免超大日志拖垮界面。 */
const PREVIEW_TEXT_LIMIT = 2_000_000;

/** 可直接按文本预览的扩展名；HTML、Markdown、图片与 Office 另有专门分支。 */
const TEXT_EXTENSIONS = new Set([
  'txt', 'csv', 'tsv', 'json', 'log', 'xml', 'yml', 'yaml', 'ini', 'conf', 'sql',
  'ts', 'tsx', 'js', 'jsx', 'css', 'py', 'java', 'go', 'rs', 'sh', 'md', 'markdown', 'html', 'htm',
]);

type PreviewKind = 'markdown' | 'text' | 'html' | 'pdf' | 'image' | 'office' | 'converted' | 'none';

const IMAGE_MIME: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
};

/** 预览分流：本地资料库能预览的类型之外，云端额外支持图片，压缩包/音视频统一提示下载。 */
function previewKindOf(file: CloudResourceFile, canOpen: (kind: LibraryAssetKind) => boolean): PreviewKind {
  const extension = extensionOf(file.name);
  const mimeType = file.mimeType.toLowerCase();
  if (extension === 'md' || extension === 'markdown' || mimeType === 'text/markdown') return 'markdown';
  if (extension === 'html' || extension === 'htm' || mimeType === 'text/html') return 'html';
  if (extension === 'pdf' || mimeType === 'application/pdf') return 'pdf';
  if ((extension === 'docx' || extension === 'pptx' || extension === 'xlsx') && canOpen(extension as LibraryAssetKind)) return 'office';
  if (extension === 'docx' || extension === 'pptx' || extension === 'xlsx') return 'converted';
  if (mimeType.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(extension)) return 'image';
  if (TEXT_EXTENSIONS.has(extension) || mimeType.startsWith('text/')) return 'text';
  return 'none';
}

/** HTML 预览必须在隔离 iframe 中运行：禁止联网、禁止嵌入其他页面。 */
function isolatedHtml(source: string) {
  const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; media-src data: blob:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; connect-src \'none\'; frame-src \'none\';">';
  return /<head(?:\s[^>]*)?>/i.test(source) ? source.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${policy}`) : `${policy}${source}`;
}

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
/** 附件读取阶段的错误文案：预览上限在这里转换成“无法添加到对话”。 */
const attachmentErrorText = (cause: unknown): string => {
  const raw = cause instanceof Error ? cause.message : '';
  if (raw === 'cloud/preview-too-large') return '文件超过 50MB，无法添加到对话，请下载后查看。';
  return messageOf(cause, '读取失败，请稍后重试。');
};

/** 云端资料库整块视图；未登录账号或后台不可达时整块置灰并给出明确提示。 */
export function CloudResourcesView({ cloud, previewRegistry, startConversationWithUploads }: { cloud: CloudLibraryClient; previewRegistry: LibraryOriginalPreviewRegistry; startConversationWithUploads: (files: File[]) => Promise<void> }) {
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
  const [preview, setPreview] = useState<{ file: CloudResourceFile; kind: PreviewKind }>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewText, setPreviewText] = useState('');
  const [previewWarnings, setPreviewWarnings] = useState<readonly string[]>([]);
  const [previewUrl, setPreviewUrl] = useState('');
  const [previewOffice, setPreviewOffice] = useState<{ file: CloudResourceFile; kind: 'docx' | 'pptx' | 'xlsx'; bytes: Uint8Array }>();
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [importing, setImporting] = useState(false);
  const previewRequest = useRef<AbortController | undefined>(undefined);
  const importRequest = useRef<AbortController | undefined>(undefined);
  const officeHost = useRef<HTMLDivElement>(null);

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
  useEffect(() => () => { previewRequest.current?.abort(); importRequest.current?.abort(); }, []);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  useEffect(() => {
    if (!previewOffice || !officeHost.current) return;
    let dispose = () => {};
    let active = true;
    void previewRegistry.mount(officeHost.current, {
      name: previewOffice.file.name,
      kind: previewOffice.kind,
      bytes: previewOffice.bytes,
    }).then(next => { if (active) dispose = next; else next(); }).catch(() => {
      if (active) setPreviewError('系统文件预览暂时不可用，请下载后查看。');
    });
    return () => { active = false; dispose(); };
  }, [previewOffice, previewRegistry]);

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

  const closePreview = () => {
    previewRequest.current?.abort();
    previewRequest.current = undefined;
    setPreviewExpanded(false);
    setPreview(undefined);
    setPreviewLoading(false);
    setPreviewError('');
    setPreviewText('');
    setPreviewWarnings([]);
    setPreviewUrl('');
    setPreviewOffice(undefined);
  };

  /** 右侧预览：按扩展名分流；字节经 Host 读取，超过 50MB 或不可预览时给出明确提示。 */
  const openPreview = async (file: CloudResourceFile) => {
    previewRequest.current?.abort();
    const kind = previewKindOf(file, value => previewRegistry.canOpen(value));
    setPreview({ file, kind });
    setPreviewLoading(false);
    setPreviewError('');
    setPreviewText('');
    setPreviewWarnings([]);
    setPreviewUrl('');
    setPreviewOffice(undefined);
    if (kind === 'none') return;
    if (file.size > CLOUD_PREVIEW_BYTES) {
      setPreviewError('文件超过 50MB，暂不支持在线预览，请下载后查看。');
      return;
    }
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreviewLoading(true);
    try {
      if (kind === 'converted') {
        const converted = await cloud.readText(file.fileId, file.name, controller.signal);
        if (controller.signal.aborted) return;
        setPreviewWarnings(converted.warnings);
        setPreviewText(converted.markdown.length > PREVIEW_TEXT_LIMIT ? `${converted.markdown.slice(0, PREVIEW_TEXT_LIMIT)}\n\n[内容过长，已截断；请下载后查看完整文件。]` : converted.markdown);
        return;
      }
      const bytes = await cloud.readOriginal(file.fileId, controller.signal);
      if (controller.signal.aborted) return;
      if (kind === 'pdf') {
        setPreviewUrl(URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' })));
      } else if (kind === 'image') {
        const mimeType = IMAGE_MIME[extensionOf(file.name)] ?? (file.mimeType.startsWith('image/') ? file.mimeType : 'application/octet-stream');
        setPreviewUrl(URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeType })));
      } else if (kind === 'office') {
        setPreviewOffice({ file, kind: extensionOf(file.name) as 'docx' | 'pptx' | 'xlsx', bytes });
      } else {
        const decoded = new TextDecoder().decode(bytes);
        setPreviewText(decoded.length > PREVIEW_TEXT_LIMIT ? `${decoded.slice(0, PREVIEW_TEXT_LIMIT)}\n\n[内容过长，已截断；请下载后查看完整文件。]` : decoded);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setPreviewError(messageOf(cause, '读取云端文件失败，请稍后重试。'));
    } finally {
      if (!controller.signal.aborted) setPreviewLoading(false);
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

  /** 把云端文件读成浏览器文件后直接挂到新会话输入框，不做格式校验。 */
  const addFilesToConversation = async (files: CloudResourceFile[]): Promise<boolean> => {
    if (!files.length || importing) return false;
    importRequest.current?.abort();
    const controller = new AbortController();
    importRequest.current = controller;
    setError('');
    setImporting(true);
    try {
      const uploads: File[] = [];
      const failed: Array<{ fileId: string; name: string; message: string }> = [];
      for (const file of files) {
        try {
          const bytes = await cloud.readOriginal(file.fileId, controller.signal);
          const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
          uploads.push(new File([buffer], file.name, { type: file.mimeType || cloudMediaType(file.name) || 'application/octet-stream' }));
        } catch (cause) {
          if (controller.signal.aborted) return false;
          failed.push({ fileId: file.fileId, name: file.name, message: attachmentErrorText(cause) });
        }
      }
      if (controller.signal.aborted) return false;
      if (uploads.length) await startConversationWithUploads(uploads);
      if (failed.length) {
        setSelected(new Set(failed.map(row => row.fileId)));
        const detail = failed.slice(0, 3).map(row => `${row.name}：${row.message}`).join('；');
        setError(`已添加 ${uploads.length} 个，${failed.length} 个未添加${detail ? `（${detail}${failed.length > 3 ? ' 等' : ''}）` : ''}。`);
        return false;
      }
      setSelected(new Set());
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) setError(messageOf(cause, '添加到对话失败，请稍后重试。'));
      return false;
    } finally {
      if (!controller.signal.aborted) setImporting(false);
    }
  };

  const addSelectedToConversation = () => addFilesToConversation(selectedItems);

  /** 预览弹窗内添加失败时关闭弹窗，让顶部错误提示可见。 */
  const addPreviewToConversation = async () => {
    if (!preview || importing) return;
    if (!await addFilesToConversation([preview.file])) closePreview();
  };

  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (previewExpanded) setPreviewExpanded(false); else closePreview();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preview, previewExpanded]);
  const submitBatchDelete = async () => {
    if (deleting || selectedItems.length === 0) return;
    const ids = selectedItems.map(file => file.fileId);
    setDeleting(true); setDeleteError(''); setDeleteResult(undefined);
    try {
      const result = await cloud.deleteFiles(ids);
      setDeleteResult(result);
      setSelected(new Set());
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
          {/* 禁用按钮不触发原生 title，改用包裹层的 CSS 提示。 */}
          <span className="wd-cloud-action-wrap" data-tip={selected.size === 0 ? '请先选择文件' : undefined}>
            <button type="button" className="wd-cloud-action-btn" disabled={selected.size === 0 || importing || deleting || uploading} onClick={() => void addSelectedToConversation()}>{importing ? '正在添加…' : `添加到新对话 (${selected.size})`}</button>
          </span>
          <span className="wd-cloud-action-wrap" data-tip={selected.size === 0 ? '请先选择文件' : undefined}>
            <button type="button" className="wd-cloud-action-btn" disabled={selected.size === 0 || deleting || importing} onClick={openBatchDelete}>删除选中 ({selected.size})</button>
          </span>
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
                  <th className="col-check">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      className="wd-cloud-check"
                      checked={allSelected}
                      disabled={loading || deleting || items.length === 0}
                      aria-label="全选云端文件"
                      onChange={event => toggleAll(event.currentTarget.checked)}
                    />
                  </th>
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
                  <td className="col-check">
                    <input
                      type="checkbox"
                      className="wd-cloud-check"
                      checked={selected.has(file.fileId)}
                      disabled={deleting}
                      aria-label={`选择 ${file.name}`}
                      onChange={event => toggleOne(file.fileId, event.currentTarget.checked)}
                    />
                  </td>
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
                        <button type="button" onClick={() => void openPreview(file)}>预览</button>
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
    {preview ? <div className="wd-cloud-preview-overlay" onClick={event => { if (event.target === event.currentTarget) closePreview(); }}>
      <div className={`wd-cloud-preview${previewExpanded ? ' fullscreen' : ''}`} role="dialog" aria-modal="true" aria-label="云端文件预览" data-workdsh-cloud-preview>
      <header className="wd-cloud-preview-head">
        <div className="wd-cloud-preview-crumbs">
          <span>云端资料库</span><b>/</b><strong title={preview.file.name}>{preview.file.name}</strong>
        </div>
        <div className="wd-cloud-preview-actions">
          <button type="button" className="wd-cloud-tag-btn" onClick={() => setPreviewExpanded(value => !value)}>
            <TongyunTagSingle tone="blue">{previewExpanded ? '退出全屏' : '全屏'}</TongyunTagSingle>
          </button>
          <button type="button" className="wd-cloud-tag-btn" disabled={downloading === preview.file.fileId} onClick={() => void download(preview.file)}>
            <TongyunTagSingle tone="cyan">{downloading === preview.file.fileId ? '准备中…' : '下载'}</TongyunTagSingle>
          </button>
          <button type="button" className="wd-cloud-tag-btn" disabled={importing} onClick={() => void addPreviewToConversation()}>
            <TongyunTagSingle tone="green">{importing ? '添加中…' : '添加到新会话'}</TongyunTagSingle>
          </button>
          <button type="button" className="wd-cloud-preview-close" aria-label="关闭预览" onClick={closePreview}>✕</button>
        </div>
      </header>
      <div className="wd-cloud-preview-meta">
        <span>{fileTypeLabel(preview.file)}</span>
        <span>{formatBytes(preview.file.size)}</span>
        <span>{formatTime(preview.file.uploadedAt)}</span>
      </div>
      <div className="wd-cloud-preview-body" data-kind={preview.kind}>
        {previewLoading ? <div className="wd-cloud-preview-state">正在读取云端文件…</div>
          : previewError ? <div className="wd-cloud-preview-state error">{previewError}</div>
          : preview.kind === 'none' ? <div className="wd-cloud-preview-state">该类型暂不支持在线预览，请下载后查看。</div>
          : preview.kind === 'pdf' && previewUrl ? <iframe className="wd-cloud-preview-frame" title={preview.file.name} src={previewUrl} />
          : preview.kind === 'image' && previewUrl ? <div className="wd-cloud-preview-image"><img src={previewUrl} alt={preview.file.name} /></div>
          : preview.kind === 'html' ? <iframe className="wd-cloud-preview-frame" title={preview.file.name} sandbox="allow-scripts" srcDoc={isolatedHtml(previewText)} />
          : preview.kind === 'office' ? <div ref={officeHost} className="wd-cloud-preview-office" />
          : preview.kind === 'converted' ? <div className="wd-cloud-preview-paper"><div className="wd-cloud-preview-note">Office 原始预览不可用，显示检索文本</div>{previewWarnings.map(warning => <div key={warning} className="wd-library-conversion-warning" role="note">{warning}</div>)}<pre className="wd-cloud-preview-text">{previewText}</pre></div>
          : preview.kind === 'markdown' ? <div className="wd-cloud-preview-paper"><MarkdownDocument content={previewText} /></div>
          : preview.kind === 'text' ? <div className="wd-cloud-preview-paper"><pre className="wd-cloud-preview-text">{previewText}</pre></div>
          : null}
      </div>
      </div>
    </div> : null}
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
