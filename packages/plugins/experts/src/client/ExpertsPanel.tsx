import { applyStatusTone, Button, CardSkeleton, cardSkeletonCss, formatTagVersion, Input, QueryOverlay, queryOverlayCss, TongyunTagScrollRow, TongyunTagSingle, tongyunTagScrollCss, tongyunTagSingleCss } from 'workdsh-ui';
import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
// The `main` slot PropsRuntime is augmented by the official layout client module;
// without this side-effect type import the slot name resolves to `never`.
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { Icon, Modal, TongyunConfirmModal, type IconName } from 'workdsh-ui';
import type { ExpertAvailability, ExpertSummary, ListingSceneNode, MyListingSummary, RemoteExpertScene, RemoteExpertSummary } from '../shared.js';
import type { ExpertManagementClient } from './management.js';
import { AssetApplyModal, type AssetApplyMode } from './AssetApplyModal.js';
import { ExpertDetailModal } from './ExpertDetailModal.js';
import { ExpertListingModal } from './ExpertListingModal.js';
import { expertDraftId } from '../domain/navigation.js';
import { ExpertDraftEditor } from './ExpertDraftEditor.js';
import { ImportExpertModal } from './ImportExportModals.js';
import { RemoteExperts } from './RemoteExperts.js';
import { MyApplications } from './MyApplications.js';
import { CategoryBar } from './components/CategoryBar.js';
import { EXPERT_APPLY_LABEL, EXPERT_APPLY_VALUE, EXPERT_BUILTIN_OPTIONS } from './market-list.js';
import { expertsCss, expertsMarketCss } from './styles.js';
import { expertDependencyDialogCss } from './ExpertDependencyDialog.js';

/** 资产申请审批状态筛选：与技能「资产申请」同口径。 */
const ASSET_APPLY_STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待审批' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已驳回' },
] as const;

/** 上架表单业务场景树展平为筛选栏选项（只增不减由 merge 负责）。 */
function flattenListingScenes(nodes: readonly ListingSceneNode[], into: RemoteExpertScene[] = []): RemoteExpertScene[] {
  for (const node of nodes) {
    into.push({ value: node.value, label: node.label });
    flattenListingScenes(node.children, into);
  }
  return into;
}

type ExpertsPanelInjected = {
  toggleNavigation: () => void;
  management: ExpertManagementClient;
  /** Switch the shared capability center to another registered panel (e.g. Skill). */
  openCapability: (key: string) => void;
  hasCapability: (key: string) => boolean;
  /** Summon a published expert into a fresh bound native Session; never auto-sends. */
  summon: (expertId: string, revisionId: string | undefined, draftText: string | undefined) => Promise<void>;
  /** Open a new native task seeded with the `/workdsh-expert-manager` guide draft. */
  createExpertTask: (kind?: 'agent' | 'team') => Promise<void>;
  editExpertTask: (expertId: string) => Promise<void>;
};
export type ExpertsPanelProps = PropsRuntime<'main'> & InjectFace<ExpertsPanelInjected>;

type View = 'center' | 'mine' | 'applications';
/** 与技能页同构：我的（本机）/ 我的创建 / 我的申请 / 市场。 */
type LibraryTab = 'mine' | 'created' | 'applications' | 'market';
type StateFilter = 'all' | 'draft' | 'published' | 'disabled' | 'archived';
type Notice = { kind: 'info' | 'warn' | 'error'; text: string };

function messageOf(cause: unknown): string { return cause instanceof Error ? cause.message : '专家操作失败，请重试。'; }
function codeOf(cause: unknown): string { const code = (cause as unknown as { code?: unknown })?.code; return typeof code === 'string' ? code : ''; }
function icon(name: string) { return <Icon name={name as IconName} />; }

const ORIGIN_LABEL: Record<string, string> = { default: '默认模板', personal: '我的专家', organization: '组织' };
const AVAILABILITY_LABEL: Record<ExpertAvailability, string> = { enabled: '已启用', disabled: '已停用', archived: '已归档' };
const READINESS: Record<string, { label: string; cls: string }> = {
  ready: { label: '可用', cls: 'ready' },
  'missing-dependency': { label: '依赖缺失', cls: 'bad' },
  'unsupported-capability': { label: '能力未满足', cls: 'warn' },
  broken: { label: 'preset 异常', cls: 'bad' },
  unknown: { label: '未发布', cls: '' },
};

/** 卡片异常态：与 Host 的 authState / integrityState 一一对应，文案沿用同一套语义。 */
function assetStateOf(summary: ExpertSummary): { label: string; tone?: 'red' | 'blue'; reason?: string } | undefined {
  if (summary.integrityState) return summary.integrityState === 'unsigned'
    ? { label: '需重新安装', tone: 'blue', reason: summary.integrityReason ?? '安装清单缺少校验信息，请从市场重新安装。' }
    : { label: '校验失败', tone: 'red', reason: summary.integrityReason ?? '专家文件校验失败，请从市场重新安装。' };
  if (summary.authState === 'reinstall') return { label: '需重新安装', tone: 'blue', reason: summary.authReason };
  if (summary.authState === 'revoked') return { label: '已失效', reason: summary.authReason };
  if (summary.authState === 'unauthorized') return { label: '未授权', reason: summary.authReason };
  return undefined;
}

/** 授权到期提示：只在条目带结束时间且已经过期时展示；未过期不新增噪音。 */
function expiryNoticeOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return '授权已过期';
  if (at > Date.now()) return undefined;
  const date = new Date(at);
  return `已过期至 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** 本地自建（含已发布的自建）：无市场安装记录且非内置，按“不受支持”只读展示。 */
function isLegacyLocal(summary: ExpertSummary): boolean {
  return summary.origin === 'personal' && !summary.installedFromCatalog && !summary.builtin;
}

function StateTag({ state }: { state: { label: string; tone?: 'red' | 'blue' } }) {
  return state.tone
    ? <TongyunTagSingle tone={state.tone}>{state.label}</TongyunTagSingle>
    : <TongyunTagSingle auth={false}>{state.label}</TongyunTagSingle>;
}

/** 卡片展示名称：后台运营口径优先，缺省回退包内定义。 */
function displayNameOf(summary: Pick<ExpertSummary, 'name' | 'displayName'>): string {
  return summary.displayName?.trim() || summary.name;
}

function Avatar({ summary }: { summary: ExpertSummary }) {
  const [brokenIcon, setBrokenIcon] = useState(false);
  const backendIcon = summary.displayIcon;
  // 后台图标是远程 URL，内网连不上后台时加载失败；失败后退回包内头像，再退回名称首字。
  const packageIcon = summary.avatarRef?.startsWith('data:image/') ? summary.avatarRef : undefined;
  const icon = backendIcon && !brokenIcon ? backendIcon : packageIcon;
  return <span className="avatar" style={icon === undefined && summary.displayColor ? { background: summary.displayColor, color: '#fff' } : undefined} aria-hidden>
    {icon === undefined
      ? displayNameOf(summary).trim().charAt(0) || '专'
      : <img src={icon} alt="" onError={icon === backendIcon ? () => setBrokenIcon(true) : undefined} />}
  </span>;
}

export function ExpertsPanel({ toggleNavigation, management, openCapability, hasCapability, summon, createExpertTask, editExpertTask }: ExpertsPanelProps) {
  const [view, setView] = useState<View>(() => expertDraftId(window.location.search) || new URLSearchParams(window.location.search).get('expert-library') === 'mine' ? 'mine' : 'center');
  /** 二级页签：默认「我的」；顶部「我的专家」按钮仍走原来的独立视图，用于对比验收。 */
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('mine');
  /** 「我的申请」内二级：上架申请 / 资产申请（与技能同构）。 */
  const [applyKind, setApplyKind] = useState<'listing' | 'asset'>('listing');
  /** 资产申请审批状态筛选：空串＝全部。 */
  const [assetApplyStatus, setAssetApplyStatus] = useState('');
  const [assetStatusFilterOpen, setAssetStatusFilterOpen] = useState(false);
  /** 市场授权索引：用于「资产申请」页签（applyStatus ≠ none）。 */
  const [assetIndex, setAssetIndex] = useState<readonly RemoteExpertSummary[]>([]);
  const [assetIndexBusy, setAssetIndexBusy] = useState(false);
  /** 市场页签的数量：按类型分别保存，进入面板即取；市场页加载/筛选后由 onTotal 回填当前类型。 */
  const [marketTotals, setMarketTotals] = useState<Partial<Record<'agent' | 'team', number>>>({});
  /** 我的创建 / 上架申请数量：myListings total，按专家类型分别缓存。 */
  const [listingTotals, setListingTotals] = useState<Partial<Record<'agent' | 'team', number>>>({});
  /** 资产申请数量：按专家类型分别缓存。 */
  const [assetApplyTotals, setAssetApplyTotals] = useState<Partial<Record<'agent' | 'team', number>>>({});
  /** 我的 / 我的创建筛选：是否内置（单选）与业务场景（多选）。 */
  const [builtinFilter, setBuiltinFilter] = useState<boolean>();
  const [sceneFilter, setSceneFilter] = useState<readonly string[]>([]);
  /** 「我的创建」业务场景字典：来自上架表单字典 + 台账行累积。 */
  const [createdSceneOptions, setCreatedSceneOptions] = useState<readonly RemoteExpertScene[]>([]);
  /** 授权申请弹窗占用。 */
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authTarget, setAuthTarget] = useState<{ readonly assetId: string; readonly assetType: 'expert' | 'expert_group'; readonly title: string; readonly mode: AssetApplyMode }>();
  const [listingTarget, setListingTarget] = useState<{ readonly expertType: 'agent' | 'team'; readonly expertId?: string; readonly listingSeed?: MyListingSummary }>();
  /** 我的申请「安装」进行中的 remoteId。 */
  const [listingInstallingId, setListingInstallingId] = useState<string>();
  const [kind, setKind] = useState<'agent' | 'team'>(() => new URLSearchParams(window.location.search).get('expert-kind') === 'team' ? 'team' : 'agent');
  const [typeCounts, setTypeCounts] = useState({ agent: 0, team: 0 });
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [items, setItems] = useState<readonly ExpertSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [busy, setBusy] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice | undefined>();
  /** 验收对比用总数：仅服务顶栏「我的专家」按钮，按钮下线后一并注释；恢复按钮时取消本行注释。 */
  // const [mineCount, setMineCount] = useState(0);
  const [detailId, setDetailId] = useState<string>();
  /** Set when the detail was opened from the backend catalog: only 召唤 and 卸载 apply. */
  const [detailRemote, setDetailRemote] = useState<{ remoteKey: string; boundSessions: number }>();
  /** `expertId → 安装记录`：remoteKey 用于卸载，boundSessions 用于确认弹窗的会话占用提示。 */
  const [installations, setInstallations] = useState<ReadonlyMap<string, { remoteKey: string; boundSessions: number }>>(new Map());
  /** `remoteKey → 安装记录`：我的创建/申请按后台 id 判断是否已装。 */
  const installationsByRemote = useMemo(() => {
    const map = new Map<string, { remoteKey: string; boundSessions: number }>();
    for (const row of installations.values()) map.set(row.remoteKey, row);
    return map;
  }, [installations]);
  const [editorId, setEditorId] = useState<string | undefined>(() => expertDraftId(window.location.search));
  const [importOpen, setImportOpen] = useState(false);
  const [actionMenu, setActionMenu] = useState<string>();
  const [acting, setActing] = useState(false);
  /** Bumped by 刷新 so the backend catalog reloads; it is the only center-view source. */
  const [remoteReload, setRemoteReload] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const loadSequence = useRef(0);
  const kindLabel = kind === 'team' ? '专家团' : '专家';

  useEffect(() => {
    const url = new URL(window.location.href);
    if (view === 'mine') { url.searchParams.set('expert-library', 'mine'); url.searchParams.set('expert-kind', kind); }
    else { url.searchParams.delete('expert-library'); url.searchParams.set('expert-kind', kind); }
    window.history.replaceState(window.history.state, '', url);
  }, [view, kind]);

  useEffect(() => { const timer = window.setTimeout(() => setDebounced(query.trim()), 300); return () => window.clearTimeout(timer); }, [query]);

  /** Local catalog query. Only the 「我的」 view uses it; the center view is backend-only. */
  const buildQuery = useCallback(() => {
    const search_ = debounced || undefined;
    const availability = stateFilter === 'disabled' || stateFilter === 'archived' || stateFilter === 'published'
      ? (stateFilter === 'published' ? 'enabled' : stateFilter) as ExpertAvailability : undefined;
    return { expertType: kind, ...(search_ ? { search: search_ } : {}), origin: 'personal' as const, ...(availability ? { availability } : {}), limit: 100 };
  }, [kind, debounced, stateFilter]);

  /**
   * `force`：回跳/切回本地页签/手动刷新时跳过 Host 的市场元数据缓存，
   * 让本地卡片的申请状态立即反映后台最新结果。
   */
  const load = useCallback(async (cursor?: string, force = false) => {
    const sequence = ++loadSequence.current;
    const appending = cursor !== undefined;
    if (appending) setLoadingMore(true); else { setBusy(true); setNotice(undefined); }
    setError('');
    try {
      const base = force ? { ...buildQuery(), refresh: true } : buildQuery();
      const result = await management.list(cursor ? { ...base, cursor } : base);
      if (sequence !== loadSequence.current) return;
      setItems(prev => (appending ? [...prev, ...result.items] : result.items));
      setNextCursor(result.nextCursor);
    } catch (cause) {
      if (sequence !== loadSequence.current) return;
      if (codeOf(cause) === 'experts/cursor-stale') {
        setNotice({ kind: 'warn', text: '目录已变化，分页游标失效，已为你重新加载第一页。' });
        setItems([]); setNextCursor(undefined);
        try { const fresh = await management.list(buildQuery()); setItems(fresh.items); setNextCursor(fresh.nextCursor); } catch { /* surfaced below */ }
      } else setError(messageOf(cause));
    } finally { if (sequence === loadSequence.current) { setBusy(false); setLoadingMore(false); } }
  }, [buildQuery, management]);

  // 注意：本函数同时维护二级 tab 的 typeCounts，不能随「我的专家」按钮一起删除。
  const loadMineCount = useCallback(async () => {
    try { const [agent, team] = await Promise.all([management.list({ origin: 'personal', expertType: 'agent', limit: 1 }), management.list({ origin: 'personal', expertType: 'team', limit: 1 })]); setTypeCounts({ agent: agent.total, team: team.total }); /* setMineCount(agent.total + team.total); 顶栏按钮下线，恢复时取消注释 */ } catch { /* non-fatal badge */ }
  }, [management]);

  // The center view is backend-only; the local catalog is fetched for 「我的」 and the new 我的 page tab.
  const lastLocalTab = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!(view === 'mine' || (view === 'center' && libraryTab === 'mine'))) { setBusy(false); return; }
    const key = `${view}:${libraryTab}`;
    // 切回本地页签时强制重取，不走 Host 的市场元数据缓存；首次进入与筛选变化不额外回查后台。
    const switched = lastLocalTab.current !== undefined && lastLocalTab.current !== key;
    lastLocalTab.current = key;
    void load(undefined, switched);
  }, [load, view, libraryTab]);
  useEffect(() => { void loadMineCount(); }, [loadMineCount, items]);
  /** 上架入口：直接打开表单，可上传包文件；不必先创建本机草稿。 */
  const openListingApply = useCallback((type: 'agent' | 'team') => {
    setError('');
    setNotice(undefined);
    setKind(type);
    setView('center');
    setListingTarget({ expertType: type });
  }, []);
  const pendingAuthRefresh = useRef(false);
  /** 本地卡片上的授权申请/取消申请：桌面弹窗直提。 */
  const openAuthApply = useCallback((mode: AssetApplyMode, summary: ExpertSummary) => {
    if (!summary.assetId) {
      setNotice({ kind: 'warn', text: '该专家没有后台资产编号，无法发起授权申请。' });
      return;
    }
    setError('');
    setAuthError('');
    setAuthTarget({
      assetId: summary.assetId,
      assetType: summary.expertType === 'team' ? 'expert_group' : 'expert',
      title: summary.name,
      mode,
    });
  }, []);
  /** 市场 / 资产申请卡片上的授权申请：后台资产编号即 remoteId。 */
  const openRemoteAuthApply = useCallback((mode: AssetApplyMode, item: RemoteExpertSummary) => {
    setError('');
    setAuthError('');
    setAuthTarget({
      assetId: item.remoteId,
      assetType: item.expertType === 'team' ? 'expert_group' : 'expert',
      title: item.name,
      mode,
    });
  }, []);
  const submitAuthApply = useCallback(async (reason: string) => {
    if (!authTarget || authBusy) return;
    setAuthBusy(true); setAuthError('');
    try {
      if (authTarget.mode === 'apply') {
        await management.applyAsset({ assetType: authTarget.assetType, assetId: authTarget.assetId, reason });
      } else {
        await management.withdrawAsset({ assetType: authTarget.assetType, assetId: authTarget.assetId });
      }
      setAuthTarget(undefined);
      setNotice({ kind: 'info', text: authTarget.mode === 'apply' ? '授权申请已提交。' : '授权申请已撤回。' });
      pendingAuthRefresh.current = true;
      void load(undefined, true);
      setRemoteReload(value => value + 1);
    } catch (cause) {
      setAuthError(messageOf(cause));
    } finally {
      setAuthBusy(false);
    }
  }, [authBusy, authTarget, load, management]);
  const loadInstallations = useCallback(async () => {
    try {
      const rows = await management.installations();
      setInstallations(new Map(rows.map(row => [row.expertId, { remoteKey: row.remoteKey, boundSessions: row.boundSessions ?? 0 }])));
    } catch { /* non-fatal: summaries still carry installedFromCatalog */ }
  }, [management]);
  useEffect(() => { void loadInstallations(); }, [loadInstallations]);
  useEffect(() => {
    if (!actionMenu) return;
    const outside = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.card-actions')) setActionMenu(undefined); };
    document.addEventListener('pointerdown', outside); return () => document.removeEventListener('pointerdown', outside);
  }, [actionMenu]);

  const visible = useMemo(() => {
    if (stateFilter === 'draft') return items.filter(item => item.publishedRevisionRef === undefined);
    if (stateFilter === 'published') return items.filter(item => item.publishedRevisionRef !== undefined);
    return items;
  }, [items, stateFilter]);
  /** 我的专家的业务场景选项：只取安装清单快照里的真实值，本地自建专家没有就不出现在筛选里。 */
  const libraryScenes = useMemo(() => {
    const labels = new Set<string>();
    for (const item of items) for (const label of item.bizScene ?? []) labels.add(label);
    return [...labels];
  }, [items]);
  /** 「我的创建」业务场景文案：字典 + 台账累积。 */
  const createdScenes = useMemo(() => {
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const scene of createdSceneOptions) {
      if (!scene.label || seen.has(scene.label)) continue;
      seen.add(scene.label);
      labels.push(scene.label);
    }
    return labels;
  }, [createdSceneOptions]);
  const mergeCreatedScenes = useCallback((scenes: readonly RemoteExpertScene[]) => {
    setCreatedSceneOptions(current => {
      const merged = new Map(current.map(scene => [scene.value, scene]));
      let changed = false;
      for (const scene of scenes) {
        if (!scene.value || merged.has(scene.value)) continue;
        merged.set(scene.value, scene);
        changed = true;
      }
      return changed ? [...merged.values()] : current;
    });
  }, []);
  /** 「我的」二级页签的客户端过滤：是否内置与业务场景都按安装清单快照判断。 */
  const libraryItems = useMemo(() => visible.filter(item => {
    if (builtinFilter !== undefined && (item.builtin === true) !== builtinFilter) return false;
    if (!sceneFilter.length) return true;
    const labels = item.bizScene ?? [];
    return labels.some(label => sceneFilter.includes(label));
  }), [visible, builtinFilter, sceneFilter]);
  // 切换类型时清空只对某一类有意义的筛选，避免场景选项与选中项错配。
  useEffect(() => { setBuiltinFilter(undefined); setSceneFilter([]); }, [kind]);
  /** 「我的创建」场景字典：进入面板拉一次上架表单场景树，失败不阻断列表。 */
  useEffect(() => {
    let cancelled = false;
    void management.listingOptions().then(options => {
      if (cancelled || !options.available) return;
      mergeCreatedScenes(flattenListingScenes(options.scenes));
    }).catch(() => { /* 字典失败时仍可用台账行累积场景 */ });
    return () => { cancelled = true; };
  }, [management, mergeCreatedScenes]);
  /** 首屏骨架：只有「我的」列表还没有任何数据且正在加载时出现；已有数据刷新改用覆盖层。 */
  const skeletonVisible = busy && !items.length;
  const overlayVisible = busy && items.length > 0;

  /** 刷新按钮：只重取当前视图的数据源，避免一次点击同时打列表、计数与安装索引。 */
  const refresh = useCallback(() => {
    // 手动刷新强制回查后台，跳过 Host 的市场元数据缓存。
    if (view === 'mine' || (view === 'center' && libraryTab === 'mine')) { void load(undefined, true); return; }
    // 中心页市场与「我的申请」都由 reloadKey 驱动。
    setRemoteReload(value => value + 1);
  }, [load, view, libraryTab]);
  /**
   * 市场总数：与技能管理的页签计数同口径，进入面板即分别取两类市场的 total，
   * 不依赖市场页签是否打开过；只取 1 条，成本与一次轻量查询相当。
   */
  const loadMarketTotals = useCallback(async () => {
    try {
      const [agent, team] = await Promise.all([
        management.remoteList({ expertType: 'agent', pageNo: 1, pageSize: 1 }),
        management.remoteList({ expertType: 'team', pageNo: 1, pageSize: 1 }),
      ]);
      setMarketTotals({ agent: agent.total, team: team.total });
    } catch { /* 后台不可用时保留已有数字，市场页自身会提示不可用 */ }
  }, [management]);
  /** 我的创建 / 上架申请页签计数：与市场同口径，进入面板即分别取两类 total。 */
  const loadListingTotals = useCallback(async () => {
    try {
      const [agent, team] = await Promise.all([
        management.myListings({ expertType: 'agent', pageNo: 1, pageSize: 1 }),
        management.myListings({ expertType: 'team', pageNo: 1, pageSize: 1 }),
      ]);
      setListingTotals({
        agent: agent.available ? agent.total : undefined,
        team: team.available ? team.total : undefined,
      });
    } catch { /* 后台不可用时保留已有数字 */ }
  }, [management]);
  /**
   * 资产申请索引：从市场目录取带 applyStatus 的条目（与技能 authorized / 连接器 marketIndex 同口径）。
   * 一次取较大页；失败时清空，不阻断上架申请页签。
   */
  const loadAssetIndex = useCallback(async () => {
    setAssetIndexBusy(true);
    try {
      const listed = await management.remoteList({ expertType: kind, pageNo: 1, pageSize: 200 });
      const rows = listed.available
        ? listed.items.filter(item => Boolean(item.applyStatus) && item.applyStatus !== 'none')
        : [];
      setAssetIndex(rows);
      setAssetApplyTotals(current => (current[kind] === rows.length ? current : { ...current, [kind]: rows.length }));
    } catch {
      setAssetIndex([]);
      setAssetApplyTotals(current => (current[kind] === 0 ? current : { ...current, [kind]: 0 }));
    } finally {
      setAssetIndexBusy(false);
    }
  }, [management, kind]);
  /** 操作后的整体同步：安装/删除/启停可能改变我的作品数量与安装索引，需一并重取。 */
  const refreshAll = useCallback(() => {
    refresh();
    void loadMineCount();
    void loadInstallations();
    void loadMarketTotals();
    void loadListingTotals();
    void loadAssetIndex();
  }, [refresh, loadMineCount, loadInstallations, loadMarketTotals, loadListingTotals, loadAssetIndex]);
  // 进入面板即取两类市场的总数（与技能管理一致，数字不依赖市场页是否打开过）。
  useEffect(() => { void loadMarketTotals(); }, [loadMarketTotals]);
  useEffect(() => { void loadListingTotals(); }, [loadListingTotals]);
  useEffect(() => { void loadAssetIndex(); }, [loadAssetIndex, remoteReload]);
  // 依赖声明在这些回调之后：effect 的依赖数组在渲染期求值，放在前面会命中 TDZ。
  useEffect(() => {
    /**
     * 回跳时不论当前页签都强制重取：本地列表跳过 Host 的市场元数据缓存，
     * 市场/我的申请由 reloadKey 重拉；否则用户要切一次页签才能看到最新申请状态。
     */
    const onReturn = () => {
      if (!pendingAuthRefresh.current) return;
      pendingAuthRefresh.current = false;
      if (view === 'mine' || (view === 'center' && libraryTab === 'mine')) void load(undefined, true);
      setRemoteReload(value => value + 1);
      void loadInstallations();
      void loadMarketTotals();
      void loadListingTotals();
    };
    // Electron 切回窗口通常只有 window focus，没有 visibilitychange，两个信号都听。
    const onVisible = () => { if (document.visibilityState === 'visible') onReturn(); };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.removeEventListener('focus', onReturn); document.removeEventListener('visibilitychange', onVisible); };
  }, [load, view, libraryTab, loadInstallations, loadMarketTotals, loadListingTotals]);
  const closeEditor = () => {
    setEditorId(undefined);
    const url = new URL(window.location.href);
    url.searchParams.delete('expert-draft');
    window.history.replaceState(window.history.state, '', url);
  };

  const runSummon = async (expertId: string, revisionId: string | undefined, draftText: string | undefined) => {
    setActing(true); setError('');
    try { await summon(expertId, revisionId, draftText); setDetailId(undefined); setDetailRemote(undefined); }
    catch (cause) { setError(messageOf(cause)); }
    finally { setActing(false); }
  };
  const createExpert = async (type: 'agent' | 'team' = kind) => {
    setActing(true); setError('');
    try { await createExpertTask(type); } catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
  };
  /**
   * 我的专家：市场安装的「卸载」与本地自建的「删除」都先走确认弹窗，
   * 结构与专家市场一致（标题 / 说明 / 会话占用 / danger 确认 / 执行中禁用）。
   */
  const [pendingUninstall, setPendingUninstall] = useState<{ remoteKey: string; name: string; boundSessions: number }>();
  const [pendingDelete, setPendingDelete] = useState<{ expertId: string; name: string }>();

  const uninstallInstalled = (remote: { remoteKey: string; boundSessions: number; name?: string }) => {
    setPendingUninstall({ remoteKey: remote.remoteKey, boundSessions: remote.boundSessions, name: remote.name ?? '该专家' });
  };

  /** 弹窗确认后真正卸载市场安装的专家；文案与专家市场同一套反馈。 */
  const runUninstall = async () => {
    if (!pendingUninstall) return;
    const target = pendingUninstall;
    setActing(true); setError('');
    try {
      const receipt = await management.uninstallRemote(target.remoteKey, management.newOperationId('uninstall'));
      setNotice({ kind: 'info', text: `已卸载「${target.name}」，删除 ${receipt.deletedExpertIds.length} 条本地专家记录${receipt.boundSessions > 0 ? `（影响 ${receipt.boundSessions} 个会话）` : ''}。` });
      setPendingUninstall(undefined);
      setDetailId(undefined); setDetailRemote(undefined);
      refreshAll();
    } catch (cause) { setError(messageOf(cause)); }
    finally { setActing(false); }
  };

  /** Installed expert (opened from 「我的」): resolve its installation key, then ask for confirmation. */
  const uninstallById = (expertId: string, name?: string) => {
    const installed = installations.get(expertId);
    if (!installed) { setError('未找到该专家的安装记录，请刷新后重试。'); return; }
    uninstallInstalled({ remoteKey: installed.remoteKey, boundSessions: installed.boundSessions, name });
  };

  /** Self-made expert: 打开删除确认弹窗（删除接口与市场卸载不同，见 runDelete）。 */
  const deleteLocalById = (expertId: string, name?: string) => {
    setPendingDelete({ expertId, name: name ?? '该专家' });
  };

  const listingRemoteKey = (item: MyListingSummary) => `${item.expertType}-${item.remoteId}`;
  const listingInstalled = useCallback((item: MyListingSummary) => installationsByRemote.has(listingRemoteKey(item)), [installationsByRemote]);
  const editListing = useCallback((item: MyListingSummary) => {
    setError('');
    setNotice(undefined);
    setKind(item.expertType);
    setListingTarget({ expertType: item.expertType, listingSeed: item });
  }, []);
  const installFromListing = useCallback(async (item: MyListingSummary) => {
    if (listingInstallingId || acting) return;
    setListingInstallingId(item.remoteId); setError('');
    try {
      const receipt = await management.installRemote(
        { expertType: item.expertType, remoteId: item.remoteId, version: item.version, includeDependencies: item.expertType === 'agent' },
        management.newOperationId('install'),
      );
      if (receipt.published) setNotice({ kind: 'info', text: `已安装「${item.name}」，现在可以召唤使用。` });
      else {
        const detailText = receipt.issues.map(issue => issue.message).slice(0, 2).join('；');
        setNotice({ kind: 'warn', text: `已安装「${item.name}」，但缺少依赖，暂不能召唤。${detailText ? `（${detailText}）` : ''}` });
      }
      refreshAll();
      setRemoteReload(value => value + 1);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setListingInstallingId(undefined);
    }
  }, [listingInstallingId, acting, management, refreshAll]);
  const uninstallFromListing = useCallback((item: MyListingSummary) => {
    const installed = installationsByRemote.get(listingRemoteKey(item));
    if (!installed) { setError('未找到该专家的安装记录，请刷新后重试。'); return; }
    uninstallInstalled({ remoteKey: installed.remoteKey, boundSessions: installed.boundSessions, name: item.name });
  }, [installationsByRemote]);

  const installFromAsset = useCallback(async (item: RemoteExpertSummary) => {
    if (listingInstallingId || acting) return;
    setListingInstallingId(item.remoteId); setError('');
    try {
      const receipt = await management.installRemote(
        { expertType: item.expertType, remoteId: item.remoteId, version: item.version, includeDependencies: item.expertType === 'agent' },
        management.newOperationId('install'),
      );
      if (receipt.published) setNotice({ kind: 'info', text: `已安装「${item.name}」，现在可以召唤使用。` });
      else {
        const detailText = receipt.issues.map(issue => issue.message).slice(0, 2).join('；');
        setNotice({ kind: 'warn', text: `已安装「${item.name}」，但缺少依赖，暂不能召唤。${detailText ? `（${detailText}）` : ''}` });
      }
      refreshAll();
      setRemoteReload(value => value + 1);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setListingInstallingId(undefined);
    }
  }, [listingInstallingId, acting, management, refreshAll]);
  const uninstallFromAsset = useCallback((item: RemoteExpertSummary) => {
    const remoteKey = `${item.expertType}-${item.remoteId}`;
    const installed = installationsByRemote.get(remoteKey);
    if (!installed) { setError('未找到该专家的安装记录，请刷新后重试。'); return; }
    uninstallInstalled({ remoteKey: installed.remoteKey, boundSessions: installed.boundSessions, name: item.name });
  }, [installationsByRemote]);

  const assetApplications = useMemo(() => {
    const q = debounced.trim().toLowerCase();
    return assetIndex.filter(item => {
      if (!item.applyStatus || item.applyStatus === 'none') return false;
      if (assetApplyStatus && item.applyStatus !== assetApplyStatus) return false;
      if (!q) return true;
      return `${item.name} ${item.description} ${item.capability ?? ''}`.toLowerCase().includes(q);
    });
  }, [assetIndex, assetApplyStatus, debounced]);

  const runDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setActing(true); setError('');
    try {
      await management.deleteExpert(target.expertId, management.newOperationId('delete'));
      setDetailId(undefined); setDetailRemote(undefined);
      setNotice({ kind: 'info', text: `已删除「${target.name}」及其全部本地文件。` });
      setPendingDelete(undefined);
      refreshAll();
    } catch (cause) { setError(messageOf(cause)); }
    finally { setActing(false); }
  };
  const copyToMine = async (summary: ExpertSummary) => {
    setActionMenu(undefined); setActing(true); setError('');
    try {
      const draft = await management.copy(summary.id, summary.publishedRevisionRef?.revisionId, management.newOperationId('copy'));
      refreshAll(); setEditorId(draft.expertId);
    } catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
  };
  const setAvailability = async (summary: ExpertSummary, availability: ExpertAvailability) => {
    setActionMenu(undefined); setActing(true); setError('');
    try { await management.setAvailability(summary.id, availability, management.newOperationId('availability')); refreshAll(); if (detailId === summary.id) setDetailId(undefined); }
    catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
  };
  const exportExpert = async (summary: ExpertSummary) => {
    setActionMenu(undefined); setActing(true); setError('');
    try { const result = await management.downloadExport(summary.id, summary.publishedRevisionRef?.revisionId); setNotice({ kind: 'info', text: `已导出「${result.fileName}」（${result.bytes} 字节，摘要 ${result.digest.slice(0, 12)}…）。` }); }
    catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
  };

  const capabilityTabs = [['experts', '专家'], ['skills', '技能'], ['connectors', '连接器']] as const;
  const capabilityKey: Record<string, string> = { experts: 'workdsh-experts', skills: 'workdsh-skills', connectors: 'workdsh-connectors' };
  const isDraft = (summary: ExpertSummary) => summary.publishedRevisionRef === undefined;
  const stateLabel = (summary: ExpertSummary) => isDraft(summary) ? '草稿' : AVAILABILITY_LABEL[summary.availability];

  const editInConversation = async (id: string) => {
    setActing(true); setActionMenu(undefined);
    try { await editExpertTask(id); setDetailId(undefined); }
    catch (cause) { setError(messageOf(cause)); }
    finally { setActing(false); }
  };

  return <section className="wd-experts" data-testid="workdsh-experts">
    <style>{expertsCss + expertsMarketCss + cardSkeletonCss + tongyunTagScrollCss + tongyunTagSingleCss + queryOverlayCss + expertDependencyDialogCss}</style>
    <header className="cap-header">
      <button className="nav-toggle" onClick={toggleNavigation} aria-label="切换导航">导航</button>
      {capabilityTabs.map(([key, label]) => {
        const active = key === 'experts';
        const target = capabilityKey[key];
        const enabled = active || (target !== undefined && hasCapability(target));
        return <button key={key} className={`cap-tab ${active ? 'active' : ''}`} disabled={!enabled}
          aria-current={active ? 'page' : undefined}
          onClick={() => { if (!active && target) openCapability(target); }}>{icon(key)}{label}</button>;
      })}
      <Input ref={search} className="search" aria-label="搜索专家"
        placeholder={view === 'mine'
          ? `搜索我创建的${kindLabel}`
          : libraryTab === 'created' ? `搜索我创建的${kindLabel}`
            : libraryTab === 'applications'
              ? (applyKind === 'listing' ? '搜索我的上架申请' : '搜索我的资产申请')
              : libraryTab === 'market' ? `搜索${kindLabel}市场`
                : `搜索我的${kindLabel}`}
        value={query}
        onChange={event => setQuery(event.currentTarget.value)} />
      <Button className="refresh" onClick={refresh} disabled={busy}>刷新列表</Button>
      {/* 「导入」入口暂时下线（自建/导入后续按产品方案统一处理）。
          恢复方式：取消下面一行的注释即可；ImportExpertModal 与 importOpen 状态均保留未删。 */}
      {/* {view !== 'applications' && <Button onClick={() => setImportOpen(true)}>导入</Button>} */}
      {/* 上架与创建各按专家/专家团拆成独立按钮，不再依赖当前筛选的类型。 */}
      <Button variant="primary" className="mine-toggle" disabled={acting} onClick={() => openListingApply('agent')}>上架专家</Button>
      <Button variant="primary" className="mine-toggle" disabled={acting} onClick={() => openListingApply('team')}>上架专家团</Button>
      <Button variant="primary" className="mine-toggle" disabled={acting} onClick={() => void createExpert('agent')}>创建专家</Button>
      <Button variant="primary" className="mine-toggle" disabled={acting} onClick={() => void createExpert('team')}>创建专家团</Button>
      {/* 验收对比入口「我的专家」已下线（本地入口统一走下方「我的 / 市场」二级 tab）。
          恢复方式：取消本段注释，同时恢复 ExpertsPanel 里的 mineCount 状态和 loadMineCount 中的 setMineCount 调用。
      <Button className={`mine-toggle ${view === 'mine' ? 'active' : ''}`} aria-pressed={view === 'mine'}
        onClick={() => { setView('mine'); setQuery(''); }}>我的专家 {mineCount}</Button>
      */}
    </header>

    {view !== 'center' && <Button variant="ghost" size="sm" className="back-center" onClick={() => { setView('center'); setLibraryTab('mine'); setQuery(''); setStateFilter('all'); }}>‹ 全部专家</Button>}
    <div className={`section-head${view === 'center' ? ' has-tabs' : ''}`}>
      <nav className="work-types" aria-label={view === 'mine' ? '我的作品类型' : '专家中心类型'}>{([['agent', '专家'], ['team', '专家团']] as const).map(([type, label]) => <button key={type} className={kind === type ? 'active' : ''} aria-pressed={kind === type} onClick={() => { setKind(type); setQuery(''); }}>{label}{view === 'mine' && <span>{typeCounts[type]}</span>}</button>)}</nav>
    </div>
    {/* 二级页签与技能页同构：我的 / 我的创建 / 我的申请 / 市场。 */}
    {view === 'center' && <nav className="source-tabs" aria-label={`${kindLabel}来源`}>
      <button className={libraryTab === 'mine' ? 'active' : ''} aria-current={libraryTab === 'mine' ? 'page' : undefined}
        onClick={() => { setLibraryTab('mine'); setQuery(''); setStateFilter('all'); }}>我的{kindLabel}<i>{typeCounts[kind] ?? 0}</i></button>
      <button className={libraryTab === 'created' ? 'active' : ''} aria-current={libraryTab === 'created' ? 'page' : undefined}
        onClick={() => { setLibraryTab('created'); setQuery(''); }}>我的创建{listingTotals[kind] !== undefined ? <i title={`当前账号上架创建的${kindLabel}`}>{listingTotals[kind]}</i> : null}</button>
      <button className={libraryTab === 'applications' ? 'active' : ''} aria-current={libraryTab === 'applications' ? 'page' : undefined}
        onClick={() => { setLibraryTab('applications'); setApplyKind('listing'); setQuery(''); void loadAssetIndex(); }}>我的申请{(listingTotals[kind] !== undefined || assetApplyTotals[kind] !== undefined) ? <i title="上架申请与资产授权申请合计">{(listingTotals[kind] ?? 0) + (assetApplyTotals[kind] ?? 0)}</i> : null}</button>
      <button className={libraryTab === 'market' ? 'active' : ''} aria-current={libraryTab === 'market' ? 'page' : undefined}
        onClick={() => { setLibraryTab('market'); setQuery(''); }}>{kindLabel}市场{marketTotals[kind] !== undefined ? <i>{marketTotals[kind]}</i> : null}</button>
    </nav>}

    {view === 'center' && libraryTab === 'applications' ? <nav className="source-tabs mine-subtabs" aria-label="申请类型">
      <button type="button" className={applyKind === 'listing' ? 'active' : ''} aria-current={applyKind === 'listing' ? 'page' : undefined}
        onClick={() => { setApplyKind('listing'); setQuery(''); }}>上架申请{listingTotals[kind] !== undefined ? <i>{listingTotals[kind]}</i> : null}</button>
      <button type="button" className={applyKind === 'asset' ? 'active' : ''} aria-current={applyKind === 'asset' ? 'page' : undefined}
        onClick={() => { setApplyKind('asset'); setQuery(''); void loadAssetIndex(); }}>资产申请{assetApplyTotals[kind] !== undefined ? <i>{assetApplyTotals[kind]}</i> : null}</button>
    </nav> : null}

    {/* 「我的专家 / 我的专家团」都不再显示状态筛选行（全部/草稿/已发布/已停用/已归档）。 */}

    {/* 资产申请：审批状态筛选（与技能同款 listing-toolbar）。 */}
    {view === 'center' && libraryTab === 'applications' && applyKind === 'asset' ? <div className="listing-toolbar">
      <div className="listing-status-filter">
        <span>审批状态</span>
        <div className="scene-select">
          <button type="button" className={`scene-trigger${assetStatusFilterOpen ? ' open' : ''}`} aria-label="资产申请审批状态" aria-haspopup="listbox" aria-expanded={assetStatusFilterOpen}
            onClick={() => setAssetStatusFilterOpen(value => !value)}>
            <span>{ASSET_APPLY_STATUS_OPTIONS.find(option => option.value === assetApplyStatus)?.label ?? '全部'}</span>
            <Icon name="chevron" size={14} />
          </button>
          {assetStatusFilterOpen ? <div className="scene-panel" role="listbox" aria-label="资产申请审批状态">
            {ASSET_APPLY_STATUS_OPTIONS.map(option => <button type="button" role="option" aria-selected={assetApplyStatus === option.value} className={`scene-option${assetApplyStatus === option.value ? ' selected' : ''}`} key={option.value || 'all'} onClick={() => { setAssetApplyStatus(option.value); setAssetStatusFilterOpen(false); }}>{option.label}</button>)}
          </div> : null}
        </div>
      </div>
    </div> : null}

    {/* 我的 / 我的创建：是否内置 + 业务场景（与技能同构）；市场筛选在 RemoteExperts 内。 */}
    {view === 'center' && (libraryTab === 'mine' || libraryTab === 'created') ? <div className="skill-filters">
      <div className="filter-group"><span className="filter-label">是否内置：</span>
        <CategoryBar label="是否内置" categories={EXPERT_BUILTIN_OPTIONS}
          values={builtinFilter === undefined ? [] : [builtinFilter ? EXPERT_BUILTIN_OPTIONS[0] : EXPERT_BUILTIN_OPTIONS[1]]}
          onChange={next => setBuiltinFilter(next.length ? next[next.length - 1] === EXPERT_BUILTIN_OPTIONS[0] : undefined)} />
      </div>
      {(libraryTab === 'created' ? createdScenes : libraryScenes).length > 0
        ? <div className="filter-group scenes-filter"><span className="filter-label">业务场景：</span>
          <CategoryBar
            label="业务场景"
            categories={libraryTab === 'created' ? createdScenes : libraryScenes}
            values={sceneFilter}
            onChange={next => setSceneFilter(next)}
          />
        </div>
        : null}
    </div> : null}

    {notice && <div className={`notice ${notice.kind}`} role="status"><div className="notice-body"><span>{notice.text}</span></div><Button onClick={() => setNotice(undefined)} aria-label="关闭提示">×</Button></div>}
    {/* 中心页：我的＝本机；我的创建/我的申请＝上架台账；市场＝后台目录。 */}
    {view === 'center'
      ? libraryTab === 'market'
        ? <RemoteExperts management={management} kind={kind} keyword={debounced} onChanged={refreshAll} reloadKey={remoteReload}
          onTotal={total => setMarketTotals(current => ({ ...current, [kind]: total }))}
          onOpenInstalled={(expertId, remote) => { setDetailId(expertId); setDetailRemote(remote); }} />
        : libraryTab === 'created'
          ? <MyApplications
              management={management}
              kind={kind}
              keyword={debounced}
              mode="created"
              builtin={builtinFilter}
              scenes={sceneFilter}
              sceneOptions={createdSceneOptions}
              reloadKey={remoteReload}
              onTotal={total => setListingTotals(current => (current[kind] === total ? current : { ...current, [kind]: total }))}
              onScenes={mergeCreatedScenes}
              isInstalled={listingInstalled}
              onEdit={editListing}
              onInstall={installFromListing}
              onUninstall={uninstallFromListing}
              installingId={listingInstallingId}
              actionBusy={acting || Boolean(listingInstallingId)}
            />
        : libraryTab === 'applications' && applyKind === 'listing'
          ? <MyApplications
              management={management}
              kind={kind}
              keyword={debounced}
              mode="applications"
              reloadKey={remoteReload}
              onTotal={total => setListingTotals(current => (current[kind] === total ? current : { ...current, [kind]: total }))}
              isInstalled={listingInstalled}
              onEdit={editListing}
              onInstall={installFromListing}
              onUninstall={uninstallFromListing}
              installingId={listingInstallingId}
              actionBusy={acting || Boolean(listingInstallingId)}
            />
        : libraryTab === 'applications' && applyKind === 'asset'
          ? <>
            <div role="status" aria-live="polite" className={error ? 'error counts' : 'counts'}>
              {assetIndexBusy && !assetApplications.length
                ? '正在读取…'
                : error || `共 ${assetApplyTotals[kind] ?? assetIndex.length} 条资产申请 · 当前显示 ${assetApplications.length} 条`}
            </div>
            {assetApplications.length ? <div className="grid">{assetApplications.map(item => {
              const status = item.applyStatus;
              const pending = status === 'pending';
              const installed = installationsByRemote.has(`${item.expertType}-${item.remoteId}`);
              const installing = listingInstallingId === item.remoteId;
              const statusLabel = status === 'pending' ? '待审批' : status === 'approved' ? '已通过' : status === 'rejected' ? '已驳回' : EXPERT_APPLY_LABEL[status];
              const sceneText = item.scenes.map(scene => scene.label).filter(Boolean).join(' · ');
              return <article className={`card local-card expert-library-card${installing ? ' is-installing' : ''}`} key={`${item.expertType}-${item.remoteId}`}>
                <div className="card-top">
                  <div className="card-open">
                    <span className="avatar" aria-hidden>{item.name.trim().charAt(0) || '专'}</span>
                    <span className="card-title">
                      <strong title={item.name}>{item.name}</strong>
                      <span className="card-meta">{item.sourceNodeList.join(' · ') || kindLabel}</span>
                    </span>
                  </div>
                </div>
                {sceneText ? <small className="skill-scene" title={sceneText}>{sceneText}</small> : null}
                <p className="desc">{item.capability || item.description || <span className="muted">（暂无简介）</span>}</p>
                <div className="market-card-foot">
                  <div className="market-card-tags">
                    {item.version ? <TongyunTagSingle>{formatTagVersion(item.version)}</TongyunTagSingle> : null}
                    <TongyunTagSingle tone={applyStatusTone(status)}>{statusLabel}</TongyunTagSingle>
                    <TongyunTagSingle auth={item.authorized}>{item.authorized ? '已授权' : '未授权'}</TongyunTagSingle>
                  </div>
                  <div className="market-card-actions">
                    {item.authorized
                      ? (!installed
                        ? (installing
                          ? <span className="plus installing" role="status" aria-label={`正在安装 ${item.name}`}><i className="spinner" /></span>
                          : <button type="button" className="market-action primary" aria-label={`安装${kindLabel} ${item.name}`} disabled={acting || Boolean(listingInstallingId)} onClick={() => void installFromAsset(item)}>安装</button>)
                        : <button type="button" className="market-action danger" aria-label={`卸载${kindLabel} ${item.name}`} disabled={acting || Boolean(listingInstallingId)} onClick={() => uninstallFromAsset(item)}>卸载</button>)
                      : (pending
                        ? <button type="button" className="market-action danger" disabled={authBusy} onClick={() => openRemoteAuthApply('withdraw', item)}>撤回</button>
                        : status === 'rejected' || status === 'approved'
                          ? <button type="button" className="market-action primary" disabled={authBusy} onClick={() => openRemoteAuthApply('apply', item)}>再次申请</button>
                          : null)}
                  </div>
                </div>
                {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${item.name}`}><i className="install-bar-fill" /></div> : null}
              </article>;
            })}</div>
              : (!assetIndexBusy
                ? <div className="empty">
                  <strong>{debounced || assetApplyStatus ? '没有匹配的资产申请' : '还没有资产申请'}</strong>
                  <span className="empty-text muted">{debounced || assetApplyStatus ? '换个关键词或审批状态再试。' : `在${kindLabel}市场对未授权条目发起授权申请后，记录会出现在这里。`}</span>
                </div>
                : null)}
          </>
        : <>
    <div className="expert-content">
    <div role="status" aria-live="polite" className={error ? 'error counts' : 'counts'}>
      {busy && !items.length
        ? `正在读取我的${kindLabel}…`
        : error || `当前显示 ${libraryItems.length} 个${kindLabel}${debounced ? `（搜索“${debounced}”）` : ''}`}
    </div>

    {!busy && !error && !libraryItems.length
      ? <div className="empty"><span className="empty-text">{debounced || builtinFilter !== undefined || sceneFilter.length ? `没有找到与查询条件匹配的${kindLabel}` : `暂无${kindLabel}数据`}</span></div>
      : null}

    {libraryItems.length
      ? <div className="grid">{libraryItems.map(summary => {
          const readiness = READINESS[summary.readiness] ?? READINESS.unknown;
          const draft = isDraft(summary);
          const state = assetStateOf(summary);
          const legacy = isLegacyLocal(summary);
          const blocked = state !== undefined;
          const authBlocked = summary.authState === 'revoked' || summary.authState === 'unauthorized';
          const usable = summary.canUse && !blocked && !legacy && !draft && summary.availability === 'enabled' && summary.readiness === 'ready';
          const sceneText = (summary.bizScene ?? []).join(' · ');
          const applyStatus = summary.applyStatus ?? 'none';
          // 被撤权/未授权才展示申请入口；申请中显示取消申请。
          const applicable = authBlocked && applyStatus !== 'pending' && Boolean(summary.assetId);
          const cancelable = authBlocked && applyStatus === 'pending' && Boolean(summary.assetId);
          return <article className={`card expert-library-card ${draft ? 'draft' : ''} ${summary.availability !== 'enabled' || blocked || legacy ? 'unavailable' : ''} ${actionMenu === summary.id ? 'menu-open' : ''}`} key={summary.id}>
            <div className="card-top">
              <button className="card-open" aria-label={`查看${kindLabel} ${displayNameOf(summary)}`} onClick={() => setDetailId(summary.id)}>
                <Avatar summary={summary} />
                <span className="card-title">
                  <strong title={displayNameOf(summary)}>{displayNameOf(summary)}</strong>
                  {/* 来源节点来自安装清单：本地自建专家没有就不展示，不拿默认值硬凑。 */}
                  {summary.sourceNode ? <span className="card-meta" title={summary.sourceNode}>{summary.sourceNode}</span> : null}
                </span>
              </button>
              {/* 市场安装的条目底部已有召唤/卸载，不再重复「…」菜单；本地自建/草稿的编辑、复制、导出、删除仍只能从这里进入。 */}
              {summary.canManage && !summary.installedFromCatalog && <div className="card-actions">
                <Button variant="ghost" size="sm" className="more-button" aria-label={`管理专家 ${summary.name}`} aria-haspopup="menu" aria-expanded={actionMenu === summary.id}
                  onClick={() => setActionMenu(current => (current === summary.id ? undefined : summary.id))}>•••</Button>
                {actionMenu === summary.id && <div className="card-menu" role="menu">
                    {draft
                      ? <button role="menuitem" onClick={() => { setActionMenu(undefined); void editInConversation(summary.id); }}>继续编辑</button>
                      : !legacy && <button role="menuitem" disabled={!usable || acting || summary.executionBlocked !== undefined}
                          title={summary.executionBlocked === 'approval-required' ? '需上架审核并安装后才能召唤' : undefined}
                          onClick={() => { setActionMenu(undefined); void runSummon(summary.id, summary.publishedRevisionRef?.revisionId, undefined); }}>召唤专家</button>}
                    {!legacy && summary.canEdit && !draft && <button role="menuitem" onClick={() => { setActionMenu(undefined); void editInConversation(summary.id); }}>编辑</button>}
                    {!legacy && <button role="menuitem" disabled={acting} onClick={() => { setActionMenu(undefined); void copyToMine(summary); }}>复制到我的专家</button>}
                    <button role="menuitem" disabled={acting} onClick={() => { setActionMenu(undefined); void exportExpert(summary); }}>导出</button>
                    <button className="danger" role="menuitem" disabled={acting} onClick={() => { setActionMenu(undefined); deleteLocalById(summary.id, summary.name); }}>删除</button>
                </div>}
              </div>}
            </div>
            {sceneText ? <small className="skill-scene" title={sceneText}>{sceneText}</small> : null}
            {/* 简介统一读后台「专家说明」（capability）；本地自建记录没有该字段，退回自建简介。 */}
            <p className="desc">{summary.capability || (!summary.installedFromCatalog ? summary.description : '') || <span className="muted">（暂无简介）</span>}</p>
            {state?.reason ? <p className="auth-reason">{state.reason}</p> : null}
            {(summary.tags ?? []).length ? <TongyunTagScrollRow tags={summary.tags ?? []} /> : null}
            <div className="market-card-foot">
              <div className="market-card-tags">
                {/* 参考本地技能：展示内置状态；授权/完整性异常时补充异常与申请状态。 */}
                <TongyunTagSingle tone={summary.builtin ? 'gray' : 'cyan'}>{summary.builtin ? '内置' : '非内置'}</TongyunTagSingle>
                {/* 只保留异常态；正常（可用）不再出标签。 */}
                {!draft && summary.readiness !== 'ready' && <span className={`badge ${readiness.cls}`}>{readiness.label}</span>}
                {state ? <StateTag state={state} /> : null}
                {expiryNoticeOf(summary.expiresAt) ? <span className="tag tag-muted">{expiryNoticeOf(summary.expiresAt)}</span> : null}
                {legacy ? <TongyunTagSingle auth={false}>本地自建（不受支持）</TongyunTagSingle> : null}
                {authBlocked ? <TongyunTagSingle tone={applyStatusTone(applyStatus)}>{EXPERT_APPLY_LABEL[applyStatus]}</TongyunTagSingle> : null}
              </div>
              <div className="market-card-actions">
                {/* 操作与本地技能一致：可召唤时给主按钮；无权限时给申请入口；市场安装的可卸载。 */}
                {usable && !blocked ? <button type="button" className="market-action primary" disabled={acting || summary.executionBlocked !== undefined}
                  title={summary.executionBlocked === 'approval-required' ? '需上架审核并安装后才能召唤' : undefined}
                  onClick={() => void runSummon(summary.id, summary.publishedRevisionRef?.revisionId, undefined)}>召唤</button> : null}
                {applicable ? <button type="button" className="market-action primary" disabled={authBusy}
                  onClick={() => openAuthApply('apply', summary)}>申请</button> : null}
                {cancelable ? <button type="button" className="market-action primary" disabled={authBusy}
                  onClick={() => openAuthApply('withdraw', summary)}>取消申请</button> : null}
                {!summary.installedFromCatalog ? <button type="button" className="market-action primary" disabled={acting}
                  onClick={() => setListingTarget({ expertType: summary.expertType === 'team' ? 'team' : 'agent', expertId: summary.id })}>申请上架</button> : null}
                {summary.installedFromCatalog && summary.canManage ? <button type="button" className="market-action danger" disabled={acting}
                  onClick={() => uninstallById(summary.id, summary.name)}>卸载</button> : null}
              </div>
            </div>
          </article>;
        })}</div>
      : null}
    {skeletonVisible ? <div className="grid" role="status" aria-label={`正在读取我的${kindLabel}…`}><CardSkeleton variant="avatar" count={12} /></div> : null}
    {overlayVisible ? <QueryOverlay /> : null}
    </div>

    {nextCursor && !busy && <div className="empty-actions" style={{ justifyContent: 'center', marginTop: 18 }}>
      <Button disabled={loadingMore} onClick={() => void load(nextCursor)}>{loadingMore ? '正在加载…' : '加载更多'}</Button>
    </div>}
      </>
      : <>
    <div className="expert-content">
    <div role="status" aria-live="polite" className={error ? 'error counts' : 'counts'}>
      {busy && !items.length
        ? '正在读取专家目录…'
        : error || `当前显示 ${visible.length} 个${kindLabel}${debounced ? `（搜索“${debounced}”）` : ''}`}
    </div>

    {!busy && !error && !visible.length
      ? <div className="empty"><span className="empty-text">{debounced ? `没有找到与查询条件匹配的${kindLabel}` : `暂无${kindLabel}数据`}</span></div>
      : null}

    {visible.length
      ? <div className="grid">{visible.map(summary => {
          const readiness = READINESS[summary.readiness] ?? READINESS.unknown;
          const draft = isDraft(summary);
          const state = assetStateOf(summary);
          const legacy = isLegacyLocal(summary);
          const blocked = state !== undefined;
          const usable = summary.canUse && !blocked && !legacy && !draft && summary.availability === 'enabled' && summary.readiness === 'ready';
          return <article className={`card ${draft ? 'draft' : ''} ${summary.availability !== 'enabled' || blocked || legacy ? 'unavailable' : ''} ${actionMenu === summary.id ? 'menu-open' : ''}`} key={summary.id}>
            <div className="card-top">
              <button className="card-open" aria-label={`查看专家 ${displayNameOf(summary)}`} onClick={() => setDetailId(summary.id)}>
                <Avatar summary={summary} />
                <span className="card-title"><strong title={displayNameOf(summary)}>{displayNameOf(summary)}</strong>
                  <span className="card-meta">{summary.profession || (summary.expertType === 'team' ? '专家团' : '专家')}{view === 'mine' && <span> · {stateLabel(summary)}</span>}</span></span>
              </button>
              {/* 市场安装的条目底部已有召唤/卸载，不再重复「…」菜单；本地自建/草稿的编辑、复制、导出、删除仍只能从这里进入。 */}
              {summary.canManage && !summary.installedFromCatalog && <div className="card-actions">
                <Button variant="ghost" size="sm" className="more-button" aria-label={`管理专家 ${summary.name}`} aria-haspopup="menu" aria-expanded={actionMenu === summary.id}
                  onClick={() => setActionMenu(current => (current === summary.id ? undefined : summary.id))}>•••</Button>
                {actionMenu === summary.id && <div className="card-menu" role="menu">
                    {draft
                      ? <button role="menuitem" onClick={() => { setActionMenu(undefined); void editInConversation(summary.id); }}>继续编辑</button>
                      : !legacy && <button role="menuitem" disabled={!usable || acting || summary.executionBlocked !== undefined}
                          title={summary.executionBlocked === 'approval-required' ? '需上架审核并安装后才能召唤' : undefined}
                          onClick={() => { setActionMenu(undefined); void runSummon(summary.id, summary.publishedRevisionRef?.revisionId, undefined); }}>召唤专家</button>}
                    {!legacy && summary.canEdit && !draft && <button role="menuitem" onClick={() => { setActionMenu(undefined); void editInConversation(summary.id); }}>编辑</button>}
                    {!legacy && <button role="menuitem" disabled={acting} onClick={() => { setActionMenu(undefined); void copyToMine(summary); }}>复制到我的专家</button>}
                    <button role="menuitem" disabled={acting} onClick={() => { setActionMenu(undefined); void exportExpert(summary); }}>导出</button>
                    <button className="danger" role="menuitem" disabled={acting} onClick={() => { setActionMenu(undefined); deleteLocalById(summary.id, summary.name); }}>删除</button>
                </div>}
              </div>}
            </div>
            {/* 简介统一读后台「专家说明」（capability）；本地自建记录没有该字段，退回自建简介。 */}
            <p className="desc">{summary.capability || (!summary.installedFromCatalog ? summary.description : '') || <span className="muted">（暂无简介）</span>}</p>
            {state?.reason ? <p className="auth-reason">{state.reason}</p> : null}
            <div className="domain-tags">{(summary.tags ?? []).slice(0, 3).map(tag => <span key={tag}>{tag}</span>)}</div>
            <div className="card-foot">
              <span className="badge">{summary.expertType === 'team' ? '专家团' : '专家'}</span>
              {!draft && summary.readiness !== 'ready' && <span className={`badge ${readiness.cls}`}>{readiness.label}</span>}
              {draft && <span className="badge">未发布</span>}
              {summary.executionBlocked === 'approval-required' && <span className="badge warn">需上架审核</span>}
              {state ? <StateTag state={state} /> : null}
              {expiryNoticeOf(summary.expiresAt) ? <span className="tag tag-muted">{expiryNoticeOf(summary.expiresAt)}</span> : null}
              {legacy ? <TongyunTagSingle auth={false}>本地自建（不受支持）</TongyunTagSingle> : null}
              {summary.origin === 'default' && <span className="badge">默认</span>}
            </div>
          </article>;
        })}</div>
      : null}
    {skeletonVisible ? <div className="grid" role="status" aria-label="正在读取专家目录…"><CardSkeleton variant="avatar" count={12} /></div> : null}
    {overlayVisible ? <QueryOverlay /> : null}
    </div>

    {nextCursor && !busy && <div className="empty-actions" style={{ justifyContent: 'center', marginTop: 18 }}>
      <Button disabled={loadingMore} onClick={() => void load(nextCursor)}>{loadingMore ? '正在加载…' : '加载更多'}</Button>
    </div>}
      </>}

    <Modal open={Boolean(detailId)} label={detailId ? '专家详情' : '专家详情'} className="expert-dialog" onClose={() => { setDetailId(undefined); setDetailRemote(undefined); }}>
      {detailId && <ExpertDetailModal expertId={detailId} management={management} acting={acting}
        onUninstall={detailRemote
          ? () => uninstallInstalled({ ...detailRemote, name: items.find(item => item.id === detailId)?.name })
          : installations.has(detailId) ? () => uninstallById(detailId, items.find(item => item.id === detailId)?.name) : undefined}
        onSubmitListing={undefined}
        onDelete={installations.has(detailId) ? undefined : () => deleteLocalById(detailId, items.find(item => item.id === detailId)?.name)}
        onClose={() => { setDetailId(undefined); setDetailRemote(undefined); }}
        onSummon={(expertId, revisionId, draftText) => void runSummon(expertId, revisionId, draftText)}
        onEditTask={id => void editInConversation(id)}
        onEditDraft={id => { setDetailId(undefined); setEditorId(id); }}
        onCopy={async (expertId, revisionId) => {
          setActing(true);
          try { const draft = await management.copy(expertId, revisionId, management.newOperationId('copy')); setDetailId(undefined); refreshAll(); setEditorId(draft.expertId); }
          catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
        }}
        onAvailability={async (expertId, availability) => {
          setActing(true);
          try { await management.setAvailability(expertId, availability, management.newOperationId('availability')); setDetailId(undefined); refreshAll(); }
          catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
        }}
        onExport={async expertId => {
          setActing(true);
          try { const result = await management.downloadExport(expertId, undefined); setNotice({ kind: 'info', text: `已导出「${result.fileName}」。` }); }
          catch (cause) { setError(messageOf(cause)); } finally { setActing(false); }
        }}
        onChanged={refreshAll} />}
    </Modal>

    {editorId && <ExpertDraftEditor expertId={editorId} management={management}
      onClose={closeEditor}
      onSaved={refreshAll}
      onPublished={() => { closeEditor(); refreshAll(); }}
      onSummon={(id, revisionId, text) => { closeEditor(); void runSummon(id, revisionId, text); }} />}

    <Modal open={importOpen} label="导入专家" className="import-dialog" onClose={() => setImportOpen(false)}>
      {importOpen && <ImportExpertModal management={management} onClose={() => setImportOpen(false)}
        onImported={id => { setImportOpen(false); refreshAll(); setEditorId(id); }} />}
    </Modal>

    {listingTarget ? <ExpertListingModal
      expertType={listingTarget.expertType}
      expertId={listingTarget.expertId}
      listingSeed={listingTarget.listingSeed}
      management={management}
      onClose={() => setListingTarget(undefined)}
      onSubmitted={message => {
        setListingTarget(undefined);
        setNotice({ kind: 'info', text: message });
        setView('center');
        setLibraryTab('applications');
        setApplyKind('listing');
        setQuery('');
        setRemoteReload(value => value + 1);
        void loadListingTotals();
      }}
    /> : null}
    <AssetApplyModal
      open={Boolean(authTarget)}
      mode={authTarget?.mode ?? 'apply'}
      assetName={authTarget?.title ?? ''}
      busy={authBusy}
      error={authError}
      onClose={() => { if (!authBusy) { setAuthTarget(undefined); setAuthError(''); } }}
      onSubmit={submitAuthApply}
    />
    {/* 我的专家：卸载确认（与专家市场同一套结构、文案与按钮规格）。 */}
    <TongyunConfirmModal
      open={Boolean(pendingUninstall)}
      label="确认卸载专家"
      title={`卸载 ${pendingUninstall?.name ?? '该专家'}？`}
      subtitle="专家及其全部文件将从本机移除，相关会话将无法继续使用该专家。"
      width={560}
      onClose={() => { if (!acting) setPendingUninstall(undefined); }}
      buttons={[
        { text: '取消', tone: 'secondary', disabled: acting, onClick: () => setPendingUninstall(undefined) },
        {
          text: acting ? '卸载中…' : '确认卸载',
          tone: 'danger',
          loading: acting,
          onClick: () => void runUninstall(),
        },
      ]}
    >
      {pendingUninstall && pendingUninstall.boundSessions > 0
        ? <p>该专家已被 {pendingUninstall.boundSessions} 个会话使用，卸载后这些会话将无法继续使用。</p>
        : null}
    </TongyunConfirmModal>

    {/* 我的专家：本地自建的删除确认（deleteExpert 接口，与市场安装的卸载不是同一个接口）。 */}
    <TongyunConfirmModal
      open={Boolean(pendingDelete)}
      label="确认删除专家"
      title={`删除 ${pendingDelete?.name ?? '该专家'}？`}
      subtitle="将删除该专家及其全部本地文件，删除后无法恢复。"
      width={560}
      onClose={() => { if (!acting) setPendingDelete(undefined); }}
      buttons={[
        { text: '取消', tone: 'secondary', disabled: acting, onClick: () => setPendingDelete(undefined) },
        {
          text: acting ? '删除中…' : '确认删除',
          tone: 'danger',
          loading: acting,
          onClick: () => void runDelete(),
        },
      ]}
    />
  </section>;
}
