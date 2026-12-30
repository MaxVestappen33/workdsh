/**
 * WorkDSH expert domain contracts (D04 / P1-02, expert module 0.1).
 *
 * Pure DTOs, stable error codes and the Host service interface. No runtime
 * dependency: the Host resolves the actor, owns every write, and never accepts
 * a client- or model-supplied actor/owner/confirmation boolean as authority.
 * These are WorkDSH contracts, not Harness official API.
 */
import type { ActorContext, ResourceOwner } from './governance.js';

// ── Enumerations ────────────────────────────────────────────────────────────

/** Where an expert came from. `organization` is reserved for the enterprise phase. */
export type ExpertOrigin = 'default' | 'personal' | 'organization';
/** Lifecycle availability. Archive is an availability change, never a silent hard delete. */
export type ExpertAvailability = 'enabled' | 'disabled' | 'archived';
/** Whether a published expert can actually compose a task right now. */
export type ExpertReadiness = 'ready' | 'missing-dependency' | 'unsupported-capability' | 'broken' | 'unknown';
/** Management operation phase. Timeout is not a terminal phase; reconnection queries the operation. */
export type OperationPhase = 'prepared' | 'applying' | 'committed' | 'failed' | 'reconciling' | 'cancelled';
/** Audit delivery state attached to a committed operation. */
export type AuditDelivery = 'delivered' | 'pending' | 'failed';

// ── References and small value objects ──────────────────────────────────────

/** Stable pointer to one immutable published expert revision. */
export interface ExpertRevisionRef {
  readonly expertId: string;
  readonly revisionId: string;
}

/** One frozen Skill snapshot an expert revision depends on. */
export interface SkillRevisionRef {
  readonly skillId: string;
  readonly revisionId: string;
  readonly name: string;
  readonly contentDigest: string;
}

/** One validation problem, optionally tied to a definition path or dependency. */
export interface DomainIssue {
  readonly code: string;
  readonly path?: string;
  readonly message: string;
  readonly dependencyRef?: string;
}

/** Idempotency + optimistic-concurrency context for a mutation. */
export interface MutationContext {
  readonly operationId: string;
  readonly expectedRevision?: string;
}

/**
 * A user-confirmation proof bound to exact content. Issued only by a trusted UI
 * user action or the official approval bridge; `confirmed:true`, a model restatement
 * or prompt text are never sufficient.
 */
export interface ConfirmationProof {
  readonly token: string;
}

/** A capability reference. Connector keys are installed connector IDs; other kinds remain unsupported. Holds no credential. */
export interface FutureRequirement {
  readonly kind: string;
  readonly key: string;
  readonly required: boolean;
  readonly description: string;
}

/** One executable example shown in the detail dialog and usable to seed a task draft. */
export interface ExpertExample {
  readonly id: string;
  readonly title?: string;
  readonly prompt: string;
}

/** A declared Skill dependency. `name` resolves to a local `skillId` at publish time. */
export interface SkillRequirement {
  readonly name: string;
  readonly skillId?: string;
}

// ── Expert definition (machine-readable shape) ──────────────────────────────

/**
 * The authored expert definition. `role`/`methodology`/`boundaries`/`deliverables`
 * are prose strings compiled into the persona prefix; `examples` seed task drafts;
 * `skillRequirements` are frozen at publish; required connector references are
 * checked at execution and selected through the native MCP service. Other kinds remain unsupported.
 */
export interface ExpertDefinition {
  /** Complete authored Agent MD; legacy prose fields remain compatible projections. */
  readonly agentDocument?: string;
  /** Original package text resources, retained verbatim; never executed on import. */
  readonly packageDocuments?: Readonly<Record<string, string>>;
  /** Lossless non-text package resources; executable is file mode, never an execution grant. */
  readonly packageAssets?: Readonly<Record<string, { readonly base64: string; readonly executable?: boolean }>>;
  readonly name: string;
  readonly description: string;
  readonly avatarRef?: string;
  readonly role: string;
  readonly methodology: string;
  readonly boundaries: string;
  readonly deliverables: string;
  readonly tags: readonly string[];
  readonly categoryId?: string;
  readonly examples: readonly ExpertExample[];
  readonly skillRequirements: readonly SkillRequirement[];
  readonly futureRequirements: readonly FutureRequirement[];
  /** One authored work: the root is the lead; members are independent content snapshots. */
  readonly team?: ExpertTeamDefinition;
}

export interface ExpertTeamDefinition {
  readonly members: readonly { readonly key: string; readonly definition: Omit<ExpertDefinition, 'team'> }[];
  readonly workflows: readonly {
    readonly id: string;
    readonly title: string;
    readonly trigger: string;
    readonly deliverable: string;
    /** Empty stages means the lead handles this scenario directly. */
    readonly stages: readonly { readonly id: string; readonly worker: string; readonly reviewer?: string; readonly dependsOn: readonly string[] }[];
  }[];
}

// ── Stored / transported objects ────────────────────────────────────────────

/**
 * 安装清单：专家/专家团的来源与后台编号只认这份记录字段。
 * `assetId` 是后台资产编号；台账键与 `remoteId` 仅保留既有数据，不参与闸门判定。
 * 与连接器、模型同型，`digest` 记录发布修订的 `compositionDigest`，可复用于完整性比对。
 */
export interface ExpertInstallManifest {
  readonly assetType: 'expert' | 'expert_group';
  readonly assetId?: string;
  readonly source: 'market' | 'builtin' | 'local';
  readonly installedAt: string;
  readonly version?: string;
  readonly digest?: string;
  /** 业务场景名称（后台 bizSceneList 的文案，多个用英文逗号连接）：安装时从市场条目写入。 */
  readonly bizScene?: string;
  /** 来源节点名称：安装时从市场条目写入。 */
  readonly sourceNode?: string;
  /** 公开状态：安装时从市场条目写入；缺省表示未知。 */
  readonly isPublic?: boolean;
  /** 专家说明（后台 `capability` 字段）：安装时从市场条目写入；旧安装允许缺省。 */
  readonly capability?: string;
  /** 后台条目的展示名称：安装时/联网回填时写入；后台不可达或没有条目时回退包内定义。 */
  readonly displayName?: string;
  /** 后台条目的展示图标（URL）：同上。 */
  readonly displayIcon?: string;
  /** 后台条目的图标底色：图标缺失时用于首字头像。 */
  readonly displayColor?: string;
  /** 后台签名块：字段与技能清单的签名块一致，验签通过后写入；旧安装缺省。 */
  readonly signature?: {
    readonly payloadVersion: string;
    readonly algo: string;
    readonly keyId: string;
    readonly digest: string;
    readonly signature: string;
  };
}

/** The mutable expert record. `revision` is the CAS token; `draftRevision` tracks the editable draft. */
export interface Expert {
  readonly id: string;
  readonly owner: ResourceOwner;
  readonly origin: ExpertOrigin;
  readonly availability: ExpertAvailability;
  readonly revision: string;
  readonly draftRevision: string;
  readonly publishedRevisionRef?: ExpertRevisionRef;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Internal member snapshot, managed only through its containing team. */
  readonly teamParentId?: string;
  /** 安装清单；团队成员不单独持有，判定时解析到所属专家团记录。 */
  readonly installManifest?: ExpertInstallManifest;
}

/** The editable draft. May hold an incomplete definition; publish requires a complete one. */
export interface ExpertDraft {
  readonly expertId: string;
  readonly revision: string;
  readonly definition: ExpertDefinition;
  readonly validationIssues: readonly DomainIssue[];
}

/** One immutable published revision. Never overwritten; may be referenced by many tasks. */
export interface ExpertRevision {
  readonly expertId: string;
  readonly revisionId: string;
  readonly definition: ExpertDefinition;
  readonly definitionDigest: string;
  readonly dependencyLock: readonly SkillRevisionRef[];
  readonly dependencyLockDigest: string;
  readonly teamMembers?: Readonly<Record<string, ExpertRevisionRef>>;
  readonly presetRevisionRef: string;
  readonly compilerVersion: string;
  /** Digest of the actual frozen native YAML composition. */
  readonly compositionDigest: string;
  readonly publishedAt: string;
  readonly publishedBy: string;
}

/** List-row projection. Never carries prose bodies. */
export interface ExpertSummary {
  readonly expertType?: 'agent' | 'team';
  readonly profession?: string;
  readonly tags?: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** 专家说明（后台 `capability`）：市场安装的记录来自安装清单快照；本地自建没有该字段。 */
  readonly capability?: string;
  readonly avatarRef?: string;
  /**
   * 后台运营展示口径：已安装的市场条目优先展示后台条目的名称/图标；
   * 后台不可达或没有对应条目时缺省，前端回退包内定义的 `name`/`avatarRef`。
   */
  readonly displayName?: string;
  readonly displayIcon?: string;
  readonly displayColor?: string;
  readonly origin: ExpertOrigin;
  readonly availability: ExpertAvailability;
  readonly publishedRevisionRef?: ExpertRevisionRef;
  readonly canUse: boolean;
  readonly canEdit: boolean;
  readonly canManage: boolean;
  readonly readiness: ExpertReadiness;
  readonly pinned: boolean;
  readonly lastUsedAt?: string;
  readonly updatedAt: string;
  /** True when this expert came from a backend installation; gates execution in product mode. */
  readonly installedFromCatalog: boolean;
  /** Set when execution is refused although the expert is ready (e.g. not installed). */
  readonly executionBlocked?: 'approval-required';
  /** 授权状态：`unauthorized` 未授权；`revoked` 授权失效；`reinstall` 安装清单不完整需重新安装。 */
  readonly authState?: 'unauthorized' | 'revoked' | 'reinstall';
  readonly authReason?: string;
  /** 授权条目的结束时间（后台原样字符串）；仅在已过期时由界面展示到期提示。 */
  readonly expiresAt?: string;
  /** 完整性状态：`modified` 文件被修改；`missing` 组件缺失；`unreadable` 无法读取；`unsigned` 缺签名需重装。 */
  readonly integrityState?: 'modified' | 'missing' | 'unreadable' | 'unsigned';
  readonly integrityReason?: string;
  /** 市场安装清单里的后台资产编号：授权申请/取消申请按它跳转。 */
  readonly assetId?: string;
  /** 业务场景名称（安装清单快照）：本地自建专家没有该项，界面留空不展示。 */
  readonly bizScene?: readonly string[];
  /** 来源节点（安装清单快照）：本地自建专家没有该项。 */
  readonly sourceNode?: string;
  /** 公开状态（安装清单快照）：本地自建专家没有该项。 */
  readonly isPublic?: boolean;
  /** 是否内置：随包内置（安装清单 source=builtin）或市场条目标记为内置。 */
  readonly builtin?: boolean;
  /** 授权申请状态：仅被撤权/未授权的市场安装专家会回查后台补齐。 */
  readonly applyStatus?: RemoteExpertApplyStatus;
}

/** Full detail returned by `get`. */
export interface ExpertDetail {
  readonly expert: Expert;
  readonly draft: ExpertDraft;
  readonly revision?: ExpertRevision;
  readonly readiness: ExpertReadiness;
  readonly canUse: boolean;
  readonly canEdit: boolean;
  readonly canManage: boolean;
  readonly installedFromCatalog: boolean;
  readonly executionBlocked?: 'approval-required';
  /** 与列表同一口径的授权/完整性状态：详情页据此禁用召唤并展示原因。 */
  readonly authState?: 'unauthorized' | 'revoked' | 'reinstall';
  readonly authReason?: string;
  /** 授权条目的结束时间（后台原样字符串）；仅在已过期时由界面展示到期提示。 */
  readonly expiresAt?: string;
  readonly integrityState?: 'modified' | 'missing' | 'unreadable' | 'unsigned';
  readonly integrityReason?: string;
}

/** Durable Session → expert-revision binding. Reserved before task creation; never re-bound. */
export interface ExecutionBinding {
  readonly sessionId: string;
  readonly expertRevisionRef: ExpertRevisionRef;
  readonly presetRevisionRef: string;
  readonly compositionDigest: string;
  readonly skillRevisionRefs: readonly SkillRevisionRef[];
  readonly owner: ResourceOwner;
  readonly workspaceRef?: string;
  readonly createdFrom?: string;
  /** Legacy record retained for history detection; the retired executor cannot resume it. */
  readonly delegation?: {
    readonly parentSessionId: string;
    readonly parentCompositionDigest: string;
    readonly admission: 'reserved' | 'claimed';
  };
  readonly creationOperationId: string;
  readonly createdAt: string;
}

/** Per-principal pinned / recent state. Never written back into a published revision. */
export interface ExpertPreference {
  readonly principalId: string;
  readonly expertId: string;
  readonly pinned: boolean;
  readonly lastUsedAt?: string;
  readonly revision: string;
}

/** Durable operation record for idempotent retry and reconciliation. Holds no token or credential. */
export interface Operation {
  readonly operationId: string;
  readonly actorRef: string;
  readonly action: string;
  readonly payloadDigest: string;
  readonly phase: OperationPhase;
  readonly resultRef?: string;
  /** Non-sensitive result detail (e.g. reserved sessionId) enabling exact idempotent replay. Never a token or credential. */
  readonly resultDetail?: string;
  readonly error?: string;
  readonly auditDelivery: AuditDelivery;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// ── Query / result envelopes ────────────────────────────────────────────────

export interface ExpertListQuery {
  readonly expertType?: 'agent' | 'team';
  readonly search?: string;
  readonly origin?: ExpertOrigin;
  readonly availability?: ExpertAvailability;
  readonly categoryId?: string;
  readonly cursor?: string;
  readonly limit?: number;
  /** 强制回查后台授权/申请状态，跳过 Host 的市场元数据缓存（SSO 回跳、切回本地页签时使用）。 */
  readonly refresh?: boolean;
}

export interface ExpertListResult {
  readonly items: readonly ExpertSummary[];
  readonly total: number;
  readonly nextCursor?: string;
  readonly catalogRevision: string;
}

/** Short-lived execution plan produced by `prepareExecution`; default TTL 10 minutes. */
export interface ExecutionPlan {
  readonly executionPlanId: string;
  readonly expertRevisionRef: ExpertRevisionRef;
  readonly presetRevisionRef: string;
  readonly workspaceRef?: string;
  readonly workspaceId?: string;
  readonly modelSelection?: ModelSelectionRequest;
  /** One-shot draft text handed to the native input; never auto-sent. */
  readonly draftText?: string;
  readonly missing: readonly DomainIssue[];
  readonly expiresAt: string;
}

/** Native model selection request (provider/model/reasoningEffort), resolved by the Host. */
export interface ModelSelectionRequest {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

/** Result of `createExecution`: the binding, the native Session, and a one-shot draft handoff. */
export interface ExecutionCreation {
  readonly binding: ExecutionBinding;
  readonly sessionId: string;
  readonly handoffId: string;
}

/** One-shot draft handoff to a target Session's native input. Content-sensitive, short-lived. */
export interface DraftHandoff {
  readonly handoffId: string;
  readonly sessionId: string;
  readonly expectedDraftVersion: string;
  readonly text: string;
  readonly expiry: string;
}

/** Reviewable handoff draft for moving a non-empty task to another expert. */
export interface HandoffPlan {
  readonly handoffPlanId: string;
  readonly sourceSessionId: string;
  readonly targetExpertId: string;
  readonly sourceEventRef?: string;
  readonly selectedAssetRefs: readonly string[];
  readonly reviewedSummary: string;
  readonly unavailable: readonly DomainIssue[];
  readonly expiresAt: string;
}

/** Validation result with no business side effect. */
export interface ExpertValidation {
  readonly issues: readonly DomainIssue[];
  readonly definitionDigest: string;
  readonly dependencyLock: readonly SkillRevisionRef[];
  readonly dependencyLockDigest: string;
  readonly publishable: boolean;
}

/** Publish receipt. */
export interface PublishReceipt {
  readonly expertId: string;
  readonly revision: ExpertRevisionRef;
  readonly presetRevisionRef: string;
  readonly definitionDigest: string;
  readonly dependencyLockDigest: string;
  readonly operationId: string;
}

/** Availability change receipt. */
export interface AvailabilityReceipt {
  readonly expertId: string;
  readonly availability: ExpertAvailability;
  readonly revision: string;
  readonly operationId: string;
}

/** Import preview produced by `previewImport`. */
export interface ImportPreview {
  readonly importPlanId: string;
  readonly candidate: ExpertDefinition;
  readonly issues: readonly DomainIssue[];
  readonly missingDependencies: readonly DomainIssue[];
  readonly previewDigest: string;
  readonly expiresAt: string;
}

/** Export archive descriptor (no credential, no internal preset id, no session id). */
export interface ExpertExport {
  readonly fileName: string;
  readonly bytes: number;
  readonly digest: string;
  readonly definition: ExpertDefinition;
  readonly sourceAttribution?: string;
}

/** A confirmation request the UI turns into a proof via a trusted user action. */
export interface ConfirmationRequest {
  readonly confirmationToken: string;
  readonly expertId: string;
  readonly action: string;
  readonly draftRevision: string;
  readonly definitionDigest: string;
  readonly dependencyLockDigest: string;
  readonly expiresAt: string;
  readonly nonce: string;
}

// ── Remote catalog & local installation ─────────────────────────────────────

export type RemoteExpertType = 'agent' | 'team';

/** 后台授权申请状态：与后台 applyStatus 同口径，缺省按 none（未申请）。 */
export type RemoteExpertApplyStatus = 'none' | 'pending' | 'approved' | 'rejected';

/** Package descriptor supplied by the backend list row (never a credential). */
export interface RemoteExpertPackage {
  readonly fileName: string;
  /** Absolute HTTP(S) URL of the package archive. */
  readonly url: string;
  readonly bytes?: number;
  /** sha256 hex of the archive when the backend provides one. */
  readonly digest?: string;
}

/** One backend business scene (`bizSceneList` entry) usable as a catalog filter. */
export interface RemoteExpertScene {
  readonly value: string;
  readonly label: string;
}

/** One backend catalog row (`queryAuthorizedExpertList` / `...GroupList`). */
export interface RemoteExpertSummary {
  readonly remoteId: string;
  readonly expertType: RemoteExpertType;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly tags: readonly string[];
  readonly icon?: string;
  readonly color?: string;
  readonly capability?: string;
  readonly useCase?: string;
  readonly domain?: string;
  readonly domainLabel?: string;
  readonly owner?: string;
  readonly department?: string;
  readonly subscribers?: number;
  readonly downloadCount?: number;
  readonly rating?: number;
  readonly memberIds: readonly string[];
  /** 后台关联的技能主键（`skill_ids`，英文逗号分隔）；安装专家时一并处理。 */
  readonly skillIds: readonly string[];
  /** 后台直接关联的 MCP 连接器主键（`mcp_ids`，英文逗号分隔）；安装专家时一并处理。 */
  readonly mcpIds: readonly string[];
  readonly scenes: readonly RemoteExpertScene[];
  readonly updatedAt?: string;
  readonly package?: RemoteExpertPackage;
  /** 后台「是否内置」：缺省表示后台没给出该属性，界面不显示内置徽标。 */
  readonly builtin?: boolean;
  /** 后台「是否公开」：缺省表示未知。 */
  readonly isPublic?: boolean;
  /** 后台来源节点名称列表（sourceNodeList 归一化后的文案）：为空表示后台没有下发。 */
  readonly sourceNodeList: readonly string[];
  /** 后台授权状态（isAuthorized）：只有明确为 Y/true 才算已授权。 */
  readonly authorized: boolean;
  /** 后台授权申请状态（applyStatus）：缺省或未知按 none。 */
  readonly applyStatus: RemoteExpertApplyStatus;
  /**
   * 后台下发的资产签名可用状态（市场字段 `signatureAvailable`）：闸门关闭期间恒为 available；
   * 开启后「无附件 / 非 zip / 无签名记录」为 unavailable，并在 `signatureReason` 给出原因。
   * 卡片与详情直接展示；旧版后台未下发时不展示。
   */
  readonly signatureState?: 'available' | 'unavailable';
  /** 后台下发的签名不可用原因（市场字段 `signatureReason`）。 */
  readonly signatureReason?: string;
  /** Present when this row is installed locally. */
  readonly installed?: ExpertInstallationSummary;
}

/** Local installation state merged into a catalog row. */
export interface ExpertInstallationSummary {
  readonly expertId: string;
  readonly version: string;
  readonly status: ExpertInstallationStatus;
  readonly updateAvailable: boolean;
  readonly boundSessions: number;
}

export type ExpertInstallationStatus = 'ready' | 'missing-dependency' | 'unavailable';

/** Durable record of one backend expert installed into this deployment. */
export interface ExpertInstallation {
  /** `${expertType}-${remoteId}` */
  readonly remoteKey: string;
  readonly remoteId: string;
  readonly expertType: RemoteExpertType;
  readonly expertId: string;
  readonly version: string;
  readonly fileName: string;
  readonly sourceUrl: string;
  readonly packageDigest?: string;
  readonly status: ExpertInstallationStatus;
  readonly issues: readonly DomainIssue[];
  readonly owner: ResourceOwner;
  readonly installedAt: string;
  readonly updatedAt: string;
  /** Host 读取时按当前绑定会话计算的占用数（不落库），用于卸载确认弹窗提示。 */
  readonly boundSessions?: number;
}

export interface RemoteExpertListQuery {
  readonly expertType?: RemoteExpertType;
  readonly keyword?: string;
  /** Comma-joined `bizScene` ids; the backend expands parent scenes itself. */
  readonly bizScene?: string;
  /** 是否内置：下发为 `builtin`（1 是、0 否）；缺省表示不筛选。 */
  readonly builtin?: boolean;
  /** 授权状态：下发为 `authStatus`（Y 已授权、N 未授权）；缺省表示不筛选。 */
  readonly authStatus?: 'Y' | 'N';
  /** 授权申请状态：下发为 `applyStatus`；缺省表示不筛选。 */
  readonly applyStatus?: RemoteExpertApplyStatus;
  readonly pageNo?: number;
  readonly pageSize?: number;
}

export interface RemoteExpertListResult {
  readonly available: boolean;
  /** Present when `available` is false, for a readable empty state. */
  readonly reason?: string;
  readonly items: readonly RemoteExpertSummary[];
  readonly pageNo: number;
  readonly pageSize: number;
  readonly total: number;
  readonly pages: number;
}

export interface RemoteInstallRequest {
  readonly expertType: RemoteExpertType;
  readonly remoteId: string;
  readonly version?: string;
  /** 是否连同专家关联的技能与连接器一起安装；缺省为 false（保持旧行为）。 */
  readonly includeDependencies?: boolean;
}

export interface InstallReceipt {
  readonly installation: ExpertInstallation;
  readonly expertId: string;
  /** false when a Skill dependency is missing, so the expert cannot be summoned yet. */
  readonly published: boolean;
  readonly issues: readonly DomainIssue[];
  /** 级联安装结果：仅在带依赖安装时返回；无依赖或旧后端缺省。 */
  readonly dependencies?: ExpertDependencyInstallResult;
}

/** 专家关联资产的安装状态：与技能安装计划保持同一口径。 */
export type ExpertDependencyState = 'new' | 'existing' | 'installed' | 'installing' | 'unauthorized' | 'unresolved' | 'failed';

/** 专家直接关联、或经技能带入的一个 MCP 连接器。 */
export interface ExpertConnectorDependency {
  readonly originId: string;
  readonly title: string;
  readonly serverName?: string;
  readonly description?: string;
  readonly state: ExpertDependencyState;
  readonly message?: string;
  readonly code?: string;
  /** 是否由专家自身 `mcp_ids` 直接声明。 */
  readonly direct: boolean;
  /** 通过哪些技能（技能标题）带入；与 `direct` 可同时成立，安装时只处理一次。 */
  readonly viaSkills: readonly string[];
}

/** 专家关联的一个技能，以及该技能自己关联的连接器。 */
export interface ExpertSkillDependency {
  readonly skillId: string;
  readonly title: string;
  readonly slug?: string;
  readonly version?: string;
  readonly state: ExpertDependencyState;
  readonly message?: string;
  readonly code?: string;
  readonly connectors: readonly ExpertConnectorDependency[];
}

/** 安装前依赖计划：专家本体 + 技能 + 去重后的连接器。 */
export interface ExpertDependencyPlan {
  readonly expert: {
    readonly remoteId: string;
    readonly title: string;
    readonly slug?: string;
    readonly version?: string;
    readonly expertType: RemoteExpertType;
  };
  readonly skills: readonly ExpertSkillDependency[];
  readonly connectors: readonly ExpertConnectorDependency[];
  /** 计划整体降级的说明（例如技能市场不可用），不影响继续安装专家。 */
  readonly warning?: string;
}

/** 安装完成后逐项回执。 */
export interface ExpertDependencyInstallResult {
  readonly skills: readonly ExpertSkillDependency[];
  readonly connectors: readonly ExpertConnectorDependency[];
}

export interface UninstallReceipt {
  readonly remoteKey: string;
  readonly expertId: string;
  readonly deletedExpertIds: readonly string[];
  readonly boundSessions: number;
}

// ── Listing request (submit a local expert for backend review) ──────────────

export interface ListingOption {
  readonly value: string;
  readonly label: string;
}

/** `queryAiNodeList` row: the source node an asset is submitted from. */
export interface ListingNodeOption extends ListingOption {
  readonly nodeType: string;
}

/** 业务场景树：与技能/MCP 上架表单同口径。 */
export interface ListingSceneNode {
  readonly value: string;
  readonly label: string;
  readonly children: readonly ListingSceneNode[];
}

export interface ExpertListingOptions {
  readonly available: boolean;
  readonly reason?: string;
  readonly nodes: readonly ListingNodeOption[];
  readonly publicOptions: readonly ListingOption[];
  /** @deprecated 管理端新建专家表单已去掉警务领域；保留兼容旧客户端。 */
  readonly domains: readonly ListingOption[];
  /** 所属业务场景树（queryAiBizSceneList）。 */
  readonly scenes: readonly ListingSceneNode[];
  /** 已上架技能，供「关联技能」多选。 */
  readonly skills: readonly ListingOption[];
  /** 已上架 MCP，供「关联 MCP」多选。 */
  readonly mcps: readonly ListingOption[];
  /** 已上架专家，供专家团「成员专家」多选。 */
  readonly members: readonly ListingOption[];
}

export interface ExpertListingRequest {
  /**
   * 编辑已有上架档案时带后台主键；提交 listingRequest 时写入 `id`。
   * 与技能 SkillListingRequest.id 同口径。
   */
  readonly remoteId?: string;
  /**
   * Optional local draft id. When set and no `stagedId` is provided, the Host exports
   * that draft as `.expert.zip`. Prefer `stagedId` for direct file upload (对齐后台表单).
   */
  readonly expertId?: string;
  /**
   * Staged upload id from `POST /api/workdsh-experts/import`. Mutually exclusive with
   * exporting via `expertId` when both are present: `stagedId` wins.
   */
  readonly stagedId?: string;
  /** Required when submitting a staged package without a local draft (agent vs team 路径). */
  readonly expertType?: RemoteExpertType;
  readonly name: string;
  readonly version?: string;
  readonly sourceNode: string;
  /** 专家说明（capability）；专家团可与 description 同填。 */
  readonly capability: string;
  /** Optional description; defaults to the package/draft definition description. */
  readonly description?: string;
  readonly tags: readonly string[];
  readonly owner: string;
  readonly department: string;
  /** 所属业务场景 ID，逗号分隔；与 Web ExpertAddModal.bizSceneList 同口径。 */
  readonly bizScene?: string;
  /** 关联已上架技能 ID，逗号分隔。 */
  readonly skillIds?: string;
  /** 关联已上架 MCP ID，逗号分隔。 */
  readonly mcpIds?: string;
  /** 专家团成员专家 ID，逗号分隔。 */
  readonly memberIds?: string;
  /** @deprecated 对齐 Web 后表单不再采集；提交可省略。 */
  readonly domain?: string;
  readonly isPublic: string;
  /** false stores the asset as a draft without creating a listing application. */
  readonly listed: boolean;
  /** Optional listing reason; when listed=true and omitted, Host synthesizes one. */
  readonly reason?: string;
  /** Optional icon as a data URL; the Host uploads it through the shared attachment endpoint. */
  readonly iconDataUrl?: string;
}

export interface DeleteExpertReceipt {
  readonly expertId: string;
  readonly deletedExpertIds: readonly string[];
  readonly boundSessions: number;
}

// ── My listing applications (queryMyListingExpert[Group]List) ───────────────

/** Row from the backend's "my listing" ledger; `status` keeps the backend code. */
export interface MyListingSummary {
  readonly remoteId: string;
  readonly expertType: RemoteExpertType;
  readonly name: string;
  readonly description: string;
  /** 专家说明（后台 `capability`）：与市场/我的专家同口径，后台按 AiExpert 整行下发。 */
  readonly capability?: string;
  readonly version: string;
  /** 1 draft / 2 pending / 3 listed / 4 rejected / 5 withdrawn. */
  readonly status: string;
  readonly statusLabel: string;
  readonly tags: readonly string[];
  readonly domain?: string;
  readonly owner?: string;
  readonly department?: string;
  readonly listingReason?: string;
  /**
   * 审批意见：优先后台 `listingComment`，兼容 `comments` / `rejectReason` 等。
   * 展示侧仅在 status=已驳回 时作为「驳回原因」露出（与技能同口径）。
   */
  readonly comments?: string;
  readonly offlineReason?: string;
  /** 创建人：后台 `createBy` / `create_by`（登录账号），「我的创建」按此与当前登录人对齐。 */
  readonly createBy?: string;
  /** 是否内置：后台 builtin / isNzzc；缺省表示后台未给出。 */
  readonly builtin?: boolean;
  /** 业务场景：后台 bizSceneList（value + label）。 */
  readonly scenes: readonly RemoteExpertScene[];
  readonly memberIds: readonly string[];
  readonly updatedAt?: string;
  readonly package?: RemoteExpertPackage;
}

export interface MyListingQuery {
  readonly expertType?: RemoteExpertType;
  readonly keyword?: string;
  /** 业务场景 value，多选逗号连接；与市场 `bizScene` 同口径。 */
  readonly bizScene?: string;
  /** 是否内置：下发为 `builtin`（1/0）。 */
  readonly builtin?: boolean;
  /**
   * 创建人：与后台 `createBy` 对齐的登录账号（通常为 username）。
   * 下发后由 QueryGenerator 精确匹配；Host 侧再按行 fail-closed 过滤。
   */
  readonly createBy?: string;
  readonly pageNo?: number;
  readonly pageSize?: number;
}

export interface MyListingListResult {
  readonly available: boolean;
  readonly reason?: string;
  readonly items: readonly MyListingSummary[];
  readonly pageNo: number;
  readonly pageSize: number;
  readonly total: number;
  readonly pages: number;
}

/** Withdraw a pending listing application (`withdrawListingRequest`). */
export interface WithdrawListingRequest {
  readonly expertType: RemoteExpertType;
  readonly remoteId: string;
  readonly reason?: string;
}

/** 再次申请上架：草稿 / 已驳回 / 已下架可重新提交（仅 id + reason）。 */
export interface RelistListingRequest {
  readonly expertType: RemoteExpertType;
  readonly remoteId: string;
  readonly reason: string;
}

/** 删除上架档案：仅草稿 / 已驳回 / 已下架。 */
export interface DeleteListingRequest {
  readonly expertType: RemoteExpertType;
  readonly remoteId: string;
}

/** 下架已上架专家/专家团。 */
export interface OfflineListingRequest {
  readonly expertType: RemoteExpertType;
  readonly remoteId: string;
  readonly reason?: string;
}

// ── Stable error codes ──────────────────────────────────────────────────────

/** Wire codes share the `experts/` prefix; the UI maps by code and never parses messages. */
export type ExpertErrorCode =
  | 'experts/not-found'
  | 'experts/forbidden'
  | 'experts/conflict'
  | 'experts/invalid-definition'
  | 'experts/dependency-missing'
  | 'experts/dependency-disabled'
  | 'experts/dependency-drift'
  | 'experts/unsupported-capability'
  | 'experts/not-published'
  | 'experts/disabled'
  | 'experts/archived'
  | 'experts/preset-broken'
  | 'experts/confirmation-required'
  | 'experts/confirmation-stale'
  | 'experts/plan-expired'
  | 'experts/idempotency-conflict'
  | 'experts/cursor-stale'
  | 'experts/outcome-unknown'
  | 'experts/unavailable'
  | 'experts/invalid-request'
  | 'experts/remote-unavailable'
  | 'experts/install-package-missing'
  | 'experts/install-digest-mismatch'
  | 'experts/install-invalid'
  | 'experts/not-installed'
  | 'experts/approval-required'
  | 'experts/internal';

// ── Host service interface ──────────────────────────────────────────────────

/**
 * The single Host domain service. Pages and Agent management tools call exactly
 * this surface; the transport resolves the actor first, so no method takes an
 * actor/owner/confirmation boolean from the client or model.
 */
export interface ExpertSkillOption {
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly state: 'enabled' | 'disabled' | 'invalid' | 'readonly' | 'missing';
  readonly selectable: boolean;
}

export interface ExpertsService {
  listSkills(actor: ActorContext, expertId: string, scope: 'available' | 'equipped', signal?: AbortSignal): Promise<readonly ExpertSkillOption[]>;
  list(actor: ActorContext, query: ExpertListQuery, signal?: AbortSignal): Promise<ExpertListResult>;
  get(actor: ActorContext, expertId: string, revisionId?: string, signal?: AbortSignal): Promise<ExpertDetail>;
  createDraft(actor: ActorContext, definition: Partial<ExpertDefinition> | undefined, context: MutationContext, signal?: AbortSignal): Promise<ExpertDraft>;
  updateDraft(actor: ActorContext, expertId: string, patch: Partial<ExpertDefinition>, context: MutationContext, signal?: AbortSignal): Promise<ExpertDraft>;
  copy(actor: ActorContext, expertId: string, revisionId: string | undefined, context: MutationContext, signal?: AbortSignal): Promise<ExpertDraft>;
  validate(actor: ActorContext, expertId: string, draftRevision: string, signal?: AbortSignal): Promise<ExpertValidation>;
  requestPublishConfirmation(actor: ActorContext, expertId: string, draftRevision: string, signal?: AbortSignal): Promise<ConfirmationRequest>;
  /** Trusted UI user action: exchange a pending challenge for a one-time publish proof. A model or prompt text can never call this. */
  confirmPublish(actor: ActorContext, confirmationToken: string, signal?: AbortSignal): Promise<ConfirmationProof>;
  publish(actor: ActorContext, expertId: string, draftRevision: string, dependencyLockDigest: string, proof: ConfirmationProof, context: MutationContext, signal?: AbortSignal): Promise<PublishReceipt>;
  setAvailability(actor: ActorContext, expertId: string, availability: ExpertAvailability, context: MutationContext, proof?: ConfirmationProof, signal?: AbortSignal): Promise<AvailabilityReceipt>;
  setPreference(actor: ActorContext, expertId: string, pinned: boolean, expectedRevision?: string, signal?: AbortSignal): Promise<ExpertPreference>;
  prepareExecution(actor: ActorContext, expertId: string, revisionId: string | undefined, workspaceRef: string | undefined, modelSelection: ModelSelectionRequest | undefined, draftText: string | undefined, signal?: AbortSignal, workspaceId?: string): Promise<ExecutionPlan>;
  createExecution(actor: ActorContext, executionPlanId: string, context: MutationContext, signal?: AbortSignal): Promise<ExecutionCreation>;
  consumeHandoff(actor: ActorContext, handoffId: string, expectedDraftVersion: string, signal?: AbortSignal): Promise<DraftHandoff>;
  prepareHandoff(actor: ActorContext, sourceSessionId: string, targetExpertId: string, sourceEventRef: string | undefined, selectedAssetRefs: readonly string[], signal?: AbortSignal): Promise<HandoffPlan>;
  createHandoff(actor: ActorContext, handoffPlanId: string, reviewedSummary: string, context: MutationContext, signal?: AbortSignal): Promise<ExecutionCreation>;
  previewImport(actor: ActorContext, uploadedArtifactRef: string, signal?: AbortSignal): Promise<ImportPreview>;
  commitImport(actor: ActorContext, importPlanId: string, previewDigest: string, context: MutationContext, signal?: AbortSignal): Promise<ExpertDraft>;
  export(actor: ActorContext, expertId: string, revisionId: string | undefined, signal?: AbortSignal): Promise<ExpertExport>;
  operation(actor: ActorContext, operationId: string, signal?: AbortSignal): Promise<Operation>;
  /** Verify a bound Session's artifacts before execution/recovery; rejects tampering, drift and unbound forks. */
  verifyBinding(actor: ActorContext, sessionId: string, signal?: AbortSignal): Promise<ExecutionBinding>;
  /** Backend catalog. `available: false` when this deployment has no business backend binding. */
  remoteList(actor: ActorContext, query: RemoteExpertListQuery, signal?: AbortSignal): Promise<RemoteExpertListResult>;
  /** Download, verify and import one catalog row into this deployment, then publish it. */
  installRemote(actor: ActorContext, request: RemoteInstallRequest, context: MutationContext, signal?: AbortSignal): Promise<InstallReceipt>;
  /** Hard delete an installed expert (and team members) including every local file. */
  uninstallRemote(actor: ActorContext, remoteKey: string, context: MutationContext, signal?: AbortSignal): Promise<UninstallReceipt>;
  listInstallations(actor: ActorContext, signal?: AbortSignal): Promise<readonly ExpertInstallation[]>;
  /** Backend form dictionaries for the listing modal (`queryAiNodeList`, `yn`, `ai_expert_domain`). */
  listingOptions(actor: ActorContext, signal?: AbortSignal): Promise<ExpertListingOptions>;
  /** Package the current draft, upload it, then submit the backend listing request. */
  submitListing(actor: ActorContext, request: ExpertListingRequest, signal?: AbortSignal): Promise<string>;
  /** Hard delete a self-made expert and every local file it owns. */
  deleteExpert(actor: ActorContext, expertId: string, context: MutationContext, signal?: AbortSignal): Promise<DeleteExpertReceipt>;
  /** 会话删除成功后清理其专家绑定行；由会话回收插件调用，幂等且不要求 actor。 */
  releaseSessionBindings(sessionIds: readonly string[]): Promise<void>;
  /** Ledger of the assets this member submitted for review (`queryMyListing*List`). */
  myListings(actor: ActorContext, query: MyListingQuery, signal?: AbortSignal): Promise<MyListingListResult>;
  /** Withdraw a pending application; returns the backend message. */
  withdrawListing(actor: ActorContext, request: WithdrawListingRequest, signal?: AbortSignal): Promise<string>;
  /** 再次申请上架；返回后台文案。 */
  relistListing(actor: ActorContext, request: RelistListingRequest, signal?: AbortSignal): Promise<string>;
  /** 删除上架档案；返回后台文案。 */
  deleteListing(actor: ActorContext, request: DeleteListingRequest, signal?: AbortSignal): Promise<string>;
  /** 下架已上架资产；返回后台文案。 */
  offlineListing(actor: ActorContext, request: OfflineListingRequest, signal?: AbortSignal): Promise<string>;
}

/** The action vocabulary audited and authorized for expert operations. */
export type ExpertAction =
  | 'experts.list' | 'experts.get' | 'experts.create-draft' | 'experts.update-draft'
  | 'experts.copy' | 'experts.validate' | 'experts.publish' | 'experts.set-availability'
  | 'experts.set-preference' | 'experts.prepare-execution' | 'experts.create-execution'
  | 'experts.prepare-handoff' | 'experts.create-handoff' | 'experts.preview-import'
  | 'experts.commit-import' | 'experts.export' | 'experts.operation' | 'experts.verify-binding'
  | 'experts.remote-list' | 'experts.install' | 'experts.uninstall' | 'experts.list-installations'
  | 'experts.listing-options' | 'experts.submit-listing' | 'experts.delete-expert'
  | 'experts.my-listings' | 'experts.withdraw-listing'
  | 'experts.relist-listing' | 'experts.delete-listing' | 'experts.offline-listing'
  | 'experts.switch-expert' | 'experts.clear-expert';
