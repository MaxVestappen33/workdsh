import { definitionFromDocuments, parseExpertDocument } from '../authoring/documents.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, readdir, lstat, rm, writeFile } from 'node:fs/promises';
import type { ConnectorManagementService } from 'workdsh-contracts';
import { Context, Service } from '@deepseek-ai/cordis';
import type { KvTable } from '@deepseek-ai/dsh-storage-domain';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionCreateRequest, SessionCreateValue } from '@deepseek-ai/dsh-api-session-controller';
import { expertPresetDir, readExpertPreset, registerExpertPreset, resolveAgentsHome } from '../runtime/preset-compiler.js';
import {
  EXPERT_LIMITS,
  ExpertsError,
  actionAccess,
  assertActorContext,
} from '../domain/values.js';
import type {
  AccessService,
  ActorContext,
  AuditEvent,
  AuditService,
  AvailabilityReceipt,
  ConfirmationProof,
  ConfirmationRequest,
  DeleteExpertReceipt,
  DomainIssue,
  DraftHandoff,
  ExecutionBinding,
  ExecutionCreation,
  ExecutionPlan,
  Expert,
  ExpertAction,
  ExpertAvailability,
  ExpertDefinition,
  ExpertDetail,
  ExpertDraft,
  ExpertExport,
  ExpertInstallManifest,
  ExpertListQuery,
  ExpertListResult,
  ExpertListingOptions,
  ExpertListingRequest,
  ExpertPreference,
  ExpertReadiness,
  ExpertRevision,
  ExpertRevisionRef,
  ExpertSummary,
  ExpertValidation,
  ExpertInstallation,
  ExpertsService,
  HandoffPlan,
  IdentityService,
  ImportPreview,
  InstallReceipt,
  ListingNodeOption,
  ListingOption,
  ListingSceneNode,
  ModelSelectionRequest,
  MutationContext,
  MyListingListResult,
  MyListingQuery,
  Operation,
  PublishReceipt,
  RemoteExpertListQuery,
  RemoteExpertListResult,
  RemoteExpertSummary,
  RemoteExpertType,
  RemoteInstallRequest,
  ResourceOwner,
  SkillRevisionRef,
  UninstallReceipt,
  WithdrawListingRequest,
  RelistListingRequest,
  DeleteListingRequest,
  OfflineListingRequest,
} from 'workdsh-contracts';
import type { SkillManagementService } from 'workdsh-contracts/skills';
import { expertsDomainSpec, keys } from '../storage/domain.js';
import { COMPILER_VERSION, compileExpertPreset, presetIdFor, verifyPackageFiles } from '../runtime/preset-compiler.js';
import { ConfirmationStore } from '../runtime/confirmation.js';
import { TtlStore } from '../runtime/plans.js';
import { definitionDigest, normalizeDefinition, validateDefinition, teamDefinitionSchema } from '../domain/definition.js';
import { codePointLength, digestOf, shortDigest, sha256 } from '../domain/digest.js';
import { DEFAULT_TEMPLATES } from '../domain/templates.js';
import { assertUploadWithinLimit, buildExport, packageSignatureFiles, preflightPackage } from './portability.js';
import { installationsDomainSpec, installationKey } from '../storage/installations.js';
import { RemoteExpertCatalog, type BackendChannelLike } from './remote-catalog.js';
import { resolveExpertApiPaths, type ExpertApiPaths } from './endpoints.js';
import { resolveInstallManifest } from './visibility.js';
import { verifyAssetSignature } from 'workdsh-asset-signature';
import { releaseExpertScope } from '../runtime/execution-guard.js';

/**
 * The single Host domain service for experts (D04 / P1-02, expert module 0.1).
 *
 * Pages and Agent management tools call exactly this surface. The transport
 * resolves the actor first, so no method takes an actor/owner/confirmation
 * boolean from the client or model. Every write is serialized on one mutation
 * tail, guarded by optimistic concurrency (`expectedRevision`), made idempotent
 * through the durable `operations` table, authorized through `workdshAccess` and
 * audited through `workdshAudit`. Publishing freezes an immutable revision and
 * compiles a read-only preset; execution reserves a native Session bound to that
 * exact revision and never re-binds it.
 */

/** Brand aliases referenced through the official request type (no extra dependency). */
type SessionId = NonNullable<SessionCreateRequest['sessionId']>;
type WorkspaceId = NonNullable<SessionCreateRequest['workspaceId']>;

/** The minimal Session-ingress surface experts consumes (owned by the access plugin). */
interface SessionAccess {
  create(request: SessionCreateRequest, signal?: AbortSignal): Promise<SessionCreateValue>;
}

/**
 * 会话查询的最小读取面（官方 `ctx.sessionQuery`）：只用来判断绑定会话是否仍存在、
 * 是否发过用户消息，不引入完整查询契约。
 */
interface SessionQueryLike {
  listSessions(signal?: AbortSignal): Promise<readonly { readonly header: { readonly id: string } }[]>;
  listEvents(sessionId: string): Promise<readonly { readonly type: string }[]>;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workdshIdentity: IdentityService;
    workdshAccess: AccessService;
    workdshAudit: AuditService;
    workdshSessionAccess: SessionAccess;
    workdshSkills: SkillManagementService;
    workdshExperts: ExpertsManager;
  }
}

const EXPERT_DOMAIN = 'workdsh-experts';
const PLAN_TTL_MS = 10 * 60 * 1000;
const HANDOFF_TTL_MS = 10 * 60 * 1000;
const STAGED_IMPORT_PATTERN = /^[a-z0-9-]{1,64}$/;
/** 本地开发默认的后台管理系统单点入口；打包时由 workdsh-app.json 覆盖。 */
const DEFAULT_ADMIN_SSO_URL = 'http://localhost:3100/clientSSO';
/** 验签开关开启后，市场专家缺少签名块（装于关闭期间）时给用户看的文案。 */
const SIGNATURE_REINSTALL_MESSAGE = '该专家安装于签名校验关闭期间，请重新安装。';
/** 列表完整性校验的内存缓存上限：只做展示层的重复读取优化，不落盘。 */
const INTEGRITY_CACHE_LIMIT = 64;
/** 绑定会话计数的短期缓存时长：列表逐行统计时避免反复解压同一批会话日志。 */
const BOUND_SESSION_CACHE_MS = 5_000;

type IntegrityProjection = {
  readonly integrityState?: 'modified' | 'missing' | 'unreadable' | 'unsigned';
  readonly integrityReason?: string;
};

interface StagedImport {
  readonly fileName: string;
  readonly path: string;
}

interface ImportPreviewRecord {
  readonly preview: ImportPreview;
  readonly candidate: ExpertDefinition;
  readonly sourceAttribution?: string;
}

// ── module helpers ──────────────────────────────────────────────────────────

/** Extract a stable `experts/…` code from an unknown thrown value, else fall back. */
function errorCode(error: unknown, fallback: string): string {
  if (error instanceof ExpertsError && typeof error.code === 'string') return error.code;
  if (error instanceof Error && error.message.startsWith('experts/')) return error.message;
  return fallback;
}

/** Public cause text for a dependency issue; never leaks another owner's paths. */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Map the Skill owner's `skill/revision-*` errors onto expert dependency issue codes. */
function mapSkillDependencyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes('disabled')) return 'experts/dependency-disabled';
  if (message.includes('drift')) return 'experts/dependency-drift';
  return 'experts/dependency-missing';
}

/** Deterministic revision id from the frozen definition, dependency lock and compiled preset. */
function revisionIdFor(defDigest: string, dependencyLockDigest: string, presetId: string): string {
  return `rev-${shortDigest({ definitionDigest: defDigest, dependencyLockDigest, presetId, compilerVersion: COMPILER_VERSION })}`;
}

/** Case-insensitive substring match over the searchable text of a definition. */
function matchesSearch(definition: ExpertDefinition, search: string): boolean {
  if (definition.name.toLowerCase().includes(search)) return true;
  if (definition.description.toLowerCase().includes(search)) return true;
  return definition.tags.some((tag) => tag.toLowerCase().includes(search));
}

/** Kebab slug for readable, preset-safe expert ids (`/^[a-z0-9][a-z0-9-]*$/`). */
function slugSegment(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return slug || 'expert';
}

/** A complete, empty definition used as the base for partial authoring input. */
function emptyDefinition(): ExpertDefinition {
  return {
    name: '', description: '', role: '', methodology: '', boundaries: '', deliverables: '',
    tags: [], examples: [], skillRequirements: [], futureRequirements: [],
  };
}

/** Overlay a partial patch onto a base definition, keeping every required field present. */
function mergeDefinition(base: ExpertDefinition, patch: Partial<ExpertDefinition>): ExpertDefinition {
  if (patch.team && !teamDefinitionSchema.safeParse(patch.team).success) throw new ExpertsError('experts/invalid-definition', '团队成员与场景结构无效。');
  return {
    ...(patch.agentDocument ?? base.agentDocument ? { agentDocument: patch.agentDocument ?? base.agentDocument } : {}),
    ...(patch.packageAssets ?? base.packageAssets ? { packageAssets: patch.packageAssets ?? base.packageAssets } : {}),
    ...(patch.packageDocuments ?? base.packageDocuments ? { packageDocuments: patch.packageDocuments ?? base.packageDocuments } : {}),
    name: patch.name ?? base.name,
    description: patch.description ?? base.description,
    ...(patch.avatarRef !== undefined ? { avatarRef: patch.avatarRef } : base.avatarRef !== undefined ? { avatarRef: base.avatarRef } : {}),
    role: patch.role ?? base.role,
    methodology: patch.methodology ?? base.methodology,
    boundaries: patch.boundaries ?? base.boundaries,
    deliverables: patch.deliverables ?? base.deliverables,
    tags: patch.tags ?? base.tags,
    ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : base.categoryId !== undefined ? { categoryId: base.categoryId } : {}),
    examples: patch.examples ?? base.examples,
    skillRequirements: patch.skillRequirements ?? base.skillRequirements,
    futureRequirements: patch.futureRequirements ?? base.futureRequirements,
    ...((patch.team ?? base.team) ? { team: patch.team ?? base.team } : {}),
  };
}

/** Concatenate streamed upload chunks into one buffer. */
function concatBytes(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

/** Strip path separators from an uploaded file name so it can never escape staging. */
function sanitizeFileName(fileName: string): string {
  const base = fileName.replace(/[/\\]/g, '_').slice(0, 120);
  return base || 'expert.zip';
}

// ── listing form helpers (shared backend dictionaries) ─────────────────────

const listingText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

/** 可读成功文案：过滤后台 result 里的雪花 id / UUID。 */
const listingHumanText = (value: unknown): string | undefined => {
  const text = listingText(value);
  if (!text) return undefined;
  if (/^\d{10,}$/u.test(text)) return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(text)) return undefined;
  return text;
};

/** `queryAiNodeList` rows grouped by node type, in the order the form shows them. */
function listingNodes(value: unknown): ListingNodeOption[] {
  if (!Array.isArray(value)) return [];
  const order = ['self', 'up', 'peer', 'down'];
  const nodes: ListingNodeOption[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const nodeValue = listingText(row.value);
    const label = listingText(row.label);
    if (!nodeValue || !label) continue;
    nodes.push({ value: nodeValue, label, nodeType: listingText(row.nodeType) ?? 'self' });
  }
  return nodes.sort((left, right) => order.indexOf(left.nodeType) - order.indexOf(right.nodeType));
}

/** 业务场景树：与技能上架 queryAiBizSceneList 同口径。 */
function listingScenes(value: unknown): ListingSceneNode[] {
  if (!Array.isArray(value)) return [];
  const nodes: ListingSceneNode[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const id = listingText(row.id);
    const name = listingText(row.name);
    if (!id || !name) continue;
    nodes.push({ value: id, label: name, children: listingScenes(row.children) });
  }
  return nodes;
}

/** 市场分页 records → 下拉选项（技能 / MCP / 专家）。 */
function listingMarketOptions(value: unknown, labels: readonly string[]): ListingOption[] {
  const box = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const records = Array.isArray(box?.records) ? box.records : Array.isArray(value) ? value : [];
  const options: ListingOption[] = [];
  for (const entry of records) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const optionValue = listingText(row.id);
    let label: string | undefined;
    for (const key of labels) {
      label = listingText(row[key]);
      if (label) break;
    }
    label = label ?? listingText(row.name) ?? optionValue;
    if (!optionValue || !label) continue;
    options.push({ value: optionValue, label });
  }
  return options;
}

/** Jeecg dictionary rows (`value` + `text`/`label`/`title`) become form options. */
function listingOptionsOf(value: unknown): ListingOption[] {
  if (!Array.isArray(value)) return [];
  const options: ListingOption[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const optionValue = listingText(row.value);
    const label = listingText(row.text) ?? listingText(row.label) ?? listingText(row.title);
    if (!optionValue || !label) continue;
    options.push({ value: optionValue, label });
  }
  return options;
}

/** The upload endpoint answers with a URL, or a message containing one. */
function uploadPathOf(value: unknown): string | undefined {
  const candidates: unknown[] = [value];
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    candidates.push(row.filePath, row.url, row.path, row.result, row.message);
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    if (/^https?:\/\//iu.test(candidate)) return candidate;
    const match = candidate.match(/https?:\/\/[^\s`]+/u);
    if (match?.[0]) return match[0];
  }
  return undefined;
}

function listingMessageOf(value: unknown): string | undefined {
  if (typeof value === 'string') return listingHumanText(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    return listingHumanText(row.message) ?? listingHumanText(row.result);
  }
  return undefined;
}

function listingFailure(error: unknown): string {
  const candidate = error as { name?: string; code?: string; message?: string } | undefined;
  if (candidate?.name === 'BackendRequestError') {
    if (candidate.code === 'backend/unavailable') return '当前环境未接入业务后台。';
    if (candidate.code === 'backend/unauthorized') return candidate.message ?? '登录已过期，请重新登录。';
    if (candidate.code === 'backend/unreachable') return '无法连接业务后台，请检查网络后重试。';
    return candidate.message ?? '业务后台拒绝了本次请求。';
  }
  return candidate?.message ?? '上架表单读取失败。';
}

declare module '@deepseek-ai/cordis' { interface Context { workdshConnectors: ConnectorManagementService; } }

/** 闸门服务的最小结构面：专家插件不直接依赖 asset-gate，未接入时全部退回无闸门行为。 */
interface AssetGateProbe {
  enabled(assetType: string): boolean;
  /** 验签开关（主闸门 + assetSignature 同时开启）；未实现的提供方视为关闭。 */
  signatureEnabled?(): boolean;
  revoked(assetType: string, assetId: string): boolean;
  clearRevoked(assetType: string, assetId: string): void;
  revocationReason(): { readonly reason: string; readonly message: string };
  integrityMismatch(): { readonly reason: string; readonly message: string };
  decide(request: { readonly assetType: string; readonly assetId: string; readonly usage: string }):
    Promise<{ readonly allow: boolean; readonly message: string }>;
  /** 某资产的有效期条目（只读内存）；闸门关闭或未命中时返回 undefined。 */
  entitlement?(assetType: string, assetId: string): { readonly startTime?: string | null; readonly endTime?: string | null } | undefined;
}

/** 后台管理系统单点跳转结果：degraded 为 true 时只拿到纯登录地址。 */
export interface AdminSsoTarget {
  readonly url: string;
  readonly degraded: boolean;
}

export interface ExpertsManagerOptions {
  agentsHome?: string;
  includeDefaultSkillRoots?: boolean;
  /**
   * 业务后台接口路径。由宿主（Desktop）从 `workdsh-app.json` 的 server 段注入；
   * 未配置时回退到内置默认值，以兼容 Desktop/Web 共用的 Profile 包。
   */
  paths?: Partial<ExpertApiPaths>;
  /**
   * 后台管理系统单点登录入口（不含 `?params=`）。由宿主从 `workdsh-app.json`
   * 的 `server.adminSsoUrl` 注入；未配置时回退到本地开发地址。
   */
  adminSsoUrl?: string;
  /**
   * 出厂不预置默认专家：随包模板只在显式开启时写入本地目录，供探针与本地调试
   * 当夹具使用。未开启时，旧版本种下且用户未改过的默认专家会被一次性归档，
   * 使升级后的目录与全新安装一致。
   */
  seedDefaults?: boolean;
  /**
   * 产品模式：只有从业务后台安装到本地的专家可以召唤。自建（以及审核中的）专家
   * 仍可查看、编辑和提交上架，但执行会以 `experts/approval-required` 拒绝。
   * 开发/探针/Web 预览可显式传 false 保留旧的本地执行能力。
   */
  requireInstalledExpert?: boolean;
}

export class ExpertsManager extends Service implements ExpertsService {
  static inject = [
    'loader', 'storageDomain', 'agentPresets', 'sessionController',
    'workdshIdentity', 'workdshAccess', 'workdshAudit', 'workdshSessionAccess', 'workdshSkills',
  ];

  private experts?: KvTable<string, Expert>;
  private drafts?: KvTable<string, ExpertDraft>;
  private revisions?: KvTable<string, ExpertRevision>;
  private bindings?: KvTable<string, ExecutionBinding>;
  private preferences?: KvTable<string, ExpertPreference>;
  private operations?: KvTable<string, Operation>;
  private installations?: KvTable<string, ExpertInstallation>;
  private mutationTail: Promise<void> = Promise.resolve();
  private seeding?: Promise<void>;
  private readonly remote: RemoteExpertCatalog;

  private readonly confirmations = new ConfirmationStore();
  private readonly executionPlans = new TtlStore<ExecutionPlan>(PLAN_TTL_MS);
  private readonly handoffs = new TtlStore<DraftHandoff>(HANDOFF_TTL_MS);
  private readonly handoffPlans = new TtlStore<HandoffPlan>(PLAN_TTL_MS);
  private readonly importPreviews = new TtlStore<ImportPreviewRecord>(PLAN_TTL_MS);
  private readonly stagedImports = new TtlStore<StagedImport>(PLAN_TTL_MS);
  /**
   * 列表完整性缓存：键 = 修订号 + 安装清单摘要 + 预设目录指纹（路径/大小/mtime/ctime/inode）。
   * 文件一变指纹即变、重装改摘要即变，因此缓存不会掩盖篡改；只服务列表展示，
   * 启用与召唤仍各自强制重算，签名验签也从不走这里的 mtime 短路。
   */
  private readonly integrityCache = new Map<string, { readonly key: string; readonly projection: IntegrityProjection }>();
  /** 绑定会话计数的短期缓存：键为专家编号，值为「仍存在且已发过消息」的会话数。 */
  private readonly boundSessionCountCache = new Map<string, { readonly count: number; readonly at: number }>();
  private readonly stagingRoot: string;
  private readonly agentsHome: string;
  private connectors?: ConnectorManagementService;
  private readonly unavailablePresets = new Set<string>();
  private readonly includeDefaultSkillRoots?: boolean;
  private readonly seedDefaults?: boolean;
  private readonly requireInstalledExpert: boolean;
  private readonly paths: ExpertApiPaths;
  private readonly adminSsoUrl: string;

  constructor(ctx: Context, options: ExpertsManagerOptions = {}) {
    super(ctx, 'workdshExperts');
    const agentsHome = resolveAgentsHome(options.agentsHome);
    this.agentsHome = agentsHome;
    this.includeDefaultSkillRoots = options.includeDefaultSkillRoots;
    this.seedDefaults = options.seedDefaults;
    this.requireInstalledExpert = options.requireInstalledExpert !== false;
    this.paths = resolveExpertApiPaths(options.paths);
    this.adminSsoUrl = typeof options.adminSsoUrl === 'string' && /^https?:\/\//u.test(options.adminSsoUrl.trim())
      ? options.adminSsoUrl.trim().replace(/\/+$/u, '')
      : DEFAULT_ADMIN_SSO_URL;
    this.stagingRoot = join(agentsHome, '.workdsh-state', 'experts', 'staging');
    // The business backend is optional: personal mode has no binding and the
    // catalog degrades to "unavailable" instead of failing plugin load.
    this.remote = new RemoteExpertCatalog(() => this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined, this.paths);
  }

  private compilePreset(input: Parameters<typeof compileExpertPreset>[1]) {
    return compileExpertPreset(this.ctx, { ...input, ...(this.includeDefaultSkillRoots === false ? { includeDefaultSkillRoots: false } : {}) }, this.agentsHome);
  }

  async [Service.init](): Promise<void> {
    this.ctx.inject(['workdshConnectors'], (ctx) => {
      const service = ctx.workdshConnectors;
      this.connectors = service;
      ctx.effect(() => () => { if (this.connectors === service) this.connectors = undefined; }, 'experts.connectors');
    });
    const domain = await this.ctx.storageDomain.open(expertsDomainSpec);
    this.ctx.effect(() => () => domain.close(), 'workdshExperts.domainClose');
    this.experts = domain.table('experts');
    this.drafts = domain.table('drafts');
    this.revisions = domain.table('revisions');
    this.bindings = domain.table('bindings');
    this.preferences = domain.table('preferences');
    this.operations = domain.table('operations');
    const installationsDomain = await this.ctx.storageDomain.open(installationsDomainSpec);
    this.ctx.effect(() => () => installationsDomain.close(), 'workdshExperts.installationsDomainClose');
    this.installations = installationsDomain.table('installations');
    for (const [, revision] of this.revisions.entries()) {
      if (revision.compilerVersion !== COMPILER_VERSION) continue;
      try {
        await registerExpertPreset(this.ctx, revision.presetRevisionRef, revision.compositionDigest, this.agentsHome);
      } catch {
        // A missing persisted preset must not take unrelated experts offline.
        this.unavailablePresets.add(revision.presetRevisionRef);
      }
    }
    // Staged uploads are transient; best-effort cleanup when the plugin unloads.
    this.ctx.effect(() => () => { void rm(this.stagingRoot, { recursive: true, force: true }); }, 'workdshExperts.stagingCleanup');
  }

  // ── table access ──────────────────────────────────────────────────────────

  private expertsTable(): KvTable<string, Expert> {
    if (!this.experts) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.experts;
  }
  private draftsTable(): KvTable<string, ExpertDraft> {
    if (!this.drafts) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.drafts;
  }
  private revisionsTable(): KvTable<string, ExpertRevision> {
    if (!this.revisions) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.revisions;
  }
  private bindingsTable(): KvTable<string, ExecutionBinding> {
    if (!this.bindings) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.bindings;
  }
  private preferencesTable(): KvTable<string, ExpertPreference> {
    if (!this.preferences) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.preferences;
  }
  private operationsTable(): KvTable<string, Operation> {
    if (!this.operations) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.operations;
  }
  private installationsTable(): KvTable<string, ExpertInstallation> {
    if (!this.installations) throw new ExpertsError('experts/unavailable', '专家服务尚未就绪。');
    return this.installations;
  }

  private loadExpert(expertId: string): Expert {
    const expert = this.expertsTable().get(keys.expert(expertId));
    if (!expert) throw new ExpertsError('experts/not-found', '未找到该专家。');
    return expert;
  }

  private loadDraft(expertId: string): ExpertDraft {
    const draft = this.draftsTable().get(keys.draft(expertId));
    if (!draft) throw new ExpertsError('experts/not-found', '未找到该专家的草稿。');
    return draft;
  }

  private loadRevision(expertId: string, revisionId: string): ExpertRevision {
    const revision = this.revisionsTable().get(keys.revision(expertId, revisionId));
    if (!revision) throw new ExpertsError('experts/not-found', '未找到该专家修订。');
    return revision;
  }

  // ── serialization, authorization, audit ───────────────────────────────────

  /** Serialize every cross-record write on one tail so CAS checks never interleave. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationTail.then(operation, operation);
    this.mutationTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async authorize(actor: ActorContext, action: ExpertAction, expert: Expert, signal?: AbortSignal): Promise<void> {
    const decision = await this.ctx.workdshAccess.authorize({
      actor,
      action: actionAccess(action),
      resource: { domain: EXPERT_DOMAIN, id: expert.id, revision: expert.revision },
      owner: expert.owner,
    }, signal);
    if (decision.effect !== 'allow') {
      throw new ExpertsError('experts/forbidden', '没有权限对该专家执行此操作。', { reason: decision.code });
    }
    if (expert.teamParentId) {
      if (['experts.update-draft', 'experts.publish', 'experts.set-availability'].includes(action)) throw new ExpertsError('experts/forbidden', '请通过专家团整体修改或发布成员。');
      const parent = this.loadExpert(expert.teamParentId);
      if (!this.isVisible(actor, parent) || parent.availability !== 'enabled' || !parent.publishedRevisionRef) throw new ExpertsError('experts/disabled', '成员所属专家团未发布、已停用或不可访问。');
      const attached = [...this.revisionsTable().entries()].some(([, revision]) => revision.expertId === parent.id && Object.values(revision.teamMembers ?? {}).some(ref => ref.expertId === expert.id));
      if (!attached) throw new ExpertsError('experts/not-published', '该成员尚未随专家团发布。');
    }
  }

  private async audit(
    actor: ActorContext,
    action: ExpertAction,
    expertId: string | undefined,
    outcome: AuditEvent['outcome'],
    code: string,
    references?: Readonly<Record<string, string>>,
  ): Promise<void> {
    await this.ctx.workdshAudit.append({
      id: randomUUID(),
      occurredAt: new Date().toISOString(),
      requestId: actor.requestId,
      principalId: actor.principalId,
      organizationId: actor.organizationId,
      action,
      ...(expertId === undefined ? {} : { target: { domain: EXPERT_DOMAIN, id: expertId } }),
      outcome,
      code,
      ...(actor.sessionId === undefined ? {} : { sessionId: actor.sessionId }),
      ...(references === undefined ? {} : { references }),
    });
  }

  private newOwner(actor: ActorContext): ResourceOwner {
    return Object.freeze({
      organizationId: actor.organizationId,
      ownerPrincipalId: actor.principalId,
      scope: 'personal' as const,
    });
  }

  private assertContext(context: MutationContext): void {
    if (!context || typeof context.operationId !== 'string' || !context.operationId.trim()) {
      throw new ExpertsError('experts/invalid-request', '缺少有效的 operationId。');
    }
    if (context.expectedRevision !== undefined && typeof context.expectedRevision !== 'string') {
      throw new ExpertsError('experts/invalid-request', 'expectedRevision 无效。');
    }
  }

  // ── default seeding ───────────────────────────────────────────────────────

  /**
   * Seed the three shipped default experts once, the first time the catalog is
   * read in a deployment. They become ordinary personal-owned experts (copyable,
   * disable-able), never a hidden second source of truth. A compilation failure
   * (e.g. no writable preset root) skips that template rather than breaking reads.
   *
   * Seeding is opt-in (`seedDefaults`): a packaged install starts with an empty
   * catalog. When it is off, defaults left by an earlier release are archived once
   * so upgraded and fresh installs show the same list.
   */
  private async ensureSeeded(actor: ActorContext, signal?: AbortSignal): Promise<void> {
    if (this.seedDefaults !== true) {
      if (!this.seeding) {
        this.seeding = this.enqueue(async () => { await this.retireSeededDefaults(signal); })
          .then(() => undefined, () => undefined)
          .finally(() => { this.seeding = undefined; });
      }
      await this.seeding;
      return;
    }
    if (this.expertsTable().size > 0) return;
    if (!this.seeding) {
      this.seeding = this.enqueue(async () => {
        if (this.expertsTable().size > 0) return;
        for (const template of DEFAULT_TEMPLATES) {
          try {
            await this.seedTemplate(actor, template.id, template.definition, signal);
          } catch (error) {
            await this.audit(actor, 'experts.create-draft', template.id, 'failed', errorCode(error, 'experts/seed-failed'));
          }
        }
      }).then(() => undefined, () => undefined).finally(() => { this.seeding = undefined; });
    }
    await this.seeding;
  }

  /**
   * Archive default experts left behind when seeding is switched off, so an
   * upgraded deployment shows the same empty catalog as a fresh install.
   * Default experts are `default-immutable`, so a `default` record can only be the
   * shipped template; archiving is a reversible state (never a hard delete) and
   * published revisions plus already-bound presets stay readable.
   */
  private async retireSeededDefaults(signal?: AbortSignal): Promise<void> {
    for (const template of DEFAULT_TEMPLATES) {
      signal?.throwIfAborted();
      const id = keys.expert(template.id);
      const expert = this.expertsTable().get(id);
      if (!expert || expert.origin !== 'default' || expert.availability === 'archived') continue;
      await this.expertsTable().update(id, (row) => ({ ...row, availability: 'archived', revision: `r-${randomUUID()}`, updatedAt: new Date().toISOString() }));
    }
  }

  private async seedTemplate(actor: ActorContext, expertId: string, definition: ExpertDefinition, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const now = new Date().toISOString();
    const normalized = normalizeDefinition(definition);
    const defDigest = definitionDigest(normalized);
    const lockDigest = digestOf([]);
    const draftRevision = shortDigest({ seed: expertId, defDigest });
    const basePresetId = await this.resolveBasePreset(signal);
    const compiled = await this.compilePreset({ expertId, definition: normalized, snapshotDirs: [], basePresetId });
    const revisionId = revisionIdFor(defDigest, lockDigest, compiled.presetId);
    const revision: ExpertRevision = {
      expertId, revisionId, definition: normalized, definitionDigest: defDigest,
      dependencyLock: [], dependencyLockDigest: lockDigest,
      presetRevisionRef: compiled.presetId, compilerVersion: COMPILER_VERSION,
      compositionDigest: compiled.compositionDigest,
      publishedAt: now, publishedBy: actor.principalId,
    };
    const draft: ExpertDraft = { expertId, revision: draftRevision, definition: normalized, validationIssues: [] };
    const expert: Expert = {
      id: expertId, owner: this.newOwner(actor), origin: 'default', availability: 'enabled',
      revision: `r-${randomUUID()}`, draftRevision,
      publishedRevisionRef: { expertId, revisionId }, createdAt: now, updatedAt: now,
      installManifest: {
        assetType: normalized.team ? 'expert_group' : 'expert', source: 'builtin',
        installedAt: now, digest: compiled.compositionDigest,
      },
    };
    await this.revisionsTable().put(keys.revision(expertId, revisionId), revision);
    await this.draftsTable().put(keys.draft(expertId), draft);
    await this.expertsTable().put(keys.expert(expertId), expert);
  }

  /** Expert 0.1 uses standard explicitly; never inherit a different execution mode silently. */
  private async resolveBasePreset(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    try {
      const standard = await this.ctx.agentPresets.resolve('standard');
      signal?.throwIfAborted();
      if (!standard.broken && standard.id === 'standard') return standard.id;
    } catch {
      signal?.throwIfAborted();
    }
    throw new ExpertsError('experts/preset-broken', '专家需要官方标准模式（standard），但当前不可用。请恢复标准模式后重试；不会自动切换到 PTC、创造或其他模式。');
  }

  /**
   * Recompile an older published team for the current runtime without mutating its
   * immutable revision. Existing Sessions keep their old binding; only future
   * executions move to the derived revision. This is intentionally done on use so
   * installations upgraded from an earlier WorkDSH release need no manual republish.
   */
  private async ensureCurrentExecutionRevision(actor: ActorContext, revision: ExpertRevision, signal?: AbortSignal): Promise<ExpertRevision> {
    if (!revision.definition.team || revision.compilerVersion === COMPILER_VERSION) return revision;
    return this.enqueue(async () => {
      // Another concurrent prepare may already have advanced the published pointer.
      const owner = this.loadExpert(revision.expertId);
      const currentRef = owner.publishedRevisionRef;
      if (currentRef && currentRef.revisionId !== revision.revisionId) {
        const current = this.loadRevision(currentRef.expertId, currentRef.revisionId);
        if (current.compilerVersion === COMPILER_VERSION && current.definitionDigest === revision.definitionDigest) return current;
      }

      const basePresetId = await this.resolveBasePreset(signal);
      const upgradedMembers: Record<string, ExpertRevisionRef> = {};
      for (const [memberName, ref] of Object.entries(revision.teamMembers ?? {})) {
        signal?.throwIfAborted();
        const source = this.loadRevision(ref.expertId, ref.revisionId);
        const snapshotDirs: string[] = [];
        for (const skill of source.dependencyLock) {
          snapshotDirs.push((await this.ctx.workdshSkills.retainRevision(skill, { domain: EXPERT_DOMAIN, id: source.expertId }, signal)).snapshotDir);
        }
        const compiled = await this.compilePreset({
          expertId: source.expertId,
          definition: source.definition,
          snapshotDirs,
          basePresetId,
        });
        const revisionId = revisionIdFor(source.definitionDigest, source.dependencyLockDigest, compiled.presetId);
        const upgraded: ExpertRevision = {
          ...source,
          revisionId,
          presetRevisionRef: compiled.presetId,
          compilerVersion: COMPILER_VERSION,
          compositionDigest: compiled.compositionDigest,
        };
        if (!this.revisionsTable().get(keys.revision(source.expertId, revisionId))) {
          await this.revisionsTable().put(keys.revision(source.expertId, revisionId), upgraded);
        }
        const member = this.loadExpert(source.expertId);
        if (member.publishedRevisionRef?.revisionId === source.revisionId) {
          await this.expertsTable().update(keys.expert(source.expertId), row => ({
            ...row,
            publishedRevisionRef: { expertId: source.expertId, revisionId },
            revision: `r-${randomUUID()}`,
            updatedAt: new Date().toISOString(),
          }));
        }
        upgradedMembers[memberName] = { expertId: source.expertId, revisionId };
      }

      const snapshotDirs: string[] = [];
      for (const skill of revision.dependencyLock) {
        snapshotDirs.push((await this.ctx.workdshSkills.retainRevision(skill, { domain: EXPERT_DOMAIN, id: revision.expertId }, signal)).snapshotDir);
      }
      const compiled = await this.compilePreset({
        expertId: revision.expertId,
        definition: revision.definition,
        snapshotDirs,
        basePresetId,
        teamMembers: upgradedMembers,
      });
      const revisionId = revisionIdFor(revision.definitionDigest, revision.dependencyLockDigest, compiled.presetId);
      const upgraded: ExpertRevision = {
        ...revision,
        revisionId,
        teamMembers: upgradedMembers,
        presetRevisionRef: compiled.presetId,
        compilerVersion: COMPILER_VERSION,
        compositionDigest: compiled.compositionDigest,
      };
      if (!this.revisionsTable().get(keys.revision(revision.expertId, revisionId))) {
        await this.revisionsTable().put(keys.revision(revision.expertId, revisionId), upgraded);
      }
      if (owner.publishedRevisionRef?.revisionId === revision.revisionId) {
        await this.expertsTable().update(keys.expert(revision.expertId), row => ({
          ...row,
          publishedRevisionRef: { expertId: revision.expertId, revisionId },
          revision: `r-${randomUUID()}`,
          updatedAt: new Date().toISOString(),
        }));
      }
      await this.audit(actor, 'experts.prepare-execution', revision.expertId, 'succeeded', 'experts/compiler-migration-succeeded', {
        from: revision.compilerVersion,
        to: COMPILER_VERSION,
        revisionId,
      });
      return upgraded;
    });
  }

  // ── projections ───────────────────────────────────────────────────────────

  /** Cheap, ownership-derived capabilities. Non-owned rows deny by default (org phase deferred). */
  private capabilities(actor: ActorContext, expert: Expert): { canUse: boolean; canEdit: boolean; canManage: boolean } {
    const owned = actor.organizationId === expert.owner.organizationId
      && actor.principalId === expert.owner.ownerPrincipalId;
    if (!owned) return { canUse: false, canEdit: false, canManage: false };
    return {
      canUse: expert.availability === 'enabled' && expert.publishedRevisionRef !== undefined,
      canEdit: expert.origin !== 'default' && !expert.teamParentId,
      canManage: !expert.teamParentId,
    };
  }

  /** A row is visible when it shares the actor's organization and is personal-owned by the actor. */
  private isVisible(actor: ActorContext, expert: Expert): boolean {
    if (actor.organizationId !== expert.owner.organizationId) return false;
    return actor.principalId === expert.owner.ownerPrincipalId || expert.owner.scope !== 'personal';
  }

  private preferenceFor(actor: ActorContext, expertId: string): ExpertPreference | undefined {
    return this.preferencesTable().get(keys.preference(actor.principalId, expertId));
  }

  /**
   * 撤权协调：已安装且来源为市场、带后台编号的专家与专家团。
   * 团队成员跳过（其清单解析到所属专家团，由团记录统一判定）。
   */
  gateAssets(): readonly { readonly localId: string; readonly assetId: string; readonly assetType: 'expert' | 'expert_group' }[] {
    const rows: { localId: string; assetId: string; assetType: 'expert' | 'expert_group' }[] = [];
    for (const [, expert] of this.expertsTable().entries()) {
      if (expert.teamParentId) continue;
      const manifest = this.installManifestOf(expert.id);
      if (manifest?.source === 'market' && manifest.assetId) {
        rows.push({ localId: expert.id, assetId: manifest.assetId, assetType: manifest.assetType });
      }
    }
    return rows;
  }

  private gateProbe(): AssetGateProbe | undefined {
    try { return this.ctx.reflect.get('workdshAssetGate') as AssetGateProbe | undefined; } catch { return undefined; }
  }

  private clearGateMark(assetType: string, assetId: string | undefined): void {
    if (!assetId) return;
    try { this.gateProbe()?.clearRevoked(assetType, assetId); } catch { /* 闸门不可用不影响主流程 */ }
  }

  /** 列表授权状态：只对市场来源且对应子闸门开启的资产计算。 */
  private async authStateOf(expert: Expert): Promise<{ readonly authState?: 'unauthorized' | 'revoked' | 'reinstall'; readonly authReason?: string; readonly expiresAt?: string }> {
    const manifest = this.installManifestOf(expert.id);
    if (!manifest) return {};
    // 市场安装但清单缺后台编号：无法校验授权，按“需重新安装”处理（fail-closed）。
    if (manifest.source === 'market' && !manifest.assetId) {
      return { authState: 'reinstall', authReason: '安装记录缺少后台资产编号，无法校验授权，请从市场重新安装。' };
    }
    if (manifest.source !== 'market' || !manifest.assetId) return {};
    const gate = this.gateProbe();
    if (!gate?.enabled(manifest.assetType)) return {};
    // 条目有效期：只在闸门开启且快照命中、条目带结束时间时有值。
    const expires = gate.entitlement?.(manifest.assetType, manifest.assetId)?.endTime?.trim();
    const expiry = expires ? { expiresAt: expires } : {};
    // 验签开关开启但清单没有签名块：专家装于关闭期间，只能重新安装（复用 integrityState 通道）。
    if (gate.signatureEnabled?.() === true && manifest.signature === undefined) {
      return { authState: 'reinstall', authReason: SIGNATURE_REINSTALL_MESSAGE, ...expiry };
    }
    if (gate.revoked(manifest.assetType, manifest.assetId)) {
      return { authState: 'revoked', authReason: gate.revocationReason().message, ...expiry };
    }
    const decision = await gate.decide({ assetType: manifest.assetType, assetId: manifest.assetId, usage: 'use' });
    return decision.allow ? expiry : { authState: 'unauthorized', authReason: decision.message, ...expiry };
  }

  /**
   * 完整性判定（与召唤时的校验同源）：比对安装清单摘要、预设文件哈希与包文件内容。
   * 只对市场安装的资产执行；本地自建/内置不参与，避免把“没有清单”误报为篡改。
   *
   * 列表展示走内存缓存：键为修订号 + 组合摘要 + 预设目录指纹，文件一变指纹即变；
   * 启用与召唤各自强制重算（`setAvailability` / `verifyRevision`），不经过这里，
   * 签名验签更不会复用这里的 mtime 短路。
   */
  private async integrityStateOf(expert: Expert): Promise<IntegrityProjection> {
    const manifest = this.installManifestOf(expert.id);
    if (manifest?.source !== 'market') return {};
    const ref = expert.publishedRevisionRef;
    if (!ref) return {};
    const revision = this.revisionsTable().get(keys.revision(ref.expertId, ref.revisionId));
    if (!revision) return {};
    if (manifest.digest && revision.compositionDigest !== manifest.digest) {
      return { integrityState: 'modified', integrityReason: '安装记录与已发布内容不一致，可能被本地修改，请从市场重新安装。' };
    }
    // 预设目录指纹：任一路径/大小/mtime/ctime/inode 变化都会让缓存失效。
    let fingerprint: string;
    try {
      fingerprint = await this.presetFingerprint(revision.presetRevisionRef);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { integrityState: 'missing', integrityReason: '专家预设文件已丢失，请从市场重新安装。' };
      return { integrityState: 'unreadable', integrityReason: '专家预设无法读取，请检查本地文件后重试或重新安装。' };
    }
    const key = `${revision.revisionId}\0${revision.compositionDigest}\0${fingerprint}`;
    const cached = this.integrityCache.get(revision.revisionId);
    if (cached?.key === key) return cached.projection;
    const projection = await this.computeIntegrity(revision);
    this.integrityCache.delete(revision.revisionId);
    this.integrityCache.set(revision.revisionId, { key, projection });
    while (this.integrityCache.size > INTEGRITY_CACHE_LIMIT) {
      const oldest = this.integrityCache.keys().next().value;
      if (oldest === undefined) break;
      this.integrityCache.delete(oldest);
    }
    return projection;
  }

  /** 缓存未命中时重算一次完整性：预设内容摘要 + 包文件内容。 */
  private async computeIntegrity(revision: ExpertRevision): Promise<IntegrityProjection> {
    let text: string;
    try { text = await readExpertPreset(revision.presetRevisionRef, this.agentsHome); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { integrityState: 'missing', integrityReason: '专家预设文件已丢失，请从市场重新安装。' };
      return { integrityState: 'unreadable', integrityReason: '专家预设无法读取，请检查本地文件后重试或重新安装。' };
    }
    if (sha256(text) !== revision.compositionDigest) {
      return { integrityState: 'modified', integrityReason: '专家预设内容已被修改，请从市场重新安装。' };
    }
    if (revision.definition.packageDocuments || revision.definition.packageAssets) {
      try { await verifyPackageFiles(expertPresetDir(revision.presetRevisionRef, this.agentsHome), revision.definition.packageDocuments ?? {}, revision.definition.packageAssets); }
      catch { return { integrityState: 'modified', integrityReason: '专家包文件与安装记录不一致，可能被本地修改，请从市场重新安装。' }; }
    }
    return {};
  }

  /**
   * 预设目录指纹：与技能侧同一套思路（路径、大小、mtime、ctime、inode），只在内存里比较。
   * 专供列表缓存失效判断；签名验签不复用它做短路。
   */
  private async presetFingerprint(presetId: string): Promise<string> {
    const root = expertPresetDir(presetId, this.agentsHome);
    const parts: string[] = [];
    const walk = async (dir: string, prefix: string): Promise<void> => {
      for (const name of await readdir(dir)) {
        const rel = prefix ? `${prefix}/${name}` : name;
        const info = await lstat(join(dir, name));
        if (info.isDirectory()) await walk(join(dir, name), rel);
        else parts.push(`${rel}\0${info.size}\0${Math.round(info.mtimeMs)}\0${Math.round(info.ctimeMs)}\0${info.ino}\0`);
      }
    };
    await walk(root, '');
    return parts.join('');
  }

  /**
   * Execution gate for product mode: an expert is executable only when it came from
   * a backend installation. Team members inherit their lead's installation through
   * `teamParentId`, because only the team itself is installed.
   */
  private isInstalledExpert(expertId: string): boolean {
    const expert = this.expertsTable().get(keys.expert(expertId));
    const rootId = expert?.teamParentId ?? expertId;
    for (const [, row] of this.installationsTable().entries()) {
      if (row.expertId === rootId) return true;
    }
    return false;
  }

  private executionBlockOf(expertId: string): 'approval-required' | undefined {
    if (!this.requireInstalledExpert) return undefined;
    return this.isInstalledExpert(expertId) ? undefined : 'approval-required';
  }

  private assertExecutable(expertId: string): void {
    if (this.executionBlockOf(expertId) === undefined) return;
    throw new ExpertsError('experts/approval-required', '该专家需要在专家市场上架并通过审核后安装，才能召唤使用。', { reason: 'approval-required' });
  }

  /**
   * List-view readiness: one roster read gives preset health for every row, and
   * required-but-unsupported future capabilities are in-memory. Per-Skill drift is
   * authoritative only in the detail view, so a 1,000-row list stays cheap (AT-22).
   */
  private async readinessMap(revisions: readonly ExpertRevision[]): Promise<Map<string, ExpertReadiness>> {
    const map = new Map<string, ExpertReadiness>();
    if (revisions.length === 0) return map;
    const availableConnectors = new Set((await this.connectors?.list().catch(() => []) ?? []).filter(row => row.enabled && row.state === 'ready').map(row => row.id));
    let health: Map<string, boolean> | undefined;
    try {
      health = new Map((await this.ctx.agentPresets.list()).map((preset) => [preset.id, !preset.broken]));
    } catch {
      health = undefined;
    }
    for (const revision of revisions) {
      if (this.unavailablePresets.has(revision.presetRevisionRef)) {
        map.set(revision.revisionId, 'broken');
        continue;
      }
      if (revision.definition.futureRequirements.some((requirement) => requirement.required && (requirement.kind !== 'connector' || !availableConnectors.has(requirement.key)))) {
        map.set(revision.revisionId, 'unsupported-capability');
        continue;
      }
      const healthy = health?.get(revision.presetRevisionRef);
      map.set(revision.revisionId, healthy === false || (health !== undefined && healthy === undefined) ? 'broken' : 'ready');
    }
    return map;
  }

  private requiredConnectorIds(revision: ExpertRevision): string[] {
    return [...new Set([
      ...revision.definition.futureRequirements.filter(req => req.required && req.kind === 'connector').map(req => req.key),
      ...Object.values(revision.teamMembers ?? {}).flatMap(ref => this.requiredConnectorIds(this.loadRevision(ref.expertId, ref.revisionId))),
    ])];
  }

  private async requiredCapabilityIssues(revision: ExpertRevision, signal?: AbortSignal): Promise<DomainIssue[]> {
    const rows = await this.connectors?.list(signal).catch(() => []) ?? [];
    const ready = new Set(rows.filter(row => row.enabled && row.state === 'ready').map(row => row.id));
    const issues: DomainIssue[] = [];
    for (const req of revision.definition.futureRequirements.filter(req => req.required)) {
      if (req.kind === 'connector') {
        if (!ready.has(req.key)) issues.push({ code: 'experts/connector-unavailable', message: `必需连接器 ${req.key} 尚未安装、启用或连接成功。` });
      } else issues.push({ code: 'experts/unsupported-capability', message: `尚未支持必需能力 ${req.kind}：${req.key}。` });
    }
    for (const ref of Object.values(revision.teamMembers ?? {})) issues.push(...await this.requiredCapabilityIssues(this.loadRevision(ref.expertId, ref.revisionId), signal));
    return issues;
  }

  /** Authoritative readiness for one revision: preset health plus every frozen Skill dependency. */
  private async computeReadiness(revision: ExpertRevision | undefined, actor: ActorContext, signal?: AbortSignal): Promise<ExpertReadiness> {
    if (!revision) return 'unknown';
    if (this.unavailablePresets.has(revision.presetRevisionRef)) return 'broken';
    if (revision.definition.packageDocuments) {
      try { await verifyPackageFiles(expertPresetDir(revision.presetRevisionRef, this.agentsHome), revision.definition.packageDocuments ?? {}, revision.definition.packageAssets); }
      catch { return 'missing-dependency'; }
    }
    for (const ref of Object.values(revision.teamMembers ?? {})) {
      const state = await this.computeReadiness(this.loadRevision(ref.expertId, ref.revisionId), actor, signal);
      if (state !== 'ready') return state;
    }
    if ((await this.requiredCapabilityIssues(revision, signal)).length) return 'unsupported-capability';
    try {
      const preset = await this.ctx.agentPresets.resolve(revision.presetRevisionRef);
      if (preset.broken) return 'broken';
    } catch {
      return 'broken';
    }
    for (const ref of revision.dependencyLock) {
      signal?.throwIfAborted();
      const check = await this.ctx.workdshSkills.checkRevision(ref, actor, signal);
      if (check.status !== 'intact') return 'missing-dependency';
    }
    return 'ready';
  }

  private toSummary(
    expert: Expert,
    draft: ExpertDraft,
    readiness: ExpertReadiness,
    preference: ExpertPreference | undefined,
    caps: { canUse: boolean; canEdit: boolean; canManage: boolean },
    auth?: { readonly authState?: 'unauthorized' | 'revoked' | 'reinstall'; readonly authReason?: string; readonly expiresAt?: string },
    integrity?: { readonly integrityState?: 'modified' | 'missing' | 'unreadable' | 'unsigned'; readonly integrityReason?: string },
  ): ExpertSummary {
    const definition = draft.definition;
    const manifest = this.installManifestOf(expert.id);
    // 展示口径以后台运营为准：本进程内刚从市场条目刷新到的名称/图标优先，其次安装时落盘的快照；
    // 两者都缺省（后台不可达、没有对应条目或本地自建）时，前端回退包内定义，避免显示空白。
    const live = manifest?.assetId ? this.marketMeta.get(manifest.assetId.trim().toLowerCase()) : undefined;
    const displayName = live?.name ?? manifest?.displayName;
    const displayIcon = live?.icon ?? manifest?.displayIcon;
    const displayColor = live?.color ?? manifest?.displayColor;
    return {
      id: expert.id,
      expertType: definition.team ? 'team' : 'agent',
      profession: definition.role,
      tags: definition.tags,
      name: definition.name,
      description: definition.description,
      ...(definition.avatarRef === undefined ? {} : { avatarRef: definition.avatarRef }),
      origin: expert.origin,
      availability: expert.availability,
      ...(expert.publishedRevisionRef === undefined ? {} : { publishedRevisionRef: expert.publishedRevisionRef }),
      // 授权/完整性异常时即使记录仍是 enabled 也不可召唤；用户启用位保持原样。
      canUse: caps.canUse && auth?.authState === undefined && integrity?.integrityState === undefined,
      canEdit: caps.canEdit,
      canManage: caps.canManage,
      readiness,
      pinned: preference?.pinned ?? false,
      ...(preference?.lastUsedAt === undefined ? {} : { lastUsedAt: preference.lastUsedAt }),
      updatedAt: expert.updatedAt,
      installedFromCatalog: this.isInstalledExpert(expert.id),
      ...(this.executionBlockOf(expert.id) === undefined ? {} : { executionBlocked: 'approval-required' as const }),
      ...(auth?.authState ? { authState: auth.authState, ...(auth.authReason ? { authReason: auth.authReason } : {}) } : {}),
      ...(auth?.expiresAt ? { expiresAt: auth.expiresAt } : {}),
      ...(integrity?.integrityState ? { integrityState: integrity.integrityState, ...(integrity.integrityReason ? { integrityReason: integrity.integrityReason } : {}) } : {}),
      // 安装清单快照：业务场景/来源节点/公开状态只在市场安装时写入，本地自建专家保持缺省。
      ...(manifest?.assetId ? { assetId: manifest.assetId } : {}),
      ...(manifest?.bizScene ? { bizScene: manifest.bizScene.split(',').map(item => item.trim()).filter(item => item.length > 0) } : {}),
      ...(manifest?.sourceNode ? { sourceNode: manifest.sourceNode } : {}),
      ...(manifest?.isPublic === undefined ? {} : { isPublic: manifest.isPublic }),
      // 卡片简介统一读后台「专家说明」（capability）：市场安装的记录取安装清单快照。
      ...(manifest?.capability ? { capability: manifest.capability } : {}),
      ...(manifest?.source === 'builtin' ? { builtin: true } : {}),
      ...(displayName === undefined ? {} : { displayName }),
      ...(displayIcon === undefined ? {} : { displayIcon }),
      ...(displayColor === undefined ? {} : { displayColor }),
    };
  }

  /**
   * 市场元数据缓存：后台编号 → 授权/申请状态与内置属性。
   * 市场列表与回填都会写入，本地列表按 assetId 命中后补齐展示，不额外发请求。
   */
  private readonly marketMeta = new Map<string, { readonly authorized: boolean; readonly applyStatus: NonNullable<ExpertSummary['applyStatus']>; readonly builtin?: boolean; readonly name?: string; readonly icon?: string; readonly color?: string }>();

  /**
   * 本地列表的市场状态补齐：只对被撤权/未授权的市场安装专家回查一次后台。
   * 用户自建、随包内置或没有后台编号的记录完全不发请求；失败时原样返回，不阻断列表。
   *
   * `refresh` 为真时跳过缓存直接回查后台（SSO 回跳、切回本地页签、手动刷新），
   * 否则缓存命中即返回，避免每次列表都打后台。
   */
  private async withMarketMeta(summary: ExpertSummary, signal?: AbortSignal, refresh = false): Promise<ExpertSummary> {
    const assetId = summary.assetId?.trim().toLowerCase();
    if (!assetId) return summary;
    const cached = this.marketMeta.get(assetId);
    const cachedSummary = (): ExpertSummary => ({ ...summary, applyStatus: cached?.applyStatus ?? summary.applyStatus ?? 'none', ...(cached?.builtin === undefined ? {} : { builtin: cached.builtin }) });
    if (cached && !refresh) return cachedSummary();
    if (summary.authState === undefined) return cached ? cachedSummary() : summary;
    try {
      const remote = await this.remote.find(summary.expertType === 'team' ? 'team' : 'agent', summary.assetId as string, signal);
      if (!remote) return cached ? cachedSummary() : summary;
      this.rememberMarketMeta(remote);
      return { ...summary, applyStatus: remote.applyStatus, ...(remote.builtin === undefined ? {} : { builtin: remote.builtin }) };
    } catch {
      // 回查失败只影响授权状态展示，保持列表可用；有缓存时用缓存值兜底。
      return cached ? cachedSummary() : summary;
    }
  }

  private rememberMarketMeta(remote: RemoteExpertSummary): void {
    const key = remote.remoteId.trim().toLowerCase();
    if (!key) return;
    this.marketMeta.set(key, {
      authorized: remote.authorized,
      applyStatus: remote.applyStatus,
      ...(remote.builtin === undefined ? {} : { builtin: remote.builtin }),
      ...(remote.name ? { name: remote.name } : {}),
      ...(remote.icon ? { icon: remote.icon } : {}),
      ...(remote.color ? { color: remote.color } : {}),
    });
  }

  /** 一次性回填的并发守卫：首轮完成（或确定无需回填）后不再重复请求后台。 */
  private detailsBackfill?: Promise<void>;

  /**
   * 联网时回填旧安装的业务场景 / 来源节点 / 公开状态。
   *
   * 早期版本的安装清单没有这三个字段，只能按后台编号重新取一次市场条目补齐；
   * 失败不阻断列表（下次列表刷新还会再试），成功后同一进程内不再重复。
   */
  private async ensureInstallDetailsBackfilled(signal?: AbortSignal): Promise<void> {
    if (this.detailsBackfill) { await this.detailsBackfill; return; }
    const task = (async () => {
      try {
        if (!(await this.remote.available())) return;
        let failed = 0;
        for (const [, expert] of this.expertsTable().entries()) {
          signal?.throwIfAborted();
          if (expert.teamParentId) continue;
          const manifest = expert.installManifest;
          if (manifest?.source !== 'market' || !manifest.assetId) continue;
          if (manifest.bizScene !== undefined && manifest.sourceNode !== undefined && manifest.isPublic !== undefined && manifest.capability !== undefined && manifest.displayName !== undefined) continue;
          try {
            const remote = await this.remote.find(manifest.assetType === 'expert_group' ? 'team' : 'agent', manifest.assetId, signal);
            if (!remote) { failed += 1; continue; }
            this.rememberMarketMeta(remote);
            const bizScene = remote.scenes.map(scene => scene.label.trim()).filter(label => label.length > 0).join(',');
            const sourceNode = remote.sourceNodeList.join(',');
            await this.expertsTable().update(keys.expert(expert.id), row => ({
              ...row,
              installManifest: {
                ...(row.installManifest ?? manifest),
                ...(bizScene ? { bizScene } : {}),
                ...(sourceNode ? { sourceNode } : {}),
                ...(remote.isPublic === undefined ? {} : { isPublic: remote.isPublic }),
                ...(remote.capability ? { capability: remote.capability } : {}),
                // 旧安装补后台展示名称/图标；后台不可达时保留缺省，前端回退包内定义。
                ...(remote.name ? { displayName: remote.name } : {}),
                ...(remote.icon ? { displayIcon: remote.icon } : {}),
                ...(remote.color ? { displayColor: remote.color } : {}),
              },
            }));
          } catch {
            failed += 1;
          }
        }
        // 有失败时释放守卫，下一次列表刷新再尝试；全部成功或没有待回填项则本进程内只做一次。
        if (failed > 0) this.detailsBackfill = undefined;
      } catch {
        this.detailsBackfill = undefined;
      }
    })();
    this.detailsBackfill = task;
    await task;
  }

  private catalogRevision(rows: readonly Expert[]): string {
    return shortDigest(rows.map((expert) => [expert.id, expert.revision]).sort((a, b) => a[0].localeCompare(b[0])));
  }

  private encodeCursor(catalogRevision: string, offset: number): string {
    return Buffer.from(JSON.stringify({ c: catalogRevision, o: offset }), 'utf8').toString('base64url');
  }

  private decodeCursor(cursor: string, catalogRevision: string): number {
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
      throw new ExpertsError('experts/cursor-stale', '分页游标无效，请重新加载列表。');
    }
    const record = parsed as { c?: unknown; o?: unknown };
    if (typeof record.c !== 'string' || record.c !== catalogRevision || typeof record.o !== 'number' || !Number.isInteger(record.o) || record.o < 0) {
      throw new ExpertsError('experts/cursor-stale', '目录已变化，分页游标失效，请重新加载列表。');
    }
    return record.o;
  }

  private sortRows(rows: { expert: Expert; preference?: ExpertPreference }[]): void {
    rows.sort((left, right) => {
      const leftPin = left.preference?.pinned ? 1 : 0;
      const rightPin = right.preference?.pinned ? 1 : 0;
      if (leftPin !== rightPin) return rightPin - leftPin;
      const leftUsed = left.preference?.lastUsedAt ? Date.parse(left.preference.lastUsedAt) : 0;
      const rightUsed = right.preference?.lastUsedAt ? Date.parse(right.preference.lastUsedAt) : 0;
      if (leftUsed !== rightUsed) return rightUsed - leftUsed;
      const leftUpdated = Date.parse(left.expert.updatedAt);
      const rightUpdated = Date.parse(right.expert.updatedAt);
      if (leftUpdated !== rightUpdated) return rightUpdated - leftUpdated;
      return left.expert.id.localeCompare(right.expert.id);
    });
  }

  // ── catalog read ──────────────────────────────────────────────────────────

  /** Local catalog keys are stable skill names, owned by the public Skills service. */
  async listSkills(actor: ActorContext, expertId: string, scope: 'available' | 'equipped', signal?: AbortSignal): Promise<readonly import('../shared.js').ExpertSkillOption[]> {
    const detail = await this.get(actor, expertId, undefined, signal);
    if (scope === 'available' && !detail.canEdit) throw new ExpertsError('experts/forbidden', '没有权限为该专家选择技能。');
    const catalog = (await this.ctx.workdshSkills.list(signal)).map(skill => ({
      skillId: skill.name, name: skill.name, description: skill.description, state: skill.state,
      selectable: skill.modelInvocable && (skill.state === 'enabled' || skill.state === 'readonly'),
    }));
    if (scope === 'available') return catalog;
    const requirements = (detail.revision?.definition ?? detail.draft.definition).skillRequirements;
    return requirements.map(req => catalog.find(skill => skill.skillId === (req.skillId ?? req.name)) ?? {
      skillId: req.skillId ?? req.name, name: req.name, description: '该技能当前不在已安装目录中。', state: 'missing', selectable: false,
    });
  }

  async list(
    actor: ActorContext,
    query: ExpertListQuery,
    signal?: AbortSignal,
  ): Promise<ExpertListResult> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    if (query.search !== undefined && codePointLength(query.search) > EXPERT_LIMITS.searchMaxChars) {
      throw new ExpertsError('experts/invalid-request', `搜索词超过 ${EXPERT_LIMITS.searchMaxChars} 字上限。`);
    }
    const limit = query.limit === undefined ? EXPERT_LIMITS.listDefaultLimit : query.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > EXPERT_LIMITS.listMaxLimit) {
      throw new ExpertsError('experts/invalid-request', `每页数量必须在 1 至 ${EXPERT_LIMITS.listMaxLimit} 之间。`);
    }
    await this.ensureSeeded(actor, signal);
    // 旧安装的展示字段按后台编号回填一次：联网时补齐，失败不影响列表。
    await this.ensureInstallDetailsBackfilled(signal);
    signal?.throwIfAborted();

    const search = query.search?.trim().toLowerCase();
    const rows: { expert: Expert; draft: ExpertDraft; preference?: ExpertPreference }[] = [];
    for (const [, expert] of this.expertsTable().entries()) {
      if (expert.teamParentId) continue;
      if (!this.isVisible(actor, expert)) continue;
      if (query.origin !== undefined && expert.origin !== query.origin) continue;
      if (query.availability !== undefined && expert.availability !== query.availability) continue;
      const draft = this.draftsTable().get(keys.draft(expert.id));
      if (!draft) continue;
      const expertType = draft.definition.team ? 'team' : 'agent';
      if (query.expertType !== undefined && expertType !== query.expertType) continue;
      if (query.categoryId !== undefined && (draft.definition.categoryId ?? null) !== query.categoryId) continue;
      if (search !== undefined && search.length > 0 && !matchesSearch(draft.definition, search)) continue;
      const preference = this.preferenceFor(actor, expert.id);
      rows.push({ expert, draft, ...(preference === undefined ? {} : { preference }) });
    }
    this.sortRows(rows);

    const visibleExperts = rows.map((row) => row.expert);
    const catalogRevision = this.catalogRevision(visibleExperts);
    const offset = query.cursor === undefined ? 0 : this.decodeCursor(query.cursor, catalogRevision);
    if (offset > rows.length) throw new ExpertsError('experts/cursor-stale', '目录已变化，分页游标失效，请重新加载列表。');

    const page = rows.slice(offset, offset + limit);
    const revisions = page
      .map((row) => (row.expert.publishedRevisionRef ? this.revisionsTable().get(keys.revision(row.expert.id, row.expert.publishedRevisionRef.revisionId)) : undefined))
      .filter((revision): revision is ExpertRevision => revision !== undefined);
    const readiness = await this.readinessMap(revisions);
    const readinessByRevision = new Map(revisions.map((revision) => [revision.revisionId, readiness.get(revision.revisionId) ?? 'unknown']));

    const items = await Promise.all(page.map(async (row) => {
      const caps = this.capabilities(actor, row.expert);
      const revisionId = row.expert.publishedRevisionRef?.revisionId;
      const rowReadiness: ExpertReadiness = revisionId ? (readinessByRevision.get(revisionId) ?? 'unknown') : 'unknown';
      const [auth, integrity] = await Promise.all([this.authStateOf(row.expert), this.integrityStateOf(row.expert)]);
      const summary = this.toSummary(row.expert, row.draft, rowReadiness, row.preference, caps, auth, integrity);
      return this.withMarketMeta(summary, signal, query.refresh === true);
    }));
    const nextOffset = offset + page.length;
    await this.audit(actor, 'experts.list', undefined, 'succeeded', 'experts/list-succeeded', { count: String(items.length), total: String(rows.length) });
    return {
      items,
      total: rows.length,
      ...(nextOffset < rows.length ? { nextCursor: this.encodeCursor(catalogRevision, nextOffset) } : {}),
      catalogRevision,
    };
  }

  async get(actor: ActorContext, expertId: string, revisionId?: string, signal?: AbortSignal): Promise<ExpertDetail> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.get', expert, signal);
    const draft = this.loadDraft(expertId);
    const targetRevisionId = revisionId ?? expert.publishedRevisionRef?.revisionId;
    const revision = targetRevisionId === undefined ? undefined : this.loadRevision(expertId, targetRevisionId);
    const readiness = await this.computeReadiness(revision, actor, signal);
    const caps = this.capabilities(actor, expert);
    const [auth, integrity] = await Promise.all([this.authStateOf(expert), this.integrityStateOf(expert)]);
    await this.audit(actor, 'experts.get', expertId, 'succeeded', 'experts/get-succeeded');
    return {
      expert, draft,
      ...(revision === undefined ? {} : { revision }),
      readiness,
      // 与列表同口径：授权或完整性异常时详情也不允许召唤。
      canUse: caps.canUse && auth.authState === undefined && integrity.integrityState === undefined, canEdit: caps.canEdit, canManage: caps.canManage,
      installedFromCatalog: this.isInstalledExpert(expertId),
      ...(this.executionBlockOf(expertId) === undefined ? {} : { executionBlocked: 'approval-required' as const }),
      ...(auth.authState ? { authState: auth.authState, ...(auth.authReason ? { authReason: auth.authReason } : {}) } : {}),
      ...(auth.expiresAt ? { expiresAt: auth.expiresAt } : {}),
      ...(integrity.integrityState ? { integrityState: integrity.integrityState, ...(integrity.integrityReason ? { integrityReason: integrity.integrityReason } : {}) } : {}),
    };
  }

  // ── idempotency envelope ────────────────────────────────────────────────

  /**
   * Run a mutation exactly once per `operationId`. A committed operation replays its
   * stored result; an in-flight one (`applying`/`prepared`/`reconciling`, observable
   * only after a crash) reports `outcome-unknown` so the caller queries instead of
   * double-applying; a mismatched payload under the same id is a conflict; `failed`/
   * `cancelled` allow a fresh attempt. New-resource ids derive from `operationId`, so
   * a retry overwrites rather than duplicates. Everything runs on the mutation tail.
   */
  private async withOperation<T>(
    actor: ActorContext,
    action: ExpertAction,
    context: MutationContext,
    payloadDigest: string,
    signal: AbortSignal | undefined,
    run: (record: (result: { resultRef?: string; resultDetail?: string }) => void) => Promise<T>,
    replay: (operation: Operation) => Promise<T> | T,
  ): Promise<T> {
    this.assertContext(context);
    return this.enqueue(async () => {
      signal?.throwIfAborted();
      const operations = this.operationsTable();
      const operationId = context.operationId;
      const key = keys.operation(operationId);
      const existing = operations.get(key);
      if (existing) {
        if (existing.actorRef !== actor.principalId) {
          throw new ExpertsError('experts/forbidden', '没有权限重放该操作。');
        }
        if (existing.action !== action || existing.payloadDigest !== payloadDigest) {
          throw new ExpertsError('experts/idempotency-conflict', 'operationId 已被不同的请求占用，请更换后重试。', { operationId });
        }
        if (existing.phase === 'committed') return await replay(existing);
        if (existing.phase !== 'failed' && existing.phase !== 'cancelled') {
          throw new ExpertsError('experts/outcome-unknown', '上一次相同请求的结果尚未确定，请稍后查询该操作。', { operationId, phase: existing.phase });
        }
      }
      const createdAt = existing?.createdAt ?? new Date().toISOString();
      let resultRef: string | undefined;
      let resultDetail: string | undefined;
      const record = (result: { resultRef?: string; resultDetail?: string }): void => {
        resultRef = result.resultRef;
        resultDetail = result.resultDetail;
      };
      const applying: Operation = {
        operationId, actorRef: actor.principalId, action, payloadDigest,
        phase: 'applying', auditDelivery: 'pending', createdAt, updatedAt: new Date().toISOString(),
      };
      await operations.put(key, applying);
      try {
        const value = await run(record);
        await operations.put(key, {
          ...applying, phase: 'committed', auditDelivery: 'delivered', updatedAt: new Date().toISOString(),
          ...(resultRef === undefined ? {} : { resultRef }),
          ...(resultDetail === undefined ? {} : { resultDetail }),
        });
        return value;
      } catch (error) {
        await operations.put(key, {
          ...applying, phase: 'failed', error: errorCode(error, 'experts/internal'),
          auditDelivery: 'delivered', updatedAt: new Date().toISOString(),
        }).catch(() => undefined);
        throw error;
      }
    });
  }

  /** Deterministic, readable, preset-safe id for a newly created expert. */
  private newExpertId(operationId: string, name: string): string {
    return `${slugSegment(name)}-${shortDigest(operationId)}`;
  }

  // ── validation ───────────────────────────────────────────────────

  /**
   * Validate a draft with no side effect: structural/limit rules plus resolving each
   * declared Skill dependency to a frozen revision. The Skill owner keys by name, so
   * a declared name resolves to at most one local skill; unresolvable/disabled/drifted
   * dependencies come back as issues (never a silent skip).
   */
  private async computeValidation(draft: ExpertDraft, signal?: AbortSignal): Promise<ExpertValidation> {
    const definition = draft.definition;
    const issues: DomainIssue[] = [...validateDefinition(definition)];
    const dependencyLock: SkillRevisionRef[] = [];
    const seen = new Set<string>();
    let index = 0;
    const requirements = [definition, ...(definition.team?.members.map(member => member.definition) ?? [])].flatMap(item => item.skillRequirements);
    for (const requirement of requirements) {
      const path = `skillRequirements.${index}.name`;
      index += 1;
      const name = requirement.name;
      if (definition.packageDocuments?.[`skills/${requirement.skillId ?? name}/SKILL.md`]) continue;
      if (name.trim().length === 0) continue;
      if (seen.has(requirement.skillId ?? name) && definition.team) continue;
      if (seen.has(requirement.skillId ?? name)) {
        issues.push({ code: 'experts/dependency-missing', path, message: `Skill 依赖「${name}」重复声明。`, dependencyRef: name });
        continue;
      }
      seen.add(requirement.skillId ?? name);
      signal?.throwIfAborted();
      try {
        dependencyLock.push(await this.ctx.workdshSkills.resolveRevision(requirement.skillId ?? name, undefined, signal));
      } catch (error) {
        issues.push({ code: mapSkillDependencyError(error), path, message: `无法冻结 Skill 依赖「${name}」：${describeError(error)}`, dependencyRef: name });
      }
    }
    const defDigest = definitionDigest(definition);
    const dependencyLockDigest = digestOf(dependencyLock);
    return { issues, definitionDigest: defDigest, dependencyLock, dependencyLockDigest, publishable: issues.length === 0 };
  }

  // ── authoring ────────────────────────────────────────────────────

  async createDraft(
    actor: ActorContext,
    definition: Partial<ExpertDefinition> | undefined,
    context: MutationContext,
    signal?: AbortSignal,
  ): Promise<ExpertDraft> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const candidate = definition?.packageDocuments ? definitionFromDocuments(definition.packageDocuments, definition.packageAssets) : normalizeDefinition(mergeDefinition(emptyDefinition(), definition ?? {}));
    const payloadDigest = digestOf({ action: 'experts.create-draft', definition: candidate });
    try {
      const draft = await this.withOperation(actor, 'experts.create-draft', context, payloadDigest, signal,
        async (record) => {
          const expertId = this.newExpertId(context.operationId, candidate.name);
          const now = new Date().toISOString();
          const draftRevision = shortDigest({ expertId, definition: candidate, createdAt: now });
          const nextDraft: ExpertDraft = { expertId, revision: draftRevision, definition: candidate, validationIssues: validateDefinition(candidate) };
          const expert: Expert = {
            id: expertId, owner: this.newOwner(actor), origin: 'personal', availability: 'enabled',
            revision: `r-${randomUUID()}`, draftRevision, createdAt: now, updatedAt: now,
            installManifest: { assetType: candidate.team ? 'expert_group' : 'expert', source: 'local', installedAt: now },
          };
          await this.expertsTable().put(keys.expert(expertId), expert);
          await this.draftsTable().put(keys.draft(expertId), nextDraft);
          record({ resultRef: expertId, resultDetail: draftRevision });
          return nextDraft;
        },
        (operation) => this.loadDraft(operation.resultRef ?? this.newExpertId(context.operationId, candidate.name)),
      );
      await this.audit(actor, 'experts.create-draft', draft.expertId, 'succeeded', 'experts/create-draft-succeeded');
      return draft;
    } catch (error) {
      await this.audit(actor, 'experts.create-draft', undefined, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  async updateDraft(
    actor: ActorContext,
    expertId: string,
    patch: Partial<ExpertDefinition>,
    context: MutationContext,
    signal?: AbortSignal,
  ): Promise<ExpertDraft> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.update-draft', expert, signal);
    const payloadDigest = digestOf({ action: 'experts.update-draft', expertId, patch });
    try {
      const draft = await this.withOperation(actor, 'experts.update-draft', context, payloadDigest, signal,
        async (record) => {
          const current = this.loadExpert(expertId);
          if (current.origin === 'default') {
            throw new ExpertsError('experts/forbidden', '内置专家不可直接编辑，请先复制为我的专家。', { reason: 'default-immutable' });
          }
          if (context.expectedRevision !== undefined && current.revision !== context.expectedRevision) {
            throw new ExpertsError('experts/conflict', '专家已被修改，请刷新后重试。', { expectedRevision: context.expectedRevision, currentRevision: current.revision });
          }
          const base = this.loadDraft(expertId);
          const candidate = patch.packageDocuments
            ? definitionFromDocuments(patch.packageDocuments, patch.packageAssets ?? base.definition.packageAssets)
            : patch.agentDocument ? normalizeDefinition({ ...mergeDefinition(base.definition, patch), ...parseExpertDocument(patch.agentDocument) })
            : base.definition.packageDocuments || base.definition.agentDocument
              ? (() => { throw new ExpertsError('experts/invalid-definition', '请修改完整制作文件，不能仅修改摘要字段。'); })()
              : normalizeDefinition(mergeDefinition(base.definition, patch));
          if (base.definition.packageDocuments && candidate.packageDocuments) {
            const identity = (files: Record<string, string>) => JSON.parse(files['.workdsh-expert/plugin.json'] ?? files['.codebuddy-plugin/plugin.json']);
            const before = identity(base.definition.packageDocuments), after = identity(candidate.packageDocuments);
            if (before.name !== after.name || before.agentName !== after.agentName) throw new ExpertsError('experts/invalid-definition', '修改必须保留包 name 与默认 agentName；更换身份请创建新作品。');
          }
          const now = new Date().toISOString();
          const draftRevision = shortDigest({ expertId, definition: candidate, updatedAt: now });
          const nextDraft: ExpertDraft = { expertId, revision: draftRevision, definition: candidate, validationIssues: validateDefinition(candidate) };
          await this.draftsTable().put(keys.draft(expertId), nextDraft);
          await this.expertsTable().update(keys.expert(expertId), (row) => ({ ...row, draftRevision, revision: `r-${randomUUID()}`, updatedAt: now }));
          record({ resultRef: expertId, resultDetail: draftRevision });
          return nextDraft;
        },
        (operation) => this.loadDraft(operation.resultRef ?? expertId),
      );
      await this.audit(actor, 'experts.update-draft', expertId, 'succeeded', 'experts/update-draft-succeeded');
      return draft;
    } catch (error) {
      await this.audit(actor, 'experts.update-draft', expertId, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  async copy(
    actor: ActorContext,
    expertId: string,
    revisionId: string | undefined,
    context: MutationContext,
    signal?: AbortSignal,
  ): Promise<ExpertDraft> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const source = this.loadExpert(expertId);
    if (!this.isVisible(actor, source)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.copy', source, signal);
    const sourceRevisionId = revisionId ?? source.publishedRevisionRef?.revisionId;
    const sourceDefinition = sourceRevisionId !== undefined
      ? this.loadRevision(expertId, sourceRevisionId).definition
      : this.loadDraft(expertId).definition;
    const candidate = normalizeDefinition({ ...sourceDefinition, name: `${sourceDefinition.name} 副本` });
    const payloadDigest = digestOf({ action: 'experts.copy', expertId, revisionId: revisionId ?? null, definition: candidate });
    try {
      const draft = await this.withOperation(actor, 'experts.copy', context, payloadDigest, signal,
        async (record) => {
          const newId = this.newExpertId(context.operationId, candidate.name);
          const now = new Date().toISOString();
          const draftRevision = shortDigest({ expertId: newId, definition: candidate, createdAt: now });
          const nextDraft: ExpertDraft = { expertId: newId, revision: draftRevision, definition: candidate, validationIssues: validateDefinition(candidate) };
          const expert: Expert = {
            id: newId, owner: this.newOwner(actor), origin: 'personal', availability: 'enabled',
            revision: `r-${randomUUID()}`, draftRevision, createdAt: now, updatedAt: now,
            installManifest: { assetType: candidate.team ? 'expert_group' : 'expert', source: 'local', installedAt: now },
          };
          await this.expertsTable().put(keys.expert(newId), expert);
          await this.draftsTable().put(keys.draft(newId), nextDraft);
          record({ resultRef: newId, resultDetail: draftRevision });
          return nextDraft;
        },
        (operation) => this.loadDraft(operation.resultRef ?? this.newExpertId(context.operationId, candidate.name)),
      );
      await this.audit(actor, 'experts.copy', draft.expertId, 'succeeded', 'experts/copy-succeeded', { source: expertId });
      return draft;
    } catch (error) {
      await this.audit(actor, 'experts.copy', expertId, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  async validate(actor: ActorContext, expertId: string, draftRevision: string, signal?: AbortSignal): Promise<ExpertValidation> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.validate', expert, signal);
    const draft = this.loadDraft(expertId);
    if (draft.revision !== draftRevision) {
      throw new ExpertsError('experts/conflict', '草稿已变化，请重新加载后校验。', { expected: draftRevision, current: draft.revision });
    }
    const validation = await this.computeValidation(draft, signal);
    await this.audit(actor, 'experts.validate', expertId, 'succeeded', 'experts/validate-succeeded', { publishable: String(validation.publishable) });
    return validation;
  }

  // ── publish (confirmation-bound) ────────────────────────────────────────

  async requestPublishConfirmation(actor: ActorContext, expertId: string, draftRevision: string, signal?: AbortSignal): Promise<ConfirmationRequest> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.publish', expert, signal);
    if (expert.origin === 'default') throw new ExpertsError('experts/forbidden', '内置专家不可直接发布，请先复制为我的专家。', { reason: 'default-immutable' });
    if (expert.availability === 'archived') throw new ExpertsError('experts/archived', '专家已归档，无法发布。');
    const draft = this.loadDraft(expertId);
    if (draft.revision !== draftRevision) {
      throw new ExpertsError('experts/conflict', '草稿已变化，请重新加载后再确认发布。', { expected: draftRevision, current: draft.revision });
    }
    const validation = await this.computeValidation(draft, signal);
    if (!validation.publishable) {
      throw new ExpertsError('experts/invalid-definition', '定义尚未通过校验，无法发布。', { issues: validation.issues });
    }
    const request = this.confirmations.request({
      expertId, action: 'experts.publish', draftRevision,
      definitionDigest: validation.definitionDigest, dependencyLockDigest: validation.dependencyLockDigest,
      principalId: actor.principalId,
    });
    await this.audit(actor, 'experts.publish', expertId, 'succeeded', 'experts/publish-confirmation-requested');
    return request;
  }

  /**
   * Trusted UI user action: exchange a pending challenge for a one-time proof. The
   * Connection transport exposes this only on the user route; the Agent tool surface
   * never calls it, so a model or prompt text can never fabricate publish authority.
   */
  async confirmPublish(actor: ActorContext, confirmationToken: string, signal?: AbortSignal): Promise<ConfirmationProof> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    return this.confirmations.confirm(confirmationToken, actor.principalId);
  }

  async publish(
    actor: ActorContext,
    expertId: string,
    draftRevision: string,
    dependencyLockDigest: string,
    proof: ConfirmationProof,
    context: MutationContext,
    signal?: AbortSignal,
  ): Promise<PublishReceipt> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.publish', expert, signal);
    if (expert.origin === 'default') throw new ExpertsError('experts/forbidden', '内置专家不可直接发布，请先复制为我的专家。', { reason: 'default-immutable' });
    if (expert.availability === 'archived') throw new ExpertsError('experts/archived', '专家已归档，无法发布。');
    const payloadDigest = digestOf({ action: 'experts.publish', expertId, draftRevision, dependencyLockDigest });
    try {
      const receipt = await this.withOperation(actor, 'experts.publish', context, payloadDigest, signal,
        async (record) => {
          const current = this.loadExpert(expertId);
          if (context.expectedRevision !== undefined && current.revision !== context.expectedRevision) {
            throw new ExpertsError('experts/conflict', '专家已被修改，请刷新后重试。', { expectedRevision: context.expectedRevision, currentRevision: current.revision });
          }
          const draft = this.loadDraft(expertId);
          if (draft.revision !== draftRevision) {
            throw new ExpertsError('experts/conflict', '草稿已变化，请重新校验并确认后再发布。', { expected: draftRevision, current: draft.revision });
          }
          const validation = await this.computeValidation(draft, signal);
          if (!validation.publishable) {
            throw new ExpertsError('experts/invalid-definition', '定义未通过校验，无法发布。', { issues: validation.issues });
          }
          if (validation.dependencyLockDigest !== dependencyLockDigest) {
            throw new ExpertsError('experts/confirmation-stale', '依赖已变化，请重新校验并确认后再发布。', { expected: dependencyLockDigest, current: validation.dependencyLockDigest });
          }
          // One-time proof consumed only on a fresh attempt; an idempotent replay never reaches here.
          this.confirmations.consume(proof, {
            principalId: actor.principalId,
            definitionDigest: validation.definitionDigest,
            dependencyLockDigest: validation.dependencyLockDigest,
          });
          const teamMembers: Record<string, ExpertRevisionRef> = {};
          for (const member of draft.definition.team?.members ?? []) {
            signal?.throwIfAborted();
            // Content-addressed members are invisible until a parent revision commits.
            // A failed aggregate retry reuses exactly the same snapshots.
            const memberId = `member-${shortDigest({ parent: expertId, key: member.key, definition: member.definition, packageDocuments: draft.definition.packageDocuments, packageAssets: draft.definition.packageAssets, dependencies: validation.dependencyLock })}`;
            const memberDefinition: ExpertDefinition = { ...member.definition, ...(draft.definition.packageAssets ? { packageAssets: draft.definition.packageAssets } : {}), ...(draft.definition.packageDocuments ? { packageDocuments: draft.definition.packageDocuments } : {}) };
            const lock = member.definition.skillRequirements.filter(req => !draft.definition.packageDocuments?.[`skills/${req.skillId ?? req.name}/SKILL.md`]).map(req => {
              const target = req.skillId ?? req.name;
              const ref = validation.dependencyLock.find(ref => ref.skillId === target || ref.name === target);
              if (!ref) throw new ExpertsError('experts/dependency-missing', `成员 ${member.key} 的技能快照缺失。`);
              return ref;
            });
            const dirs: string[] = [];
            for (const ref of lock) dirs.push((await this.ctx.workdshSkills.retainRevision(ref, { domain: EXPERT_DOMAIN, id: memberId }, signal)).snapshotDir);
            const compiledMember = await this.compilePreset({ expertId: memberId, definition: memberDefinition, snapshotDirs: dirs, basePresetId: await this.resolveBasePreset(signal) });
            const memberDigest = definitionDigest(memberDefinition);
            const lockDigest = digestOf(lock);
            const memberRevisionId = revisionIdFor(memberDigest, lockDigest, compiledMember.presetId);
            const now = new Date().toISOString();
            const ref = { expertId: memberId, revisionId: memberRevisionId };
            if (!this.revisionsTable().get(keys.revision(memberId, memberRevisionId))) {
              await this.revisionsTable().put(keys.revision(memberId, memberRevisionId), { expertId: memberId, revisionId: memberRevisionId, definition: memberDefinition, definitionDigest: memberDigest, dependencyLock: lock, dependencyLockDigest: lockDigest, presetRevisionRef: compiledMember.presetId, compilerVersion: COMPILER_VERSION, compositionDigest: compiledMember.compositionDigest, publishedAt: now, publishedBy: actor.principalId });
            }
            if (!this.expertsTable().get(keys.expert(memberId))) {
              await this.draftsTable().put(keys.draft(memberId), { expertId: memberId, revision: memberDigest, definition: member.definition, validationIssues: [] });
              await this.expertsTable().put(keys.expert(memberId), { id: memberId, teamParentId: expertId, owner: current.owner, origin: 'personal', availability: 'enabled', revision: memberDigest, draftRevision: memberDigest, publishedRevisionRef: ref, createdAt: now, updatedAt: now });
            }
            teamMembers[member.key] = ref;
          }
          // Freeze each declared Skill dependency into a retained, managed snapshot.
          const consumer = { domain: EXPERT_DOMAIN, id: expertId };
          const snapshotDirs: string[] = [];
          for (const ref of validation.dependencyLock) {
            signal?.throwIfAborted();
            const retained = await this.ctx.workdshSkills.retainRevision(ref, consumer, signal);
            snapshotDirs.push(retained.snapshotDir);
          }
          const basePresetId = await this.resolveBasePreset(signal);
          const compiled = await this.compilePreset({ expertId, definition: draft.definition, snapshotDirs, basePresetId, ...(draft.definition.team ? { teamMembers } : {}) });
          const revisionId = revisionIdFor(validation.definitionDigest, validation.dependencyLockDigest, compiled.presetId);
          const now = new Date().toISOString();
          const revision: ExpertRevision = {
            expertId, revisionId, definition: draft.definition, definitionDigest: validation.definitionDigest,
            dependencyLock: validation.dependencyLock, dependencyLockDigest: validation.dependencyLockDigest,
            ...(draft.definition.team ? { teamMembers } : {}),
            presetRevisionRef: compiled.presetId, compilerVersion: COMPILER_VERSION,
            compositionDigest: compiled.compositionDigest,
            publishedAt: now, publishedBy: actor.principalId,
          };
          await this.revisionsTable().put(keys.revision(expertId, revisionId), revision);
          const publishedRef: ExpertRevisionRef = { expertId, revisionId };
          await this.expertsTable().update(keys.expert(expertId), (row) => ({
            ...row, publishedRevisionRef: publishedRef, revision: `r-${randomUUID()}`, updatedAt: now,
            // 清单已存在时同步发布修订的完整性摘要；市场安装随后会覆盖成自己的来源与编号。
            ...(row.installManifest ? { installManifest: { ...row.installManifest, digest: compiled.compositionDigest } } : {}),
          }));
          const result: PublishReceipt = {
            expertId, revision: publishedRef, presetRevisionRef: compiled.presetId,
            definitionDigest: validation.definitionDigest, dependencyLockDigest: validation.dependencyLockDigest,
            operationId: context.operationId,
          };
          record({ resultRef: revisionId, resultDetail: JSON.stringify(result) });
          return result;
        },
        (operation) => {
          if (!operation.resultDetail) throw new ExpertsError('experts/outcome-unknown', '无法恢复发布结果，请查询操作状态。');
          return JSON.parse(operation.resultDetail) as PublishReceipt;
        },
      );
      await this.audit(actor, 'experts.publish', expertId, 'succeeded', 'experts/publish-succeeded', { revisionId: receipt.revision.revisionId });
      return receipt;
    } catch (error) {
      await this.audit(actor, 'experts.publish', expertId, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  // ── lifecycle & preference ────────────────────────────────────────────────

  async setAvailability(
    actor: ActorContext,
    expertId: string,
    availability: ExpertAvailability,
    context: MutationContext,
    _proof?: ConfirmationProof,
    signal?: AbortSignal,
  ): Promise<AvailabilityReceipt> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.set-availability', expert, signal);
    // Availability is reversible (enable/disable/archive are states, never a hard delete),
    // so 0.1 does not require a content-bound confirmation proof here; `_proof` is reserved.
    const manifest = this.installManifestOf(expertId);
    const gate = this.gateProbe();
    // 本地自建（无市场安装清单、非内置）已不受支持：只允许查看/导出/删除，不允许再启用。
    if (availability === 'enabled' && expert.origin === 'personal' && manifest === undefined && !this.isInstalledExpert(expertId)) {
      throw new ExpertsError('experts/unsupported-local', '本地自建专家已不受支持，请从专家市场安装后使用。');
    }
    // 启用前摘要校验：专家/专家团没有文件清单，只能比对安装清单记录的组合摘要。
    if (availability === 'enabled' && gate?.enabled(manifest?.assetType ?? 'expert')
      && manifest?.source === 'market' && manifest.assetId && manifest.digest) {
      const ref = expert.publishedRevisionRef;
      const revision = ref ? this.revisionsTable().get(keys.revision(ref.expertId, ref.revisionId)) : undefined;
      if (revision && revision.compositionDigest !== manifest.digest) {
        const denial = gate.integrityMismatch();
        throw new ExpertsError(denial.reason, denial.message, { reason: denial.reason });
      }
    }
    const payloadDigest = digestOf({ action: 'experts.set-availability', expertId, availability });
    try {
      const receipt = await this.withOperation(actor, 'experts.set-availability', context, payloadDigest, signal,
        async (record) => {
          const current = this.loadExpert(expertId);
          if (context.expectedRevision !== undefined && current.revision !== context.expectedRevision) {
            throw new ExpertsError('experts/conflict', '专家已被修改，请刷新后重试。', { expectedRevision: context.expectedRevision, currentRevision: current.revision });
          }
          const now = new Date().toISOString();
          const nextRevision = `r-${randomUUID()}`;
          await this.expertsTable().update(keys.expert(expertId), (row) => ({ ...row, availability, revision: nextRevision, updatedAt: now }));
          const result: AvailabilityReceipt = { expertId, availability, revision: nextRevision, operationId: context.operationId };
          record({ resultRef: expertId, resultDetail: JSON.stringify(result) });
          return result;
        },
        (operation) => {
          if (!operation.resultDetail) throw new ExpertsError('experts/outcome-unknown', '无法恢复状态变更结果，请查询操作状态。');
          return JSON.parse(operation.resultDetail) as AvailabilityReceipt;
        },
      );
      await this.audit(actor, 'experts.set-availability', expertId, 'succeeded', 'experts/set-availability-succeeded', { availability });
      // 用户手动启用即视为覆盖闸门自动禁用，清除撤权标记，后续同步不再自动恢复。
      if (availability === 'enabled' && manifest?.assetId) this.clearGateMark(manifest.assetType, manifest.assetId);
      return receipt;
    } catch (error) {
      await this.audit(actor, 'experts.set-availability', expertId, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  async setPreference(actor: ActorContext, expertId: string, pinned: boolean, expectedRevision?: string, signal?: AbortSignal): Promise<ExpertPreference> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    // Preference is per-principal and never mutates the shared expert; read access suffices.
    await this.authorize(actor, 'experts.set-preference', expert, signal);
    return this.enqueue(async () => {
      const key = keys.preference(actor.principalId, expertId);
      const table = this.preferencesTable();
      const existing = table.get(key);
      if (expectedRevision !== undefined && existing?.revision !== expectedRevision) {
        throw new ExpertsError('experts/conflict', '偏好已变化，请刷新后重试。', { expectedRevision, currentRevision: existing?.revision });
      }
      const next: ExpertPreference = {
        principalId: actor.principalId, expertId, pinned,
        ...(existing?.lastUsedAt === undefined ? {} : { lastUsedAt: existing.lastUsedAt }),
        revision: `p-${randomUUID()}`,
      };
      await table.put(key, next);
      await this.audit(actor, 'experts.set-preference', expertId, 'succeeded', 'experts/set-preference-succeeded', { pinned: String(pinned) });
      return next;
    });
  }

  /** Record recent use for the actor without disturbing their pinned flag. */
  private async touchLastUsed(actor: ActorContext, expertId: string): Promise<void> {
    const key = keys.preference(actor.principalId, expertId);
    const table = this.preferencesTable();
    const existing = table.get(key);
    const next: ExpertPreference = {
      principalId: actor.principalId, expertId,
      pinned: existing?.pinned ?? false,
      lastUsedAt: new Date().toISOString(),
      revision: `p-${randomUUID()}`,
    };
    await table.put(key, next);
  }

  // ── execution (native Session, bound to one frozen revision) ────────────────

  async prepareExecution(
    actor: ActorContext,
    expertId: string,
    revisionId: string | undefined,
    workspaceRef: string | undefined,
    modelSelection: ModelSelectionRequest | undefined,
    draftText: string | undefined,
    signal?: AbortSignal,
    workspaceId?: string,
  ): Promise<ExecutionPlan> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.prepare-execution', expert, signal);
    if (expert.availability === 'archived') throw new ExpertsError('experts/archived', '专家已归档，无法召唤。');
    if (expert.availability === 'disabled') throw new ExpertsError('experts/disabled', '专家已停用，请先启用后再召唤。');
    // Product gate before publish state: a self-made expert is not usable even after
    // it was published locally; it must be listed, approved and installed.
    this.assertExecutable(expertId);
    const targetRevisionId = revisionId ?? expert.publishedRevisionRef?.revisionId;
    if (targetRevisionId === undefined) throw new ExpertsError('experts/not-published', '专家尚未发布，无法召唤。');
    let revision = this.loadRevision(expertId, targetRevisionId);
    revision = await this.ensureCurrentExecutionRevision(actor, revision, signal);
    const readiness = await this.computeReadiness(revision, actor, signal);
    const missing: DomainIssue[] = [];
    if (readiness === 'missing-dependency') missing.push({ code: 'experts/dependency-missing', message: '存在缺失或漂移的 Skill 依赖，请修复后再召唤。' });
    else if (readiness === 'unsupported-capability') missing.push(...await this.requiredCapabilityIssues(revision, signal));
    else if (readiness === 'broken') missing.push({ code: 'experts/preset-broken', message: '专家 preset 不可用，请重新发布后再召唤。' });
    const executionPlanId = `plan-${randomUUID()}`;
    const plan: ExecutionPlan = {
      executionPlanId,
      expertRevisionRef: { expertId, revisionId: revision.revisionId },
      presetRevisionRef: revision.presetRevisionRef,
      ...(workspaceRef === undefined ? {} : { workspaceRef }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(modelSelection === undefined ? {} : { modelSelection }),
      ...(draftText === undefined ? {} : { draftText }),
      missing,
      expiresAt: new Date(Date.now() + PLAN_TTL_MS).toISOString(),
    };
    this.executionPlans.set(executionPlanId, plan);
    await this.audit(actor, 'experts.prepare-execution', expertId, 'succeeded', 'experts/prepare-execution-succeeded', { executionPlanId, missing: String(missing.length) });
    return plan;
  }

  /** Reconstruct an execution creation from a committed/​checkpointed operation record. */
  private replayExecution(operation: Operation): ExecutionCreation {
    const detail = JSON.parse(operation.resultDetail ?? '{}') as { sessionId?: string; handoffId?: string };
    const sessionId = operation.resultRef ?? detail.sessionId;
    if (!sessionId) throw new ExpertsError('experts/outcome-unknown', '无法恢复上次执行创建结果，请查询操作状态。');
    const binding = this.bindingsTable().get(keys.binding(sessionId));
    if (!binding) throw new ExpertsError('experts/outcome-unknown', '执行绑定缺失，请查询操作状态。');
    return { binding, sessionId, handoffId: detail.handoffId ?? '' };
  }

  async createExecution(actor: ActorContext, executionPlanId: string, context: MutationContext, signal?: AbortSignal): Promise<ExecutionCreation> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    this.assertContext(context);
    const payloadDigest = digestOf({ action: 'experts.create-execution', executionPlanId, operationId: context.operationId });
    // Idempotent fast path: a committed creation replays without the (one-shot, consumed) plan.
    const committed = this.operationsTable().get(keys.operation(context.operationId));
    if (committed && committed.action === 'experts.create-execution' && committed.payloadDigest === payloadDigest && committed.phase === 'committed') {
      if (committed.actorRef !== actor.principalId) throw new ExpertsError('experts/forbidden', '没有权限重放该操作。');
      const replayed = this.replayExecution(committed);
      if (replayed.binding.owner.organizationId !== actor.organizationId) throw new ExpertsError('experts/forbidden', '没有权限重放该组织的操作。');
      await this.audit(actor, 'experts.create-execution', replayed.binding.expertRevisionRef.expertId, 'succeeded', 'experts/create-execution-replayed', { sessionId: replayed.sessionId });
      return replayed;
    }
    const peeked = this.executionPlans.peek(executionPlanId);
    if (!peeked) throw new ExpertsError('experts/plan-expired', '执行计划不存在或已过期，请重新召唤。');
    if (peeked.expired) throw new ExpertsError('experts/plan-expired', '执行计划已过期，请重新召唤。');
    const plan = peeked.value;
    if (plan.missing.length > 0) {
      throw new ExpertsError('experts/dependency-missing', '存在未解决的依赖或能力问题，无法创建任务。', { issues: plan.missing });
    }
    const expert = this.loadExpert(plan.expertRevisionRef.expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.create-execution', expert, signal);
    // Re-check the product gate at commit time: an installation can be removed between
    // preparing the plan and creating the Session.
    this.assertExecutable(plan.expertRevisionRef.expertId);
    const revision = this.loadRevision(plan.expertRevisionRef.expertId, plan.expertRevisionRef.revisionId);
    const capabilityIssues = await this.requiredCapabilityIssues(revision, signal);
    if (capabilityIssues.length) throw new ExpertsError('experts/dependency-missing', '必需能力已不可用，请重新准备任务。', { issues: capabilityIssues });
    try {
      const creation = await this.withOperation(actor, 'experts.create-execution', context, payloadDigest, signal,
        async (record) => {
          // Deterministic id ⇒ at most one native Session per operationId (no orphan on retry).
          const sessionId = `session-${digestOf(context.operationId).slice(0, 32)}`;
          const prior = this.bindingsTable().get(keys.binding(sessionId));
          if (prior) {
            const handoffId = `handoff-${randomUUID()}`;
            this.stageHandoff(handoffId, sessionId, plan.draftText ?? '');
            record({ resultRef: sessionId, resultDetail: JSON.stringify({ sessionId, handoffId }) });
            return { binding: prior, sessionId, handoffId };
          }
          const created = await this.ctx.workdshSessionAccess.create({
            sessionId: sessionId as SessionId,
            agentPreset: plan.presetRevisionRef,
            ...(plan.workspaceId !== undefined || plan.workspaceRef === undefined ? {} : { cwd: plan.workspaceRef }),
            ...(plan.workspaceId === undefined ? {} : { workspaceId: plan.workspaceId as SessionCreateRequest['workspaceId'] }),
          }, signal);
          const boundSessionId = String(created.sessionId);
          const connectorIds = this.requiredConnectorIds(revision);
          if (connectorIds.length) {
            if (!this.connectors) throw new ExpertsError('experts/dependency-missing', '连接器服务已不可用。');
            const selected = await this.connectors.selection(boundSessionId);
            await this.connectors.setSelection(boundSessionId, [...new Set([...selected, ...connectorIds])]);
          }
          if (plan.modelSelection) {
            try {
              await this.ctx.sessionController.selectModel({ sessionId: created.sessionId, ...plan.modelSelection });
            } catch (error) {
              await this.audit(actor, 'experts.create-execution', plan.expertRevisionRef.expertId, 'failed', 'experts/model-selection-failed', { reason: describeError(error) });
              throw new ExpertsError('experts/unavailable', '指定模型无法选择，任务尚未就绪。');
            }
          }
          const now = new Date().toISOString();
          const binding: ExecutionBinding = {
            sessionId: boundSessionId,
            expertRevisionRef: plan.expertRevisionRef,
            presetRevisionRef: plan.presetRevisionRef,
            compositionDigest: revision.compositionDigest,
            skillRevisionRefs: revision.dependencyLock,
            owner: expert.owner,
            ...(plan.workspaceRef === undefined ? {} : { workspaceRef: plan.workspaceRef }),
            creationOperationId: context.operationId,
            createdAt: now,
          };
          await this.bindingsTable().put(keys.binding(boundSessionId), binding);
          const handoffId = `handoff-${randomUUID()}`;
          this.stageHandoff(handoffId, boundSessionId, plan.draftText ?? '');
          await this.touchLastUsed(actor, plan.expertRevisionRef.expertId);
          this.executionPlans.delete(executionPlanId);
          record({ resultRef: boundSessionId, resultDetail: JSON.stringify({ sessionId: boundSessionId, handoffId }) });
          return { binding, sessionId: boundSessionId, handoffId };
        },
        (operation) => this.replayExecution(operation),
      );
      await this.audit(actor, 'experts.create-execution', plan.expertRevisionRef.expertId, 'succeeded', 'experts/create-execution-succeeded', { sessionId: creation.sessionId });
      return creation;
    } catch (error) {
      await this.audit(actor, 'experts.create-execution', plan.expertRevisionRef.expertId, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  /**
   * Switch an already-bound Session to another expert revision in place.
   *
   * The official runtime only accepts a preset change before the Session's first
   * turn (`agent-preset/locked` afterwards), so a started conversation must keep
   * the create-a-new-Session path. The binding row is rewritten in the same call:
   * the execution guard compares it against the Session's own preset projection.
   */
  async switchExpert(
    actor: ActorContext,
    sessionId: string,
    expertId: string,
    revisionId: string | undefined,
    signal?: AbortSignal,
  ): Promise<ExecutionBinding> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const binding = this.bindingsTable().get(keys.binding(sessionId));
    if (!binding) throw new ExpertsError('experts/not-found', '该 Session 未绑定任何专家，无法切换。', { reason: 'unbound' });
    this.assertBindingOwner(actor, binding);
    if (binding.delegation) throw new ExpertsError('experts/unsupported-capability', '旧版专家团执行器已退役，无法切换。');
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.switch-expert', expert, signal);
    if (expert.availability === 'archived') throw new ExpertsError('experts/archived', '专家已归档，无法切换。');
    if (expert.availability === 'disabled') throw new ExpertsError('experts/disabled', '专家已停用，无法切换。');
    this.assertExecutable(expertId);
    const targetRevisionId = revisionId ?? expert.publishedRevisionRef?.revisionId;
    if (targetRevisionId === undefined) throw new ExpertsError('experts/not-published', '专家尚未发布，无法切换。');
    // Each later step carries its own stage name: an unexpected throw must say which
    // layer failed instead of collapsing into one generic sentence.
    let stage = '读取目标专家修订';
    let agent: Agent | undefined;
    try {
      const revision = await this.ensureCurrentExecutionRevision(actor, this.loadRevision(expertId, targetRevisionId), signal);
      stage = '检查目标专家依赖';
      const readiness = await this.computeReadiness(revision, actor, signal);
      if (readiness !== 'ready') {
        throw new ExpertsError('experts/unavailable', '目标专家依赖尚未就绪，请修复后再切换。', { readiness });
      }
      // Switching never relies on a previous summon having registered this immutable
      // composition: verify the frozen package, then register the exact preset digest.
      stage = '注册目标专家组合';
      await this.verifyRevision(actor, revision, signal);
      await registerExpertPreset(this.ctx, revision.presetRevisionRef, revision.compositionDigest, this.agentsHome);
      stage = '定位当前会话';
      agent = this.liveAgent(sessionId, '切换专家');
      const next: ExecutionBinding = {
        ...binding,
        expertRevisionRef: { expertId, revisionId: revision.revisionId },
        presetRevisionRef: revision.presetRevisionRef,
        compositionDigest: revision.compositionDigest,
        skillRevisionRefs: revision.dependencyLock,
      };
      if (binding.presetRevisionRef !== revision.presetRevisionRef) {
        stage = '切换会话专家组合';
        await this.selectPreset(agent, revision.presetRevisionRef, '切换专家');
        // The new composition owns fresh persona/skill providers; drop the old pair.
        releaseExpertScope(agent);
      }
      stage = '写入专家绑定';
      try {
        await this.enqueue(() => this.bindingsTable().put(keys.binding(sessionId), next));
      } catch (error) {
        // Never leave the Session on a preset its binding row does not describe.
        await this.selectPreset(agent, binding.presetRevisionRef, '恢复专家').catch(() => undefined);
        throw error;
      }
      this.forgetBoundSessionCount([binding.expertRevisionRef.expertId, expertId]);
      stage = '记录专家使用';
      await this.touchLastUsed(actor, expertId);
      await this.audit(actor, 'experts.switch-expert', expertId, 'succeeded', 'experts/switch-expert-succeeded', { sessionId, preset: revision.presetRevisionRef });
      return next;
    } catch (error) {
      throw this.stageFailure('切换专家', stage, error);
    }
  }

  /**
   * Return a blank bound Session to the official standard preset and drop the binding.
   * A started conversation cannot be cleared: its preset is part of running history.
   */
  async clearExpert(actor: ActorContext, sessionId: string, signal?: AbortSignal): Promise<{ readonly sessionId: string; readonly cleared: boolean }> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const binding = this.bindingsTable().get(keys.binding(sessionId));
    if (!binding) throw new ExpertsError('experts/not-found', '该 Session 未绑定任何专家。', { reason: 'unbound' });
    this.assertBindingOwner(actor, binding);
    if (binding.delegation) throw new ExpertsError('experts/unsupported-capability', '旧版专家团执行器已退役，无法取消。');
    const expert = this.loadExpert(binding.expertRevisionRef.expertId);
    await this.authorize(actor, 'experts.clear-expert', expert, signal);
    const agent = this.liveAgent(sessionId, '取消专家');
    let stage = '解析标准模式';
    try {
      const standard = await this.resolveBasePreset(signal);
      stage = '切回标准模式';
      await this.selectPreset(agent, standard, '取消专家');
      releaseExpertScope(agent);
      stage = '移除专家绑定';
      try {
        await this.enqueue(() => this.bindingsTable().delete(keys.binding(sessionId)));
      } catch (error) {
        // Leave the Session and its binding describing the same composition.
        await this.selectPreset(agent, binding.presetRevisionRef, '恢复专家').catch(() => undefined);
        throw error;
      }
      this.forgetBoundSessionCount([binding.expertRevisionRef.expertId]);
      stage = '记录专家使用';
      await this.audit(actor, 'experts.clear-expert', expert.id, 'succeeded', 'experts/clear-expert-succeeded', { sessionId });
      return { sessionId, cleared: true };
    } catch (error) {
      throw this.stageFailure('取消专家', stage, error);
    }
  }

  /** Name the failing layer of an in-place preset change and keep its stack in the host log. */
  private stageFailure(verb: string, stage: string, error: unknown): Error {
    if (error instanceof ExpertsError) return error;
    const code = (error as { code?: unknown } | undefined)?.code;
    const cause = error instanceof Error ? error.message : String(error);
    try {
      const logger = (this.ctx as unknown as { logger?: { warn(message: string): void } }).logger;
      logger?.warn(`[workdsh-experts] ${verb}失败于「${stage}」${code === undefined ? '' : `（${String(code)}）`}：${error instanceof Error ? error.stack ?? cause : cause}`);
    } catch { /* logging is best-effort */ }
    return new ExpertsError('experts/internal', `${verb}失败（${stage}）：${cause.trim() || '未知错误'}。`, {
      stage,
      ...(code === undefined ? {} : { cause: String(code) }),
    });
  }

  private assertBindingOwner(actor: ActorContext, binding: ExecutionBinding): void {
    if (binding.owner.ownerPrincipalId !== actor.principalId || binding.owner.organizationId !== actor.organizationId) {
      throw new ExpertsError('experts/forbidden', '没有权限修改该任务的专家绑定。');
    }
  }

  /** Only a live Agent can change its preset; a closed Session has nothing to recompose. */
  private liveAgent(sessionId: string, verb: string): Agent {
    const agents = this.ctx.reflect.get('agents') as Context['agents'] | undefined;
    const agent = agents?.get(sessionId as SessionId);
    if (!agent) throw new ExpertsError('experts/unavailable', `该会话当前未打开，无法${verb}；请先打开会话后重试。`);
    return agent;
  }

  /** Commit an official preset change, translating the runtime's first-turn lock. */
  private async selectPreset(agent: Agent, presetId: string, verb: string): Promise<void> {
    try {
      await this.ctx.agentPresets.select(agent, presetId);
    } catch (error) {
      if ((error as { code?: unknown }).code === 'agent-preset/locked') {
        throw new ExpertsError('experts/session-started', `该会话已开始对话，无法${verb}；请新建会话后重新召唤。`, { reason: 'started' });
      }
      throw error;
    }
  }

  /**
   * Store a one-shot draft handoff (never auto-sent); empty text stages nothing.
   * The handoff id doubles as the one-shot challenge the Client must echo back to
   * `consumeHandoff`; the Host cannot observe the native input draft version, so the
   * "original draft unchanged" guard is enforced Client-side against a freshly created
   * (empty) Session input, while this token guarantees single server-side release.
   */
  private stageHandoff(handoffId: string, sessionId: string, text: string): void {
    if (text.length === 0) return;
    const handoff: DraftHandoff = {
      handoffId, sessionId,
      expectedDraftVersion: handoffId,
      text,
      expiry: new Date(Date.now() + HANDOFF_TTL_MS).toISOString(),
    };
    this.handoffs.set(handoffId, handoff);
  }

  async consumeHandoff(actor: ActorContext, handoffId: string, expectedDraftVersion: string, signal?: AbortSignal): Promise<DraftHandoff> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const handoff = this.handoffs.get(handoffId);
    if (!handoff) throw new ExpertsError('experts/plan-expired', '任务草稿交接不存在或已过期。');
    if (handoff.expectedDraftVersion !== expectedDraftVersion) {
      throw new ExpertsError('experts/conflict', '任务草稿版本不匹配，可能已被消费或更新。', { expected: expectedDraftVersion });
    }
    const binding = this.bindingsTable().get(keys.binding(handoff.sessionId));
    if (!binding) throw new ExpertsError('experts/not-found', '未找到该任务草稿对应的绑定。');
    if (binding.owner.ownerPrincipalId !== actor.principalId || binding.owner.organizationId !== actor.organizationId) {
      throw new ExpertsError('experts/forbidden', '没有权限消费该任务草稿。');
    }
    this.handoffs.delete(handoffId); // one-shot
    return handoff;
  }

  // ── handoff (switch expert by creating a related new task) ──────────────────

  async prepareHandoff(
    actor: ActorContext,
    sourceSessionId: string,
    targetExpertId: string,
    sourceEventRef: string | undefined,
    selectedAssetRefs: readonly string[],
    signal?: AbortSignal,
  ): Promise<HandoffPlan> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const sourceBinding = this.bindingsTable().get(keys.binding(sourceSessionId));
    if (!sourceBinding) throw new ExpertsError('experts/not-found', '源任务不是专家绑定的任务，无法交接。');
    if (sourceBinding.owner.ownerPrincipalId !== actor.principalId || sourceBinding.owner.organizationId !== actor.organizationId) {
      throw new ExpertsError('experts/forbidden', '没有权限交接该任务。');
    }
    const targetExpert = this.loadExpert(targetExpertId);
    if (!this.isVisible(actor, targetExpert)) throw new ExpertsError('experts/not-found', '未找到目标专家。');
    await this.authorize(actor, 'experts.prepare-handoff', targetExpert, signal);
    if (targetExpert.availability === 'archived') throw new ExpertsError('experts/archived', '目标专家已归档，无法交接。');
    if (targetExpert.availability === 'disabled') throw new ExpertsError('experts/disabled', '目标专家已停用，无法交接。');
    const targetRevisionId = targetExpert.publishedRevisionRef?.revisionId;
    if (targetRevisionId === undefined) throw new ExpertsError('experts/not-published', '目标专家尚未发布，无法交接。');
    const targetRevision = this.loadRevision(targetExpertId, targetRevisionId);
    const readiness = await this.computeReadiness(targetRevision, actor, signal);
    const unavailable: DomainIssue[] = [];
    if (readiness !== 'ready') {
      unavailable.push({ code: 'experts/dependency-missing', message: `目标专家就绪状态为 ${readiness}，交接后可能无法正常运行。` });
    }
    const handoffPlanId = `handoffplan-${randomUUID()}`;
    const plan: HandoffPlan = {
      handoffPlanId, sourceSessionId, targetExpertId,
      ...(sourceEventRef === undefined ? {} : { sourceEventRef }),
      selectedAssetRefs: [...selectedAssetRefs],
      reviewedSummary: '', unavailable,
      expiresAt: new Date(Date.now() + PLAN_TTL_MS).toISOString(),
    };
    this.handoffPlans.set(handoffPlanId, plan);
    await this.audit(actor, 'experts.prepare-handoff', targetExpertId, 'succeeded', 'experts/prepare-handoff-succeeded', { handoffPlanId, sourceSessionId });
    return plan;
  }

  async createHandoff(actor: ActorContext, handoffPlanId: string, reviewedSummary: string, context: MutationContext, signal?: AbortSignal): Promise<ExecutionCreation> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    this.assertContext(context);
    const summary = reviewedSummary.trim();
    if (summary.length === 0) throw new ExpertsError('experts/invalid-request', '交接摘要不能为空。');
    const payloadDigest = digestOf({ action: 'experts.create-handoff', handoffPlanId, summary, operationId: context.operationId });
    const committed = this.operationsTable().get(keys.operation(context.operationId));
    if (committed && committed.action === 'experts.create-handoff' && committed.payloadDigest === payloadDigest && committed.phase === 'committed') {
      const replayed = this.replayExecution(committed);
      await this.audit(actor, 'experts.create-handoff', replayed.binding.expertRevisionRef.expertId, 'succeeded', 'experts/create-handoff-replayed', { sessionId: replayed.sessionId });
      return replayed;
    }
    const peeked = this.handoffPlans.peek(handoffPlanId);
    if (!peeked) throw new ExpertsError('experts/plan-expired', '交接计划不存在或已过期，请重新发起交接。');
    if (peeked.expired) throw new ExpertsError('experts/plan-expired', '交接计划已过期，请重新发起交接。');
    const plan = peeked.value;
    const targetExpert = this.loadExpert(plan.targetExpertId);
    if (!this.isVisible(actor, targetExpert)) throw new ExpertsError('experts/not-found', '未找到目标专家。');
    await this.authorize(actor, 'experts.create-handoff', targetExpert, signal);
    const targetRevisionId = targetExpert.publishedRevisionRef?.revisionId;
    if (targetRevisionId === undefined) throw new ExpertsError('experts/not-published', '目标专家尚未发布，无法交接。');
    const targetRevision = this.loadRevision(plan.targetExpertId, targetRevisionId);
    const capabilityIssues = await this.requiredCapabilityIssues(targetRevision, signal);
    if (capabilityIssues.length) throw new ExpertsError('experts/dependency-missing', '目标专家必需能力不可用。', { issues: capabilityIssues });
    try {
      const creation = await this.withOperation(actor, 'experts.create-handoff', context, payloadDigest, signal,
        async (record) => {
          const sessionId = `session-${digestOf(context.operationId).slice(0, 32)}`;
          const prior = this.bindingsTable().get(keys.binding(sessionId));
          if (prior) {
            const handoffId = `handoff-${randomUUID()}`;
            this.stageHandoff(handoffId, sessionId, summary);
            record({ resultRef: sessionId, resultDetail: JSON.stringify({ sessionId, handoffId }) });
            return { binding: prior, sessionId, handoffId };
          }
          const created = await this.ctx.workdshSessionAccess.create({ sessionId: sessionId as SessionId, agentPreset: targetRevision.presetRevisionRef }, signal);
          const boundSessionId = String(created.sessionId);
          const connectorIds = this.requiredConnectorIds(targetRevision);
          if (connectorIds.length) {
            if (!this.connectors) throw new ExpertsError('experts/dependency-missing', '连接器服务已不可用。');
            const selected = await this.connectors.selection(boundSessionId);
            await this.connectors.setSelection(boundSessionId, [...new Set([...selected, ...connectorIds])]);
          }
          const now = new Date().toISOString();
          const binding: ExecutionBinding = {
            sessionId: boundSessionId,
            expertRevisionRef: { expertId: plan.targetExpertId, revisionId: targetRevisionId },
            presetRevisionRef: targetRevision.presetRevisionRef,
            compositionDigest: targetRevision.compositionDigest,
            skillRevisionRefs: targetRevision.dependencyLock,
            owner: targetExpert.owner,
            createdFrom: plan.sourceSessionId,
            creationOperationId: context.operationId,
            createdAt: now,
          };
          await this.bindingsTable().put(keys.binding(boundSessionId), binding);
          const handoffId = `handoff-${randomUUID()}`;
          this.stageHandoff(handoffId, boundSessionId, summary);
          await this.touchLastUsed(actor, plan.targetExpertId);
          this.handoffPlans.delete(handoffPlanId);
          record({ resultRef: boundSessionId, resultDetail: JSON.stringify({ sessionId: boundSessionId, handoffId }) });
          return { binding, sessionId: boundSessionId, handoffId };
        },
        (operation) => this.replayExecution(operation),
      );
      await this.audit(actor, 'experts.create-handoff', plan.targetExpertId, 'succeeded', 'experts/create-handoff-succeeded', { sessionId: creation.sessionId, sourceSessionId: plan.sourceSessionId });
      return creation;
    } catch (error) {
      await this.audit(actor, 'experts.create-handoff', plan.targetExpertId, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  /** Asset resolution only; official Team owns roster, child creation and messages. */
  async resolveNativeRole(actor: ActorContext, rootSessionId: string, memberName?: string, signal?: AbortSignal): Promise<{ binding: ExecutionBinding; revision: ExpertRevision }> {
    const binding = await this.verifyBinding(actor, rootSessionId, signal);
    const owner = this.loadExpert(binding.expertRevisionRef.expertId);
    if (!this.isVisible(actor, owner)) throw new ExpertsError('experts/not-found', '未找到该任务绑定的专家。');
    await this.authorize(actor, 'experts.prepare-execution', owner, signal);
    if (owner.availability !== 'enabled') throw new ExpertsError('experts/disabled', '该任务绑定的专家已停用或归档。');
    // Resumed Sessions and Team members pass through here on every pre-step, so the
    // product gate also covers tasks whose installation was removed after creation.
    this.assertExecutable(owner.id);
    const lead = this.loadRevision(binding.expertRevisionRef.expertId, binding.expertRevisionRef.revisionId);
    let revision = lead;
    if (memberName && lead.definition.team) {
      const ref = lead.teamMembers?.[memberName];
      if (!ref) throw new ExpertsError('experts/invalid-request', '该成员不在当前已发布团队配置中，请使用配置中的成员 key。');
      const expert = this.loadExpert(ref.expertId);
      if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该团队成员。');
      await this.authorize(actor, 'experts.prepare-execution', expert, signal);
      if (expert.availability !== 'enabled') throw new ExpertsError('experts/disabled', '成员已停用或归档。');
      revision = this.loadRevision(ref.expertId, ref.revisionId);
      await this.verifyRevision(actor, revision, signal);
    }
    return { binding, revision };
  }

  async verifyBinding(actor: ActorContext, sessionId: string, signal?: AbortSignal): Promise<ExecutionBinding> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const binding = this.bindingsTable().get(keys.binding(sessionId));
    // An unbound or forked Session has no binding row and is rejected here.
    if (!binding) throw new ExpertsError('experts/not-found', '该 Session 未绑定任何专家，或为未绑定的派生任务。', { reason: 'unbound' });
    if (binding.owner.ownerPrincipalId !== actor.principalId || binding.owner.organizationId !== actor.organizationId) {
      throw new ExpertsError('experts/forbidden', '没有权限校验该任务的专家绑定。');
    }
    if (binding.delegation) throw new ExpertsError('experts/unsupported-capability', '旧版专家团执行器已退役。请从专家团重新创建官方 Team 任务，旧文件和历史仍保留。');
    const revision = this.loadRevision(binding.expertRevisionRef.expertId, binding.expertRevisionRef.revisionId);
    if (revision.presetRevisionRef !== binding.presetRevisionRef || revision.compositionDigest !== binding.compositionDigest
        || digestOf(revision.dependencyLock) !== digestOf(binding.skillRevisionRefs)) {
      throw new ExpertsError('experts/conflict', '任务绑定与专家修订不一致。');
    }
    await this.verifyRevision(actor, revision, signal);
    await this.audit(actor, 'experts.verify-binding', binding.expertRevisionRef.expertId, 'succeeded', 'experts/verify-binding-succeeded', { sessionId });
    return binding;
  }

  private async verifyRevision(actor: ActorContext, revision: ExpertRevision, signal?: AbortSignal): Promise<void> {
    if (revision.definition.packageDocuments) await verifyPackageFiles(expertPresetDir(revision.presetRevisionRef, this.agentsHome), revision.definition.packageDocuments, revision.definition.packageAssets);
    if (sha256(await readExpertPreset(revision.presetRevisionRef, this.agentsHome)) !== revision.compositionDigest) {
      throw new ExpertsError('experts/conflict', '已发布专家 preset 已漂移。');
    }
    for (const ref of revision.dependencyLock) {
      signal?.throwIfAborted();
      const check = await this.ctx.workdshSkills.checkRevision(ref, actor, signal);
      if (check.status === 'drifted') throw new ExpertsError('experts/dependency-drift', '绑定任务的 Skill 快照已漂移，拒绝执行。', { skillId: ref.skillId });
      if (check.status === 'missing' || check.status === 'source-uninstalled') throw new ExpertsError('experts/dependency-missing', '绑定任务的 Skill 快照缺失，拒绝执行。', { skillId: ref.skillId });
      if (check.status === 'source-disabled') throw new ExpertsError('experts/dependency-disabled', '绑定任务依赖的 Skill 来源已停用，拒绝执行。', { skillId: ref.skillId });
      if (check.status === 'forbidden') throw new ExpertsError('experts/forbidden', '当前主体无权使用绑定任务的 Skill 依赖。', { skillId: ref.skillId });
    }
  }

  // ── local import / export ───────────────────────────────────────────────

  /**
   * 丢弃暂存包：注销登记并删除暂存目录。验签失败、取签名失败等「不落盘」路径都走这里，
   * 保证磁盘上不会残留未通过校验的专家包。
   */
  private async discardStaged(stagedId: string): Promise<void> {
    this.stagedImports.delete(stagedId);
    await rm(join(this.stagingRoot, stagedId), { recursive: true, force: true }).catch(() => undefined);
  }

  /**
   * Stage an uploaded `.expert.zip` into a private, per-deployment directory and
   * return a short-lived staged id for `previewImport`. Not part of the public
   * ExpertsService contract; the Connection transport calls it on the concrete
   * service (mirrors the Skill owner's `imports.stage`). The size cap is enforced
   * while streaming, so an oversized upload is rejected before it fully lands.
   */
  async stageImport(fileName: string, body: ReadableStream<Uint8Array> | Uint8Array | null, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const stagedId = `stage-${randomUUID()}`;
    const dir = join(this.stagingRoot, stagedId);
    await mkdir(dir, { recursive: true });
    const path = join(dir, 'package.expert.zip');
    try {
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (body instanceof Uint8Array) {
        assertUploadWithinLimit(body.byteLength);
        chunks.push(body);
        total = body.byteLength;
      } else if (body) {
        const reader = body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              total += value.byteLength;
              assertUploadWithinLimit(total);
              chunks.push(value);
            }
            signal?.throwIfAborted();
          }
        } finally {
          reader.releaseLock();
        }
      }
      await writeFile(path, concatBytes(chunks, total));
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    this.stagedImports.set(stagedId, { fileName: sanitizeFileName(fileName), path });
    return stagedId;
  }

  async previewImport(actor: ActorContext, uploadedArtifactRef: string, signal?: AbortSignal): Promise<ImportPreview> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    if (!STAGED_IMPORT_PATTERN.test(uploadedArtifactRef)) {
      throw new ExpertsError('experts/invalid-request', '无效的导入引用，请重新上传专家包。');
    }
    const staged = this.stagedImports.get(uploadedArtifactRef);
    if (!staged) throw new ExpertsError('experts/plan-expired', '上传的专家包不存在或已过期，请重新上传。');
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(staged.path));
    } catch {
      throw new ExpertsError('experts/not-found', '无法读取上传的专家包。');
    }
    // Structural violations throw ExpertsError; definition problems come back as issues.
    const preflight = preflightPackage(bytes);
    const missingDependencies: DomainIssue[] = [];
    const seen = new Set<string>();
    for (const requirement of preflight.candidate.skillRequirements) {
      const name = requirement.name;
      if (name.trim().length === 0 || seen.has(name)) continue;
      seen.add(name);
      signal?.throwIfAborted();
      try {
        await this.ctx.workdshSkills.resolveRevision(requirement.skillId ?? name, undefined, signal);
      } catch (error) {
        missingDependencies.push({ code: mapSkillDependencyError(error), message: `导入的专家依赖 Skill「${name}」在本机不可用。`, dependencyRef: name });
      }
    }
    const importPlanId = `import-${randomUUID()}`;
    const preview: ImportPreview = {
      importPlanId,
      candidate: preflight.candidate,
      issues: preflight.issues,
      missingDependencies,
      previewDigest: preflight.previewDigest,
      expiresAt: new Date(Date.now() + PLAN_TTL_MS).toISOString(),
    };
    this.importPreviews.set(importPlanId, {
      preview, candidate: preflight.candidate,
      ...(preflight.sourceAttribution === undefined ? {} : { sourceAttribution: preflight.sourceAttribution }),
    });
    await this.audit(actor, 'experts.preview-import', undefined, 'succeeded', 'experts/preview-import-succeeded', { importPlanId, fileName: staged.fileName });
    return preview;
  }

  async commitImport(actor: ActorContext, importPlanId: string, previewDigest: string, context: MutationContext, signal?: AbortSignal): Promise<ExpertDraft> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    this.assertContext(context);
    const staged = this.importPreviews.get(importPlanId);
    if (!staged) throw new ExpertsError('experts/plan-expired', '导入预览不存在或已过期，请重新上传预览。');
    if (staged.preview.previewDigest !== previewDigest) {
      throw new ExpertsError('experts/conflict', '导入内容已变化，请重新预览后提交。');
    }
    if (staged.preview.issues.length > 0) {
      throw new ExpertsError('experts/invalid-definition', '导入包未通过校验，无法提交为草稿。', { issues: staged.preview.issues });
    }
    const candidate = staged.candidate;
    const payloadDigest = digestOf({ action: 'experts.commit-import', importPlanId, previewDigest, definition: candidate });
    try {
      const draft = await this.withOperation(actor, 'experts.commit-import', context, payloadDigest, signal,
        async (record) => {
          const expertId = this.newExpertId(context.operationId, candidate.name);
          const now = new Date().toISOString();
          const draftRevision = shortDigest({ expertId, definition: candidate, createdAt: now });
          const nextDraft: ExpertDraft = { expertId, revision: draftRevision, definition: candidate, validationIssues: validateDefinition(candidate) };
          const expert: Expert = {
            id: expertId, owner: this.newOwner(actor), origin: 'personal', availability: 'enabled',
            revision: `r-${randomUUID()}`, draftRevision, createdAt: now, updatedAt: now,
            installManifest: { assetType: candidate.team ? 'expert_group' : 'expert', source: 'local', installedAt: now },
          };
          await this.expertsTable().put(keys.expert(expertId), expert);
          await this.draftsTable().put(keys.draft(expertId), nextDraft);
          this.importPreviews.delete(importPlanId);
          record({ resultRef: expertId, resultDetail: draftRevision });
          return nextDraft;
        },
        (operation) => this.loadDraft(operation.resultRef ?? this.newExpertId(context.operationId, candidate.name)),
      );
      await this.audit(actor, 'experts.commit-import', draft.expertId, 'succeeded', 'experts/commit-import-succeeded', { importPlanId });
      return draft;
    } catch (error) {
      await this.audit(actor, 'experts.commit-import', undefined, 'failed', errorCode(error, 'experts/internal'));
      throw error;
    }
  }

  async export(actor: ActorContext, expertId: string, revisionId: string | undefined, signal?: AbortSignal): Promise<ExpertExport> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    await this.ensureSeeded(actor, signal);
    const expert = this.loadExpert(expertId);
    if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.export', expert, signal);
    const targetRevisionId = revisionId ?? expert.publishedRevisionRef?.revisionId;
    // Export the published revision when present, else the current draft definition.
    const definition = targetRevisionId !== undefined
      ? this.loadRevision(expertId, targetRevisionId).definition
      : this.loadDraft(expertId).definition;
    // The transport re-builds the byte-identical archive from `descriptor.definition` to stream.
    const { descriptor } = buildExport(definition);
    await this.audit(actor, 'experts.export', expertId, 'succeeded', 'experts/export-succeeded', { fileName: descriptor.fileName, bytes: String(descriptor.bytes) });
    return descriptor;
  }

  // ── backend catalog: install / uninstall ─────────────────────────────────

  /** Read-only backend catalog with this deployment's install state merged in. */
  async remoteList(actor: ActorContext, query: RemoteExpertListQuery, signal?: AbortSignal): Promise<RemoteExpertListResult> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const result = await this.remote.list(query, signal);
    await this.audit(actor, 'experts.remote-list', undefined, 'succeeded', 'experts/remote-list-succeeded', { count: String(result.items.length), total: String(result.total) });
    if (!result.available) return result;
    // 市场页的授权/申请状态与内置属性留一份缓存：本地列表不需要再额外请求后台。
    for (const item of result.items) this.rememberMarketMeta(item);
    const installationIds = result.items
      .map((item) => this.installationFor(item.expertType, item.remoteId)?.expertId)
      .filter((id): id is string => id !== undefined);
    const boundCounts = await this.boundSessionCounts(installationIds, signal);
    return {
      ...result,
      items: result.items.map((item) => {
        const installation = this.installationFor(item.expertType, item.remoteId);
        if (!installation) return item;
        // 市场卡直接展示后台条目字段；同时把最新名称/图标刷进安装清单快照，
        // 让本地卡在后台可达时也跟随运营口径（写失败不影响列表）。
        void this.syncDisplaySnapshot(installation.expertId, item);
        return {
          ...item,
          installed: {
            expertId: installation.expertId,
            version: installation.version,
            status: installation.status,
            updateAvailable: installation.version !== item.version,
            boundSessions: boundCounts.get(installation.expertId) ?? 0,
          },
        };
      }),
    };
  }

  /** 把后台条目的展示名称/图标同步进安装清单，供本地卡在重启/离线后继续使用后台口径。 */
  private async syncDisplaySnapshot(expertId: string, remote: RemoteExpertSummary): Promise<void> {
    try {
      const row = this.expertsTable().get(keys.expert(expertId));
      const manifest = row?.installManifest;
      if (!row || manifest?.source !== 'market') return;
      if (manifest.displayName === remote.name && manifest.displayIcon === remote.icon && manifest.displayColor === remote.color) return;
      await this.expertsTable().update(keys.expert(expertId), current => ({
        ...current,
        installManifest: {
          ...(current.installManifest ?? manifest),
          ...(remote.name ? { displayName: remote.name } : {}),
          ...(remote.icon ? { displayIcon: remote.icon } : {}),
          ...(remote.color ? { displayColor: remote.color } : {}),
        },
      }));
    } catch {
      // 展示同步失败不影响市场列表返回，本地卡继续用已有快照或包内定义。
    }
  }

  /** Ledger of the assets this member submitted for review. */
  async myListings(actor: ActorContext, query: MyListingQuery, signal?: AbortSignal): Promise<MyListingListResult> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    // 后台 queryMyListing* 已按登录人 create_by 收窄；不再把 createBy 透传给 QueryGenerator，
    // 也不在 Host 侧二次按 createBy/principalId 过滤，避免同账号档案被误丢。
    const result = await this.remote.myListings({
      expertType: query.expertType,
      pageNo: query.pageNo,
      pageSize: query.pageSize,
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.bizScene ? { bizScene: query.bizScene } : {}),
      ...(query.builtin === undefined ? {} : { builtin: query.builtin }),
    }, signal);
    await this.audit(actor, 'experts.my-listings', undefined, 'succeeded', 'experts/my-listings-succeeded', {
      count: String(result.items.length), total: String(result.total),
    });
    return result;
  }

  /** 后台管理系统单点地址：复用通用后台通道的唯一实现；绑定缺失或参数生成失败时退回纯地址并标记 degraded。 */
  async adminSsoTarget(menuId: string, bizParams: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<AdminSsoTarget> {
    signal?.throwIfAborted();
    const fallback: AdminSsoTarget = { url: this.adminSsoUrl, degraded: true };
    const channel = this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;
    if (!channel || typeof channel.adminSsoTarget !== 'function') return fallback;
    return channel.adminSsoTarget(menuId, bizParams, { ssoUrl: this.adminSsoUrl, paramsPath: this.paths.adminSsoParams, signal });
  }

  /** 资产授权申请：桌面弹窗直提。 */
  async applyAsset(actor: ActorContext, input: { readonly assetType: 'expert' | 'expert_group'; readonly assetId: string; readonly reason: string }, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const channel = await this.requireBackend();
    let result: unknown;
    try {
      result = await channel.post(this.paths.assetApply, {
        assetType: input.assetType,
        assetId: input.assetId.trim(),
        reason: input.reason.trim(),
      }, undefined, signal);
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    return listingMessageOf(result) ?? '授权申请已提交。';
  }

  /** 撤回资产授权申请。 */
  async withdrawAsset(actor: ActorContext, input: { readonly assetType: 'expert' | 'expert_group'; readonly assetId: string }, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const channel = await this.requireBackend();
    let result: unknown;
    try {
      result = await channel.post(this.paths.assetWithdraw, {
        assetType: input.assetType,
        assetId: input.assetId.trim(),
      }, undefined, signal);
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    return listingMessageOf(result) ?? '授权申请已撤回。';
  }

  /** Withdraw one pending application; the backend owns the resulting state. */
  async withdrawListing(actor: ActorContext, request: WithdrawListingRequest, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const channel = await this.requireBackend();
    const isTeam = request.expertType === 'team';
    let result: unknown;
    try {
      result = await channel.post(
        isTeam ? this.paths.withdrawTeam : this.paths.withdrawAgent,
        { id: request.remoteId, ...(request.reason?.trim() ? { reason: request.reason.trim() } : {}) },
        undefined, signal,
      );
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    const message = listingMessageOf(result) ?? '撤回申请已提交。';
    await this.audit(actor, 'experts.withdraw-listing', undefined, 'succeeded', 'experts/withdraw-listing-succeeded', { remoteId: request.remoteId });
    return message;
  }

  /** 再次申请上架：草稿 / 已驳回 / 已下架，仅传 id + reason。 */
  async relistListing(actor: ActorContext, request: RelistListingRequest, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const remoteId = request.remoteId.trim();
    const reason = request.reason.trim();
    if (!remoteId) throw new ExpertsError('experts/invalid-request', '再次申请缺少专家编号。');
    if (!reason) throw new ExpertsError('experts/invalid-request', '请填写上架说明。');
    if (reason.length > 200) throw new ExpertsError('experts/invalid-request', '上架说明不得超过 200 字。');
    const channel = await this.requireBackend();
    const isTeam = request.expertType === 'team';
    let result: unknown;
    try {
      result = await channel.post(
        isTeam ? this.paths.relistTeam : this.paths.relistAgent,
        { id: remoteId, reason },
        undefined, signal,
      );
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    const message = listingMessageOf(result) ?? '上架申请已提交，等待管理员审批。';
    await this.audit(actor, 'experts.relist-listing', undefined, 'succeeded', 'experts/relist-listing-succeeded', { remoteId });
    return message;
  }

  /** 删除上架档案：仅草稿 / 已驳回 / 已下架。 */
  async deleteListing(actor: ActorContext, request: DeleteListingRequest, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const remoteId = request.remoteId.trim();
    if (!remoteId) throw new ExpertsError('experts/invalid-request', '删除缺少专家编号。');
    const channel = await this.requireBackend();
    const isTeam = request.expertType === 'team';
    let result: unknown;
    try {
      result = await channel.post(
        isTeam ? this.paths.deleteTeam : this.paths.deleteAgent,
        { id: remoteId },
        undefined, signal,
      );
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    const message = listingMessageOf(result) ?? `${isTeam ? '专家团' : '专家'}档案已删除。`;
    await this.audit(actor, 'experts.delete-listing', undefined, 'succeeded', 'experts/delete-listing-succeeded', { remoteId });
    return message;
  }

  /** 下架已上架专家/专家团。 */
  async offlineListing(actor: ActorContext, request: OfflineListingRequest, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const remoteId = request.remoteId.trim();
    if (!remoteId) throw new ExpertsError('experts/invalid-request', '下架缺少专家编号。');
    const reason = request.reason?.trim();
    const channel = await this.requireBackend();
    const isTeam = request.expertType === 'team';
    let result: unknown;
    try {
      result = await channel.post(
        isTeam ? this.paths.offlineTeam : this.paths.offlineAgent,
        { id: remoteId, ...(reason ? { reason } : {}) },
        undefined, signal,
      );
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    const message = listingMessageOf(result) ?? `${isTeam ? '专家团' : '专家'}已下架。`;
    await this.audit(actor, 'experts.offline-listing', undefined, 'succeeded', 'experts/offline-listing-succeeded', { remoteId });
    return message;
  }

  async listInstallations(actor: ActorContext, signal?: AbortSignal): Promise<readonly ExpertInstallation[]> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const rows: ExpertInstallation[] = [];
    for (const [, row] of this.installationsTable().entries()) {
      if (row.owner.organizationId !== actor.organizationId) continue;
      if (row.owner.ownerPrincipalId !== actor.principalId) continue;
      const expert = this.expertsTable().get(keys.expert(row.expertId));
      if (!expert || !this.isVisible(actor, expert)) continue;
      rows.push(row);
    }
    const boundCounts = await this.boundSessionCounts(rows.map((row) => row.expertId), signal);
    const withCounts = rows.map((row) => ({ ...row, boundSessions: boundCounts.get(row.expertId) ?? 0 }));
    await this.audit(actor, 'experts.list-installations', undefined, 'succeeded', 'experts/list-installations-succeeded', { count: String(withCounts.length) });
    return withCounts;
  }

  /**
   * Install one backend catalog row locally.
   *
   * Trusted install authority is the user's explicit action plus the exact package
   * bytes: the archive is size-bounded, optionally sha256-verified, re-validated by
   * the existing import preflight, imported as this actor's own expert, and then
   * published through the same audited publish path (a Host-minted confirmation
   * replaces the UI dialog because there is no editable draft to review).
   *
   * A missing Skill dependency never blocks the install: the expert is kept
   * unpublished so readiness reports `missing-dependency` and Summon is refused.
   */
  /**
   * 读取后台专家行（含 `skill_ids` / `mcp_ids`），供安装前生成依赖计划。
   * 只读，不写本地状态；不存在或已下架时抛出明确错误。
   */
  async remoteDetail(expertType: RemoteExpertType, remoteId: string, signal?: AbortSignal): Promise<RemoteExpertSummary> {
    signal?.throwIfAborted();
    const remote = await this.remote.find(expertType, remoteId, signal);
    if (!remote) throw new ExpertsError('experts/not-found', '后台目录中不存在该专家，或该专家已下架。');
    return remote;
  }

  async installRemote(actor: ActorContext, request: RemoteInstallRequest, context: MutationContext, signal?: AbortSignal): Promise<InstallReceipt> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    this.assertContext(context);
    const remoteKey = installationKey(request.expertType, request.remoteId);
    const existing = this.installationsTable().get(remoteKey);
    const remote = await this.remote.find(request.expertType, request.remoteId, signal);
    if (!remote) throw new ExpertsError('experts/not-found', '后台目录中不存在该专家，或该专家已下架。');
    if (remote.package === undefined) throw new ExpertsError('experts/install-package-missing', '后台未返回该专家的安装包附件，暂时无法安装。');
    if (existing && existing.version === remote.version && existing.status === 'ready' && existing.owner.ownerPrincipalId === actor.principalId) {
      return { installation: existing, expertId: existing.expertId, published: true, issues: [] };
    }
    if (existing && existing.owner.ownerPrincipalId !== actor.principalId) throw new ExpertsError('experts/forbidden', '该专家由其他成员安装，无法覆盖。');
    const { bytes, digest } = await this.remote.download(remote.package, signal);
    const stagedId = await this.stageImport(remote.package.fileName, bytes, signal);
    // 验签开关开启（主闸门 + assetSignature）：下载 → 暂存 → 取签名 → 自行重算清单 → 按 keyId
    // 选内置公钥验 Ed25519；验签不通过一律丢弃暂存，任何内容都不会落到最终安装目录。
    let signature: ExpertInstallManifest['signature'];
    if (this.gateProbe()?.signatureEnabled?.() === true) {
      try {
        const envelope = await this.remote.signature(request.expertType, request.remoteId, signal);
        // 文件清单由客户端按下载到的 zip 自行重算（manifest.json 作为普通文件计入，只排除 .workdsh-install.json）。
        const verdict = verifyAssetSignature({
          envelope,
          expectedAssetType: request.expertType === 'team' ? 'expert_group' : 'expert',
          expectedAssetId: request.remoteId,
          files: packageSignatureFiles(bytes),
          // 后台契约：files 的顺序就是签名顺序，客户端禁止重排。
          preserveFileOrder: true,
        });
        if (!verdict.ok) throw new ExpertsError(verdict.code, verdict.message);
        signature = {
          payloadVersion: envelope.payloadVersion,
          algo: envelope.algo,
          keyId: envelope.keyId,
          digest: envelope.digest,
          signature: envelope.signature,
        };
      } catch (error) {
        await this.discardStaged(stagedId);
        throw error;
      }
    }
    const preview = await this.previewImport(actor, stagedId, signal);
    if (preview.issues.length > 0) {
      throw new ExpertsError('experts/install-invalid', '专家包未通过校验，无法安装。', { issues: preview.issues });
    }
    let expertId: string;
    let draftRevision: string;
    if (existing) {
      const updated = await this.updateDraft(actor, existing.expertId, preview.candidate, { operationId: `${context.operationId}-draft` }, signal);
      expertId = updated.expertId;
      draftRevision = updated.revision;
    } else {
      const committed = await this.commitImport(actor, preview.importPlanId, preview.previewDigest, { operationId: `${context.operationId}-import` }, signal);
      expertId = committed.expertId;
      draftRevision = committed.revision;
    }
    const validation = await this.validate(actor, expertId, draftRevision, signal);
    let published = false;
    if (validation.publishable) {
      // Host-minted confirmation: the authority here is the explicit install action
      // plus the verified package, not model text. The publish path below still
      // re-computes and re-verifies every digest before freezing the revision.
      const challenge = this.confirmations.request({
        expertId, action: 'experts.publish', draftRevision,
        definitionDigest: validation.definitionDigest,
        dependencyLockDigest: validation.dependencyLockDigest,
        principalId: actor.principalId,
      });
      const proof = this.confirmations.confirm(challenge.confirmationToken, actor.principalId);
      await this.publish(actor, expertId, draftRevision, validation.dependencyLockDigest, proof, { operationId: `${context.operationId}-publish` }, signal);
      published = true;
    }
    const now = new Date().toISOString();
    const expert = this.loadExpert(expertId);
    // 安装清单写进专家/专家团记录本身：后台编号显式落在值里，台账键与 remoteId 不作为判定依据。
    const publishedRevision = expert.publishedRevisionRef
      ? this.revisionsTable().get(keys.revision(expertId, expert.publishedRevisionRef.revisionId))
      : undefined;
    // 业务场景 / 来源节点 / 公开状态随安装一起落本地：离线或后台不可用时仍能展示与筛选。
    const bizScene = remote.scenes.map(scene => scene.label.trim()).filter(label => label.length > 0).join(',');
    const sourceNode = remote.sourceNodeList.join(',');
    await this.expertsTable().update(keys.expert(expertId), (row) => ({
      ...row,
      installManifest: {
        assetType: request.expertType === 'agent' ? 'expert' : 'expert_group',
        assetId: request.remoteId,
        source: 'market',
        installedAt: existing?.installedAt ?? now,
        version: remote.version,
        ...(publishedRevision ? { digest: publishedRevision.compositionDigest } : {}),
        ...(bizScene ? { bizScene } : {}),
        ...(sourceNode ? { sourceNode } : {}),
        ...(remote.isPublic === undefined ? {} : { isPublic: remote.isPublic }),
        ...(remote.capability ? { capability: remote.capability } : {}),
        // 后台运营展示口径随安装落盘：后台不可达时本地卡仍显示后台条目的名称/图标。
        ...(remote.name ? { displayName: remote.name } : {}),
        ...(remote.icon ? { displayIcon: remote.icon } : {}),
        ...(remote.color ? { displayColor: remote.color } : {}),
        ...(signature ? { signature } : {}),
      },
      updatedAt: now,
    }));
    this.rememberMarketMeta(remote);
    const installation: ExpertInstallation = {
      remoteKey, remoteId: request.remoteId, expertType: request.expertType, expertId,
      version: remote.version, fileName: remote.package.fileName, sourceUrl: remote.package.url,
      packageDigest: remote.package.digest ?? digest,
      status: published ? 'ready' : 'missing-dependency',
      issues: published ? [] : validation.issues,
      owner: expert.owner,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
    };
    await this.installationsTable().put(remoteKey, installation);
    await this.audit(actor, 'experts.install', expertId, 'succeeded', 'experts/install-succeeded', { remoteKey, version: remote.version, published: String(published) });
    return { installation, expertId, published, issues: installation.issues };
  }

  /**
   * Hard delete: remove the installed expert, every team member it created, every
   * storage record and every preset directory on disk. Bindings are removed too, so
   * an already-summoned Task loses its expert assets; the UI warns with the bound
   * Session count before calling this.
   */
  async uninstallRemote(actor: ActorContext, remoteKey: string, context: MutationContext, signal?: AbortSignal): Promise<UninstallReceipt> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    this.assertContext(context);
    const installation = this.installationsTable().get(remoteKey);
    if (!installation) throw new ExpertsError('experts/not-installed', '该专家尚未安装到本地。');
    const expert = this.expertsTable().get(keys.expert(installation.expertId));
    if (!expert || !this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.uninstall', expert, signal);
    const uninstallManifest = this.installManifestOf(expert.id);
    const deletedExpertIds = [installation.expertId, ...[...this.expertsTable().entries()]
      .filter(([, row]) => row.teamParentId === installation.expertId)
      .map(([id]) => id)];
    const boundSessions = await this.boundSessionCount(deletedExpertIds, signal);
    await this.enqueue(async () => {
      await this.deleteLocalExpert(installation.expertId, signal);
      await this.installationsTable().delete(remoteKey);
    });
    await this.audit(actor, 'experts.uninstall', installation.expertId, 'succeeded', 'experts/uninstall-succeeded', { remoteKey, deleted: String(deletedExpertIds.length), boundSessions: String(boundSessions) });
    // 卸载后清单随记录一起消失，撤权标记此刻用原编号清除，避免留下孤儿账本项。
    this.clearGateMark(uninstallManifest?.assetType ?? 'expert', uninstallManifest?.assetId);
    return { remoteKey, expertId: installation.expertId, deletedExpertIds, boundSessions };
  }

  /**
   * Hard delete a locally authored expert (and its team members) from this machine.
   * Installed experts use `uninstallRemote`; this path additionally clears any stale
   * installation row so no orphaned catalog link survives.
   */
  async deleteExpert(actor: ActorContext, expertId: string, context: MutationContext, signal?: AbortSignal): Promise<DeleteExpertReceipt> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    this.assertContext(context);
    const expert = this.expertsTable().get(keys.expert(expertId));
    if (!expert || !this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
    await this.authorize(actor, 'experts.delete-expert', expert, signal);
    const deleteManifest = this.installManifestOf(expert.id);
    const deletedExpertIds = this.deletionIds(expertId);
    const boundSessions = await this.boundSessionCount(deletedExpertIds, signal);
    await this.enqueue(async () => {
      await this.deleteLocalExpert(expertId, signal);
      for (const [key, row] of [...this.installationsTable().entries()]) {
        if (row.expertId === expertId) await this.installationsTable().delete(key);
      }
    });
    await this.audit(actor, 'experts.delete-expert', expertId, 'succeeded', 'experts/delete-expert-succeeded', { deleted: String(deletedExpertIds.length), boundSessions: String(boundSessions) });
    this.clearGateMark(deleteManifest?.assetType ?? 'expert', deleteManifest?.assetId);
    return { expertId, deletedExpertIds, boundSessions };
  }

  /** Expert plus its content-addressed team members; both must be removed together. */
  private deletionIds(expertId: string): string[] {
    return [expertId, ...[...this.expertsTable().entries()]
      .filter(([, row]) => row.teamParentId === expertId)
      .map(([id]) => id)];
  }

  /** Caller must hold the mutation queue (this.enqueue). */
  private async deleteLocalExpert(expertId: string, signal?: AbortSignal): Promise<void> {
    for (const id of this.deletionIds(expertId)) {
      signal?.throwIfAborted();
      const presetIds = new Set<string>();
      for (const [key, revision] of [...this.revisionsTable().entries()]) {
        if (revision.expertId !== id) continue;
        presetIds.add(revision.presetRevisionRef);
        await this.revisionsTable().delete(key);
      }
      for (const [key, preference] of [...this.preferencesTable().entries()]) {
        if (preference.expertId === id) await this.preferencesTable().delete(key);
      }
      for (const [key, binding] of [...this.bindingsTable().entries()]) {
        if (binding.expertRevisionRef.expertId === id) await this.bindingsTable().delete(key);
      }
      this.forgetBoundSessionCount([id]);
      await this.draftsTable().delete(keys.draft(id));
      await this.expertsTable().delete(keys.expert(id));
      for (const presetId of presetIds) {
        this.unavailablePresets.delete(presetId);
        await rm(expertPresetDir(presetId, this.agentsHome), { recursive: true, force: true });
      }
    }
  }

  // ── listing request (submit a self-made expert for backend review) ────────

  /** Form dictionaries for the listing modal; unavailable backend degrades to no options. */
  async listingOptions(actor: ActorContext, signal?: AbortSignal): Promise<ExpertListingOptions> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const empty: ExpertListingOptions = {
      available: false, reason: '当前未接入业务后台。',
      nodes: [], publicOptions: [], domains: [], scenes: [], skills: [], mcps: [], members: [],
    };
    const channel = this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;
    if (!channel || !(await channel.available().catch(() => false))) return empty;
    try {
      const pageQuery = { pageNo: 1, pageSize: 500, _t: Date.now() } as const;
      // 关联技能 / MCP / 成员与业务场景失败不阻断表单：这些是可选项或可重试字段。
      const [nodes, publicItems, domains, scenes, skillsPage, mcpsPage, membersPage] = await Promise.all([
        channel.get<unknown>(this.paths.nodes, undefined, signal),
        channel.get<unknown>(`${this.paths.dict}/yn`, undefined, signal),
        channel.get<unknown>(`${this.paths.dict}/ai_expert_domain`, undefined, signal).catch(() => []),
        channel.get<unknown>(this.paths.scenes, undefined, signal).catch(() => []),
        channel.get<unknown>(this.paths.skills, pageQuery, signal).catch(() => undefined),
        channel.get<unknown>(this.paths.mcps, pageQuery, signal).catch(() => undefined),
        channel.get<unknown>(this.paths.marketAgentList, pageQuery, signal).catch(() => undefined),
      ]);
      return {
        available: true,
        nodes: listingNodes(nodes),
        publicOptions: listingOptionsOf(publicItems),
        domains: listingOptionsOf(domains),
        scenes: listingScenes(scenes),
        skills: listingMarketOptions(skillsPage, ['skillName', 'name', 'title']),
        mcps: listingMarketOptions(mcpsPage, ['name', 'title', 'serviceId']),
        members: listingMarketOptions(membersPage, ['name', 'title']),
      };
    } catch (error) {
      return { ...empty, reason: listingFailure(error) };
    }
  }

  /**
   * Submit a listing application aligned with the admin console form:
   * upload a `.expert.zip` (via staged upload or by exporting a local draft), then call
   * `expert/listingRequest` / `expertgroup/listingRequest`. Nothing is published locally.
   */
  async submitListing(actor: ActorContext, request: ExpertListingRequest, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    if (!request.name.trim()) throw new ExpertsError('experts/invalid-request', '显示名称不能为空。');
    if (!request.capability.trim()) throw new ExpertsError('experts/invalid-request', '专家说明不能为空。');
    if (!request.owner.trim()) throw new ExpertsError('experts/invalid-request', '负责人不能为空。');
    if (!request.department.trim()) throw new ExpertsError('experts/invalid-request', '所属部门不能为空。');
    if (!request.sourceNode.trim()) throw new ExpertsError('experts/invalid-request', '来源节点不能为空。');
    if (request.listed && !request.reason?.trim()) throw new ExpertsError('experts/invalid-request', '请填写上架原因。');

    let bytes: Uint8Array;
    let fileName: string;
    let isTeam: boolean;
    let description: string;
    let auditExpertId: string | undefined;
    let stagedIdToClear: string | undefined;

    const stagedId = request.stagedId?.trim();
    if (stagedId) {
      if (!STAGED_IMPORT_PATTERN.test(stagedId)) {
        throw new ExpertsError('experts/invalid-request', '无效的上传引用，请重新选择专家包。');
      }
      const staged = this.stagedImports.get(stagedId);
      if (!staged) throw new ExpertsError('experts/plan-expired', '上传的专家包不存在或已过期，请重新上传。');
      try {
        bytes = new Uint8Array(await readFile(staged.path));
      } catch {
        throw new ExpertsError('experts/not-found', '无法读取上传的专家包。');
      }
      const preflight = preflightPackage(bytes);
      if (preflight.issues.length > 0) {
        throw new ExpertsError('experts/invalid-definition', '专家包未通过校验，无法提交上架申请。', { issues: preflight.issues });
      }
      isTeam = preflight.candidate.team !== undefined;
      if (request.expertType === 'team' && !isTeam) {
        throw new ExpertsError('experts/invalid-request', '上传的是单专家包，请改用「上架专家」或更换为专家团包。');
      }
      if (request.expertType === 'agent' && isTeam) {
        throw new ExpertsError('experts/invalid-request', '上传的是专家团包，请改用「上架专家团」或更换为单专家包。');
      }
      fileName = staged.fileName || `${isTeam ? 'expert-team' : 'expert'}.zip`;
      description = request.description?.trim() || preflight.candidate.description || '';
      stagedIdToClear = stagedId;
    } else if (request.expertId) {
      const expert = this.loadExpert(request.expertId);
      if (!this.isVisible(actor, expert)) throw new ExpertsError('experts/not-found', '未找到该专家。');
      await this.authorize(actor, 'experts.submit-listing', expert, signal);
      if (this.isInstalledExpert(expert.id)) throw new ExpertsError('experts/invalid-request', '已安装的专家无需再提交上架申请。');
      const definition = this.loadDraft(expert.id).definition;
      isTeam = definition.team !== undefined;
      if (request.expertType === 'team' && !isTeam) {
        throw new ExpertsError('experts/invalid-request', '该作品不是专家团。');
      }
      if (request.expertType === 'agent' && isTeam) {
        throw new ExpertsError('experts/invalid-request', '该作品不是单专家。');
      }
      const { archive } = buildExport(definition);
      bytes = new Uint8Array(archive);
      fileName = `${expert.id}${isTeam ? '.expert-team' : '.expert'}.zip`;
      description = request.description?.trim() || definition.description || '';
      auditExpertId = expert.id;
    } else {
      throw new ExpertsError('experts/invalid-request', '请上传专家包，或选择本机草稿后再提交。');
    }

    const channel = await this.requireBackend();
    // Optional icon: uploaded through the same attachment endpoint before the package.
    let iconUrl: string | undefined;
    if (request.iconDataUrl !== undefined && request.iconDataUrl.trim().length > 0) {
      const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/u.exec(request.iconDataUrl.trim());
      if (!match) throw new ExpertsError('experts/invalid-request', '图标格式无效，仅支持 png 或 jpeg。');
      const iconBytes = Buffer.from(match[2], 'base64');
      if (iconBytes.byteLength > 2 * 1024 * 1024) throw new ExpertsError('experts/invalid-request', '图标不得超过 2 MiB。');
      try {
        const iconForm = new FormData();
        iconForm.append('biz', isTeam ? 'desktop-client/expertgroup' : 'desktop-client/expert');
        iconForm.append('file', new Blob([new Uint8Array(iconBytes)], { type: match[1] }), match[1] === 'image/png' ? 'icon.png' : 'icon.jpg');
        iconUrl = uploadPathOf(await channel.postForm(this.paths.upload, iconForm, signal, 60_000));
      } catch (error) {
        throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
      }
      if (!iconUrl) throw new ExpertsError('experts/remote-unavailable', '图标上传失败，请重试。');
    }
    let uploaded: unknown;
    try {
      const form = new FormData();
      form.append('biz', isTeam ? 'desktop-client/expertgroup' : 'desktop-client/expert');
      form.append('file', new Blob([bytes.slice()], { type: 'application/zip' }), fileName);
      uploaded = await channel.postForm(this.paths.upload, form, signal, 180_000);
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    const filePath = uploadPathOf(uploaded);
    if (!filePath) throw new ExpertsError('experts/remote-unavailable', '附件上传接口未返回可用的文件地址，请重试。');

    const reason = request.reason?.trim()
      || (request.listed ? `${isTeam ? '专家团' : '专家'}「${request.name.trim()}」上架申请` : undefined);
    const body = {
      ...(request.remoteId?.trim() ? { id: request.remoteId.trim() } : {}),
      name: request.name.trim(),
      ...(iconUrl === undefined ? {} : { icon: iconUrl }),
      version: request.version?.trim() || 'v1.0.0',
      tags: request.tags.join(','),
      ...(request.domain?.trim() ? { domain: request.domain.trim() } : {}),
      ...(request.bizScene?.trim() ? { bizScene: request.bizScene.trim() } : {}),
      ...(request.skillIds?.trim() ? { skillIds: request.skillIds.trim() } : {}),
      ...(request.mcpIds?.trim() ? { mcpIds: request.mcpIds.trim() } : {}),
      ...(request.memberIds?.trim() ? { memberIds: request.memberIds.trim() } : {}),
      capability: request.capability.trim(),
      description,
      owner: request.owner.trim(),
      department: request.department.trim(),
      isPublic: request.isPublic.trim() || '1',
      sourceNode: request.sourceNode.trim(),
      // `reason` is what moves the asset from draft (1) to pending review (2).
      ...(reason ? { reason } : {}),
      attachmentInfo: { fileName, filePath, fileSize: String(bytes.byteLength) },
    };
    let result: unknown;
    try {
      result = await channel.post(isTeam ? this.paths.submitTeam : this.paths.submitAgent, body, undefined, signal);
    } catch (error) {
      throw new ExpertsError('experts/remote-unavailable', listingFailure(error));
    }
    if (stagedIdToClear) await this.discardStaged(stagedIdToClear);
    const message = listingMessageOf(result) ?? '上架申请已提交。';
    await this.audit(actor, 'experts.submit-listing', auditExpertId, 'succeeded', 'experts/submit-listing-succeeded', { listed: String(request.listed) });
    return message;
  }

  private async requireBackend(): Promise<BackendChannelLike> {
    const channel = this.ctx.reflect.get('workdshBackend') as BackendChannelLike | undefined;
    if (!channel || !(await channel.available().catch(() => false))) {
      throw new ExpertsError('experts/remote-unavailable', '当前环境未接入业务后台。');
    }
    return channel;
  }


  private installationFor(expertType: 'agent' | 'team', remoteId: string): ExpertInstallation | undefined {
    return this.installationsTable().get(installationKey(expertType, remoteId));
  }

  /**
   * 闸门用途：只读安装清单。
   *
   * 团队成员不单独持有清单，解析到所属专家团记录；台账命中与 `origin === 'default'`
   * 都不再作为来源判据。
   */
  installManifestOf(expertId: string): ExpertInstallManifest | undefined {
    return resolveInstallManifest(
      this.expertsTable().get(keys.expert(expertId)),
      (id) => this.expertsTable().get(keys.expert(id)),
    );
  }

  /**
   * 一次性幂等回填：只为还没有清单的专家/专家团记录补写。
   *
   * - 安装台账命中 → market + 台账里的 `remoteId`；
   * - 记录 `origin === 'default'` → 随包内置种子，记为 builtin；
   * - 其余（新建、导入）→ local。
   *
   * 团队成员不单独写清单，判定时解析到所属专家团记录，所以不计入写入条数。
   */
  async backfillInstallManifests(): Promise<{ scanned: number; written: number; failed: number }> {
    let scanned = 0;
    let written = 0;
    let failed = 0;
    const installations = new Map([...this.installationsTable().entries()].map(([, row]) => [row.expertId, row]));
    for (const [key, expert] of this.expertsTable().entries()) {
      scanned += 1;
      if (expert.teamParentId || expert.installManifest) continue;
      try {
        const installation = installations.get(expert.id);
        const revision = expert.publishedRevisionRef
          ? this.revisionsTable().get(keys.revision(expert.id, expert.publishedRevisionRef.revisionId))
          : undefined;
        const digest = revision ? { digest: revision.compositionDigest } : {};
        const manifest: ExpertInstallManifest = installation
          ? {
            assetType: installation.expertType === 'agent' ? 'expert' : 'expert_group',
            assetId: installation.remoteId,
            source: 'market',
            installedAt: installation.installedAt,
            version: installation.version,
            ...digest,
          }
          : {
            assetType: this.assetTypeOf(expert.id),
            source: expert.origin === 'default' ? 'builtin' : 'local',
            installedAt: expert.createdAt,
            ...digest,
          };
        await this.expertsTable().put(key, { ...expert, installManifest: manifest });
        written += 1;
      } catch (error) {
        failed += 1;
        this.ctx.logger.warn(`专家：回填安装清单失败（${expert.id}）：${describeError(error)}。`);
      }
    }
    return { scanned, written, failed };
  }

  /** 记录里没有清单时，从草稿或已发布修订判断这张记录是专家还是专家团。 */
  private assetTypeOf(expertId: string): 'expert' | 'expert_group' {
    const draft = this.draftsTable().get(keys.draft(expertId));
    if (draft) return draft.definition.team ? 'expert_group' : 'expert';
    for (const [, revision] of this.revisionsTable().entries()) {
      if (revision.expertId === expertId) return revision.definition.team ? 'expert_group' : 'expert';
    }
    return 'expert';
  }

  /**
   * 绑定会话计数：只统计「会话仍存在且至少发过一条 `user/message`」的绑定。
   *
   * 绑定行只代表召唤过：创建后没发消息的空白会话，以及会话删除后残留的绑定行，
   * 都不应算作「正在使用该专家」。这里按官方 `ctx.sessionQuery` 的真实会话列表过滤，
   * 并把会话已不存在的绑定行就地剪除；查询能力不可用时退回旧的「绑定行数」口径，
   * 宁可多报也不把卸载影响面说小。
   */
  private async boundSessionCounts(expertIds: readonly string[], signal?: AbortSignal): Promise<ReadonlyMap<string, number>> {
    const ids = [...new Set(expertIds)];
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;
    const now = Date.now();
    const pending = new Set<string>();
    for (const id of ids) {
      const cached = this.boundSessionCountCache.get(id);
      if (signal === undefined && cached !== undefined && now - cached.at < BOUND_SESSION_CACHE_MS) {
        counts.set(id, cached.count);
        continue;
      }
      counts.set(id, 0);
      pending.add(id);
    }
    if (pending.size === 0) return counts;

    const rows: Array<{ readonly key: string; readonly sessionId: string; readonly expertId: string; readonly createdAt: string }> = [];
    for (const [key, binding] of [...this.bindingsTable().entries()]) {
      const expertId = binding.expertRevisionRef.expertId;
      if (!pending.has(expertId)) continue;
      rows.push({ key, sessionId: String(binding.sessionId), expertId, createdAt: binding.createdAt });
    }
    if (rows.length === 0) {
      for (const id of pending) this.boundSessionCountCache.set(id, { count: 0, at: Date.now() });
      return counts;
    }

    const query = this.sessionQuery();
    const fallback = (): ReadonlyMap<string, number> => {
      for (const row of rows) counts.set(row.expertId, (counts.get(row.expertId) ?? 0) + 1);
      return counts;
    };
    if (query === undefined) return fallback();

    const snapshotAt = Date.now();
    let existing: Set<string> | undefined;
    try {
      existing = new Set((await query.listSessions(signal)).map((record) => String(record.header.id)));
    } catch (error) {
      if (signal?.aborted) throw error;
      existing = undefined;
    }
    if (existing === undefined) return fallback();

    const live: Array<{ readonly sessionId: string; readonly expertId: string }> = [];
    for (const row of rows) {
      if (existing.has(row.sessionId)) {
        live.push({ sessionId: row.sessionId, expertId: row.expertId });
        continue;
      }
      // 取列表快照时刚建好的会话可能还没进入快照：这类新绑定既不剪也不计。
      const createdAt = Date.parse(row.createdAt);
      if (Number.isFinite(createdAt) && createdAt >= snapshotAt) continue;
      await this.bindingsTable().delete(row.key);
      this.ctx.logger.info(`专家：清理会话已不存在的绑定（${row.expertId} / ${row.sessionId}）。`);
    }

    // 逐个读取事件类型判断是否发过用户消息；读不到时保守按「已使用」计入。
    const used = new Map<string, boolean>();
    await Promise.all([...new Set(live.map((row) => row.sessionId))].map(async (sessionId) => {
      try {
        const events = await query.listEvents(sessionId);
        used.set(sessionId, events.some((event) => event.type === 'user/message'));
      } catch {
        used.set(sessionId, true);
      }
    }));
    for (const row of live) {
      if (used.get(row.sessionId) !== true) continue;
      counts.set(row.expertId, (counts.get(row.expertId) ?? 0) + 1);
    }
    const stampedAt = Date.now();
    for (const id of pending) this.boundSessionCountCache.set(id, { count: counts.get(id) ?? 0, at: stampedAt });
    return counts;
  }

  /** 单一口径的便捷封装：多专家计数求和。 */
  private async boundSessionCount(expertIds: readonly string[], signal?: AbortSignal): Promise<number> {
    const counts = await this.boundSessionCounts(expertIds, signal);
    let total = 0;
    for (const count of counts.values()) total += count;
    return total;
  }

  /** 丢弃指定专家的计数缓存，让绑定变化后的下一次统计立刻生效。 */
  private forgetBoundSessionCount(expertIds: readonly string[]): void {
    for (const id of expertIds) this.boundSessionCountCache.delete(id);
  }

  /** 官方会话查询服务；插件未提供时返回 undefined（计数退回绑定行数口径）。 */
  private sessionQuery(): SessionQueryLike | undefined {
    try {
      return this.ctx.reflect.get('sessionQuery') as SessionQueryLike | undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 会话删除后的绑定清理（由会话回收插件在删除成功后调用）。
   *
   * 绑定表与会话生命周期分属两个插件，删除会话不会自动清绑定；不清理就会累积
   * 指向已销毁会话的孤儿行，把卸载提示里的会话数越拖越大。
   */
  async releaseSessionBindings(sessionIds: readonly string[]): Promise<void> {
    for (const sessionId of sessionIds) {
      const key = keys.binding(sessionId);
      const binding = this.bindingsTable().get(key);
      if (binding === undefined) continue;
      await this.bindingsTable().delete(key);
      this.forgetBoundSessionCount([binding.expertRevisionRef.expertId]);
    }
  }

  async operation(actor: ActorContext, operationId: string, signal?: AbortSignal): Promise<Operation> {
    signal?.throwIfAborted();
    assertActorContext(actor);
    const operation = this.operationsTable().get(keys.operation(operationId));
    if (!operation) throw new ExpertsError('experts/not-found', '未找到该操作记录。');
    if (operation.actorRef !== actor.principalId) {
      throw new ExpertsError('experts/forbidden', '没有权限查看该操作记录。');
    }
    return operation;
  }
}
