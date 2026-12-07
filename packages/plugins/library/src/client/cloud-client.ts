/**
 * 云端资料库客户端接口声明（唯一入口）。
 *
 * 所有云端资料库请求方法集中在这里：status / upload / job / cancel 与
 * list / quota / rename / remove / downloadUrl。
 * 渲染层只调用本模块，不再自行拼路径；后台真实地址与 JWT 全部留在 Host。
 * 后台路径由 `apps/desktop/src/app-config.ts` 的 `APP_CONFIG_DEFAULTS.server` 维护，
 * 经 `.cloud-library.patch.yml` 注入 Host 服务。
 */
import type {
  CloudCancelValue, CloudJobValue, CloudResourceBatchDeleteValue, CloudResourceCheckValue, CloudResourceListValue,
  CloudResourceQuotaValue, CloudResourceSortField, CloudResourceSortOrder, CloudResourceSourceFilter,
  CloudResourceUploadValue, CloudStartValue, CloudStatusValue,
} from '../cloud/contract.js';
import { CLOUD_LIBRARY_UPLOAD_PATH } from '../cloud/limits.js';

/** Host 路由：渲染层只连这里（Connection 已认证围栏内）。 */
export const CLOUD_LIBRARY_ROUTE = '/api/workdsh-cloud-library';
/** 手动上传本地文件的 Host 路由：请求体是文件原始字节。 */
export const CLOUD_LIBRARY_UPLOAD_ROUTE = CLOUD_LIBRARY_UPLOAD_PATH;

export interface CloudResourceListInput {
  readonly query?: string;
  readonly source?: CloudResourceSourceFilter;
  readonly page?: number;
  readonly pageSize?: number;
  /** 类型筛选：后台按扩展名/类型匹配。 */
  readonly fileType?: string;
  /** 上传时间范围（YYYY-MM-DD）；只传有值的一端。 */
  readonly startTime?: string;
  readonly endTime?: string;
  /** 排序交给后台完成，客户端不再本地排序。 */
  readonly sortField?: CloudResourceSortField;
  readonly sortOrder?: CloudResourceSortOrder;
}

/** 后台明确返回的业务错误；`code` 用于区分未连接/未授权等。 */
export class CloudRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'CloudRequestError';
  }
}

/** 网络不可达或超时：界面据此整块显示「未连接」，而不是一直停在读取中。 */
export class CloudConnectionError extends CloudRequestError {
  constructor(message: string) {
    super(message);
    this.name = 'CloudConnectionError';
  }
}

/** 列表/配额要尽快给出连接状态，避免后台挂起时界面长时间停在加载中。 */
const LIST_TIMEOUT_MS = 15_000;
const ACTION_TIMEOUT_MS = 20_000;
/** 预览要下载完整文件，大文件给足超时。 */
const PREVIEW_TIMEOUT_MS = 120_000;

const decodeBase64 = (value: string): Uint8Array => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

const invoke = async <T>(action: string, payload: object, signal: AbortSignal | undefined, timeoutMs: number): Promise<T> => {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(CLOUD_LIBRARY_ROUTE, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...payload }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (cause) {
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) {
      throw new CloudConnectionError('连接云端资料库超时，请检查网络后重试。');
    }
    if (cause instanceof TypeError) throw new CloudConnectionError('无法连接云端资料库，请检查网络后重试。');
    throw cause;
  }
  const result = await response.json() as { ok?: boolean; value?: T; error?: { code?: string; message?: string } };
  if (!result.ok) throw new CloudRequestError(result.error?.message ?? '云端资料库操作失败。', result.error?.code);
  return result.value as T;
};

const mergeSignal = (lifetime: AbortSignal | undefined, signal: AbortSignal | undefined): AbortSignal | undefined => {
  if (lifetime && signal) return AbortSignal.any([lifetime, signal]);
  return signal ?? lifetime;
};

/** 手动上传可选回调：XHR 提供真实字节进度；大文件给足超时。 */
export interface CloudUploadOptions {
  readonly onProgress?: (loaded: number, total: number) => void;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

const UPLOAD_TIMEOUT_MS = 10 * 60_000;

/** 原始字节直传 Host：文件名/类型放查询参数，避免 200MB 文件 base64 膨胀。 */
const uploadWithProgress = (file: File, signal: AbortSignal | undefined, options: CloudUploadOptions): Promise<CloudResourceUploadValue> => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(new CloudConnectionError('上传已取消。')); return; }
  const params = new URLSearchParams({ name: file.name });
  if (file.type) params.set('mimeType', file.type);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `${CLOUD_LIBRARY_UPLOAD_ROUTE}?${params.toString()}`);
  xhr.timeout = options.timeoutMs ?? UPLOAD_TIMEOUT_MS;
  xhr.responseType = 'json';
  let settled = false;
  const finish = (run: () => void) => {
    if (settled) return;
    settled = true;
    signal?.removeEventListener('abort', abort);
    run();
  };
  const abort = () => finish(() => { xhr.abort(); reject(new CloudConnectionError('上传已取消。')); });
  signal?.addEventListener('abort', abort, { once: true });
  xhr.upload.onprogress = event => {
    if (event.lengthComputable && options.onProgress) options.onProgress(event.loaded, event.total);
  };
  xhr.onload = () => finish(() => {
    const body = xhr.response as { ok?: boolean; value?: CloudResourceUploadValue; error?: { code?: string; message?: string } } | null;
    if (body?.ok === true && body.value) resolve(body.value);
    else reject(new CloudRequestError(body?.error?.message ?? '上传文件失败。', body?.error?.code));
  });
  xhr.onerror = () => finish(() => reject(new CloudConnectionError('无法连接云端资料库，请检查网络后重试。')));
  xhr.ontimeout = () => finish(() => reject(new CloudConnectionError('上传文件超时，请重试。')));
  xhr.onabort = () => finish(() => reject(new CloudConnectionError('上传已取消。')));
  xhr.send(file);
});

/** 云端资料库全部请求动作；界面层只需依赖这个对象。 */
export function createCloudLibraryClient(lifetime?: AbortSignal) {
  const call = <T>(action: string, payload: object, signal?: AbortSignal, timeoutMs = ACTION_TIMEOUT_MS): Promise<T> =>
    invoke<T>(action, payload, mergeSignal(lifetime, signal), timeoutMs);
  return {
    status: (actionUrl: string, signal?: AbortSignal) => call<CloudStatusValue>('status', { actionUrl }, signal),
    start: (actionUrl: string, signal?: AbortSignal) => call<CloudStartValue>('upload', { actionUrl }, signal),
    job: (jobId: string, signal?: AbortSignal) => call<CloudJobValue>('job', { jobId }, signal),
    cancelJob: (jobId: string) => call<CloudCancelValue>('cancel', { jobId }),
    list: (input: CloudResourceListInput) => call<CloudResourceListValue>('resource-list', input, undefined, LIST_TIMEOUT_MS),
    quota: () => call<CloudResourceQuotaValue>('resource-quota', {}, undefined, LIST_TIMEOUT_MS),
    rename: (fileId: string, name: string) => call<void>('resource-rename', { fileId, name }),
    remove: (fileId: string) => call<void>('resource-delete', { fileId }),
    /** 批量校验 fileId 是否仍存在；接口未升级时抛 `cloud/endpoint-missing`。 */
    check: (fileIds: readonly string[]) => call<CloudResourceCheckValue>('resource-check', { fileIds }),
    /** 批量软删除；接口未升级时抛 `cloud/endpoint-missing`。 */
    deleteFiles: (fileIds: readonly string[]) => call<CloudResourceBatchDeleteValue>('resource-batch-delete', { fileIds }),
    downloadUrl: async (fileId: string) => (await call<{ url: string }>('resource-download', { fileId })).url,
    /** 预览：Host 下载云端文件并返回字节；超过预览上限时抛 `cloud/preview-too-large`。 */
    readOriginal: async (fileId: string, signal?: AbortSignal) =>
      decodeBase64((await call<{ base64: string }>('resource-original', { fileId }, signal, PREVIEW_TIMEOUT_MS)).base64),
    /** 检索文本预览：Host 下载并转换 docx/pptx/xlsx，不依赖 Office 插件。 */
    readText: (fileId: string, name: string, signal?: AbortSignal) =>
      call<{ markdown: string; warnings: readonly string[] }>('resource-text', { fileId, name }, signal, PREVIEW_TIMEOUT_MS),
    /** 手动上传本地文件到资料库（source=library），逐个文件调用。 */
    uploadFile: (file: File, options: CloudUploadOptions = {}) => uploadWithProgress(file, mergeSignal(lifetime, options.signal), options),
  };
}

export type CloudLibraryClient = ReturnType<typeof createCloudLibraryClient>;
