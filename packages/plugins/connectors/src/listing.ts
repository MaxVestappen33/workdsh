/**
 * MCP 上架申请与资产授权申请：桌面弹窗直提，路径由宿主从 workdsh-app.json 注入。
 */
import type { BackendChannel } from 'workdsh-provider-backend-channel';
import { MarketRequestError } from './market.js';

export interface ConnectorListingPaths {
  readonly listingList: string;
  readonly listingSubmit: string;
  readonly listingWithdraw: string;
  /** 对已有 MCP 档案再次提交上架申请。 */
  readonly listingRelist: string;
  /** 删除草稿 / 已驳回 / 已下架 MCP 档案。 */
  readonly listingDelete: string;
  /** 下架已上架 MCP。 */
  readonly listingOffline: string;
  readonly listingNodes: string;
  readonly listingScenes: string;
  readonly listingDict: string;
  readonly listingUpload: string;
  readonly assetApply: string;
  readonly assetWithdraw: string;
}

export const DEFAULT_CONNECTOR_LISTING_PATHS: ConnectorListingPaths = {
  listingList: '/desktop-client/mcptool/queryMyListingMcpToolList',
  listingSubmit: '/desktop-client/mcptool/listingRequest',
  listingWithdraw: '/desktop-client/mcptool/withdrawListingRequest',
  listingRelist: '/desktop-client/mcptool/submitListing',
  listingDelete: '/desktop-client/mcptool/delete',
  listingOffline: '/desktop-client/mcptool/offline',
  listingNodes: '/desktop-client/queryAiNodeList',
  listingScenes: '/desktop-client/queryAiBizSceneList',
  listingDict: '/desktop-client/getDictItems',
  listingUpload: '/desktop-client/upload',
  assetApply: '/desktop-client/asset/apply',
  assetWithdraw: '/desktop-client/asset/withdrawApply',
};

/** 对已有 MCP 档案再次提交上架申请。 */
export interface ConnectorRelistRequest {
  readonly id: string;
  readonly reason: string;
}

export interface ConnectorListingOption {
  readonly value: string;
  readonly label: string;
}

export interface ConnectorListingNodeOption extends ConnectorListingOption {
  readonly nodeType: 'self' | 'up' | 'peer' | 'down' | string;
}

export interface ConnectorListingSceneNode {
  readonly value: string;
  readonly label: string;
  readonly children: readonly ConnectorListingSceneNode[];
}

export interface ConnectorListingOptions {
  readonly available: boolean;
  readonly reason?: string;
  readonly nodes: readonly ConnectorListingNodeOption[];
  readonly scenes: readonly ConnectorListingSceneNode[];
  readonly publicOptions: readonly ConnectorListingOption[];
}

export interface ConnectorListingQuery {
  readonly page?: number;
  readonly pageSize?: number;
  readonly keyword?: string;
  readonly status?: string;
  /** 业务场景字典 value，多选逗号连接；与 MCP 市场 `bizScene` 同口径。 */
  readonly scene?: string;
  /** 是否内置：下发为 `builtin`（1/0）。 */
  readonly builtin?: boolean;
}

export interface ConnectorListingItem {
  readonly id: string;
  readonly title: string;
  readonly serviceId?: string;
  readonly description?: string;
  readonly version?: string;
  /** 编辑回显：传输协议（stdio / http / sse）。 */
  readonly transport?: 'stdio' | 'http' | 'sse' | 'streamable-http' | string;
  readonly endpoint?: string;
  readonly command?: string;
  readonly args?: string;
  readonly scenes?: readonly string[];
  readonly categoryLabels?: readonly string[];
  /** 是否内置：后台 builtin；缺省表示后台未给出。 */
  readonly builtin?: boolean;
  readonly sourceNode?: string;
  readonly tags?: readonly string[];
  readonly icon?: string;
  readonly isPublic?: string;
  readonly status: string;
  readonly statusText?: string;
  readonly reason?: string;
  /**
   * 审批意见：优先后台 `listingComment`，兼容 `comments` / `rejectReason` 等。
   * 展示侧仅在 status=已驳回 时作为「驳回原因」露出（与技能同口径）。
   */
  readonly comments?: string;
  /** 下架原因：后台 `offlineReason`；展示侧仅在 status=已下架 时露出。 */
  readonly offlineReason?: string;
  /** 创建人：后台 createBy / create_by。 */
  readonly createBy?: string;
  readonly createdAt?: string;
}

export interface ConnectorListingPage {
  readonly items: readonly ConnectorListingItem[];
  readonly total: number;
  readonly page: number;
}

export interface ConnectorListingRequest {
  readonly name: string;
  readonly serviceId: string;
  readonly version: string;
  readonly transport: 'stdio' | 'http' | 'sse' | 'streamable-http';
  readonly endpoint?: string;
  readonly command?: string;
  readonly args?: string;
  readonly description: string;
  readonly bizScene: string;
  readonly sourceNode: string;
  readonly tags?: string;
  readonly isPublic: string;
  readonly reason: string;
  readonly icon?: string;
  readonly requestHeaders?: string;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
/** 审批状态：后台多为字符串字典值，偶发数字时也归一成字符串便于前端按 status===4 判定驳回。 */
const statusCode = (value: unknown): string => {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  return '';
};
/**
 * 审批意见文案：与技能 listingComment/comments 同口径，并兼容专家/MCP 后台常见别名。
 * 雪花 id / UUID 不当作可读驳回原因。
 */
const listingCommentOf = (row: Record<string, unknown>): string | undefined => {
  const candidates: unknown[] = [
    row.listingComment, row.listing_comment, row.comments, row.rejectReason, row.reject_reason,
    row.rejectMsg, row.auditComment, row.bpmComment, row.statusRemark, row.opinion, row.checkComment,
  ];
  if (statusCode(row.status) === '4') candidates.push(row.remark, row.remarks);
  for (const candidate of candidates) {
    const box = record(candidate);
    const value = text(candidate) ?? text(box?.message) ?? text(box?.text) ?? text(box?.comment) ?? text(box?.opinion);
    if (!value) continue;
    if (/^\d{10,}$/u.test(value)) continue;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)) continue;
    return value;
  }
  return undefined;
};
/** 成功提示：后台常把雪花 id / UUID 放在 result；只有可读文案才展示，否则用兜底句。 */
const statusMessageOf = (value: unknown, fallback: string): string => {
  const box = record(value);
  const candidates = [text(box?.message), typeof value === 'string' ? text(value) : text(box?.result)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (/^\d{10,}$/u.test(candidate)) continue;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(candidate)) continue;
    return candidate;
  }
  return fallback;
};
const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;

const pathOf = (value: unknown, fallback: string): string => {
  const path = typeof value === 'string' ? value.trim() : '';
  return path.startsWith('/') && !/[?#]/u.test(path) ? path : fallback;
};

export function resolveConnectorListingPaths(input?: Partial<ConnectorListingPaths> & Record<string, string | undefined>): ConnectorListingPaths {
  return {
    listingList: pathOf(input?.listingList, DEFAULT_CONNECTOR_LISTING_PATHS.listingList),
    listingSubmit: pathOf(input?.listingSubmit, DEFAULT_CONNECTOR_LISTING_PATHS.listingSubmit),
    listingWithdraw: pathOf(input?.listingWithdraw, DEFAULT_CONNECTOR_LISTING_PATHS.listingWithdraw),
    listingRelist: pathOf(input?.listingRelist, DEFAULT_CONNECTOR_LISTING_PATHS.listingRelist),
    listingDelete: pathOf(input?.listingDelete, DEFAULT_CONNECTOR_LISTING_PATHS.listingDelete),
    listingOffline: pathOf(input?.listingOffline, DEFAULT_CONNECTOR_LISTING_PATHS.listingOffline),
    listingNodes: pathOf(input?.listingNodes, DEFAULT_CONNECTOR_LISTING_PATHS.listingNodes),
    listingScenes: pathOf(input?.listingScenes, DEFAULT_CONNECTOR_LISTING_PATHS.listingScenes),
    listingDict: pathOf(input?.listingDict, DEFAULT_CONNECTOR_LISTING_PATHS.listingDict),
    listingUpload: pathOf(input?.listingUpload, DEFAULT_CONNECTOR_LISTING_PATHS.listingUpload),
    assetApply: pathOf(input?.assetApply, DEFAULT_CONNECTOR_LISTING_PATHS.assetApply),
    assetWithdraw: pathOf(input?.assetWithdraw, DEFAULT_CONNECTOR_LISTING_PATHS.assetWithdraw),
  };
}

const optionOf = (row: unknown): ConnectorListingOption | undefined => {
  const box = record(row);
  if (!box) return undefined;
  const value = text(box.value) ?? text(box.id);
  const label = text(box.text) ?? text(box.label) ?? text(box.title) ?? value;
  return value && label ? { value, label } : undefined;
};

const nodeOf = (row: unknown): ConnectorListingNodeOption | undefined => {
  const base = optionOf(row);
  if (!base) return undefined;
  const box = record(row);
  return { ...base, nodeType: text(box?.nodeType) ?? text(box?.type) ?? 'self' };
};

const sceneOf = (row: unknown): ConnectorListingSceneNode | undefined => {
  const box = record(row);
  if (!box) return undefined;
  const value = text(box.value) ?? text(box.id);
  const label = text(box.label) ?? text(box.title) ?? text(box.name) ?? value;
  if (!value || !label) return undefined;
  const children = Array.isArray(box.children) ? box.children.flatMap(child => {
    const node = sceneOf(child);
    return node ? [node] : [];
  }) : [];
  return { value, label, children };
};

const splitList = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) {
    return [...new Set(value.flatMap(entry => {
      const piece = text(entry) ?? text(record(entry)?.value) ?? text(record(entry)?.id);
      return piece ? [piece] : [];
    }))];
  }
  const raw = text(value);
  if (!raw) return [];
  return [...new Set(raw.split(/[,，;；]/u).map(piece => piece.trim()).filter(Boolean))];
};

const iconOf = (value: unknown): string | undefined => {
  const direct = text(value);
  if (direct && /^https?:\/\//iu.test(direct)) return direct;
  const box = record(value);
  const nested = text(box?.url) ?? text(box?.filePath) ?? text(box?.path);
  return nested && /^https?:\/\//iu.test(nested) ? nested : undefined;
};

const transportOf = (value: unknown): ConnectorListingItem['transport'] | undefined => {
  const raw = text(value)?.toLowerCase();
  if (!raw) return undefined;
  if (raw === 'stdio') return 'stdio';
  if (raw === 'sse') return 'sse';
  if (raw === 'streamable-http' || raw === 'streamable_http') return 'streamable-http';
  if (raw === 'http') return 'http';
  return raw;
};

const argsTextOf = (value: unknown): string | undefined => {
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) {
    const lines = value.flatMap(entry => {
      const piece = text(entry);
      return piece ? [piece] : [];
    });
    return lines.length ? lines.join('\n') : undefined;
  }
  return undefined;
};

const itemOf = (row: unknown): ConnectorListingItem | undefined => {
  const box = record(row);
  if (!box) return undefined;
  const id = text(box.id);
  const title = text(box.name) ?? text(box.title);
  if (!id || !title) return undefined;
  const scenes = splitList(box.bizScene);
  const categoryLabels = Array.isArray(box.bizSceneList)
    ? [...new Set(box.bizSceneList.flatMap(entry => {
      const label = text(record(entry)?.text) ?? text(record(entry)?.label) ?? text(record(entry)?.title);
      return label ? [label] : [];
    }))]
    : [];
  const tags = splitList(box.tags ?? box.customTag);
  const transport = transportOf(box.transport);
  const args = argsTextOf(box.args);
  const icon = iconOf(box.icon);
  const builtinRaw = box.builtin ?? box.isNzzc;
  const builtin = builtinRaw === 1 || builtinRaw === '1' || builtinRaw === true
    ? true
    : builtinRaw === 0 || builtinRaw === '0' || builtinRaw === false
      ? false
      : undefined;
  return {
    id,
    title,
    ...(text(box.serviceId) ? { serviceId: text(box.serviceId) } : {}),
    ...(text(box.description) ? { description: text(box.description) } : {}),
    ...(text(box.version) ?? text(box.serviceVersion) ? { version: text(box.version) ?? text(box.serviceVersion) } : {}),
    ...(transport ? { transport } : {}),
    ...(text(box.endpoint) ? { endpoint: text(box.endpoint) } : {}),
    ...(text(box.command) ? { command: text(box.command) } : {}),
    ...(args ? { args } : {}),
    ...(scenes.length ? { scenes } : {}),
    ...(categoryLabels.length ? { categoryLabels } : {}),
    ...(builtin === undefined ? {} : { builtin }),
    ...(text(box.sourceNode) ? { sourceNode: text(box.sourceNode) } : {}),
    ...(tags.length ? { tags } : {}),
    ...(icon ? { icon } : {}),
    ...(text(box.isPublic) ? { isPublic: text(box.isPublic) } : {}),
    status: statusCode(box.status),
    ...(text(box.status_dictText) ? { statusText: text(box.status_dictText) } : {}),
    ...(text(box.listingReason) ?? text(box.reason) ? { reason: text(box.listingReason) ?? text(box.reason) } : {}),
    ...((comment => comment ? { comments: comment } : {})(listingCommentOf(box))),
    ...(text(box.offlineReason) ?? text(box.offline_reason)
      ? { offlineReason: text(box.offlineReason) ?? text(box.offline_reason) }
      : {}),
    ...((owner => owner ? { createBy: owner } : {})(text(box.createBy) ?? text(box.create_by))),
    ...(text(box.createTime) ? { createdAt: text(box.createTime) } : {}),
  };
};

const listingError = (error: unknown): Error => {
  if (error instanceof MarketRequestError) return error;
  if (error instanceof Error && error.name === 'BackendRequestError') {
    const code = 'code' in error && typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : '';
    if (code === 'backend/rejected') return new MarketRequestError('connector/listing-rejected', error.message || '申请被后台拒绝。');
    if (code === 'backend/unauthorized') return new MarketRequestError('connector/listing-unauthorized', error.message || '登录已过期，请重新登录。');
    if (code === 'backend/unreachable') return new MarketRequestError('connector/listing-unreachable', '无法连接业务后台，请检查网络后重试。');
  }
  return error instanceof Error ? error : new MarketRequestError('connector/listing-unavailable', '无法连接上架申请服务，请稍后重试。');
};

export class ConnectorListingClient {
  constructor(
    private readonly paths: ConnectorListingPaths,
    private readonly backend: BackendChannel,
  ) {}

  async options(signal?: AbortSignal): Promise<ConnectorListingOptions> {
    try {
      const [nodesRaw, scenesRaw, publicRaw] = await Promise.all([
        this.backend.get(this.paths.listingNodes, undefined, signal),
        this.backend.get(this.paths.listingScenes, undefined, signal),
        this.backend.get(`${this.paths.listingDict.replace(/\/+$/u, '')}/yn`, undefined, signal),
      ]);
      const nodes = (Array.isArray(nodesRaw) ? nodesRaw : []).flatMap(row => {
        const node = nodeOf(row);
        return node ? [node] : [];
      });
      const scenes = (Array.isArray(scenesRaw) ? scenesRaw : []).flatMap(row => {
        const node = sceneOf(row);
        return node ? [node] : [];
      });
      const publicOptions = (Array.isArray(publicRaw) ? publicRaw : []).flatMap(row => {
        const option = optionOf(row);
        return option ? [option] : [];
      });
      return { available: true, nodes, scenes, publicOptions };
    } catch (error) {
      throw listingError(error);
    }
  }

  async list(input: ConnectorListingQuery = {}, signal?: AbortSignal): Promise<ConnectorListingPage> {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
    const query = new URLSearchParams({ pageNo: String(page), pageSize: String(pageSize) });
    if (input.keyword?.trim()) query.set('keyword', input.keyword.trim());
    if (input.status?.trim()) query.set('status', input.status.trim());
    if (input.scene?.trim()) query.set('bizScene', input.scene.trim());
    if (input.builtin !== undefined) query.set('builtin', input.builtin ? '1' : '0');
    try {
      const result = record(await this.backend.get(this.paths.listingList, query, signal));
      const records = Array.isArray(result?.records) ? result.records : [];
      const items = records.flatMap(row => {
        const item = itemOf(row);
        return item ? [item] : [];
      });
      return {
        items,
        total: typeof result?.total === 'number' ? count(result.total) : items.length,
        page: typeof result?.current === 'number' && result.current > 0 ? Math.trunc(result.current) : page,
      };
    } catch (error) {
      throw listingError(error);
    }
  }

  async submit(input: ConnectorListingRequest, signal?: AbortSignal): Promise<string> {
    const name = text(input.name);
    const serviceId = text(input.serviceId);
    const reason = text(input.reason);
    if (!name || !serviceId) throw new MarketRequestError('connector/listing-invalid-request', '显示名称与服务标识不能为空。');
    if (!reason) throw new MarketRequestError('connector/listing-invalid-request', '请填写申请说明。');
    const transport = input.transport === 'stdio' ? 'stdio' : input.transport === 'sse' ? 'sse' : 'http';
    const body = {
      name,
      serviceId,
      version: text(input.version) ?? 'v1.0.0',
      transport,
      description: text(input.description) ?? '',
      bizScene: text(input.bizScene) ?? '',
      sourceNode: text(input.sourceNode) ?? '',
      tags: text(input.tags) ?? '',
      isPublic: text(input.isPublic) ?? '1',
      reason,
      ...(text(input.endpoint) ? { endpoint: text(input.endpoint) } : {}),
      ...(text(input.command) ? { command: text(input.command) } : {}),
      ...(text(input.args) ? { args: text(input.args) } : {}),
      ...(text(input.icon) ? { icon: text(input.icon) } : {}),
      ...(text(input.requestHeaders) ? { requestHeaders: text(input.requestHeaders) } : {}),
    };
    try {
      const result = await this.backend.post(this.paths.listingSubmit, body, undefined, signal);
      return statusMessageOf(result, 'MCP 上架申请已提交。');
    } catch (error) {
      throw listingError(error);
    }
  }

  async applyAsset(input: { readonly assetId: string; readonly reason: string }, signal?: AbortSignal): Promise<string> {
    const assetId = text(input.assetId);
    const reason = text(input.reason);
    if (!assetId || !reason) throw new MarketRequestError('connector/listing-invalid-request', '授权申请缺少必填项。');
    try {
      const result = await this.backend.post(this.paths.assetApply, { assetType: 'mcp', assetId, reason }, undefined, signal);
      return statusMessageOf(result, '授权申请已提交。');
    } catch (error) {
      throw listingError(error);
    }
  }

  async withdrawAsset(input: { readonly assetId: string }, signal?: AbortSignal): Promise<string> {
    const assetId = text(input.assetId);
    if (!assetId) throw new MarketRequestError('connector/listing-invalid-request', '撤回申请缺少资产编号。');
    try {
      const result = await this.backend.post(this.paths.assetWithdraw, { assetType: 'mcp', assetId }, undefined, signal);
      return statusMessageOf(result, '授权申请已撤回。');
    } catch (error) {
      throw listingError(error);
    }
  }

  async uploadIcon(fileName: string, bytes: Uint8Array, signal?: AbortSignal): Promise<{ readonly url: string; readonly fileName: string; readonly size: number }> {
    const safeName = fileName.trim().replace(/^.*[\\/]/u, '') || 'icon.png';
    if (!bytes.byteLength) throw new MarketRequestError('connector/listing-upload-empty', '上传的文件为空。');
    if (bytes.byteLength > 2 * 1024 * 1024) throw new MarketRequestError('connector/listing-upload-too-large', '图标不得超过 2 MiB。');
    const form = new FormData();
    form.append('biz', 'desktop-client/mcp');
    form.append('file', new Blob([bytes.slice()], { type: mimeOf(safeName) }), safeName);
    try {
      const raw = await this.backend.postForm(this.paths.listingUpload, form, signal, 60_000);
      const url = uploadUrlOf(raw);
      if (!url) throw new MarketRequestError('connector/listing-upload-failed', '上传接口未返回可用的文件地址，请重试。');
      return { url, fileName: safeName, size: bytes.byteLength };
    } catch (error) {
      throw listingError(error);
    }
  }

  /** 撤回待审批的上架申请：按 MCP 资产 id；成功后资产退回草稿。 */
  async withdrawListing(input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal): Promise<string> {
    const id = text(input.id);
    if (!id) throw new MarketRequestError('connector/listing-invalid-request', '撤回申请缺少 MCP 编号。');
    try {
      const result = await this.backend.post(this.paths.listingWithdraw, {
        id,
        ...(text(input.reason) ? { reason: text(input.reason) } : {}),
      }, undefined, signal);
      return statusMessageOf(result, '申请已撤回，MCP 已退回草稿。');
    } catch (error) {
      throw listingError(error);
    }
  }

  /** 再次申请上架：草稿 / 已驳回 / 已下架可重新提交。 */
  async relist(input: ConnectorRelistRequest, signal?: AbortSignal): Promise<string> {
    const id = text(input.id);
    const reason = text(input.reason);
    if (!id) throw new MarketRequestError('connector/listing-invalid-request', '再次申请缺少 MCP 编号。');
    if (!reason) throw new MarketRequestError('connector/listing-invalid-request', '请填写上架说明。');
    if (reason.length > 200) throw new MarketRequestError('connector/listing-invalid-request', '上架说明不得超过 200 字。');
    try {
      const result = await this.backend.post(this.paths.listingRelist, { id, reason }, undefined, signal);
      return statusMessageOf(result, '上架申请已提交，等待管理员审批。');
    } catch (error) {
      throw listingError(error);
    }
  }

  /** 删除 MCP 档案：仅草稿 / 已驳回 / 已下架。 */
  async deleteListing(input: { readonly id: string }, signal?: AbortSignal): Promise<string> {
    const id = text(input.id);
    if (!id) throw new MarketRequestError('connector/listing-invalid-request', '删除缺少 MCP 编号。');
    try {
      const result = await this.backend.post(this.paths.listingDelete, { id }, undefined, signal);
      return statusMessageOf(result, 'MCP 档案已删除。');
    } catch (error) {
      throw listingError(error);
    }
  }

  /** 下架已上架 MCP：下架后可删除 / 编辑 / 再次上传。 */
  async offlineListing(input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal): Promise<string> {
    const id = text(input.id);
    if (!id) throw new MarketRequestError('connector/listing-invalid-request', '下架缺少 MCP 编号。');
    try {
      const result = await this.backend.post(this.paths.listingOffline, {
        id,
        ...(text(input.reason) ? { reason: text(input.reason) } : {}),
      }, undefined, signal);
      return statusMessageOf(result, 'MCP 已下架。');
    } catch (error) {
      throw listingError(error);
    }
  }
}

/** 上传响应里的文件地址：与技能上架一致，兼容纯字符串、message 与带反引号文案。 */
function uploadUrlOf(value: unknown): string | undefined {
  const box = record(value);
  for (const candidate of [value, box?.result, box?.message, box?.url, box?.filePath, record(box?.result)?.url]) {
    if (typeof candidate !== 'string') continue;
    const match = candidate.match(/https?:\/\/[^\s`]+/u);
    if (match) return match[0];
  }
  return undefined;
}

function mimeOf(fileName: string): string {
  const name = fileName.toLowerCase();
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}
