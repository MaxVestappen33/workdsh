import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection/client';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type { SkillDependencyPlan, SkillMarketAuthorized, SkillMarketDocument, SkillMarketInstallResult, SkillMarketPage, SkillMarketQuery, SkillScene } from '../market.js';
import type { AssetGateClientState } from 'workdsh-contracts';
import type { ManagedSkillDetail, ManagedSkillResource, ManagedSkillSummary, SkillBatchAction, SkillBatchResult, SkillCatalogSummary, SkillDeliverableInfo, SkillDependencyImpact, SkillInstallScope, SkillListingOptions, SkillListingPage, SkillListingQuery, SkillListingRequest, SkillMutationReceipt, SkillResourceWriteRequest, SkillWriteRequest, StagedSkillImport, TrashedSkillSummary } from '../shared.js';

const path = '/api/workdsh-skills';
const deliverableFilePath = '/api/workdsh-skills/deliverable-file';

/** 后台管理系统的技能上架菜单与登录后动作；按业务固定，保存在客户端。 */
export const SKILL_ADMIN_SSO = { menuId: '1990270000000000002', bizParams: { postLoginAction: 'addSkill' } } as const;

/** @deprecated 授权申请已改为桌面弹窗直提，不再跳转后台 SSO。 */
export const SKILL_AUTH_SSO: Record<'apply' | 'cancel', { menuId?: string; bizParams: Record<string, string> }> = {
  apply: { menuId: '1990042000000000020', bizParams: { postLoginAction: 'assetApply', assetType: 'skill' } },
  cancel: { menuId: '1990042000000000020', bizParams: { postLoginAction: 'assetApplyCancel', assetType: 'skill' } },
};

/** 单点跳转结果：degraded 时只拿到纯登录地址，界面据此提示。 */
export interface AdminSsoTarget {
  readonly url: string;
  readonly degraded: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function failure(value: unknown): Error {
  if (isRecord(value)) {
    const message = typeof value.message === 'string' ? value.message.trim() : '';
    const code = typeof value.code === 'string' && value.code.trim() ? value.code.trim() : 'skill/request-failed';
    // 与 Web 端一致：优先展示后台/宿主返回的具体文案；没有文案时至少带上错误码。
    if (message) return Object.assign(new Error(message), { code });
    return Object.assign(new Error(`技能操作失败（${code}）。`), { code });
  }
  return new Error('技能操作失败，请重试。');
}

function transportFailure(cause: unknown): Error {
  if (cause instanceof DOMException && cause.name === 'TimeoutError') return Object.assign(new Error('请求超时，请检查连接后重试。'), { code: 'skill/request-timeout' });
  if (cause instanceof DOMException && cause.name === 'AbortError') return Object.assign(new Error('操作已取消。'), { code: 'skill/request-cancelled' });
  return cause instanceof Error ? cause : new Error('无法连接技能管理服务，请重试。');
}

async function request<T>(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch(url, { ...init, signal: requestSignal });
    const result = await response.json() as { ok?: boolean; value?: unknown; error?: unknown };
    if (!result.ok) throw failure(result.error);
    return result.value as T;
  } catch (cause) {
    throw transportFailure(cause);
  }
}

async function call<T>(ctx: Context, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<T> {
  void ctx;
  return request<T>(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
  }, timeoutOf(endpoint), signal);
}

/**
 * 端点级超时：市场安装要下载技能包并完成官方导入，详情说明要下载并解包附件，
 * 都远超普通查询，单独放宽；市场列表与 Host 后台请求保持一致，其余查询与写入维持原有口径。
 */
function timeoutOf(endpoint: string): number {
  if (endpoint === 'listing-submit') return 180_000;
  if (endpoint === 'listing-stage-local' || endpoint === 'market-install' || endpoint === 'market-document' || endpoint === 'commit-import') return 120_000;
  if (endpoint === 'market-list' || endpoint === 'install-catalog' || endpoint === 'market-dependency-plan') return 60_000;
  return 30_000;
}

export function createSkillManagementClient(ctx: Context, lifetime?: AbortSignal) {
  const scoped = (signal?: AbortSignal) => lifetime && signal ? AbortSignal.any([lifetime, signal]) : lifetime ?? signal;
  const invoke = <T>(endpoint: string, payload: unknown, signal?: AbortSignal) => call<T>(ctx, endpoint, payload, scoped(signal));
  return {
    list: () => invoke<readonly ManagedSkillSummary[]>('list', {}),
    /** 技能根目录：工具栏「打开文件夹」用。 */
    rootPath: () => invoke<string>('root-path', {}),
    catalog: () => invoke<SkillCatalogSummary>('catalog', {}),
    installFromCatalog: (name: string) => invoke<SkillMutationReceipt>('install-catalog', { name }),
    detail: (name: string) => invoke<ManagedSkillDetail>('detail', { name }),
    update: (request: SkillWriteRequest) => invoke<ManagedSkillDetail>('update', request),
    resource: (name: string, resourcePath: string) => invoke<ManagedSkillResource>('resource', { name, path: resourcePath }),
    writeResource: (request: SkillResourceWriteRequest) => invoke<ManagedSkillResource>('write-resource', request),
    setEnabled: (name: string, enabled: boolean) => invoke<SkillMutationReceipt>('set-enabled', { name, enabled }),
    dependencyImpact: (name: string) => invoke<SkillDependencyImpact>('dependency-impact', { name }),
    /** 卸载：本机移除成功后宿主同步上报市场卸载记录，reported 表示后台是否已记账。 */
    uninstall: (name: string, expectedImpactRevision: string) => invoke<SkillMutationReceipt & { reported?: boolean }>('uninstall', { name, expectedImpactRevision }),
    batch: (names: readonly string[], action: SkillBatchAction) => invoke<SkillBatchResult>('batch', { names, action }),
    listTrash: () => invoke<readonly TrashedSkillSummary[]>('trash-list', {}),
    restore: (id: string) => invoke<SkillMutationReceipt>('restore', { id }),
    /** 恢复客户端内置技能到安装包原始副本；需要重启时返回 restartRequired。 */
    restoreClientBuiltin: (name: string) => invoke<SkillMutationReceipt>('restore-client-builtin', { name }),
    stageImport: async (file: File, signal?: AbortSignal) => {
      return request<StagedSkillImport>(`${path}/import`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-workdsh-file-name': encodeURIComponent(file.name) },
        body: file,
      }, 120_000, scoped(signal));
    },
    commitImport: (id: string, scope: SkillInstallScope, signal?: AbortSignal) => invoke<SkillMutationReceipt>('commit-import', { id, scope }, signal),
    discardImport: (id: string) => invoke<null>('discard-import', { id }),
    /** 最近一次被闸门拒绝注入的技能：界面据此在会话里渲染红色提示。 */
    skillDenials: (sessionId: string) => invoke<{ readonly turn: number; readonly names: readonly string[]; readonly at: number } | undefined>('skill-denials', { sessionId }),
    marketAvailable: () => invoke<{ available: boolean }>('market-available', {}),
    /** 闸门状态：判定在客户端完成，关闸时把后台 isAuthorized 一律按 Y 处理。 */
    assetGateState: () => invoke<AssetGateClientState>('asset-gate-state', {}),
    marketList: (input: SkillMarketQuery) => invoke<SkillMarketPage>('market-list', input),
    marketCategories: () => invoke<readonly SkillScene[]>('market-categories', {}),
    /** 全量授权技能索引：本地技能的业务场景标签与内置属性按标识匹配这份数据；refresh 跳过宿主缓存。 */
    marketIndex: (refresh?: boolean) => invoke<readonly SkillMarketAuthorized[]>('market-index', refresh === undefined ? {} : { refresh }),
    /** 安装前依赖清单：只查询，不写本机；失败时调用方降级为原一键安装。 */
    marketDependencyPlan: (id: string) => invoke<SkillDependencyPlan>('market-dependency-plan', { id }),
    /** 安装到本机：宿主下载市场附件后走官方导入链路（共享范围），并逐个级联安装关联 MCP。 */
    marketInstall: (id: string) => invoke<SkillMarketInstallResult>('market-install', { id }),
    /** 详情页说明：附件信息与 SKILL.md 正文（zip 附件由宿主解包）。 */
    marketDocument: (id: string) => invoke<SkillMarketDocument>('market-document', { id }),
    /** 上架申请表单字典：技能类型、审批状态、来源节点、业务场景树一次取回。 */
    listingOptions: () => invoke<SkillListingOptions>('listing-options', {}),
    listingList: (input: SkillListingQuery) => invoke<SkillListingPage>('listing-list', input),
    /** 本机技能上架预检：宿主打包已安装技能并写入暂存区，弹窗自动回显英文名与技能包。 */
    stageListingPackage: (name: string, signal?: AbortSignal) => invoke<StagedSkillImport>('listing-stage-local', { name }, signal),
    /** 对话产物信息：按官方 present.open 动作地址解析文件名并判定是否可上架（.zip 或 SKILL.md）。 */
    deliverableInfo: (actionUrl: string, signal?: AbortSignal) => invoke<SkillDeliverableInfo>('deliverable-info', { actionUrl }, signal),
    /** 对话产物附件：宿主读取产物原始字节交给渲染层，再走弹窗上传功能（与手动选择文件同一链路）。 */
    fetchDeliverable: async (actionUrl: string, signal?: AbortSignal) => {
      const timeout = AbortSignal.timeout(120_000);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const response = await fetch(`${deliverableFilePath}?${new URLSearchParams({ actionUrl })}`, {
          method: 'GET', credentials: 'same-origin', signal: requestSignal,
        });
        if (!response.ok) {
          let error: unknown;
          try { error = (await response.json() as { error?: unknown }).error; } catch { error = undefined; }
          throw failure(error);
        }
        const blob = await response.blob();
        const encoded = response.headers.get('x-workdsh-file-name');
        const name = encoded ? decodeURIComponent(encoded) : 'skill.zip';
        return new File([blob], name, { type: blob.type || 'application/octet-stream' });
      } catch (cause) {
        throw transportFailure(cause);
      }
    },
    /** 提交上架申请：宿主读取本地预检暂存文件上传后台后再调申请接口。 */
    submitListing: (input: SkillListingRequest, signal?: AbortSignal) => invoke<string>('listing-submit', input, signal),
    /** 资产授权申请：桌面弹窗直提。 */
    applyAsset: (input: { readonly assetId: string; readonly reason: string }, signal?: AbortSignal) =>
      invoke<string>('asset-apply', { assetType: 'skill', ...input }, signal),
    /** 撤回资产授权申请。 */
    withdrawAsset: (input: { readonly assetId: string }, signal?: AbortSignal) =>
      invoke<string>('asset-withdraw', { assetType: 'skill', ...input }, signal),
    /** 撤回待审批上架申请：确认后资产退回草稿，可再次申请。 */
    withdrawListing: (input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal) =>
      invoke<string>('listing-withdraw', input, signal),
    /** 对草稿 / 已驳回 / 已下架技能再次提交上架申请。 */
    relistListing: (input: { readonly id: string; readonly reason: string }, signal?: AbortSignal) =>
      invoke<string>('listing-relist', input, signal),
    /** 删除草稿 / 已驳回 / 已下架技能档案。 */
    deleteListing: (input: { readonly id: string }, signal?: AbortSignal) =>
      invoke<string>('listing-delete', input, signal),
    /** 下架已上架技能：下架后可删除 / 编辑 / 再次上传。 */
    offlineListing: (input: { readonly id: string; readonly reason?: string }, signal?: AbortSignal) =>
      invoke<string>('listing-offline', input, signal),
    /** 后台管理系统单点地址：按技能上架业务固定参数生成。 */
    adminSso: (signal?: AbortSignal) => invoke<AdminSsoTarget>('listing-sso', SKILL_ADMIN_SSO, signal),
    /** 按指定菜单生成单点地址：旧 SSO 通道保留，弹窗直提优先。 */
    adminSsoFor: (menuId: string, bizParams: Record<string, string>, signal?: AbortSignal) => invoke<AdminSsoTarget>('listing-sso', { menuId, bizParams }, signal),
    /** 图标上传：图片原始字节交给宿主转发后台，返回可回填到表单的文件地址。 */
    uploadListingIcon: async (file: File, signal?: AbortSignal) => {
      return request<{ readonly url: string; readonly fileName: string; readonly size: number }>(`${path}/listing-upload`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-workdsh-file-name': encodeURIComponent(file.name) },
        body: file,
      }, 60_000, scoped(signal));
    },
    openDirectory: async (path: string) => {
      lifetime?.throwIfAborted();
      // desktopFiles 由 dsh-api-workspace-files 提供；不硬注入 remote.desktopFiles，避免 Profile 未就绪时卡死插件启动。
      const desktopFiles = (ctx.remote as { desktopFiles?: { open: (request: { path: string; action?: 'reveal' }, signal?: AbortSignal) => Promise<{ ok: boolean; error?: unknown }> } }).desktopFiles;
      if (!desktopFiles) throw Object.assign(new Error('当前运行时不支持打开本地目录。'), { code: 'skill/desktop-files-unavailable' });
      const result = await desktopFiles.open({ path, action: 'reveal' });
      if (!result.ok) throw failure(result.error);
    },
  };
}

export type SkillManagementClient = ReturnType<typeof createSkillManagementClient>;
