import { applyStatusTone, Button, CardSkeleton, cardSkeletonCss, formatTagVersion, Icon, Input, QueryOverlay, queryOverlayCss, TongyunConfirmModal, TongyunTagSingle, tongyunTagSingleCss } from 'workdsh-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { ConnectorListingItem, ConnectorListingOptions } from '../listing.js';
import type { ConnectorApplyStatus, MarketCategory, MarketIndexItem, MarketItem } from '../market.js';
import type { ConnectorConfigView, ConnectorInstallTask, ConnectorSummary } from '../shared.js';
import { AssetApplyModal, type AssetApplyMode } from './AssetApplyModal.js';
import type { ConnectorManagementClient } from './management.js';
import { McpListingModal } from './McpListingModal.js';
import { McpOfflineModal } from './McpOfflineModal.js';
import { McpRelistModal } from './McpRelistModal.js';
import { connectorCss, connectorsListingCss } from './styles.js';
import {
  appendConnectorListingList, CONNECTOR_LISTING_PAGE_SIZE, emptyConnectorListingList, startConnectorListingList,
  type ConnectorListingListState,
} from './listing-list.js';
import {
  appendMarketList, emptyMarketList, MARKET_FILL_MAX_PAGES, marketCategoryCodes, marketCategoryText, marketItemsByFilter, marketListQuery,
  needsFill, startMarketList, type MarketListFilter, type MarketListState,
} from './market-list.js';
import { APPLY_LABEL, LocalMcpCard, MarketMcpCard, McpMark } from './components/McpCard.js';
import { BatchBar } from './components/BatchBar.js';
import { CategoryBar } from './components/CategoryBar.js';
import { LocalMcpDetailModal, MarketMcpDetailModal } from './components/McpDetailModal.js';
import { McpFormModal, blankDraft, draftFromConfig, type ConnectorDraft } from './components/McpFormModal.js';

type Injected = {
  toggleNavigation: () => void;
  management: ConnectorManagementClient;
  openCapability: (key: string) => void;
  hasCapability: (key: string) => boolean;
  /** 「去试试」：新建会话、预选该 MCP 并预填提示词（宿主侧实现，见 client.tsx）。 */
  startConnectorTrial: (connectorId: string, title: string) => Promise<void>;
};
type Props = PropsRuntime<'main'> & InjectFace<Injected>;

/** 滚动到距底部这么多像素时自动加载下一页。 */
const MARKET_SCROLL_THRESHOLD = 160;
/** 成功提示的自动消失时间：错误提示不做自动消失，避免用户还没看清就没了。 */
const NOTICE_DURATION_MS = 3_000;
/** 市场关键词防抖：关键词由服务端筛选，等输入停顿这么久再发请求，避免每敲一键打一次后台。 */
const MARKET_QUERY_DEBOUNCE_MS = 250;
/**
 * 本机安装任务的轮询间隔。依赖下载在 Host 侧后台执行，装多久由内网仓库和包体积决定，
 * 这里只负责定期取状态：装完刷新列表，失败把原因留在卡片上，不做时间上的失败判定。
 */
const MARKET_INSTALL_POLL_MS = 5_000;
const capabilityTabs = [['experts', '专家'], ['skills', '技能'], ['connectors', '连接器']] as const;
const capabilityKey: Record<string, string> = { experts: 'workdsh-experts', skills: 'workdsh-skills', connectors: 'workdsh-connectors' };
/** 是否内置筛选：与业务场景胶囊同款，单选，都不选即「全部」。 */
const BUILTIN_OPTIONS = ['内置', '非内置'] as const;
const BUILTIN_YES = BUILTIN_OPTIONS[0];
/** 安装状态是本机判定，只在客户端过滤；授权/申请状态交给服务端。 */
const INSTALL_OPTIONS = ['已安装', '未安装'] as const;
const AUTH_OPTIONS = ['已授权', '未授权'] as const;
const APPLY_OPTIONS: readonly { readonly label: string; readonly value: ConnectorApplyStatus }[] = [
  { label: '未申请', value: 'none' },
  { label: '申请中', value: 'pending' },
  { label: '已通过', value: 'approved' },
  { label: '未通过', value: 'rejected' },
];
/** 资产申请审批状态筛选选项：与 Web「资产申请」同口径。 */
const ASSET_APPLY_STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待审批' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已驳回' },
] as const;

export function ConnectorsPanel({ toggleNavigation, management, openCapability, hasCapability, startConnectorTrial }: Props) {
  const [rows, setRows] = useState<readonly ConnectorSummary[]>([]);
  /** 一级：我的连接器 / 我的创建 / 我的申请 / MCP 市场；「我的申请」内二级：上架申请 / 资产申请。 */
  const [tab, setTab] = useState<'mine' | 'created' | 'applications' | 'market'>('mine');
  const [applyKind, setApplyKind] = useState<'listing' | 'asset'>('listing');
  /** 资产申请审批状态筛选：与 Web「资产申请」同口径；空串＝全部。 */
  const [assetApplyStatus, setAssetApplyStatus] = useState('');
  /** 审批状态筛选浮层：与上架表单 scene-select 同口径。 */
  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  /** 已选分类（多选，数组顺序即用户选择顺序）；空数组等价于「全部」。 */
  const [categories, setCategories] = useState<readonly string[]>([]);
  const [query, setQuery] = useState('');
  /** 是否内置（单选）；undefined 等价于「全部」。 */
  const [builtinFilter, setBuiltinFilter] = useState<boolean>();
  /** 安装状态在本机判定、客户端过滤；授权状态与申请状态下发给服务端。undefined 均等价于「全部」。 */
  const [installFilter, setInstallFilter] = useState<'installed' | 'uninstalled'>();
  const [authFilter, setAuthFilter] = useState<'Y' | 'N'>();
  const [applyFilter, setApplyFilter] = useState<ConnectorApplyStatus>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [batch, setBatch] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [detailId, setDetailId] = useState<string>();
  const [marketDetailId, setMarketDetailId] = useState<string>();
  const [draft, setDraft] = useState<ConnectorDraft>();
  const [confirm, setConfirm] = useState<{ readonly row: ConnectorSummary; readonly mode: 'remove' | 'uninstall' }>();
  const [batchConfirm, setBatchConfirm] = useState(false);
  // 市场：可用性来自宿主绑定，不可用时整条链路（Tab、数据、安装）都不出现。
  const [marketOn, setMarketOn] = useState(false);
  /** 闸门是否生效；默认按开启处理，拉取成功后切换。关闸时后台 isAuthorized 一律按 Y。 */
  const [gateEnforced, setGateEnforced] = useState(true);
  const [marketDict, setMarketDict] = useState<readonly MarketCategory[]>([]);
  const [market, setMarket] = useState<MarketListState>(emptyMarketList);
  // 三种加载状态分开：首次/筛选重置（marketBusy）、滚动加载更多（marketMore）、失败（marketError / marketMoreError）。
  const [marketBusy, setMarketBusy] = useState(false);
  const [marketMore, setMarketMore] = useState(false);
  const [marketError, setMarketError] = useState('');
  const [marketMoreError, setMarketMoreError] = useState('');
  /** 市场条目的本机安装任务：驱动卡片/详情弹窗的安装中、失败与重试，由固定间隔轮询推进。 */
  const [installs, setInstalls] = useState<Record<string, ConnectorInstallTask>>({});
  /**
   * 同步安装（一次请求内完成）的失败原因，按条目 id 就地展示。
   * 授权刚通过但快照未同步、仓库不可达这类失败不产生后台任务，只靠列表上方的横幅很容易被忽略，
   * 因此与技能市场一致：把原因留在条目上，按钮变「重试安装」，用户点一下就是重试。
   */
  const [installFailures, setInstallFailures] = useState<Record<string, string>>({});
  /** 正在等待 market-install 首次响应的条目：任务态回来之前先让卡片进入安装中。 */
  const [installPending, setInstallPending] = useState<string>();
  /** 轮询读取的安装任务快照：轮询器读 ref，避免把 installs 放进依赖数组后每次状态更新都重置计时器。 */
  const installsRef = useRef<Record<string, ConnectorInstallTask>>({});
  /** 正在启停的本地实例 id：启停要拉起或断开 MCP 进程，同样需要逐行加载态。 */
  const [togglingId, setTogglingId] = useState<string>();
  /** 全量授权索引：本地实例按后台编号/市场标识匹配授权与申请状态。 */
  const [marketIndex, setMarketIndex] = useState<readonly MarketIndexItem[]>([]);
  /** 授权申请弹窗占用：申请/取消申请期间禁用按钮。 */
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authTarget, setAuthTarget] = useState<{ readonly assetId: string; readonly title: string; readonly mode: AssetApplyMode }>();
  /** MCP 上架申请弹窗。 */
  const [listingOpen, setListingOpen] = useState(false);
  const [listingSeed, setListingSeed] = useState<ConnectorSummary>();
  const [listingSeedConfig, setListingSeedConfig] = useState<ConnectorConfigView>();
  /** 「我的申请」编辑回显：上架台账条目。 */
  const [listingEcho, setListingEcho] = useState<ConnectorListingItem>();
  const [listingOptions, setListingOptions] = useState<ConnectorListingOptions>();
  const [listingOptionsBusy, setListingOptionsBusy] = useState(false);
  const [listingOptionsError, setListingOptionsError] = useState('');
  /** 我的上架申请台账。 */
  const [applications, setApplications] = useState<ConnectorListingListState>(emptyConnectorListingList);
  const [applicationBusy, setApplicationBusy] = useState(false);
  const [applicationMore, setApplicationMore] = useState(false);
  const [applicationError, setApplicationError] = useState('');
  /** 我的申请：撤回 / 删除 / 下架二次确认与再次上架弹窗。 */
  const [pendingWithdraw, setPendingWithdraw] = useState<ConnectorListingItem>();
  const [pendingDelete, setPendingDelete] = useState<ConnectorListingItem>();
  const [pendingOffline, setPendingOffline] = useState<ConnectorListingItem>();
  const [relistTarget, setRelistTarget] = useState<ConnectorListingItem>();
  const [listingActionBusy, setListingActionBusy] = useState(false);
  const [listingActionError, setListingActionError] = useState('');
  /** 市场条目卸载确认：先定位本机实例，再走市场卸载并上报。 */
  const [marketConfirm, setMarketConfirm] = useState<MarketItem>();
  /** 分类字典的同步快照：发请求时立即读取，避免等待 state 更新。 */
  const dictionaryRef = useRef<readonly MarketCategory[]>([]);
  /** 请求代号：筛选变化时递增，用于丢弃过期响应，避免旧结果覆盖新筛选。 */
  const generationRef = useRef(0);
  /** 关键词防抖计时器：市场关键词由服务端筛选，输入停顿后才发请求。 */
  const queryTimerRef = useRef<number>(undefined);
  /** 我的申请请求代号：筛选变化时丢弃过期响应。 */
  const applicationGenerationRef = useRef(0);

  /** 本地实例分类：安装时落盘的市场分类名称（bizSceneList 文案），多个用「 · 」分隔；自建实例为空。 */
  const categoryOf = useCallback((row: ConnectorSummary) => (row.categories ?? []).join(' · '), []);
  const searchTextOf = (row: ConnectorSummary): string =>
    `${row.title} ${row.description} ${row.serverName} ${categoryOf(row)} ${row.toolNames.join(' ')}`;

  const marketCategories = useMemo(() => marketDict.map(item => item.text), [marketDict]);
  /**
   * 业务场景栏只展示后台字典项：字典是筛选的唯一口径（文案要映射回 value 才能下发 bizScene），
   * 不再追加本地实例里出现、但字典没有的分类，避免出现「选中了却筛不出来」的胶囊。
   */
  const options = marketCategories;
  /** 只保留当前页签仍存在的选中项：切页签或分类字典变化后，失效的选择自动丢弃。 */
  const activeCategories = useMemo(() => categories.filter(name => options.includes(name)), [categories, options]);
  /** 本地实例的 row 快照：安装判定要读最新列表，但不能把它放进回调依赖里反复重建请求。 */
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; }, [rows]);
  /** 已安装判定：本机实例的 originId（市场条目 id）或 serverName（市场 serviceId）。 */
  const isInstalled = useCallback((entry: MarketItem) => rowsRef.current.some(row =>
    row.originId === entry.originId || row.serverName === entry.originId || row.serverName === entry.serverName), []);
  const filter: MarketListFilter = useMemo(() => ({
    categories: activeCategories, keyword: query,
    builtin: builtinFilter, install: installFilter,
    ...(gateEnforced ? { auth: authFilter, apply: applyFilter } : {}),
  }), [activeCategories, query, builtinFilter, installFilter, authFilter, applyFilter, gateEnforced]);

  /** `silent`：后台重拉（如回到窗口），不切到骨架屏，避免列表闪一下。 */
  const refresh = useCallback(async (silent = false) => {
    if (!silent) setBusy(true);
    setError('');
    try {
      // 闸门开关可能刚在后台变更：列表与按钮按新状态渲染。
      try { setGateEnforced((await management.assetGateState()).enforced); } catch { /* 保持开启态 */ }
      setRows(await management.list());
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取连接器失败。');
      return false;
    } finally {
      if (!silent) setBusy(false);
    }
  }, [management]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // 关闸后授权类筛选立即失效并清空已选值，避免继续用旧条件过滤服务端结果。
  useEffect(() => {
    if (gateEnforced) return;
    setAuthFilter(undefined);
    setApplyFilter(undefined);
  }, [gateEnforced]);
  // 成功提示 3 秒后自动消失；错误提示保持显示，直到下一次操作把它清掉。
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), NOTICE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  // 面板卸载时取消还没发出的关键词请求。
  useEffect(() => () => window.clearTimeout(queryTimerRef.current), []);

  /**
   * 用户经常在外部改动 MCP 配置或安装目录：回到应用窗口时静默重拉本地列表，
   * 让「文件已被修改 / 已缺失」这类状态立即显示在卡片上。5 秒内的连续聚焦只刷新一次。
   */
  useEffect(() => {
    let last = 0;
    const reload = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < 5_000) return;
      last = Date.now();
      void refresh(true);
    };
    window.addEventListener('focus', reload);
    document.addEventListener('visibilitychange', reload);
    return () => { window.removeEventListener('focus', reload); document.removeEventListener('visibilitychange', reload); };
  }, [refresh]);

  /** 首屏与筛选变化：分类与关键词都交给服务端，一律从第 1 页重新取，并用新结果替换旧列表。 */
  const loadMarket = useCallback(async (next: MarketListFilter) => {
    const generation = ++generationRef.current;
    setMarketBusy(true);
    setMarketError('');
    setMarketMoreError('');
    // 重置会作废进行中的「加载更多」（它的 finally 因代号不匹配不会再清标志）。
    setMarketMore(false);
    try {
      // 分类字典是静态参考数据：首次取到后常驻，后续刷新与筛选不再重复请求。
      const dictionary = dictionaryRef.current.length ? dictionaryRef.current : await management.marketCategories();
      let listed = startMarketList(await management.marketList(marketListQuery(next, 1, dictionary)));
      // 是否内置与安装状态是客户端过滤：可见条目不足一页时继续向后取，避免结果只剩零星几条或空白。
      for (let fetched = 1; needsFill(listed.items, next, isInstalled) && listed.hasMore && fetched < MARKET_FILL_MAX_PAGES; fetched++) {
        if (generationRef.current !== generation) return;
        listed = appendMarketList(listed, await management.marketList(marketListQuery(next, listed.page + 1, dictionary)));
      }
      if (generationRef.current !== generation) return;
      if (!dictionaryRef.current.length) {
        dictionaryRef.current = dictionary;
        setMarketDict(dictionary);
      }
      setMarket(listed);
    } catch (cause) {
      if (generationRef.current !== generation) return;
      setMarketError(cause instanceof Error ? cause.message : '读取 MCP 市场失败。');
    } finally {
      if (generationRef.current === generation) setMarketBusy(false);
    }
  }, [management, isInstalled]);

  useEffect(() => {
    let active = true;
    void (async () => {
      let available = false;
      try {
        available = (await management.marketAvailable()).available;
      } catch {
        available = false;
      }
      if (!active) return;
      setMarketOn(available);
      if (available) await loadMarket({ categories: [], keyword: '' });
    })();
    return () => {
      active = false;
    };
  }, [management, loadMarket]);
  useEffect(() => {
    if (!marketOn && (tab === 'market' || tab === 'applications' || tab === 'created')) setTab('mine');
  }, [marketOn, tab]);

  /**
   * 全量授权索引：本地实例的授权/申请状态只能来自后台索引；
   * 取不到时保持为空，界面退回只显示本机闸门给出的 authState，不伪造授权状态。
   * `force` 为真时绕过宿主索引缓存（切回本地页签、手动刷新、授权提交后）。
   */
  const loadIndex = useCallback(async (force = false) => {
    if (!marketOn) { setMarketIndex([]); return; }
    try { setMarketIndex(await management.marketIndex(force)); }
    catch (cause) { console.error('[workdsh:connectors:market-index]', cause); setMarketIndex([]); }
  }, [management, marketOn]);
  useEffect(() => { void loadIndex(); }, [loadIndex]);

  /** 上架表单字典：节点 / 场景 / 是否公开。后台不可用时保持空，入口照常展示但表单会提示。 */
  const loadListingOptions = useCallback(async () => {
    if (!marketOn) return;
    setListingOptionsBusy(true); setListingOptionsError('');
    try { setListingOptions(await management.listingOptions()); }
    catch (cause) {
      console.error('[workdsh:connectors:listing-options]', cause);
      setListingOptionsError(cause instanceof Error ? cause.message : '读取上架表单字典失败。');
    } finally { setListingOptionsBusy(false); }
  }, [management, marketOn]);
  useEffect(() => { void loadListingOptions(); }, [loadListingOptions]);

  /** 我的创建 / 我的申请首屏与筛选变化：关键词、是否内置、业务场景交给服务端，一律从第 1 页重新取。 */
  const loadApplications = useCallback(async (next: {
    keyword: string;
    builtin?: boolean;
    categories?: readonly string[];
  }) => {
    const generation = ++applicationGenerationRef.current;
    setApplicationBusy(true);
    setApplicationError('');
    setApplicationMore(false);
    try {
      const keyword = next.keyword.trim();
      const dictionary = dictionaryRef.current.length ? dictionaryRef.current : await management.marketCategories();
      if (!dictionaryRef.current.length) {
        dictionaryRef.current = dictionary;
        setMarketDict(dictionary);
      }
      const sceneCodes = marketCategoryCodes(next.categories ?? [], dictionary);
      const listed = await management.listingList({
        page: 1,
        pageSize: CONNECTOR_LISTING_PAGE_SIZE,
        ...(keyword ? { keyword } : {}),
        ...(sceneCodes.length ? { scene: sceneCodes.join(',') } : {}),
        ...(next.builtin === undefined ? {} : { builtin: next.builtin }),
      });
      if (applicationGenerationRef.current !== generation) return;
      setApplications(startConnectorListingList(listed));
    } catch (cause) {
      if (applicationGenerationRef.current !== generation) return;
      console.error('[workdsh:connectors:applications]', cause);
      setApplicationError(cause instanceof Error ? cause.message : '读取上架申请失败。');
    } finally {
      if (applicationGenerationRef.current === generation) setApplicationBusy(false);
    }
  }, [management]);
  useEffect(() => { if (marketOn) void loadApplications({ keyword: '' }); }, [marketOn, loadApplications]);

  const loadMoreApplications = useCallback(async () => {
    if (applicationBusy || applicationMore || !applications.hasMore) return;
    setApplicationMore(true);
    setApplicationError('');
    try {
      const sceneCodes = marketCategoryCodes(activeCategories, dictionaryRef.current);
      const listed = await management.listingList({
        page: applications.page + 1,
        pageSize: CONNECTOR_LISTING_PAGE_SIZE,
        ...(query.trim() ? { keyword: query.trim() } : {}),
        ...(sceneCodes.length ? { scene: sceneCodes.join(',') } : {}),
        ...(builtinFilter === undefined ? {} : { builtin: builtinFilter }),
      });
      setApplications(current => appendConnectorListingList(current, listed));
    } catch (cause) {
      setApplicationError(cause instanceof Error ? cause.message : '加载更多申请失败。');
    } finally { setApplicationMore(false); }
  }, [applicationBusy, applicationMore, applications.hasMore, applications.page, management, query, activeCategories, builtinFilter]);

  // 轮询器读 ref 里的最新任务快照：安装态自身的变化不该重置计时器。
  useEffect(() => {
    installsRef.current = installs;
  }, [installs]);

  /** 取仍在安装中的条目的任务状态：装完刷新本地列表与市场，失败把原因留在卡片上可重试。 */
  const pollInstalls = useCallback(async (originIds: readonly string[]) => {
    let finished = false;
    for (const originId of originIds) {
      let task: ConnectorInstallTask | null = null;
      try {
        task = await management.marketInstallStatus(originId);
      } catch {
        continue;
      }
      if (!task) continue;
      setInstalls(current => ({ ...current, [originId]: task }));
      if (task.state === 'ready') {
        finished = true;
        setNotice(`已从市场安装「${task.title}」。`);
        setMarketDetailId(undefined);
      } else if (task.state === 'failed') {
        setError(`${task.title} 安装失败：${task.message ?? '请重试。'}`);
      }
    }
    if (finished) {
      // 安装完成只同步本机实例；市场卡片由「已安装」推导就地变化，不重拉市场列表。
      await refresh();
      await loadIndex(true);
    }
  }, [management, refresh, loadIndex]);
  const pollRef = useRef(pollInstalls);
  useEffect(() => {
    pollRef.current = pollInstalls;
  }, [pollInstalls]);
  useEffect(() => {
    if (!marketOn) return;
    // 常驻的固定间隔轮询器：没有安装任务时什么都不做，避免按任务增删计时器。
    const timer = window.setInterval(() => {
      const pending = Object.values(installsRef.current).filter(task => task.state === 'installing').map(task => task.originId);
      if (pending.length) void pollRef.current(pending);
    }, MARKET_INSTALL_POLL_MS);
    return () => window.clearInterval(timer);
  }, [marketOn]);

  /** 市场条目上的安装态：等待首次响应或后台任务仍在安装都算「安装中」，失败则带上原因供重试。 */
  const installStateOf = (originId: string): { installing: boolean; failure?: string } => {
    const task = installs[originId];
    if (installPending === originId || task?.state === 'installing') return { installing: true };
    if (task?.state === 'failed') return { installing: false, failure: task.message ?? '安装失败，请重试。' };
    const failure = installFailures[originId];
    return failure === undefined ? { installing: false } : { installing: false, failure };
  };

  /** 清掉某条目留在界面上的安装态与失败原因（任务已是 ready，或条目被卸载）。 */
  const clearInstall = (originId: string) => {
    setInstalls(current => {
      if (!(originId in current)) return current;
      const next = { ...current };
      delete next[originId];
      return next;
    });
    setInstallFailures(current => {
      if (!(originId in current)) return current;
      const next = { ...current };
      delete next[originId];
      return next;
    });
  };

  // 加载更多：滚动接近底部时按当前筛选追加下一页；失败只影响加载更多，不清空已有列表。
  const loadMoreMarket = async () => {
    if (marketBusy || marketMore || !market.hasMore) return;
    const generation = generationRef.current;
    setMarketMore(true);
    setMarketMoreError('');
    try {
      let next = appendMarketList(market, await management.marketList(marketListQuery(filter, market.page + 1, dictionaryRef.current)));
      // 客户端过滤下追加一页仍不满一页时继续补拉，保持滚动加载的连贯。
      for (let fetched = 1; needsFill(next.items, filter, isInstalled) && next.hasMore && fetched < MARKET_FILL_MAX_PAGES; fetched++) {
        if (generationRef.current !== generation) return;
        next = appendMarketList(next, await management.marketList(marketListQuery(filter, next.page + 1, dictionaryRef.current)));
      }
      if (generationRef.current !== generation) return;
      setMarket(next);
    } catch (cause) {
      if (generationRef.current !== generation) return;
      setMarketMoreError(cause instanceof Error ? cause.message : '加载更多 MCP 失败。');
    } finally {
      if (generationRef.current === generation) setMarketMore(false);
    }
  };

  const handleRefresh = async () => {
    setNotice('');
    if (tab === 'created' && marketOn) {
      await Promise.all([refresh(true), loadIndex(true), loadApplications({ keyword: query, builtin: builtinFilter, categories: activeCategories })]);
      setNotice('已刷新我创建的 MCP。');
      return;
    }
    if (await refresh()) setNotice('已重新检测全部本地 MCP 的连接状态。');
  };
  const toggle = async (row: ConnectorSummary, enabled: boolean) => {
    setError('');
    setNotice('');
    // 启停会真正拉起或断开 MCP 进程：只标记这一行，卡片显示加载态，其余行保持可操作。
    setTogglingId(row.id);
    try {
      await management.setEnabled(row.id, enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '连接器启停失败。');
    } finally {
      // 结束前保持加载态，避免开关先跳回旧状态再翻正。
      await refresh();
      setTogglingId(undefined);
    }
  };
  /**
   * 「去试试」：新建一个会话，把该 MCP 勾选进去，并预填一句提示词后打开。
   * 与技能试用同一交互（技能预填的是 `/技能名`，MCP 没有斜杠命令，因此预填自然语言）。
   */
  const trial = async (row: ConnectorSummary) => {
    setError('');
    setNotice('');
    try { await startConnectorTrial(row.id, row.title); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '打开试用会话失败，请重试。'); }
  };
  const edit = async (row: ConnectorSummary) => {
    setError('');
    setNotice('');
    setDetailId(undefined);
    try {
      setDraft(draftFromConfig(await management.config(row.id)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法读取 MCP 配置。');
    }
  };
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError('');
    const input = {
      title: draft.title,
      description: draft.description,
      serverName: draft.serverName,
      transport: draft.transport,
      ...(draft.transport === 'stdio'
        ? {
            command: draft.command,
            args: draft.argsText
              .split('\n')
              .map(value => value.trim())
              .filter(Boolean),
          }
        : {
            url: draft.url,
            ...(draft.authorizationToken.trim() ? { authorizationToken: draft.authorizationToken } : {}),
          }),
    };
    try {
      if (draft.id) await management.update(draft.id, input);
      else await management.create(input);
      const added = draft.id ? undefined : draft.title;
      setDraft(undefined);
      await refresh();
      setNotice(added ? `已添加「${added}」。` : '已保存并重新连接。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存连接器失败。');
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirm) return;
    setBusy(true);
    setError('');
    setNotice('');
    const { row, mode } = confirm;
    try {
      // 卸载走市场接口：先移除本机实例，成功后再上报后台，避免上报成功但本机卸载失败。
      let reported = true;
      if (mode === 'uninstall') reported = (await management.marketUninstall({ originId: row.originId, id: row.id })).reported;
      else await management.remove(row.id);
      // 卸载后条目重新变成「未安装」：清掉遗留的安装态，避免卡片还显示上次的失败原因。
      if (row.originId) clearInstall(row.originId);
      setConfirm(undefined);
      setDetailId(undefined);
      setSelected(current => current.filter(value => value !== row.id));
      await refresh();
      if (mode === 'uninstall') await loadIndex(true);
      if (mode !== 'uninstall') setNotice(`已删除「${row.title}」。`);
      else if (reported) setNotice(`已卸载「${row.title}」并从本机移除。`);
      else setNotice(`已从本机移除「${row.title}」，但市场卸载上报失败，后台记录可能未同步。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除连接器失败。');
      setBusy(false);
    }
  };
  const runBatchRemove = async () => {
    const targets = rows.filter(row => selected.includes(row.id));
    if (!targets.length) return;
    setBusy(true);
    setError('');
    setNotice('');
    const failed: string[] = [];
    for (const row of targets) {
      try {
        await management.remove(row.id);
      } catch (cause) {
        failed.push(`${row.title}（${cause instanceof Error ? cause.message : '删除失败'}）`);
      }
    }
    setBatch(false);
    setSelected([]);
    setBatchConfirm(false);
    await refresh();
    if (failed.length) setError(`${targets.length - failed.length} 项已删除，${failed.length} 项失败：${failed.join('；')}`);
    else setNotice(`已删除 ${targets.length} 个 MCP。`);
  };
  /**
   * 从市场安装。直接执行的条目一次请求就完成（建连后返回 ready）；
   * 需要从内网仓库下载依赖的条目立即返回 installing，之后由轮询推进——
   * 界面不会把一次可能几分钟的装包过程挂在单个请求上。
   */
  const installMarket = async (entry: MarketItem) => {
    setError('');
    setNotice('');
    setInstallPending(entry.originId);
    // 重试时就地清掉上一次的失败原因：成功与否都会在随后重新写入。
    setInstallFailures(current => {
      if (!(entry.originId in current)) return current;
      const next = { ...current };
      delete next[entry.originId];
      return next;
    });
    try {
      const result = await management.marketInstall(entry.originId);
      if (result.state === 'ready' || result.state === 'existing') {
        clearInstall(entry.originId);
        setNotice(result.state === 'existing'
          ? `本机已有「${result.title}」，已标记为「已安装」。`
          : `已从市场安装「${result.title}」。`);
        setMarketDetailId(undefined);
        // 只刷新本机列表：市场条目本身不变，「已安装」状态由本机实例推导，
        // 就地更新卡片即可，不整页重拉市场列表（避免列表闪空、丢失滚动位置）。
        await refresh();
        await loadIndex(true);
      } else {
        // 先落一个安装中态让卡片立刻有反馈；真实状态从下一次轮询开始覆盖它。
        setInstalls(current => ({
          ...current,
          [entry.originId]: {
            originId: entry.originId, serverName: entry.serverName, title: entry.title, state: 'installing',
            startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          },
        }));
      }
    } catch (cause) {
      // 安装是「后台上报 + 本机建连」两段串联：超时或中断时本机可能已经装好，
      // 因此失败提示之外还要同步一次真实状态，避免界面显示"失败"但实例其实已存在。
      // 原因留在该条目上（卡片与详情弹窗都能就地重试），不再只挂列表上方的横幅。
      setInstallFailures(current => ({ ...current, [entry.originId]: cause instanceof Error ? cause.message : '从市场安装失败。' }));
      await refresh();
    } finally {
      setInstallPending(undefined);
    }
  };

  /** 市场页签的刷新入口：重取当前筛选的第一页，并绕过索引缓存。 */
  const handleMarketRefresh = async () => {
    setNotice('');
    await loadMarket(filter);
    await loadIndex(true);
    setNotice('已刷新 MCP 市场。');
  };
  /** 市场卡片上的卸载：按条目 id 定位本机实例，走市场卸载并在本机移除后上报。 */
  const removeMarketEntry = async () => {
    if (!marketConfirm) return;
    const entry = marketConfirm;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { reported } = await management.marketUninstall({ originId: entry.originId });
      clearInstall(entry.originId);
      setMarketConfirm(undefined);
      setMarketDetailId(undefined);
      await refresh();
      await loadIndex(true);
      setNotice(reported
        ? `已卸载「${entry.title}」并从本机移除。`
        : `已从本机移除「${entry.title}」，但市场卸载上报失败，后台记录可能未同步。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '卸载 MCP 失败。');
    } finally {
      setBusy(false);
    }
  };
  /**
   * 授权申请 / 取消申请：桌面弹窗直提。
   *
   * `assetId` 必须是连接器记录里那个后台编号（市场安装时写入的 installManifest.assetId）：
   * 后台按它定位待授权资产，用本地 id、serverName 或市场 serviceId 代替都会申请到错误的对象，
   * 因此取不到编号时直接给出说明，不发请求。
   */
  const openAuthApply = (mode: AssetApplyMode, assetId: string | undefined, title: string) => {
    if (!assetId) {
      setError('该 MCP 没有后台资产编号，无法发起授权申请；请从 MCP 市场重新安装后再试。');
      return;
    }
    setError(''); setNotice(''); setAuthError('');
    setAuthTarget({ assetId, title, mode });
  };
  const submitAuthApply = async (reason: string) => {
    if (!authTarget || authBusy) return;
    setAuthBusy(true); setAuthError('');
    try {
      if (authTarget.mode === 'apply') await management.applyAsset({ assetId: authTarget.assetId, reason });
      else await management.withdrawAsset({ assetId: authTarget.assetId });
      setAuthTarget(undefined);
      setNotice(authTarget.mode === 'apply' ? '授权申请已提交。' : '授权申请已撤回。');
      void loadIndex(true);
      void refresh(true);
      if (tab === 'market' && marketOn) void loadMarket(filter);
    } catch (cause) {
      setAuthError(cause instanceof Error ? cause.message : '授权申请失败，请重试。');
    } finally { setAuthBusy(false); }
  };
  /** 本地实例对应的市场授权条目：后台编号优先，其次市场条目 id、serviceId。 */
  const marketRefOf = (row: ConnectorSummary): MarketIndexItem | undefined => {
    const assetId = row.installManifest?.assetId?.trim();
    if (assetId) {
      const byId = marketIndex.find(item => item.originId.trim() === assetId);
      if (byId) return byId;
    }
    const originId = row.originId?.trim();
    if (originId) {
      const byOrigin = marketIndex.find(item => item.originId === originId);
      if (byOrigin) return byOrigin;
    }
    return marketIndex.find(item => item.serverName === row.serverName || item.serverName === row.marketServiceId);
  };
  /** 本地实例的「是否内置」：索引里有就以索引为准，否则按「没有市场来源」判定。 */
  const builtinOf = (row: ConnectorSummary): boolean => marketRefOf(row)?.builtin ?? !row.originId;
  /**
   * 授权申请用的资产编号：只认后台资产编号。
   *
   * 优先取安装清单里市场安装写入的 `assetId`；旧记录可能只有来源 id（`originId`），
   * 再退回授权索引里的同一个值。本地 id、serverName、marketServiceId 都不是后台编号，
   * 一律不参与，避免把申请投到错误的资产上。
   */
  const authAssetIdOf = (row: ConnectorSummary): string | undefined =>
    row.installManifest?.assetId?.trim() || row.originId?.trim() || marketRefOf(row)?.originId?.trim() || undefined;
  const switchTab = (next: 'mine' | 'created' | 'applications' | 'market') => {
    setTab(next);
    setBatch(false);
    setSelected([]);
    setStatusFilterOpen(false);
    setError('');
    setNotice('');
    window.clearTimeout(queryTimerRef.current);
    if (next === 'market' && marketOn) void loadMarket(filter);
    if (next === 'mine') { void refresh(true); void loadIndex(true); }
    // 「我的创建」只拉 create_by 档案；顺带刷新本机与授权索引，供「我的申请」页签合计用。
    if (next === 'created' && marketOn) {
      void refresh(true);
      void loadIndex(true);
      void loadApplications({ keyword: query, builtin: builtinFilter, categories: activeCategories });
    }
    if (next === 'applications' && marketOn) {
      void loadIndex(true);
      if (applyKind === 'listing') void loadApplications({ keyword: query });
    }
  };
  const switchApplyKind = (next: 'listing' | 'asset') => {
    setApplyKind(next);
    setStatusFilterOpen(false);
    setError('');
    setNotice('');
    window.clearTimeout(queryTimerRef.current);
    if (next === 'listing' && marketOn) void loadApplications({ keyword: query });
    if (next === 'asset' && marketOn) void loadIndex(true);
  };
  /** 「我的连接器」里可发起上架的本机自建：无市场来源；未下发 ownedByMe 时不误清空。 */
  const isListingCandidate = (row: ConnectorSummary): boolean => {
    const source = row.installManifest?.source;
    return !row.originId && source !== 'market' && source !== 'builtin' && row.ownedByMe !== false;
  };
  /** 上架申请：桌面弹窗直提；可空白填写，不必先创建本机 MCP。卡片入口才预填。 */
  const openListingApply = async (seed?: ConnectorSummary) => {
    setError('');
    setNotice('');
    setListingEcho(undefined);
    setListingSeed(seed);
    setListingSeedConfig(undefined);
    if (seed) {
      try { setListingSeedConfig(await management.config(seed.id)); }
      catch { /* 无配置时表单仍可手填 */ }
    }
    if (!listingOptions && !listingOptionsBusy) void loadListingOptions();
    setListingOpen(true);
  };
  /** 编辑上架申请：从「我的申请」卡片回填台账字段。 */
  const openListingEdit = (item: ConnectorListingItem) => {
    setError('');
    setNotice('');
    setListingSeed(undefined);
    setListingSeedConfig(undefined);
    setListingEcho(item);
    if (!listingOptions && !listingOptionsBusy) void loadListingOptions();
    setListingOpen(true);
  };
  const focusApplications = async () => {
    setTab('applications');
    setApplyKind('listing');
    setNotice('上架申请已提交。');
    await loadApplications({ keyword: '' });
  };
  const changeCategory = (next: readonly string[]) => {
    setCategories(next);
    // 分类是明确的一次点击，立即取数；同时作废还在等待中的关键词请求，避免重复请求。
    window.clearTimeout(queryTimerRef.current);
    if (!marketOn) return;
    if (tab === 'market') {
      void loadMarket({ ...filter, categories: next });
      return;
    }
    if (tab === 'created') void loadApplications({ keyword: query, builtin: builtinFilter, categories: next });
  };
  /** 是否内置是单选：胶囊栏只在「选中一个」与「全部」之间切换。 */
  const changeBuiltin = (next: readonly string[]) => {
    const value = next.length ? next[next.length - 1] === BUILTIN_YES : undefined;
    setBuiltinFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (!marketOn) return;
    if (tab === 'created') {
      void loadApplications({ keyword: query, builtin: value, categories: activeCategories });
      return;
    }
    if (tab !== 'market') return;
    // 市场：内置属性是客户端过滤；只有已加载数据不足一页时才需要重新取数。
    if (!needsFill(market.items, { ...filter, builtin: value }, isInstalled) || !market.hasMore) return;
    void loadMarket({ ...filter, builtin: value });
  };
  /** 安装状态：本机判定，只改客户端过滤条件；数据不足一页时补拉。 */
  const changeInstall = (next: readonly string[]) => {
    const label = next[next.length - 1];
    const value = next.length ? (label === INSTALL_OPTIONS[0] ? 'installed' as const : 'uninstalled' as const) : undefined;
    setInstallFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    if (!needsFill(market.items, { ...filter, install: value }, isInstalled) || !market.hasMore) return;
    void loadMarket({ ...filter, install: value });
  };
  /** 授权状态是服务端条件：明确的一次点击，立即从第 1 页重新取数。 */
  const changeAuth = (next: readonly string[]) => {
    const label = next[next.length - 1];
    const value = next.length ? (label === AUTH_OPTIONS[0] ? 'Y' as const : 'N' as const) : undefined;
    setAuthFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    void loadMarket({ ...filter, auth: value });
  };
  /** 申请状态是服务端条件：与授权状态同口径，点击即重新取数。 */
  const changeApply = (next: readonly string[]) => {
    const option = next.length ? APPLY_OPTIONS.find(item => item.label === next[next.length - 1]) : undefined;
    setApplyFilter(option?.value);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    void loadMarket({ ...filter, apply: option?.value });
  };
  const changeQuery = (next: string) => {
    setQuery(next);
    // 「我的连接器 / 资产申请」关键词即时本地过滤；「我的创建」上架档案与市场 /「上架申请」交给服务端。
    if (tab === 'mine' || (tab === 'applications' && applyKind === 'asset')) return;
    window.clearTimeout(queryTimerRef.current);
    queryTimerRef.current = window.setTimeout(() => {
      if (tab === 'market' && marketOn) void loadMarket({ ...filter, keyword: next });
      else if (tab === 'created' && marketOn) void loadApplications({ keyword: next, builtin: builtinFilter, categories: activeCategories });
      else if (tab === 'applications' && applyKind === 'listing' && marketOn) void loadApplications({ keyword: next });
    }, MARKET_QUERY_DEBOUNCE_MS);
  };
  const toggleBatch = () => {
    setBatch(value => !value);
    setSelected([]);
  };
  const toggleSelected = (id: string) =>
    setSelected(current => (current.includes(id) ? current.filter(value => value !== id) : [...current, id]));

  const normalized = query.trim().toLowerCase();
  const matchText = (text: string) => !normalized || text.toLowerCase().includes(normalized);
  const visibleLocal = rows.filter(row =>
    (builtinFilter === undefined || builtinOf(row) === builtinFilter)
    && matchText(searchTextOf(row))
    && (!activeCategories.length || (row.categories ?? []).some(label => activeCategories.includes(label))));
  // 市场不做任何本地过滤，只有「是否内置 / 安装状态」是客户端条件（后台暂未支持 isNzzc 过滤）。
  // 展示数量一律取客户端二次过滤后的真实条数，后台 total 只用于分页判断。
  const marketVisibleItems = marketItemsByFilter(market.items, filter, isInstalled);
  const connected = rows.filter(row => row.enabled && row.state === 'ready').length;
  const detail = rows.find(row => row.id === detailId);
  const marketDetail = marketDetailId ? market.items.find(entry => entry.originId === marketDetailId) : undefined;
  const selectedTitles = rows.filter(row => selected.includes(row.id)).map(row => row.title);
  const searchPlaceholder = tab === 'applications'
    ? (applyKind === 'listing' ? '搜索我的上架申请' : '搜索我的资产申请')
    : tab === 'created'
      ? '搜索我创建的 MCP'
      : '请输入MCP名称搜索...';
  const listingCandidates = rows.filter(isListingCandidate);
  const localList = visibleLocal;
  /**
   * 「我的创建」：只展示当前账号 create_by 的后台档案；是否内置 / 业务场景已由服务端筛选。
   * 本机未入账自建不进此页签。
   */
  const createdListings = applications.items;
  const createdTotal = createdListings.length;
  const createdBusy = applicationBusy;
  /** 资产授权申请总数（不计当前筛选），供「我的申请」一级页签合计。 */
  const assetApplyTotal = marketIndex.filter(item => Boolean(item.applyStatus) && item.applyStatus !== 'none').length;
  const assetApplications = marketIndex.filter(item => {
    if (!item.applyStatus || item.applyStatus === 'none') return false;
    if (assetApplyStatus && item.applyStatus !== assetApplyStatus) return false;
    if (!normalized) return true;
    return `${item.title} ${item.serverName}`.toLowerCase().includes(normalized);
  });
  /** 「我的申请」一级计数：上架申请 + 资产授权申请。 */
  const myApplicationsCount = (applications.total || 0) + assetApplyTotal;
  const applicationVisible = !applicationError && applications.items.length > 0;
  const applicationEmpty = !applicationBusy && !applicationError && applications.items.length === 0;
  const empty = tab === 'mine'
    ? !busy && !localList.length
    : tab === 'market'
      ? !marketBusy && !marketError && !marketVisibleItems.length
      : false;
  /** 是否内置筛选只在后台真的下发了该属性时展示，避免一个永远筛不出结果的胶囊。 */
  const builtinFilterAvailable = tab === 'mine' || tab === 'created' || market.items.some(item => item.builtin !== undefined);
  /** 当前页签的条目统计：与技能市场同款计数行，避免「已加载条数」被误当成总数。 */
  const mineBusy = tab === 'applications' && applyKind === 'listing'
    ? applicationBusy
    : tab === 'created'
      ? createdBusy
      : busy;
  const counts = tab === 'mine'
    ? `共 ${rows.length} 个本机 MCP · 当前显示 ${visibleLocal.length} 个${listingCandidates.length ? ` · 其中 ${listingCandidates.length} 个可申请上架` : ''}`
    : tab === 'created'
      ? `共 ${applications.total || createdListings.length} 条我创建的 · 当前显示 ${createdTotal} 个`
      : tab === 'applications'
        ? (applyKind === 'listing'
          ? `共 ${applications.total} 条上架申请 · 当前显示 ${applications.items.length} 条`
          : `共 ${assetApplications.length} 条资产申请`)
        : `共 ${market.total} 个 MCP · 当前显示 ${marketVisibleItems.length} 个`;
  const countsLine = <div className={error || applicationError ? 'error counts' : notice ? 'notice counts' : 'muted counts'} role="status" aria-live="polite">
    {(tab === 'market' ? marketBusy : mineBusy) ? '正在读取…' : error || notice || counts}
  </div>;
  const LISTING_STATUS_LABEL: Record<string, string> = {
    1: '草稿', 2: '待审批', 3: '已上架', 4: '已驳回', 5: '已下架',
  };
  const statusToneOf = (status: string): 'gray' | 'cyan' | 'green' | 'blue' | 'red' => {
    const value = status.toLowerCase();
    if (/reject|fail|拒绝|未通过|驳回/u.test(value)) return 'red';
    if (/pass|success|通过|已上架|approved/u.test(value)) return 'green';
    if (/草稿|draft/u.test(value)) return 'gray';
    if (/撤销|撤回|取消|下架/u.test(value)) return 'gray';
    if (/pending|审批|待|审核/u.test(value)) return 'blue';
    return 'gray';
  };
  const statusTextOf = (item: ConnectorListingItem) =>
    item.statusText?.trim()
    || LISTING_STATUS_LABEL[String(item.status ?? '')]
    || (item.status ? `状态 ${item.status}` : '未知状态');
  /** 待审批上架申请可撤销（资产 status=2）。 */
  const listingWithdrawable = (item: ConnectorListingItem) => String(item.status ?? '') === '2';
  /** 已驳回：卡片 / 编辑弹窗仅在此状态展示「驳回原因」（与技能同口径）。 */
  const listingRejected = (item: ConnectorListingItem) =>
    String(item.status ?? '') === '4' || /驳回|拒绝|不通过/u.test(item.statusText ?? '');
  /** 草稿 / 已驳回 / 已下架可再次上传、删除、编辑。 */
  const listingRelistable = (item: ConnectorListingItem) => ['1', '4', '5'].includes(String(item.status ?? ''));
  const listingDeletable = listingRelistable;
  const listingEditable = listingRelistable;
  /** 审批通过已上架：可在「我的申请」直接安装到本机。 */
  const listingInstallable = (item: ConnectorListingItem) => String(item.status ?? '') === '3';
  const listingInstalledLocally = (item: ConnectorListingItem) => rows.some(row =>
    row.originId === item.id || (item.serviceId ? row.serverName === item.serviceId : false));
  /** 已上架且本机未安装时可下架；已装需先卸载（对齐市场装卸）。 */
  /** 已上架即可下架；本机已装时与「卸载」并列，不互相遮蔽。 */
  const listingOfflinable = (item: ConnectorListingItem) => listingInstallable(item);
  const marketEntryFromListing = (item: ConnectorListingItem): MarketItem | undefined =>
    market.items.find(entry => entry.originId === item.id)
    ?? (item.serviceId ? market.items.find(entry => entry.serverName === item.serviceId) : undefined);
  const installFromListing = async (item: ConnectorListingItem) => {
    const entry = marketEntryFromListing(item);
    if (entry) { await installMarket(entry); return; }
    setError(''); setNotice('');
    setInstallPending(item.id);
    try {
      const result = await management.marketInstall(item.id);
      if (result.state === 'ready' || result.state === 'existing') {
        clearInstall(item.id);
        setNotice(result.state === 'existing'
          ? `本机已有「${result.title}」，已标记为「已安装」。`
          : `已从市场安装「${result.title}」。`);
        await refresh();
        await loadIndex(true);
      } else {
        setInstalls(current => ({
          ...current,
          [item.id]: {
            originId: item.id, serverName: item.serviceId ?? item.id, title: item.title, state: 'installing',
            startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          },
        }));
      }
    } catch (cause) {
      setInstallFailures(current => ({ ...current, [item.id]: cause instanceof Error ? cause.message : '从市场安装失败。' }));
      await refresh();
    } finally {
      setInstallPending(undefined);
    }
  };
  const uninstallFromListing = (item: ConnectorListingItem) => {
    const entry = marketEntryFromListing(item);
    if (entry) { setMarketConfirm(entry); return; }
    const local = rows.find(row => row.originId === item.id || (item.serviceId ? row.serverName === item.serviceId : false));
    if (local) setConfirm({ row: local, mode: local.originId ? 'uninstall' : 'remove' });
    else setError('本机未找到该 MCP，请刷新后重试。');
  };
  /** 资产授权通过：在「我的申请」直接安装到本机。 */
  const installFromAsset = async (item: MarketIndexItem) => {
    const entry = market.items.find(row => row.originId === item.originId)
      ?? (item.serverName ? market.items.find(row => row.serverName === item.serverName) : undefined);
    if (entry) { await installMarket(entry); return; }
    setError(''); setNotice('');
    setInstallPending(item.originId);
    try {
      const result = await management.marketInstall(item.originId);
      if (result.state === 'ready' || result.state === 'existing') {
        clearInstall(item.originId);
        setNotice(result.state === 'existing'
          ? `本机已有「${result.title}」，已标记为「已安装」。`
          : `已从市场安装「${result.title}」。`);
        await refresh();
        await loadIndex(true);
      } else {
        setInstalls(current => ({
          ...current,
          [item.originId]: {
            originId: item.originId, serverName: item.serverName, title: item.title, state: 'installing',
            startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          },
        }));
      }
    } catch (cause) {
      setInstallFailures(current => ({ ...current, [item.originId]: cause instanceof Error ? cause.message : '从市场安装失败。' }));
      await refresh();
    } finally {
      setInstallPending(undefined);
    }
  };
  const uninstallFromAsset = (item: MarketIndexItem) => {
    const entry = market.items.find(row => row.originId === item.originId)
      ?? (item.serverName ? market.items.find(row => row.serverName === item.serverName) : undefined);
    if (entry) { setMarketConfirm(entry); return; }
    const local = rows.find(row => row.originId === item.originId || row.serverName === item.serverName || row.serverName === item.originId);
    if (local) setConfirm({ row: local, mode: local.originId ? 'uninstall' : 'remove' });
    else setError('本机未找到该 MCP，请刷新后重试。');
  };
  const confirmWithdrawListing = async () => {
    if (!pendingWithdraw || listingActionBusy) return;
    setListingActionBusy(true); setError(''); setNotice(''); setListingActionError('');
    try {
      const message = await management.withdrawListing({ id: pendingWithdraw.id });
      setPendingWithdraw(undefined);
      setNotice(message?.trim() || '申请已撤回，MCP 已退回草稿，可再次申请上架。');
      void loadApplications({ keyword: query });
    } catch (cause) {
      setListingActionError(cause instanceof Error ? cause.message : '撤回申请失败，请重试。');
    } finally {
      setListingActionBusy(false);
    }
  };
  const confirmDeleteListing = async () => {
    if (!pendingDelete || listingActionBusy) return;
    setListingActionBusy(true); setError(''); setNotice(''); setListingActionError('');
    try {
      const message = await management.deleteListing({ id: pendingDelete.id });
      setPendingDelete(undefined);
      setNotice(message?.trim() || 'MCP 档案已删除。');
      void loadApplications({ keyword: query });
    } catch (cause) {
      setListingActionError(cause instanceof Error ? cause.message : '删除失败，请重试。');
    } finally {
      setListingActionBusy(false);
    }
  };
  const submitRelist = async (reason: string) => {
    if (!relistTarget || listingActionBusy) return;
    setListingActionBusy(true); setListingActionError(''); setError(''); setNotice('');
    try {
      const message = await management.relistListing({ id: relistTarget.id, reason });
      setRelistTarget(undefined);
      setNotice(message?.trim() || '上架申请已提交，等待管理员审批。');
      void loadApplications({ keyword: query });
    } catch (cause) {
      setListingActionError(cause instanceof Error ? cause.message : '再次上传失败，请重试。');
    } finally {
      setListingActionBusy(false);
    }
  };
  const confirmOfflineListing = async (reason: string) => {
    if (!pendingOffline || listingActionBusy) return;
    setListingActionBusy(true); setError(''); setNotice(''); setListingActionError('');
    try {
      const message = await management.offlineListing({ id: pendingOffline.id, reason });
      setPendingOffline(undefined);
      setNotice(message?.trim() || 'MCP 已下架，可删除、编辑或再次上传。');
      void loadApplications({ keyword: query });
    } catch (cause) {
      setListingActionError(cause instanceof Error ? cause.message : '下架失败，请重试。');
    } finally {
      setListingActionBusy(false);
    }
  };
  /** 我的一条上架申请：与「我的连接器」本地卡同构（图标/场景/摘要 + 标签行 + market-action 操作行）。 */
  const renderApplicationCard = (item: ConnectorListingItem) => {
    const statusText = statusTextOf(item);
    const listed = listingInstallable(item);
    const installed = listingInstalledLocally(item);
    const installing = installPending === item.id || installs[item.id]?.state === 'installing';
    const marketHit = market.items.find(entry => entry.originId === item.id || entry.serverName === item.serviceId);
    return <article className={`card local-card${installing ? ' is-installing' : ''}`} key={item.id}>
      <div className="card-top">
        <span className="card-open">
          <McpMark label={item.title.trim().charAt(0).toUpperCase() || 'M'} {...(marketHit?.icon ? { icon: marketHit.icon } : {})} {...(marketHit?.color ? { color: marketHit.color } : {})} />
          <span className="card-title">
            <strong title={item.title}>{item.title}</strong>
            {item.serviceId ? <small className="market-slug" title={item.serviceId}>{item.serviceId}</small> : null}
          </span>
        </span>
      </div>
      <small className={`tag market-scene${(item.categoryLabels ?? marketHit?.categoryLabels)?.length ? '' : ' is-empty'}`} title={(item.categoryLabels ?? marketHit?.categoryLabels ?? []).join(' · ') || undefined} aria-hidden={(item.categoryLabels ?? marketHit?.categoryLabels)?.length ? undefined : true}>{(item.categoryLabels ?? marketHit?.categoryLabels ?? []).join(' · ') || '\u00a0'}</small>
      <p className="card-desc">{item.description || marketHit?.description || '（暂无简介）'}</p>
      {listingRejected(item) && item.comments?.trim()
        ? <small className="auth-reason" title={item.comments}>驳回原因：{item.comments.trim()}</small>
        : null}
      {String(item.status ?? '') === '5' && item.offlineReason?.trim()
        ? <small className="auth-reason" title={item.offlineReason}>下架原因：{item.offlineReason.trim()}</small>
        : null}
      <div className="market-card-foot">
        <div className="market-card-tags">
          {item.version ? <TongyunTagSingle>{formatTagVersion(item.version)}</TongyunTagSingle> : null}
          {item.builtin !== undefined ? <TongyunTagSingle tone={item.builtin ? 'gray' : 'cyan'}>{item.builtin ? '内置' : '非内置'}</TongyunTagSingle> : null}
          <TongyunTagSingle tone={statusToneOf(statusText)}>{statusText}</TongyunTagSingle>
          {item.createdAt ? <TongyunTagSingle tone="gray" title={item.createdAt}>{item.createdAt}</TongyunTagSingle> : null}
        </div>
        <div className="market-card-actions">
          {listed && !installed
            ? installing
              ? <span className="plus installing" role="status" aria-label={`正在安装 ${item.title}`}><i className="spinner" /></span>
              : <button type="button" className="market-action primary" aria-label={`安装 ${item.title}`} disabled={listingActionBusy || Boolean(installPending) || busy} onClick={() => void installFromListing(item)}>安装</button>
            : null}
          {listed && installed
            ? <button type="button" className="market-action danger" aria-label={`卸载 ${item.title}`} disabled={listingActionBusy || busy} onClick={() => uninstallFromListing(item)}>卸载</button>
            : null}
          {listingEditable(item) ? <button type="button" className="market-action" aria-label={`编辑 ${item.title}`} disabled={listingActionBusy || listingOptionsBusy} onClick={() => openListingEdit(item)}>编辑</button> : null}
          {listingRelistable(item) ? <button type="button" className="market-action primary" aria-label={`再次上传 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setRelistTarget(item); }}>再次上传</button> : null}
          {listingWithdrawable(item) ? <button type="button" className="market-action danger" aria-label={`撤销申请 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingWithdraw(item); }}>撤销申请</button> : null}
          {listingOfflinable(item) ? <button type="button" className="market-action danger" aria-label={`下架 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingOffline(item); }}>下架</button> : null}
          {listingDeletable(item) ? <button type="button" className="market-action danger" aria-label={`删除 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingDelete(item); }}>删除</button> : null}
        </div>
      </div>
      {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${item.title}`}><i className="install-bar-fill" /></div> : null}
    </article>;
  };
  /**
   * 首屏骨架：只有当前页签还没有任何数据且正在加载时才用；
   * 已有数据刷新时保留卡片，改用覆盖层，避免把正在看的内容换成占位卡。
   */
  const localSkeleton = tab === 'mine' && busy && !rows.length;
  const createdSkeleton = tab === 'created' && createdBusy && !createdTotal;
  const marketSkeleton = tab === 'market' && marketBusy && !market.items.length;
  const skeletonVisible = localSkeleton || createdSkeleton || marketSkeleton;
  /** 覆盖层只统计当前页签的列表请求；骨架已表达加载态时不叠加。 */
  const overlayVisible = (tab === 'market' ? marketBusy : mineBusy) && !skeletonVisible;

  return (
    <section
      className="wd-connectors"
      data-testid="workdsh-connectors"
      onScroll={event => {
        const node = event.currentTarget;
        if (node.scrollHeight - node.scrollTop - node.clientHeight >= MARKET_SCROLL_THRESHOLD) return;
        if (tab === 'market' && marketOn && !marketBusy && !marketMore && market.hasMore) void loadMoreMarket();
        if ((tab === 'created' || (tab === 'applications' && applyKind === 'listing')) && marketOn && !applicationBusy && !applicationMore && applications.hasMore) void loadMoreApplications();
      }}
    >
      <style>{connectorCss + connectorsListingCss + cardSkeletonCss + tongyunTagSingleCss + queryOverlayCss}</style>
      <header className="cap-header">
        <button type="button" className="nav-toggle" onClick={toggleNavigation} aria-label="切换导航">导航</button>
        {capabilityTabs.map(([key, label]) => {
          const active = key === 'connectors';
          const target = capabilityKey[key];
          const enabled = active || Boolean(target && hasCapability(target));
          return (
            <button
              key={key}
              type="button"
              className={`cap-tab ${active ? 'active' : ''}`}
              disabled={!enabled}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                if (!active && target) openCapability(target);
              }}
            >
              <Icon name={key} />
              {label}
            </button>
          );
        })}
        <div className="head-tools">
          <Input
            className="search"
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            value={query}
            onChange={event => changeQuery(event.currentTarget.value)}
          />
          {/* 「我的连接器 / 我的创建」刷新本机连接状态；市场页签重取当前筛选的第一页。 */}
          {tab === 'mine' || tab === 'created'
            ? <Button className="secondary" disabled={tab === 'created' ? createdBusy : busy} onClick={() => void handleRefresh()}>{tab === 'created' ? '刷新列表' : '刷新状态'}</Button>
            : tab === 'applications' && applyKind === 'listing'
              ? <Button className="secondary" disabled={applicationBusy} onClick={() => void loadApplications({ keyword: query })}>刷新列表</Button>
              : tab === 'applications' && applyKind === 'asset'
                ? <Button className="secondary" disabled={busy} onClick={() => void loadIndex(true)}>刷新列表</Button>
                : tab === 'market'
                  ? <Button className="secondary" disabled={marketBusy} onClick={() => void handleMarketRefresh()}>刷新列表</Button>
                  : null}
          <Button variant="primary" className="primary" disabled={!marketOn || listingOptionsBusy} onClick={() => void openListingApply()}>上架申请</Button>
          {/* {tab === 'created' ? (
            <Button className={batch ? 'secondary active' : 'secondary'} onClick={toggleBatch}>{batch ? '退出批量' : '批量删除'}</Button>
          ) : null}
          <Button
            variant="primary"
            className="primary"
            onClick={() => {
              setDraft(blankDraft());
            }}
          >
            ＋ 添加 MCP
          </Button> */}
        </div>
      </header>

      <div className="section-head">
        <h1>MCP管理</h1>
      </div>

      <nav className="source-tabs" aria-label="MCP 来源">
        <button type="button" className={tab === 'mine' ? 'active' : ''} aria-current={tab === 'mine' ? 'page' : undefined} onClick={() => switchTab('mine')}>
          我的连接器<i className="count" title="本机 MCP 数量">{rows.length}</i>
        </button>
        {marketOn ? (
          <button type="button" className={tab === 'created' ? 'active' : ''} aria-current={tab === 'created' ? 'page' : undefined} onClick={() => switchTab('created')}>
            我的创建<i className="count" title="当前账号上架创建的 MCP">{applications.total || createdTotal}</i>
          </button>
        ) : null}
        {marketOn ? (
          <button type="button" className={tab === 'applications' ? 'active' : ''} aria-current={tab === 'applications' ? 'page' : undefined} onClick={() => switchTab('applications')}>
            我的申请{applicationBusy && !applications.items.length && !assetApplyTotal ? null : <i className="count" title="上架申请与资产授权申请合计">{myApplicationsCount}</i>}
          </button>
        ) : null}
        {marketOn ? (
          <button type="button" className={tab === 'market' ? 'active' : ''} aria-current={tab === 'market' ? 'page' : undefined} onClick={() => switchTab('market')}>
            MCP市场{marketBusy && !market.items.length ? null : <i className="count" title="MCP 总数">{market.total}</i>}
          </button>
        ) : null}
      </nav>
      {tab === 'applications' ? (
        <nav className="source-tabs mine-subtabs" aria-label="申请类型">
          <button type="button" className={applyKind === 'listing' ? 'active' : ''} aria-current={applyKind === 'listing' ? 'page' : undefined} onClick={() => switchApplyKind('listing')}>
            上架申请{applicationBusy && !applications.items.length ? null : <i className="count">{applications.total}</i>}
          </button>
          <button type="button" className={applyKind === 'asset' ? 'active' : ''} aria-current={applyKind === 'asset' ? 'page' : undefined} onClick={() => switchApplyKind('asset')}>
            资产申请<i className="count">{assetApplications.length}</i>
          </button>
        </nav>
      ) : null}

      {/* 筛选栏与技能市场一致：每个条件带前置说明，各自独立、可同时生效。 */}
      {tab === 'applications' && applyKind === 'listing' ? null
        : tab === 'applications' && applyKind === 'asset' ? (
          <div className="listing-toolbar">
            <div className="listing-status-filter">
              <span>审批状态</span>
              <div className="scene-select">
                <button type="button" className={`scene-trigger${statusFilterOpen ? ' open' : ''}`} aria-label="资产申请审批状态" aria-haspopup="listbox" aria-expanded={statusFilterOpen}
                  onClick={() => setStatusFilterOpen(value => !value)}>
                  <span>{ASSET_APPLY_STATUS_OPTIONS.find(option => option.value === assetApplyStatus)?.label ?? '全部'}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {statusFilterOpen ? <div className="scene-panel" role="listbox" aria-label="资产申请审批状态">
                  {ASSET_APPLY_STATUS_OPTIONS.map(option => <button type="button" role="option" aria-selected={assetApplyStatus === option.value} className={`scene-option${assetApplyStatus === option.value ? ' selected' : ''}`} key={option.value || 'all'} onClick={() => { setAssetApplyStatus(option.value); setStatusFilterOpen(false); }}>{option.label}</button>)}
                </div> : null}
              </div>
            </div>
          </div>
        ) : (
      <div className="skill-filters">
        {builtinFilterAvailable ? (
          <div className="filter-group builtin-filter">
            <span className="filter-label">是否内置：</span>
            <CategoryBar
              categories={BUILTIN_OPTIONS}
              values={builtinFilter === undefined ? [] : [builtinFilter ? BUILTIN_YES : BUILTIN_OPTIONS[1]]}
              onChange={changeBuiltin}
            />
          </div>
        ) : null}
        {/* 三个状态条件只作用于市场；本机实例没有「安装状态」的概念，业务场景与内置条件仍然可用。 */}
        {tab === 'market' ? (
          <>
            <div className="filter-group">
              <span className="filter-label">安装状态：</span>
              <CategoryBar
                categories={INSTALL_OPTIONS}
                values={installFilter === undefined ? [] : [installFilter === 'installed' ? INSTALL_OPTIONS[0] : INSTALL_OPTIONS[1]]}
                onChange={changeInstall}
              />
            </div>
            {gateEnforced ? <>
              <div className="filter-group">
                <span className="filter-label">授权状态：</span>
                <CategoryBar
                  categories={AUTH_OPTIONS}
                  values={authFilter === undefined ? [] : [authFilter === 'Y' ? AUTH_OPTIONS[0] : AUTH_OPTIONS[1]]}
                  onChange={changeAuth}
                />
              </div>
              <div className="filter-group">
                <span className="filter-label">申请状态：</span>
                <CategoryBar
                  categories={APPLY_OPTIONS.map(item => item.label)}
                  values={applyFilter === undefined ? [] : [APPLY_LABEL[applyFilter]]}
                  onChange={changeApply}
                />
              </div>
            </> : null}
          </>
        ) : null}
        <div className="filter-group scenes-filter">
          <span className="filter-label">业务场景：</span>
          <CategoryBar categories={options} values={activeCategories} onChange={changeCategory} />
        </div>
      </div>
      )}
      {countsLine}

      {tab === 'mine' && batch ? (
        <BatchBar count={selected.length} busy={busy} onDelete={() => setBatchConfirm(true)} onExit={toggleBatch} />
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
      {notice ? <p className="notice" role="status">{notice}</p> : null}
      {tab === 'market' && marketError ? (
        <p className="error" role="alert">
          {marketError}
          <Button className="secondary" disabled={marketBusy} onClick={() => void loadMarket(filter)}>重试</Button>
        </p>
      ) : null}
      {tab === 'market' && marketMoreError ? (
        <p className="error" role="alert">
          {marketMoreError}
          <Button className="secondary" disabled={marketMore} onClick={() => void loadMoreMarket()}>重试</Button>
        </p>
      ) : null}

      <div className="panel-content">
        {tab === 'mine' && localList.length ? (
          <div className="grid">
            {localList.map(row => (
              <LocalMcpCard
                key={row.id}
                row={row}
                category={categoryOf(row)}
                market={market.items}
                marketRef={marketRefOf(row)}
                busy={busy}
                toggling={togglingId === row.id}
                ssoBusy={authBusy}
                batchMode={batch}
                selected={selected.includes(row.id)}
                onOpen={setDetailId}
                onToggle={(target, enabled) => void toggle(target, enabled)}
                /* 危险按钮统一叫「卸载」：市场来源走市场卸载并上报，自建/内置只在本机移除。 */
                onUninstall={target => setConfirm({ row: target, mode: target.originId ? 'uninstall' : 'remove' })}
                onSelect={toggleSelected}
                onApply={target => openAuthApply('apply', authAssetIdOf(target), target.title)}
                onCancelApply={target => openAuthApply('withdraw', authAssetIdOf(target), target.title)}
                listingApplicable={marketOn && isListingCandidate(row)}
                onListingApply={target => void openListingApply(target)}
                builtin={builtinOf(row)}
                onTrial={target => void trial(target)}
              />
            ))}
          </div>
        ) : null}
        {localSkeleton ? (
          <div className="grid" role="status" aria-label="正在读取本地 MCP…"><CardSkeleton variant="tile" count={12} /></div>
        ) : null}
        {tab === 'created' ? <>
          {applicationError ? <p className="error" role="alert">{applicationError}<Button className="secondary" disabled={applicationBusy} onClick={() => void loadApplications({ keyword: query, builtin: builtinFilter, categories: activeCategories })}>重试</Button></p> : null}
          {createdSkeleton ? <div className="grid" role="status" aria-label="正在读取我创建的 MCP…"><CardSkeleton variant="tile" count={12} /></div> : null}
          {!createdBusy && !createdTotal ? <div className="empty"><span className="empty-text">{normalized || builtinFilter !== undefined || activeCategories.length ? '没有匹配的创建' : '还没有我创建的 MCP'}</span>
            <p className="muted" style={{ marginTop: 8 }}>{normalized || builtinFilter !== undefined || activeCategories.length ? '换个关键词或筛选条件再试。' : '点顶部「上架申请」提交后，当前账号 create_by 的档案会出现在这里。'}</p>
          </div> : null}
          {createdTotal ? <div className="grid">{createdListings.map(renderApplicationCard)}</div> : null}
          {createdListings.length && !applicationBusy ? <div className="market-foot" role="status">{applicationMore ? <span className="muted">正在加载更多…</span> : applications.hasMore ? <span className="muted">继续向下滚动加载更多</span> : <span className="muted">已加载全部 {applications.total} 条我创建的</span>}</div> : null}
        </> : null}
        {tab === 'applications' && applyKind === 'listing' ? <>
          {applicationError ? <p className="error" role="alert">{applicationError}<Button className="secondary" disabled={applicationBusy} onClick={() => void loadApplications({ keyword: query })}>重试</Button></p> : null}
          {applicationEmpty ? <div className="empty"><span className="empty-text">{query.trim() ? '没有找到与查询条件匹配的上架申请' : '暂无上架申请'}</span>
            <div style={{ marginTop: 12 }}><Button variant="primary" disabled={!marketOn} onClick={() => void openListingApply()}>上架申请</Button></div>
            <p className="muted" style={{ marginTop: 8 }}>{query.trim() ? '换个关键词再试。' : '在「我的创建」点「申请上架」，或点顶部「上架申请」提交。'}</p>
          </div> : null}
          {applicationVisible ? <div className="grid">{applications.items.map(renderApplicationCard)}</div> : null}
          {applicationVisible && !applicationBusy ? <div className="market-foot" role="status">{applicationMore ? <span className="muted">正在加载更多…</span> : applications.hasMore ? <span className="muted">继续向下滚动加载更多</span> : <span className="muted">已加载全部 {applications.total} 条申请</span>}</div> : null}
        </> : null}
        {tab === 'applications' && applyKind === 'asset' ? <>
          {assetApplications.length ? <div className="grid">{assetApplications.map(item => {
            const status = item.applyStatus;
            const pending = status === 'pending';
            const sceneText = (item.categoryLabels ?? []).join(' · ');
            const statusLabel = status === 'pending' ? '待审批' : status === 'approved' ? '已通过' : status === 'rejected' ? '已驳回' : APPLY_LABEL[status];
            const marketHit = market.items.find(entry => entry.originId === item.originId);
            const installed = rows.some(row => row.originId === item.originId || row.serverName === item.serverName || row.serverName === item.originId);
            const installing = installPending === item.originId || installs[item.originId]?.state === 'installing';
            return <article className="card local-card" key={item.originId}>
              <div className="card-top">
                <button type="button" className="card-open" aria-label={`查看资产申请 ${item.title}`} onClick={() => setMarketDetailId(item.originId)}>
                  <McpMark label={item.title.trim().charAt(0).toUpperCase() || 'M'} {...(item.icon ? { icon: item.icon } : {})} {...(item.color ? { color: item.color } : {})} />
                  <span className="card-title">
                    <strong title={item.title}>{item.title}</strong>
                    <small className="market-slug" title={item.serverName}>{item.serverName}</small>
                  </span>
                </button>
              </div>
              <small className={`tag market-scene${sceneText ? '' : ' is-empty'}`} title={sceneText || undefined} aria-hidden={sceneText ? undefined : true}>{sceneText || '\u00a0'}</small>
              <p className="card-desc">{marketHit?.description || '（暂无简介）'}</p>
              <div className="market-card-foot">
                <div className="market-card-tags">
                  <TongyunTagSingle tone={applyStatusTone(status)}>{statusLabel}</TongyunTagSingle>
                  <TongyunTagSingle auth={item.authorized}>{item.authorized ? '已授权' : '未授权'}</TongyunTagSingle>
                </div>
                <div className="market-card-actions">
                  {item.authorized
                    ? (!installed
                      ? (installing
                        ? <span className="plus installing" role="status" aria-label={`正在安装 ${item.title}`}><i className="spinner" /></span>
                        : <button type="button" className="market-action primary" aria-label={`安装 ${item.title}`} disabled={Boolean(installPending) || busy} onClick={() => void installFromAsset(item)}>安装</button>)
                      : (item.clientBuiltin !== true
                        ? <button type="button" className="market-action danger" aria-label={`卸载 ${item.title}`} disabled={busy} onClick={() => uninstallFromAsset(item)}>卸载</button>
                        : null))
                    : (pending
                      ? <button type="button" className="market-action danger" disabled={authBusy} onClick={() => openAuthApply('withdraw', item.originId, item.title)}>撤回</button>
                      : status === 'rejected' || status === 'approved'
                        ? <button type="button" className="market-action primary" disabled={authBusy} onClick={() => openAuthApply('apply', item.originId, item.title)}>再次申请</button>
                        : null)}
                </div>
              </div>
              {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${item.title}`}><i className="install-bar-fill" /></div> : null}
            </article>;
          })}</div> : <div className="empty"><span className="empty-text">{query.trim() || assetApplyStatus ? '没有匹配的资产申请' : '还没有资产申请'}</span>
            <p className="muted" style={{ marginTop: 8 }}>{query.trim() || assetApplyStatus ? '换个关键词或审批状态再试。' : '在 MCP 市场对未授权条目发起授权申请后，记录会出现在这里。'}</p>
          </div>}
        </> : null}
        {tab === 'market' && !marketError && marketVisibleItems.length ? (
          <div className="grid">
            {marketVisibleItems.map(entry => (
              <MarketMcpCard
                key={entry.originId}
                entry={entry}
                category={marketCategoryText(entry, marketDict)}
                installed={isInstalled(entry)}
                {...installStateOf(entry.originId)}
                busy={busy}
                ssoBusy={authBusy}
                gateEnforced={gateEnforced}
                onOpen={setMarketDetailId}
                onInstall={entry => void installMarket(entry)}
                onUninstall={entry => setMarketConfirm(entry)}
                onApply={entry => openAuthApply('apply', entry.originId, entry.title)}
                onCancelApply={entry => openAuthApply('withdraw', entry.originId, entry.title)}
              />
            ))}
          </div>
        ) : null}
        {marketSkeleton ? (
          <div className="grid" role="status" aria-label="正在加载 MCP 市场…"><CardSkeleton variant="tile" count={12} /></div>
        ) : null}
        {tab === 'market' && !marketError && marketVisibleItems.length ? (
          <div className="market-foot" role="status">
            {marketMore
              ? <span className="muted">正在加载更多…</span>
              : market.hasMore
                ? <span className="muted">继续向下滚动加载更多</span>
                : <span className="muted">已加载全部 {marketVisibleItems.length} 个 MCP</span>}
          </div>
        ) : null}
        {empty ? (
          <div className="empty">
            <span className="empty-text">{query.trim() || activeCategories.length || builtinFilter !== undefined || installFilter !== undefined || authFilter !== undefined || applyFilter !== undefined
              ? '没有找到与查询条件匹配的连接器'
              : tab === 'mine'
                ? '还没有本机 MCP'
                : '暂无连接器数据'}</span>
          </div>
        ) : null}
        {overlayVisible ? <QueryOverlay /> : null}
      </div>

      <LocalMcpDetailModal
        row={detail}
        category={detail ? categoryOf(detail) : ''}
        market={market.items}
        busy={busy}
        toggling={Boolean(detail && togglingId === detail.id)}
        onClose={() => setDetailId(undefined)}
        onToggle={(target, enabled) => void toggle(target, enabled)}
        onRemove={target => setConfirm({ row: target, mode: 'remove' })}
        onUninstall={target => setConfirm({ row: target, mode: 'uninstall' })}
      />
      <MarketMcpDetailModal
        entry={marketDetail}
        category={marketDetail ? marketCategoryText(marketDetail, marketDict) : ''}
        installed={Boolean(marketDetail && isInstalled(marketDetail))}
        {...(marketDetail ? installStateOf(marketDetail.originId) : { installing: false })}
        busy={busy}
        onClose={() => setMarketDetailId(undefined)}
        onInstall={entry => void installMarket(entry)}
      />
      <McpFormModal
        draft={draft}
        busy={busy}
        onChange={setDraft}
        onClose={() => {
          setDraft(undefined);
        }}
        onSubmit={() => void save()}
      />
      <TongyunConfirmModal
        open={Boolean(confirm)}
        label="卸载 MCP"
        title={`卸载「${confirm?.row.title ?? '该 MCP'}」？`}
        subtitle={confirm?.mode === 'uninstall'
          ? '卸载后立即断开该服务，并从本机移除这个市场实例及其全部工具。'
          : '该实例由本机添加，不在市场记录中：卸载后立即断开该服务，并从 AI 工具目录移除它的工具和资源。'}
        width={480}
        onClose={() => setConfirm(undefined)}
        buttons={[
          { text: '取消', tone: 'secondary', disabled: busy, onClick: () => setConfirm(undefined) },
          { text: '卸载', tone: 'danger', loading: busy, onClick: () => void remove() },
        ]}
      />
      <TongyunConfirmModal
        open={batchConfirm}
        label="批量删除 MCP"
        title={`删除所选 ${selected.length} 个 MCP？`}
        subtitle={`将删除：${selectedTitles.join('、')}。删除后立即断开并移除全部工具。`}
        width={480}
        onClose={() => setBatchConfirm(false)}
        buttons={[
          { text: '取消', tone: 'secondary', disabled: busy, onClick: () => setBatchConfirm(false) },
          { text: '全部删除', tone: 'danger', loading: busy, onClick: () => void runBatchRemove() },
        ]}
      />
      {/* 市场侧卸载：先在本机移除，成功后再上报后台，避免上报成功但本机卸载失败。 */}
      <TongyunConfirmModal
        open={Boolean(marketConfirm)}
        label="卸载 MCP"
        title={`卸载「${marketConfirm?.title ?? '该 MCP'}」？`}
        subtitle="卸载后立即断开该服务，并从本机移除这个市场实例及其全部工具；市场记录随后同步上报。"
        width={480}
        onClose={() => setMarketConfirm(undefined)}
        buttons={[
          { text: '取消', tone: 'secondary', disabled: busy, onClick: () => setMarketConfirm(undefined) },
          { text: '卸载', tone: 'danger', loading: busy, onClick: () => void removeMarketEntry() },
        ]}
      />
      <TongyunConfirmModal
        open={Boolean(pendingWithdraw)}
        label="确认撤销上架申请"
        title={`撤销「${pendingWithdraw?.title ?? '该 MCP'}」的上架申请？`}
        subtitle="确认后申请将撤回，MCP 退回草稿状态，可再次申请上架。"
        width={480}
        onClose={() => { if (!listingActionBusy) { setPendingWithdraw(undefined); setListingActionError(''); } }}
        buttons={[
          { text: '取消', tone: 'secondary', onClick: () => { if (!listingActionBusy) { setPendingWithdraw(undefined); setListingActionError(''); } } },
          { text: listingActionBusy ? '撤销中…' : '确认撤销', tone: 'danger', loading: listingActionBusy, onClick: () => void confirmWithdrawListing() },
        ]}
      >
        {listingActionError ? <p className="error" role="alert">{listingActionError}</p> : null}
      </TongyunConfirmModal>
      <TongyunConfirmModal
        open={Boolean(pendingDelete)}
        label="确认删除 MCP 档案"
        title={`删除「${pendingDelete?.title ?? '该 MCP'}」？`}
        subtitle="将删除该 MCP 在后台的档案记录，删除后无法恢复。"
        width={480}
        onClose={() => { if (!listingActionBusy) { setPendingDelete(undefined); setListingActionError(''); } }}
        buttons={[
          { text: '取消', tone: 'secondary', onClick: () => { if (!listingActionBusy) { setPendingDelete(undefined); setListingActionError(''); } } },
          { text: listingActionBusy ? '删除中…' : '确认删除', tone: 'danger', loading: listingActionBusy, onClick: () => void confirmDeleteListing() },
        ]}
      >
        {listingActionError ? <p className="error" role="alert">{listingActionError}</p> : null}
      </TongyunConfirmModal>
      <McpOfflineModal
        open={Boolean(pendingOffline)}
        mcpName={pendingOffline?.title ?? ''}
        busy={listingActionBusy}
        error={listingActionError}
        onClose={() => { if (!listingActionBusy) { setPendingOffline(undefined); setListingActionError(''); } }}
        onSubmit={confirmOfflineListing}
      />
      <McpRelistModal
        open={Boolean(relistTarget)}
        mcpName={relistTarget?.title ?? ''}
        busy={listingActionBusy}
        error={listingActionError}
        onClose={() => { if (!listingActionBusy) { setRelistTarget(undefined); setListingActionError(''); } }}
        onSubmit={submitRelist}
      />
      <McpListingModal
        open={listingOpen}
        management={management}
        options={listingOptions}
        optionsError={listingOptionsError}
        onReloadOptions={() => void loadListingOptions()}
        seed={listingSeed}
        seedConfig={listingSeedConfig}
        listingSeed={listingEcho}
        onClose={() => { setListingOpen(false); setListingSeed(undefined); setListingSeedConfig(undefined); setListingEcho(undefined); }}
        onSubmitted={() => void focusApplications()}
      />
      <AssetApplyModal
        open={Boolean(authTarget)}
        mode={authTarget?.mode ?? 'apply'}
        assetName={authTarget?.title ?? ''}
        busy={authBusy}
        error={authError}
        onClose={() => { if (!authBusy) { setAuthTarget(undefined); setAuthError(''); } }}
        onSubmit={submitAuthApply}
      />
    </section>
  );
}
