import type { Context } from '@deepseek-ai/cordis';
import type { ConnectionRpcResult, HostConnectionHandle } from '@deepseek-ai/dsh-client-connection';
import type {
  ActorContext,
  ExpertConnectorDependency,
  ExpertDefinition,
  ExpertDependencyInstallResult,
  ExpertDependencyPlan,
  ExpertDependencyState,
  ExpertExample,
  ExpertListQuery,
  ExpertSkillDependency,
  FutureRequirement,
  ModelSelectionRequest,
  MutationContext,
  RemoteExpertType,
  SkillRequirement,
} from 'workdsh-contracts';
import { ExpertsError } from '../domain/values.js';
import type { ExpertsManager } from './experts-manager.js';
import { EXPERT_IMPORT_LIMITS, buildExport } from './portability.js';

/**
 * Exact Fetch transport for the expert Host service (D04 / P1-02).
 *
 * The management page and the Agent tools call the SAME `ctx.workdshExperts`
 * authority; this module only carries requests over Connection's authenticated
 * `/api` channel. The actor is resolved on the Host from the trusted identity
 * provider for every request, so a client never supplies an actor, an owner or a
 * `confirmed:true` boolean as authority. `confirm-publish` is exposed here as a
 * trusted UI user action and is deliberately NOT offered as an Agent tool.
 */

export const expertsManagementPath = '/api/workdsh-experts';
export const expertsImportPath = '/api/workdsh-experts/import';
export const expertsExportPath = '/api/workdsh-experts/export';

const maximumBodyBytes = 32 * 1024 * 1024;

type Endpoint =
  | 'skills' | 'list' | 'get' | 'asset-gate-state' | 'create-draft' | 'update-draft' | 'copy' | 'validate'
  | 'request-publish-confirmation' | 'confirm-publish' | 'publish'
  | 'set-availability' | 'set-preference' | 'prepare-execution' | 'create-execution'
  | 'consume-handoff' | 'prepare-handoff' | 'create-handoff' | 'preview-import'
  | 'commit-import' | 'export' | 'operation' | 'verify-binding' | 'switch-expert' | 'clear-expert'
  | 'remote-list' | 'install' | 'dependency-plan' | 'uninstall' | 'installations'
  | 'listing-options' | 'submit-listing' | 'delete-expert' | 'my-listings' | 'withdraw-listing'
  | 'relist-listing' | 'delete-listing' | 'offline-listing' | 'admin-sso'
  | 'asset-apply' | 'asset-withdraw';

const ok = <T>(value: T): ConnectionRpcResult<T> => ({ ok: true, value });
const fail = (code: string, message: string, details: object = {}): ConnectionRpcResult<never> => ({ ok: false, error: { code, message, details } });
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);
const strArray = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? (value as string[]) : undefined;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;

function errorCodeOf(error: unknown): string | undefined {
  const record = error as { code?: unknown; data?: { code?: unknown } } | undefined;
  const value = record?.code ?? record?.data?.code;
  return typeof value === 'string' ? value : undefined;
}

/** Failures that a user can act on without reading internal logs. */
const READABLE_FAILURES: Readonly<Record<string, string>> = {
  'agent-preset/locked': '该会话已开始对话，无法切换专家；请新建会话后重新召唤。',
  'agent-preset/not-found': '目标专家的组合预设未注册或已失效，请重新发布或重装该专家后再试。',
  'agent-preset/invalid': '目标专家的组合预设无法加载，请检查其依赖后重新发布。',
  'experts/preset-broken': '目标专家的组合预设已失效，请重新发布后再试。',
  'experts/preset-drift': '目标专家的组合预设内容已变化，请重新发布后再试。',
  'experts/session-started': '该会话已开始对话，无法切换或取消专家；请新建会话后重新召唤。',
};

function publicFailure(ctx: Context, error: unknown): ConnectionRpcResult<never> {
  if (error instanceof DOMException && error.name === 'AbortError') return fail('experts/request-cancelled', '操作已取消。');
  if (error instanceof AssetGateDenied) return fail(error.code, error.message);
  if (error instanceof ExpertsError) return { ok: false, error: { code: error.code, message: error.message, details: error.details ?? {} } };
  const code = errorCodeOf(error);
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  // Unknown failures used to collapse into one generic sentence with no trace. Keep the
  // stack in the host log and the real reason in the response so the next report is actionable.
  try {
    const logger = (ctx as unknown as { logger?: { warn(message: string): void } }).logger;
    logger?.warn(`[workdsh-experts] ${code ?? 'unknown'}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  } catch { /* logging must never mask the original failure */ }
  if (code !== undefined && READABLE_FAILURES[code] !== undefined) {
    return { ok: false, error: { code, message: READABLE_FAILURES[code], details: {} } };
  }
  if (message.startsWith('experts/')) return fail(message, '专家操作失败，请重试。');
  const detail = message.trim();
  return fail(code ?? 'experts/internal', detail ? `专家操作失败：${detail}` : '专家操作失败，请重试。');
}

/**
 * 资产闸门是可选宿主能力：缺失、关闭或该类型未开启时完全透明。
 * 拒绝时保留稳定原因码（gate/denied-*）与集中维护的文案，UI 据此区分「未授权」与「后台失败」。
 */
type GateAssetType = 'skill' | 'mcp' | 'expert' | 'expert_group' | 'model' | 'prompt';
/** 审计动作：数据层只上报这五种关键写操作。 */
type GateAuditAction = 'install' | 'enable' | 'restore' | 'uninstall' | 'delete';
interface AssetGateLike {
  enabled(assetType: GateAssetType): boolean;
  /** 主闸门与验签开关是否同时开启；旧版闸门没有该方法时按关闭处理。 */
  signatureEnabled?(): boolean;
  /** 当前生效策略：只用于向界面暴露闸门状态。 */
  policy?(): { readonly masterEnabled: boolean; readonly failClosed?: boolean; readonly assetGates: Readonly<Record<string, boolean>> };
  /** 触发式校验：进市场页/刷新/写操作完成后做一次 revision 比对；旧版闸门没有该方法时跳过。 */
  refreshNow?(): Promise<void>;
  /** 强制刷新快照（绕过节流）；旧版闸门没有该方法时不做授权变更重试。 */
  refreshSnapshotForced?(signal?: AbortSignal): Promise<boolean>;
  decide(request: { assetType: GateAssetType; assetId: string; usage: 'read' | 'use' | 'write' }): Promise<{ allow: boolean; reason: string; message: string }>;
  /** 拿不到后台编号时的拒绝结果：原因码与文案由闸门统一维护。 */
  unlisted(): { reason: string; message: string };
  /** 拒绝审计只入队；闸门关闭或上报异常都由实现自行吞掉。 */
  auditDenied?(input: {
    readonly layer: 'data_layer';
    readonly reasonCode: string;
    readonly action?: GateAuditAction;
    readonly assetType?: string;
    readonly assetId?: string;
    readonly assetName?: string;
  }): void;
  /** 关键写操作审计；同样只入队、不阻断业务。 */
  auditWrite?(input: {
    readonly action: GateAuditAction;
    readonly assetType?: string;
    readonly assetId?: string;
    readonly assetName?: string;
    readonly succeeded: boolean;
    readonly reasonCode?: string;
    readonly failReason?: string;
  }): void;
}
const assetGate = (ctx: Context): AssetGateLike | undefined => ctx.reflect.get('workdshAssetGate') as AssetGateLike | undefined;

class AssetGateDenied extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'AssetGateDenied';
  }
}

/** 写操作审计的共同元数据。 */
interface WriteAuditMeta {
  readonly action: GateAuditAction;
  readonly assetType?: string;
  readonly assetId?: string;
  readonly assetName?: string;
}

/** 审计异常一律吞掉，绝不影响专家管理业务。 */
function auditWrite(ctx: Context, meta: WriteAuditMeta, succeeded: boolean, failure?: unknown): void {
  try {
    assetGate(ctx)?.auditWrite?.({
      ...meta,
      succeeded,
      ...(succeeded ? {} : { failReason: failure instanceof Error ? failure.message : String(failure ?? '') }),
    });
  } catch {
    // 审计是可选旁路，失败不向调用方抛出。
  }
}

function auditDenied(ctx: Context, meta: WriteAuditMeta, reasonCode: string): void {
  try {
    assetGate(ctx)?.auditDenied?.({ layer: 'data_layer', reasonCode, ...meta });
  } catch {
    // 同上。
  }
}

/** 成功记 write/success，失败记 write/failed，被闸门拒绝时记 denied（带 action 与原因码）。 */
async function auditedWrite<T>(ctx: Context, meta: WriteAuditMeta, run: () => Promise<T>): Promise<T> {
  try {
    const value = await run();
    auditWrite(ctx, meta, true);
    return value;
  } catch (error) {
    if (error instanceof AssetGateDenied) auditDenied(ctx, meta, error.code);
    else auditWrite(ctx, meta, false, error);
    throw error;
  }
}

/**
 * 可被「刷新快照」修复的拒绝原因：授权刚在后台变更时，本地快照还没同步到，
 * 强制刷新一次通常就能放行；签名、完整性、策略类拒绝不在其中。
 */
const REFRESHABLE_GATE_REASONS = new Set<string>([
  'gate/denied-not-entitled',
  'gate/denied-expired',
  'gate/denied-snapshot-stale',
  'gate/denied-no-snapshot',
]);

/**
 * 写操作（安装、启用）前判授权；闸门关闭时直接放行。
 * 与技能市场的 requireAsset 同口径：命中快照未同步的拒绝时先强制刷新一次再重判，
 * 消除「审批刚通过就点安装」的失败窗口；刷新失败时明确告知刷新失败，而不是谎报没权限。
 */
async function requireAsset(ctx: Context, assetType: GateAssetType, assetId: string): Promise<void> {
  const gate = assetGate(ctx);
  if (!gate?.enabled(assetType)) return;
  const request = { assetType, assetId, usage: 'write' as const };
  const decision = await gate.decide(request);
  if (decision.allow) return;
  if (!gate.refreshSnapshotForced || !REFRESHABLE_GATE_REASONS.has(decision.reason))
    throw new AssetGateDenied(decision.reason, decision.message);
  const refreshed = await gate.refreshSnapshotForced();
  if (!refreshed) throw new AssetGateDenied(decision.reason, '授权状态刷新失败，请稍后重试。');
  const retried = await gate.decide(request);
  if (retried.allow) return;
  throw new AssetGateDenied(retried.reason, REFRESHABLE_GATE_REASONS.has(retried.reason)
    ? '授权尚未生效，请稍后再试。'
    : retried.message);
}

/**
 * 技能/连接器市场的最小结构契约。
 *
 * 专家插件只依赖这两个已公开的能力，不在编译期引用技能或连接器插件的内部类型，
 * 避免三个插件的实现互相绑定。
 */
interface DependencySkillEntry {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly version?: string;
  readonly mcpIds: readonly string[];
  readonly installed?: boolean;
  readonly authorized: boolean;
}
interface DependencySkillMarket {
  list(input: { ids: readonly string[] }, signal?: AbortSignal): Promise<{ items: readonly DependencySkillEntry[] }>;
  install(id: string, signal?: AbortSignal): Promise<unknown>;
}
interface DependencyConnector {
  readonly originId: string;
  readonly title: string;
  readonly serverName?: string;
  readonly description?: string;
  readonly state: Exclude<ExpertDependencyState, 'installed'>;
  readonly message?: string;
  readonly code?: string;
}
interface DependencyConnectorMarket {
  dependencyPlan(ids: readonly string[], signal?: AbortSignal): Promise<readonly DependencyConnector[]>;
  install(id: string, signal?: AbortSignal): Promise<unknown>;
}

const skillMarketOf = (ctx: Context): DependencySkillMarket | undefined =>
  ctx.reflect.get('workdshSkillMarket') as DependencySkillMarket | undefined;
const connectorMarketOf = (ctx: Context): DependencyConnectorMarket | undefined =>
  ctx.reflect.get('workdshConnectorMarket') as DependencyConnectorMarket | undefined;

const uniqueIds = (values: readonly (string | undefined)[]): string[] => {
  const result: string[] = [];
  for (const value of values) {
    const id = value?.trim();
    if (id && !result.includes(id)) result.push(id);
  }
  return result;
};

function failureState(error: unknown): { state: ExpertDependencyState; message: string; code?: string } {
  if (error instanceof AssetGateDenied) {
    return { state: 'unauthorized', message: error.message, code: error.code };
  }
  return {
    state: 'failed',
    message: error instanceof Error ? error.message : '安装失败，请稍后重试。',
    ...(errorCodeOf(error) ? { code: errorCodeOf(error) } : {}),
  };
}

/**
 * 生成专家安装依赖计划：后台 `skill_ids` → 技能市场；再合并专家 `mcp_ids`
 * 与各技能自己的 `mcp_ids`，按连接器主键去重后一次解析状态。
 *
 * 只读：不安装、不写本地状态。任一侧市场不可用时降级为 `unresolved` 并返回 warning，
 * 让界面仍可只安装专家本体。
 */
export async function buildExpertDependencyPlan(
  ctx: Context,
  manager: ExpertsManager,
  expertType: RemoteExpertType,
  remoteId: string,
  signal?: AbortSignal,
): Promise<ExpertDependencyPlan> {
  const remote = await manager.remoteDetail(expertType, remoteId, signal);
  const warnings: string[] = [];
  const skillIds = uniqueIds(remote.skillIds);

  // skillId → 依赖它的技能标题，用于回填连接器来源。
  const viaSkillIds = new Map<string, string[]>();
  const entries = new Map<string, DependencySkillEntry>();
  if (skillIds.length) {
    const market = skillMarketOf(ctx);
    if (!market) {
      warnings.push('技能市场暂不可用，关联技能和其连接器未解析。');
    } else {
      try {
        const page = await market.list({ ids: skillIds }, signal);
        for (const item of page.items) entries.set(item.id, item);
      } catch {
        warnings.push('关联技能暂时无法读取，可稍后重试或先安装专家本体。');
      }
    }
  }

  const skills: ExpertSkillDependency[] = skillIds.map(skillId => {
    const entry = entries.get(skillId);
    if (!entry) {
      return {
        skillId,
        title: skillId,
        state: 'unresolved',
        message: '技能市场中未找到该技能，可能已下架或当前账号不可见。',
        connectors: [],
      };
    }
    for (const connectorId of uniqueIds(entry.mcpIds)) {
      const list = viaSkillIds.get(connectorId) ?? [];
      if (!list.includes(entry.title)) list.push(entry.title);
      viaSkillIds.set(connectorId, list);
    }
    return {
      skillId,
      title: entry.title,
      slug: entry.slug,
      ...(entry.version === undefined ? {} : { version: entry.version }),
      state: entry.installed ? 'existing' : entry.authorized ? 'new' : 'unauthorized',
      ...(entry.installed || entry.authorized ? {} : { message: '当前账号未获得该技能授权。' }),
      connectors: [],
    };
  });

  const directIds = new Set(uniqueIds(remote.mcpIds));
  const connectorIds = uniqueIds([...directIds, ...viaSkillIds.keys()]);

  const resolved = new Map<string, DependencyConnector>();
  if (connectorIds.length) {
    const market = connectorMarketOf(ctx);
    if (!market) {
      warnings.push('连接器市场暂不可用，关联连接器未解析。');
    } else {
      try {
        for (const item of await market.dependencyPlan(connectorIds, signal)) resolved.set(item.originId, item);
      } catch {
        warnings.push('关联连接器暂时无法读取，可稍后重试或先安装专家本体。');
      }
    }
  }

  const connectors: ExpertConnectorDependency[] = connectorIds.map(originId => {
    const item = resolved.get(originId);
    const viaSkills = viaSkillIds.get(originId) ?? [];
    if (!item) {
      return {
        originId,
        title: originId,
        state: 'unresolved',
        message: '连接器市场中未找到该连接器，可能已下架或当前账号不可见。',
        direct: directIds.has(originId),
        viaSkills,
      };
    }
    return {
      originId,
      title: item.title,
      ...(item.serverName === undefined ? {} : { serverName: item.serverName }),
      ...(item.description === undefined ? {} : { description: item.description }),
      state: item.state,
      ...(item.message === undefined ? {} : { message: item.message }),
      ...(item.code === undefined ? {} : { code: item.code }),
      direct: directIds.has(originId),
      viaSkills,
    };
  });

  // 技能内嵌它自己带入的连接器（已去重），供界面分组展示。
  const skillsWithConnectors = skills.map(skill => {
    const entry = entries.get(skill.skillId);
    if (!entry) return skill;
    const ids = new Set(uniqueIds(entry.mcpIds));
    return { ...skill, connectors: connectors.filter(item => ids.has(item.originId)) };
  });

  return {
    expert: {
      remoteId,
      title: remote.name,
      ...(remote.version === undefined ? {} : { version: remote.version }),
      expertType,
    },
    skills: skillsWithConnectors,
    connectors,
    ...(warnings.length ? { warning: warnings.join(' ') } : {}),
  };
}

/**
 * 安装专家依赖：技能先装（专家发布校验需要它们已存在），连接器再去重统一装。
 *
 * 单项失败只记录结果、不中断其他项，也不阻断之后的专家包安装。
 */
export async function installExpertDependencies(
  ctx: Context,
  plan: ExpertDependencyPlan,
  signal?: AbortSignal,
): Promise<ExpertDependencyInstallResult> {
  const skills: ExpertSkillDependency[] = [];
  for (const skill of plan.skills) {
    if (skill.state !== 'new') {
      skills.push(skill.state === 'existing' ? { ...skill, state: 'existing' } : skill);
      continue;
    }
    try {
      await auditedWrite(ctx, { action: 'install', assetType: 'skill', assetId: skill.skillId, assetName: skill.title }, async () => {
        await requireAsset(ctx, 'skill', skill.skillId);
        const market = skillMarketOf(ctx);
        if (!market) throw new ExpertsError('experts/dependency-unavailable', '技能市场暂不可用，无法安装关联技能。');
        await market.install(skill.skillId, signal);
      });
      skills.push({ ...skill, state: 'installed' });
    } catch (error) {
      skills.push({ ...skill, ...failureState(error) });
    }
  }

  const connectors: ExpertConnectorDependency[] = [];
  for (const connector of plan.connectors) {
    // existing / installing / unauthorized / unresolved 都不再尝试安装。
    if (connector.state !== 'new') {
      connectors.push(connector);
      continue;
    }
    try {
      await auditedWrite(ctx, { action: 'install', assetType: 'mcp', assetId: connector.originId, assetName: connector.title }, async () => {
        await requireAsset(ctx, 'mcp', connector.originId);
        const market = connectorMarketOf(ctx);
        if (!market) throw new ExpertsError('experts/dependency-unavailable', '连接器市场暂不可用，无法安装关联连接器。');
        await market.install(connector.originId, signal);
      });
      connectors.push({ ...connector, state: 'installed' });
    } catch (error) {
      connectors.push({ ...connector, ...failureState(error) });
    }
  }

  // 技能内嵌的连接器改用安装后的状态，避免结果页仍显示“将安装”。
  const byOriginId = new Map(connectors.map(item => [item.originId, item]));
  const skillsWithConnectors = skills.map(skill => ({
    ...skill,
    connectors: skill.connectors.map(item => byOriginId.get(item.originId) ?? item),
  }));
  return { skills: skillsWithConnectors, connectors };
}

/** Boundary sanitizer: keep only well-typed definition fields so the domain layer validates instead of crashing. */
function pickDefinition(value: unknown): Partial<ExpertDefinition> {
  const input = record(value);
  if (!input) return {};
  const patch: Record<string, unknown> = {};
  for (const field of ['name', 'description', 'role', 'methodology', 'boundaries', 'deliverables', 'avatarRef', 'categoryId', 'agentDocument'] as const) {
    const text = str(input[field]);
    if (text !== undefined) patch[field] = text;
  }
  const tags = strArray(input.tags);
  if (tags) patch.tags = tags;
  if (Array.isArray(input.examples)) {
    const examples: ExpertExample[] = [];
    for (const item of input.examples) {
      const row = record(item);
      const id = str(row?.id);
      const prompt = str(row?.prompt);
      if (id === undefined || prompt === undefined) continue;
      const title = str(row?.title);
      examples.push({ id, prompt, ...(title === undefined ? {} : { title }) });
    }
    patch.examples = examples;
  }
  if (Array.isArray(input.skillRequirements)) {
    const requirements: SkillRequirement[] = [];
    for (const item of input.skillRequirements) {
      const row = record(item);
      const name = str(row?.name);
      if (name === undefined) continue;
      const skillId = str(row?.skillId);
      requirements.push({ name, ...(skillId === undefined ? {} : { skillId }) });
    }
    patch.skillRequirements = requirements;
  }
  if (Array.isArray(input.futureRequirements)) {
    const requirements: FutureRequirement[] = [];
    for (const item of input.futureRequirements) {
      const row = record(item);
      const kind = str(row?.kind);
      const key = str(row?.key);
      const description = str(row?.description);
      const required = bool(row?.required);
      if (kind === undefined || key === undefined || description === undefined || required === undefined) continue;
      requirements.push({ kind, key, required, description });
    }
    patch.futureRequirements = requirements;
  }
  if (input.packageAssets !== undefined) patch.packageAssets = input.packageAssets;
  if (input.packageDocuments !== undefined) {
    const files = record(input.packageDocuments);
    if (!files || Object.values(files).some(value => typeof value !== 'string')) throw new ExpertsError('experts/invalid-definition', '制作文件必须是文本映射。');
    patch.packageDocuments = files;
  }
  if (input.team !== undefined) patch.team = input.team;
  return patch as Partial<ExpertDefinition>;
}

function mutationContext(payload: unknown): MutationContext | undefined {
  const input = record(payload);
  const operationId = str(input?.operationId);
  if (!operationId) return undefined;
  const expectedRevision = str(input?.expectedRevision);
  return { operationId, ...(expectedRevision === undefined ? {} : { expectedRevision }) };
}

function modelSelection(payload: unknown): ModelSelectionRequest | undefined {
  const input = record(record(payload)?.modelSelection);
  if (!input) return undefined;
  const provider = str(input.provider);
  const model = str(input.model);
  if (!provider || !model) return undefined;
  const reasoningEffort = str(input.reasoningEffort);
  return { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}

function listQuery(payload: unknown): ExpertListQuery {
  const input = record(payload) ?? {};
  const expertType = oneOf(input.expertType, ['agent', 'team'] as const);
  const search = str(input.search);
  const origin = oneOf(input.origin, ['default', 'personal', 'organization'] as const);
  const availability = oneOf(input.availability, ['enabled', 'disabled', 'archived'] as const);
  const categoryId = str(input.categoryId);
  const cursor = str(input.cursor);
  const limit = typeof input.limit === 'number' && Number.isFinite(input.limit) ? input.limit : undefined;
  return {
    ...(input.refresh === true ? { refresh: true } : {}),
    ...(expertType === undefined ? {} : { expertType }),
    ...(search === undefined ? {} : { search }),
    ...(origin === undefined ? {} : { origin }),
    ...(availability === undefined ? {} : { availability }),
    ...(categoryId === undefined ? {} : { categoryId }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit }),
  };
}

async function dispatch(ctx: Context, manager: ExpertsManager, actor: ActorContext, rawEndpoint: unknown, payload: unknown, signal: AbortSignal): Promise<ConnectionRpcResult<unknown>> {
  if (typeof rawEndpoint !== 'string') return fail('experts/invalid-request', '专家管理操作无效。');
  const endpoint = rawEndpoint as Endpoint;
  const input = record(payload);
  try {
    switch (endpoint) {
      case 'skills': {
        const expertId = str(input?.expertId);
        if (!expertId || (input?.scope !== 'available' && input?.scope !== 'equipped')) return fail('experts/invalid-request', '技能目录请求无效。');
        return ok(await manager.listSkills(actor, expertId, input.scope, signal));
      }
      // 本地列表不做授权过滤：自建草稿要照常可见，用户才能编辑并提交上架申请。
      // 授权只在启用/可用性切换与市场列表二次过滤处判定。
      case 'list':
        return ok(await manager.list(actor, listQuery(payload), signal));
      case 'asset-gate-state': {
        const gate = assetGate(ctx);
        const state = (assetType: GateAssetType) => ({
          enforced: gate?.enabled(assetType) === true,
          signatureEnforced: gate?.signatureEnabled?.() === true,
          policyUnavailable: gate?.policy?.()?.failClosed === true,
        });
        return ok({ expert: state('expert'), expertGroup: state('expert_group') });
      }
      case 'get': {
        const expertId = str(input?.expertId);
        if (!expertId) return fail('experts/invalid-request', '请求缺少专家标识。');
        return ok(await manager.get(actor, expertId, str(input?.revisionId), signal));
      }
      case 'create-draft': {
        const context = mutationContext(payload);
        if (!context) return fail('experts/invalid-request', '请求缺少幂等操作标识。');
        return ok(await manager.createDraft(actor, pickDefinition(input?.definition), context, signal));
      }
      case 'update-draft': {
        const expertId = str(input?.expertId);
        const context = mutationContext(payload);
        if (!expertId || !context) return fail('experts/invalid-request', '请求缺少专家标识或幂等操作标识。');
        return ok(await manager.updateDraft(actor, expertId, pickDefinition(input?.patch), context, signal));
      }
      case 'copy': {
        const expertId = str(input?.expertId);
        const context = mutationContext(payload);
        if (!expertId || !context) return fail('experts/invalid-request', '请求缺少专家标识或幂等操作标识。');
        return ok(await manager.copy(actor, expertId, str(input?.revisionId), context, signal));
      }
      case 'validate': {
        const expertId = str(input?.expertId);
        const draftRevision = str(input?.draftRevision);
        if (!expertId || !draftRevision) return fail('experts/invalid-request', '请求缺少专家标识或草稿修订。');
        return ok(await manager.validate(actor, expertId, draftRevision, signal));
      }
      case 'request-publish-confirmation': {
        const expertId = str(input?.expertId);
        const draftRevision = str(input?.draftRevision);
        if (!expertId || !draftRevision) return fail('experts/invalid-request', '请求缺少专家标识或草稿修订。');
        return ok(await manager.requestPublishConfirmation(actor, expertId, draftRevision, signal));
      }
      case 'confirm-publish': {
        const confirmationToken = str(input?.confirmationToken);
        if (!confirmationToken) return fail('experts/invalid-request', '请求缺少确认令牌。');
        return ok(await manager.confirmPublish(actor, confirmationToken, signal));
      }
      case 'publish': {
        const expertId = str(input?.expertId);
        const draftRevision = str(input?.draftRevision);
        const dependencyLockDigest = str(input?.dependencyLockDigest);
        const token = str(record(input?.proof)?.token);
        const context = mutationContext(payload);
        if (!expertId || !draftRevision || !dependencyLockDigest || !token || !context) {
          return fail('experts/invalid-request', '发布请求缺少必要字段或用户确认证明。');
        }
        return ok(await manager.publish(actor, expertId, draftRevision, dependencyLockDigest, { token }, context, signal));
      }
      case 'set-availability': {
        const expertId = str(input?.expertId);
        const availability = oneOf(input?.availability, ['enabled', 'disabled', 'archived'] as const);
        const context = mutationContext(payload);
        if (!expertId || !availability || !context) return fail('experts/invalid-request', '可用性变更请求无效。');
        // 启用只读安装清单：market + 后台编号 → 判授权；builtin → 放行；
        // 无清单或 local → 按「未上架/未登记」拒绝。禁用与归档始终放行。
        const token = str(record(input?.proof)?.token);
        if (availability !== 'enabled') {
          return ok(await manager.setAvailability(actor, expertId, availability, context, token ? { token } : undefined, signal));
        }
        const meta = { action: 'enable', assetType: 'expert', assetId: expertId } as const;
        return ok(await auditedWrite(ctx, meta, async () => {
          const gate = assetGate(ctx);
          if (gate && (gate.enabled('expert') || gate.enabled('expert_group'))) {
            const manifest = manager.installManifestOf(expertId);
            if (manifest?.source === 'market' && manifest.assetId) {
              if (gate.enabled(manifest.assetType)) await requireAsset(ctx, manifest.assetType, manifest.assetId);
            } else if (manifest?.source !== 'builtin') {
              const denial = gate.unlisted();
              throw new AssetGateDenied(denial.reason, denial.message);
            }
          }
          return manager.setAvailability(actor, expertId, 'enabled', context, token ? { token } : undefined, signal);
        }));
      }
      case 'set-preference': {
        const expertId = str(input?.expertId);
        const pinned = bool(input?.pinned);
        if (!expertId || pinned === undefined) return fail('experts/invalid-request', '偏好设置请求无效。');
        return ok(await manager.setPreference(actor, expertId, pinned, str(input?.expectedRevision), signal));
      }
      case 'prepare-execution': {
        const expertId = str(input?.expertId);
        if (!expertId) return fail('experts/invalid-request', '请求缺少专家标识。');
        return ok(await manager.prepareExecution(actor, expertId, str(input?.revisionId), str(input?.workspaceRef), modelSelection(payload), str(input?.draftText), signal, str(input?.workspaceId)));
      }
      case 'create-execution': {
        const executionPlanId = str(input?.executionPlanId);
        const context = mutationContext(payload);
        if (!executionPlanId || !context) return fail('experts/invalid-request', '请求缺少执行计划或幂等操作标识。');
        return ok(await manager.createExecution(actor, executionPlanId, context, signal));
      }
      case 'consume-handoff': {
        const handoffId = str(input?.handoffId);
        const expectedDraftVersion = str(input?.expectedDraftVersion);
        if (!handoffId || !expectedDraftVersion) return fail('experts/invalid-request', '请求缺少交接标识或草稿版本。');
        return ok(await manager.consumeHandoff(actor, handoffId, expectedDraftVersion, signal));
      }
      case 'prepare-handoff': {
        const sourceSessionId = str(input?.sourceSessionId);
        const targetExpertId = str(input?.targetExpertId);
        if (!sourceSessionId || !targetExpertId) return fail('experts/invalid-request', '请求缺少源会话或目标专家。');
        return ok(await manager.prepareHandoff(actor, sourceSessionId, targetExpertId, str(input?.sourceEventRef), strArray(input?.selectedAssetRefs) ?? [], signal));
      }
      case 'create-handoff': {
        const handoffPlanId = str(input?.handoffPlanId);
        const reviewedSummary = str(input?.reviewedSummary);
        const context = mutationContext(payload);
        if (!handoffPlanId || reviewedSummary === undefined || !context) return fail('experts/invalid-request', '请求缺少交接计划、复核摘要或幂等操作标识。');
        return ok(await manager.createHandoff(actor, handoffPlanId, reviewedSummary, context, signal));
      }
      case 'preview-import': {
        const uploadedArtifactRef = str(input?.uploadedArtifactRef);
        if (!uploadedArtifactRef) return fail('experts/invalid-request', '请求缺少导入引用。');
        return ok(await manager.previewImport(actor, uploadedArtifactRef, signal));
      }
      case 'commit-import': {
        const importPlanId = str(input?.importPlanId);
        const previewDigest = str(input?.previewDigest);
        const context = mutationContext(payload);
        if (!importPlanId || !previewDigest || !context) return fail('experts/invalid-request', '请求缺少导入计划、预览摘要或幂等操作标识。');
        return ok(await manager.commitImport(actor, importPlanId, previewDigest, context, signal));
      }
      case 'export': {
        const expertId = str(input?.expertId);
        if (!expertId) return fail('experts/invalid-request', '请求缺少专家标识。');
        return ok(await manager.export(actor, expertId, str(input?.revisionId), signal));
      }
      case 'operation': {
        const operationId = str(input?.operationId);
        if (!operationId) return fail('experts/invalid-request', '请求缺少操作标识。');
        return ok(await manager.operation(actor, operationId, signal));
      }
      case 'verify-binding': {
        const sessionId = str(input?.sessionId);
        if (!sessionId) return fail('experts/invalid-request', '请求缺少会话标识。');
        return ok(await manager.verifyBinding(actor, sessionId, signal));
      }
      case 'switch-expert': {
        const sessionId = str(input?.sessionId);
        const expertId = str(input?.expertId);
        if (!sessionId || !expertId) return fail('experts/invalid-request', '请求缺少会话或专家标识。');
        return ok(await manager.switchExpert(actor, sessionId, expertId, str(input?.revisionId), signal));
      }
      case 'clear-expert': {
        const sessionId = str(input?.sessionId);
        if (!sessionId) return fail('experts/invalid-request', '请求缺少会话标识。');
        return ok(await manager.clearExpert(actor, sessionId, signal));
      }
      case 'remote-list': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const keyword = str(input?.keyword);
        const bizScene = str(input?.bizScene);
        // 授权状态与申请状态白名单：与后台 applyStatus 同口径。
        const authStatus = oneOf(input?.authStatus, ['Y', 'N'] as const);
        const applyStatus = oneOf(input?.applyStatus, ['none', 'pending', 'approved', 'rejected'] as const);
        const builtin = bool(input?.builtin);
        const pageNo = typeof input?.pageNo === 'number' && Number.isFinite(input.pageNo) ? input.pageNo : undefined;
        const pageSize = typeof input?.pageSize === 'number' && Number.isFinite(input.pageSize) ? input.pageSize : undefined;
        // 进市场页先做一次触发式快照校验（闸门内部有节流）：刚上架/刚授权的条目不必等轮询。
        const gate = assetGate(ctx);
        if (gate && (gate.enabled('expert') || gate.enabled('expert_group'))) {
          try { await gate.refreshNow?.(); } catch { /* 刷新失败沿用现有快照，不阻断列表 */ }
        }
        // 不再做授权二次过滤：后台已放开未授权条目返回，由界面展示状态并给出申请入口。
        return ok(await manager.remoteList(actor, {
          ...(expertType === undefined ? {} : { expertType }),
          ...(keyword === undefined ? {} : { keyword }),
          ...(bizScene === undefined ? {} : { bizScene }),
          ...(builtin === undefined ? {} : { builtin }),
          ...(authStatus === undefined ? {} : { authStatus }),
          ...(applyStatus === undefined ? {} : { applyStatus }),
          ...(pageNo === undefined ? {} : { pageNo }),
          ...(pageSize === undefined ? {} : { pageSize }),
        }, signal));
      }
      case 'install': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const remoteId = str(input?.remoteId);
        const context = mutationContext(payload);
        if (!expertType || !remoteId || !context) return fail('experts/invalid-request', '安装请求缺少专家类型、后台标识或幂等操作标识。');
        const version = str(input?.version);
        const assetType = expertType === 'agent' ? 'expert' : 'expert_group';
        const includeDependencies = input?.includeDependencies === true && expertType === 'agent';
        return ok(await auditedWrite(ctx, { action: 'install', assetType, assetId: remoteId }, async () => {
          await requireAsset(ctx, assetType, remoteId);
          if (!includeDependencies) {
            return manager.installRemote(actor, { expertType, remoteId, ...(version === undefined ? {} : { version }) }, context, signal);
          }
          // 技能先装，专家发布校验才能直接通过；连接器再去重统一装；最后安装专家包。
          const plan = await buildExpertDependencyPlan(ctx, manager, expertType, remoteId, signal);
          const dependencies = await installExpertDependencies(ctx, plan, signal);
          const receipt = await manager.installRemote(actor, { expertType, remoteId, ...(version === undefined ? {} : { version }) }, context, signal);
          return { ...receipt, dependencies };
        }));
      }
      case 'dependency-plan': {
        const expertType = oneOf(input?.expertType, ['agent'] as const);
        const remoteId = str(input?.remoteId);
        if (!expertType || !remoteId) return fail('experts/invalid-request', '依赖计划请求缺少专家类型或后台标识。');
        return ok(await buildExpertDependencyPlan(ctx, manager, expertType, remoteId, signal));
      }
      case 'uninstall': {
        const remoteKey = str(input?.remoteKey);
        const context = mutationContext(payload);
        if (!remoteKey || !context) return fail('experts/invalid-request', '卸载请求缺少安装标识或幂等操作标识。');
        return ok(await auditedWrite(ctx, { action: 'uninstall', assetId: remoteKey }, () => manager.uninstallRemote(actor, remoteKey, context, signal)));
      }
      case 'installations':
        return ok(await manager.listInstallations(actor, signal));
      case 'listing-options':
        return ok(await manager.listingOptions(actor, signal));
      case 'submit-listing': {
        const expertId = str(input?.expertId);
        const stagedId = str(input?.stagedId);
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const name = str(input?.name);
        const sourceNode = str(input?.sourceNode);
        const capability = str(input?.capability);
        const owner = str(input?.owner);
        const department = str(input?.department);
        const isPublic = str(input?.isPublic);
        const listed = bool(input?.listed);
        if ((!expertId && !stagedId) || !name || !sourceNode || !capability || !owner || !department || !isPublic || listed === undefined) {
          return fail('experts/invalid-request', '上架申请缺少必要字段。');
        }
        if (listed && !str(input?.reason)) {
          return fail('experts/invalid-request', '请填写上架原因。');
        }
        if (stagedId && !expertType) {
          return fail('experts/invalid-request', '直接上传专家包时需标明专家或专家团。');
        }
        return ok(await manager.submitListing(actor, {
          name, sourceNode, capability, owner, department, isPublic, listed,
          tags: strArray(input?.tags) ?? [],
          ...(expertId === undefined ? {} : { expertId }),
          ...(stagedId === undefined ? {} : { stagedId }),
          ...(expertType === undefined ? {} : { expertType }),
          ...(str(input?.remoteId) === undefined ? {} : { remoteId: str(input?.remoteId) }),
          ...(str(input?.version) === undefined ? {} : { version: str(input?.version) }),
          ...(str(input?.description) === undefined ? {} : { description: str(input?.description) }),
          ...(str(input?.domain) === undefined ? {} : { domain: str(input?.domain) }),
          ...(str(input?.bizScene) === undefined ? {} : { bizScene: str(input?.bizScene) }),
          ...(str(input?.skillIds) === undefined ? {} : { skillIds: str(input?.skillIds) }),
          ...(str(input?.mcpIds) === undefined ? {} : { mcpIds: str(input?.mcpIds) }),
          ...(str(input?.memberIds) === undefined ? {} : { memberIds: str(input?.memberIds) }),
          ...(str(input?.reason) === undefined ? {} : { reason: str(input?.reason) }),
          ...(str(input?.iconDataUrl) === undefined ? {} : { iconDataUrl: str(input?.iconDataUrl) }),
        }, signal));
      }
      case 'delete-expert': {
        const expertId = str(input?.expertId);
        const context = mutationContext(payload);
        if (!expertId || !context) return fail('experts/invalid-request', '删除请求缺少专家标识或幂等操作标识。');
        return ok(await auditedWrite(ctx, { action: 'delete', assetId: expertId }, () => manager.deleteExpert(actor, expertId, context, signal)));
      }
      case 'my-listings': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const keyword = str(input?.keyword);
        const bizScene = str(input?.bizScene);
        const createBy = str(input?.createBy);
        const builtin = typeof input?.builtin === 'boolean' ? input.builtin : undefined;
        const pageNo = typeof input?.pageNo === 'number' && Number.isFinite(input.pageNo) ? input.pageNo : undefined;
        const pageSize = typeof input?.pageSize === 'number' && Number.isFinite(input.pageSize) ? input.pageSize : undefined;
        return ok(await manager.myListings(actor, {
          ...(expertType === undefined ? {} : { expertType }),
          ...(keyword === undefined ? {} : { keyword }),
          ...(bizScene === undefined ? {} : { bizScene }),
          ...(createBy === undefined ? {} : { createBy }),
          ...(builtin === undefined ? {} : { builtin }),
          ...(pageNo === undefined ? {} : { pageNo }),
          ...(pageSize === undefined ? {} : { pageSize }),
        }, signal));
      }
      case 'withdraw-listing': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const remoteId = str(input?.remoteId);
        if (!expertType || !remoteId) return fail('experts/invalid-request', '撤回申请缺少专家类型或后台标识。');
        return ok(await manager.withdrawListing(actor, {
          expertType, remoteId,
          ...(str(input?.reason) === undefined ? {} : { reason: str(input?.reason) }),
        }, signal));
      }
      case 'relist-listing': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const remoteId = str(input?.remoteId);
        const reason = str(input?.reason);
        if (!expertType || !remoteId || !reason) return fail('experts/invalid-request', '再次申请缺少必填项。');
        if (reason.length > 200) return fail('experts/invalid-request', '上架说明不得超过 200 字。');
        return ok(await manager.relistListing(actor, { expertType, remoteId, reason }, signal));
      }
      case 'delete-listing': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const remoteId = str(input?.remoteId);
        if (!expertType || !remoteId) return fail('experts/invalid-request', '删除缺少专家类型或后台标识。');
        return ok(await manager.deleteListing(actor, { expertType, remoteId }, signal));
      }
      case 'offline-listing': {
        const expertType = oneOf(input?.expertType, ['agent', 'team'] as const);
        const remoteId = str(input?.remoteId);
        if (!expertType || !remoteId) return fail('experts/invalid-request', '下架缺少专家类型或后台标识。');
        return ok(await manager.offlineListing(actor, {
          expertType, remoteId,
          ...(str(input?.reason) === undefined ? {} : { reason: str(input?.reason) }),
        }, signal));
      }
      case 'admin-sso': {
        // 菜单与业务动作由客户端常量提供：这里只做形状校验，账号信息由后台按 token 注入。
        const menuId = str(input?.menuId);
        const box = record(input?.bizParams);
        if (!menuId || !/^\d{10,25}$/u.test(menuId) || !box) return fail('experts/invalid-request', '单点登录参数不完整。');
        const bizParams: Record<string, string> = {};
        for (const [key, value] of Object.entries(box)) {
          if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) || typeof value !== 'string' || !value.trim() || value.length > 200) {
            return fail('experts/invalid-request', '单点登录业务参数不合法。');
          }
          bizParams[key] = value;
        }
        return ok(await manager.adminSsoTarget(menuId, bizParams, signal));
      }
      case 'asset-apply': {
        const assetType = oneOf(input?.assetType, ['expert', 'expert_group'] as const);
        const assetId = str(input?.assetId);
        const reason = str(input?.reason);
        if (!assetType || !assetId || !reason) return fail('experts/invalid-request', '授权申请缺少必填项。');
        if (reason.length > 200) return fail('experts/invalid-request', '申请说明不得超过 200 字。');
        return ok(await manager.applyAsset(actor, { assetType, assetId, reason }, signal));
      }
      case 'asset-withdraw': {
        const assetType = oneOf(input?.assetType, ['expert', 'expert_group'] as const);
        const assetId = str(input?.assetId);
        if (!assetType || !assetId) return fail('experts/invalid-request', '撤回申请缺少资产信息。');
        return ok(await manager.withdrawAsset(actor, { assetType, assetId }, signal));
      }
      default:
        return fail('experts/unknown-endpoint', '未知的专家管理操作。');
    }
  } catch (error) {
    return publicFailure(ctx, error);
  }
}

function json(result: ConnectionRpcResult<unknown>, status = 200): Response {
  return Response.json(result, { status, headers: { 'cache-control': 'no-store' } });
}

/** Register the expert management API inside Connection's authenticated `/api` carrier. */
export function registerExpertsConnection(ctx: Context): void {
  const connection = (ctx as Context & { connection: HostConnectionHandle }).connection;
  const manager: ExpertsManager = ctx.workdshExperts;
  const lifetime = new AbortController();
  const pending = new Set<Promise<Response>>();
  const handle = (fetcher: (request: Request) => Promise<Response>) => (request: Request) => {
    if (lifetime.signal.aborted) return Promise.resolve(json(fail('experts/unavailable', '专家管理已停止。'), 503));
    const current = new Request(request, { signal: AbortSignal.any([request.signal, lifetime.signal]) });
    const operation = fetcher(current);
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  };
  // Unregister, abort and drain in one disposer: a removed feature must not leave
  // an upload, export or management write executing after dispose has completed.
  const unregister: Array<() => Promise<void>> = [];
  ctx.effect(() => async () => {
    lifetime.abort();
    await Promise.all(unregister.map((dispose) => dispose()));
    await Promise.allSettled([...pending]);
  }, 'workdsh.experts.fetch');

  unregister.push(connection.fetch.register({
    path: expertsManagementPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: handle(async (request) => {
      const declaredLength = Number(request.headers.get('content-length') ?? '0');
      if (Number.isFinite(declaredLength) && declaredLength > maximumBodyBytes) return json(fail('experts/invalid-request', '专家管理请求过大。'), 413);
      try {
        const text = await request.text();
        if (text.length > maximumBodyBytes) return json(fail('experts/invalid-request', '专家管理请求过大。'), 413);
        const body = record(JSON.parse(text));
        if (!body) return json(fail('experts/invalid-request', '专家管理请求格式无效。'), 400);
        const actor = await ctx.workdshIdentity.resolve(undefined, request.signal);
        return json(await dispatch(ctx, manager, actor, body.endpoint, body.payload, request.signal));
      } catch (error) {
        if (error instanceof SyntaxError) return json(fail('experts/invalid-request', '专家管理请求格式无效。'), 400);
        return json(publicFailure(ctx, error));
      }
    }),
  }));

  // Streaming upload: stage an import package, then preview/commit over the RPC route.
  unregister.push(connection.fetch.register({
    path: expertsImportPath,
    methods: ['POST'],
    requestBody: 'streaming',
    fetch: handle(async (request) => {
      const declaredLength = Number(request.headers.get('content-length') ?? '0');
      if (Number.isFinite(declaredLength) && declaredLength > EXPERT_IMPORT_LIMITS.maxZipBytes) {
        return json(fail('experts/invalid-request', `专家包不得超过 ${EXPERT_IMPORT_LIMITS.maxZipBytes / (1024 * 1024)} MiB。`), 413);
      }
      const encodedName = request.headers.get('x-workdsh-file-name');
      if (!encodedName) return json(fail('experts/invalid-request', '请求缺少文件名。'), 400);
      try {
        const fileName = decodeURIComponent(encodedName);
        const stagedId = await manager.stageImport(fileName, request.body, request.signal);
        return json(ok({ uploadedArtifactRef: stagedId }));
      } catch (error) {
        return json(publicFailure(ctx, error));
      }
    }),
  }));

  // Binary download: rebuild the byte-identical archive from the exported definition.
  unregister.push(connection.fetch.register({
    path: expertsExportPath,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: handle(async (request) => {
      try {
        const body = record(await request.json().catch(() => undefined));
        const expertId = str(body?.expertId);
        if (!expertId) return json(fail('experts/invalid-request', '请求缺少专家标识。'), 400);
        const actor = await ctx.workdshIdentity.resolve(undefined, request.signal);
        const descriptor = await manager.export(actor, expertId, str(body?.revisionId), request.signal);
        const { archive } = buildExport(descriptor.definition, descriptor.sourceAttribution);
        const ascii = descriptor.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
        // A fresh ArrayBuffer-backed view satisfies `BodyInit` (fflate returns `Uint8Array<ArrayBufferLike>`).
        const zipBytes = new Uint8Array(archive);
        return new Response(zipBytes, {
          status: 200,
          headers: {
            'content-type': 'application/zip',
            'content-length': String(zipBytes.byteLength),
            'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(descriptor.fileName)}`,
            'cache-control': 'no-store',
            'x-workdsh-digest': descriptor.digest,
          },
        });
      } catch (error) {
        return json(publicFailure(ctx, error));
      }
    }),
  }));
}
