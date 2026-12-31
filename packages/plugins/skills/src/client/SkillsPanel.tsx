import { applyStatusTone, Button, CardSkeleton, cardSkeletonCss, formatTagVersion, Input, QueryOverlay, queryOverlayCss, Textarea, TongyunTagSingle, tongyunTagSingleCss } from 'workdsh-ui';
import { Icon, Modal, TongyunConfirmModal, type IconName } from 'workdsh-ui';
import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SkillApplyStatus, SkillDependencyPlan, SkillMarketAuthorized, SkillMarketDocument, SkillMarketInstallResult, SkillMarketItem, SkillScene } from '../market.js';
import type { ManagedSkillDetail, ManagedSkillResource, ManagedSkillSummary, SkillDependencyImpact, SkillListingItem, SkillListingOptions, TrashedSkillSummary } from '../shared.js';
import type { SkillTaskKind } from './drafts.js';
import type { SkillManagementClient } from './management.js';
import { CategoryBar } from './components/CategoryBar.js';
import { AssetApplyModal, type AssetApplyMode } from './AssetApplyModal.js';
import { SkillListingModal } from './SkillListingModal.js';
import { SkillOfflineModal } from './SkillOfflineModal.js';
import { subscribeDeliverableListing, takePendingDeliverableListing } from './deliverable-listing.js';
import { SkillRelistModal } from './SkillRelistModal.js';
import { appendSkillListingList, emptySkillListingList, startSkillListingList, SKILL_LISTING_PAGE_SIZE, type SkillListingListState } from './listing-list.js';
import { appendSkillMarketList, emptySkillMarketList, marketItemsByInstall, skillMarketQuery, skillMarketSceneText, skillSceneCodes, SKILL_MARKET_PAGE_SIZE, startSkillMarketList, type SkillMarketFilter, type SkillMarketListState } from './market-list.js';
import { skillsActionsCss, skillsCss, skillsListingCss, skillsMarketCss } from './styles.js';
import { SkillDependencyDialog, skillDependencyDialogCss } from './SkillDependencyDialog.js';

type SkillsPanelInjected = {
  toggleNavigation: () => void;
  management: SkillManagementClient;
  startSkillTask: (kind: SkillTaskKind, name?: string) => Promise<void>;
  startSkillTrial: (name: string) => Promise<void>;
  /** Switch the shared capability center to another registered panel (e.g. experts). */
  openCapability: (key: string) => void;
  hasCapability: (key: string) => boolean;
};
type SkillsPanelProps = PropsRuntime<'main'> & InjectFace<SkillsPanelInjected>;

/** 市场滚动到距底部这么多像素时自动加载下一页。 */
const MARKET_SCROLL_THRESHOLD = 160;
/** 市场关键词防抖：关键词由服务端筛选，等输入停顿这么久再发请求，避免每敲一键打一次后台。 */
const MARKET_QUERY_DEBOUNCE_MS = 250;
/** 是否内置筛选的两个胶囊：与业务场景胶囊同款样式，单选，都不选即「全部」。 */
const BUILTIN_OPTIONS = ['内置', '非内置'] as const;
const BUILTIN_YES = BUILTIN_OPTIONS[0];
/** 是否查看客户端内置技能：首次进入默认关闭，用户选择结果持久化到本地存储。 */
const SHOW_CLIENT_BUILTIN_STORAGE_KEY = 'workdsh.skills.showClientBuiltin';
function readStoredShowClientBuiltin(): boolean {
  try { return window.localStorage.getItem(SHOW_CLIENT_BUILTIN_STORAGE_KEY) === '1'; }
  catch { return false; }
}
function persistShowClientBuiltin(value: boolean): void {
  try { window.localStorage.setItem(SHOW_CLIENT_BUILTIN_STORAGE_KEY, value ? '1' : '0'); }
  catch { /* 本地存储不可用时保持当前页面状态，不阻断交互。 */ }
}
/** 安装状态是本机判定，只在客户端过滤；授权状态与申请状态交给服务端。 */
const INSTALL_OPTIONS = ['已安装', '未安装'] as const;
const AUTH_OPTIONS = ['已授权', '未授权'] as const;
const APPLY_OPTIONS = ['未申请', '申请中', '已通过', '未通过'] as const;
/** 申请状态文案与后台 applyStatus 的对应关系；授权状态是另一个独立标签，不参与这里。 */
const APPLY_LABEL: Record<SkillApplyStatus, string> = { none: '未申请', pending: '申请中', approved: '已通过', rejected: '未通过' };
const APPLY_VALUE: Record<string, SkillApplyStatus> = { 未申请: 'none', 申请中: 'pending', 已通过: 'approved', 未通过: 'rejected' };
/** 批量管理入口开关：暂时隐藏（本地技能与技能市场都不展示），逻辑与接口保留。 */
const BATCH_UI_ENABLED = false;
/** 安装状态是客户端过滤：一页被过滤空时继续向后取，最多补拉这么多页，避免异常后台拖住首屏。 */
const MARKET_FILL_MAX_PAGES = 10;

function icon(kind: string) { return <Icon name={kind as IconName} />; }
function messageOf(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim();
  if (cause !== null && typeof cause === 'object' && 'message' in cause && typeof (cause as { message: unknown }).message === 'string') {
    const message = (cause as { message: string }).message.trim();
    if (message) return message;
  }
  return '技能操作失败，请重试。';
}
/** 安装状态过滤下可见条目是否还不满一页：为真时需要继续向后补拉，直到凑满或后台到底。 */
function needsFill(items: readonly SkillMarketItem[], install?: 'installed' | 'uninstalled'): boolean {
  return install !== undefined && marketItemsByInstall(items, install).length < SKILL_MARKET_PAGE_SIZE;
}
/** 附件大小展示：与导入预检里的口径一致。 */
function sizeOf(bytes: number): string { return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`; }
  /** 审批状态标签色：映射到 TongyunTagSingle，与我的技能卡片状态标签同口径。 */
function statusToneOf(text: string): 'gray' | 'cyan' | 'green' | 'blue' | 'red' {
  if (/驳回|拒绝|不通过/u.test(text)) return 'red';
  if (/通过|已上架/u.test(text)) return 'green';
  if (/草稿/u.test(text)) return 'gray';
  if (/撤销|撤回|取消|下架/u.test(text)) return 'gray';
  if (/审批|审核|待/u.test(text)) return 'blue';
  return 'gray';
}
/** 资产状态码兜底文案：字典未加载或草稿被下拉剔除时仍能显示可读状态。 */
const LISTING_STATUS_LABEL: Record<string, string> = {
  1: '草稿', 2: '待审批', 3: '已上架', 4: '已驳回', 5: '已下架',
};
/** 资产申请审批状态筛选选项：与 Web「资产申请」页签同口径。 */
const ASSET_APPLY_STATUS_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'pending', label: '待审批' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已驳回' },
] as const;
/**
 * 授权到期提示：只在条目带结束时间且已经过期时展示；未过期不新增噪音。
 * 时间无法解析时按已过期处理（与闸门 fail-closed 口径一致）。
 */
function expiryNoticeOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return '授权已过期';
  if (at > Date.now()) return undefined;
  const date = new Date(at);
  return `已过期至 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/** Stable brand tone for skills without a bundled marketplace icon. */
function toneOf(name: string): { background: string; color: string } {
  let hue = 0;
  for (const char of name) hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360;
  return { background: `hsl(${hue} 36% 25%)`, color: `hsl(${hue} 84% 78%)` };
}

function SkillMark({ name, title, iconUrl, large }: { name: string; title?: string; iconUrl?: string; large?: boolean }) {
  const label = (title ?? name).trim().charAt(0).toUpperCase() || name.charAt(0).toUpperCase();
  if (iconUrl) return <img className={`skill-icon${large ? ' large' : ''}`} src={iconUrl} alt="" loading="lazy" decoding="async" />;
  return <span className={`skill-mark${large ? ' large' : ''}`} aria-hidden style={toneOf(name)}>{label}</span>;
}

export function SkillsPanel({ toggleNavigation, management, startSkillTask, startSkillTrial, openCapability, hasCapability }: SkillsPanelProps) {
  const [skills, setSkills] = useState<readonly ManagedSkillSummary[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /**
   * 一级页签：我的技能＝全部本机；我的创建＝当前账号上架档案（create_by）；我的申请＝上架+资产授权合计；技能市场＝后台目录。
   * 「我的申请」内二级：上架申请 / 资产申请。
   */
  const [tab, setTab] = useState<'mine' | 'created' | 'applications' | 'market'>('mine');
  const [applyKind, setApplyKind] = useState<'listing' | 'asset'>('listing');
  /** 资产申请审批状态筛选：与 Web「资产申请」页签同口径；空串＝全部。 */
  const [assetApplyStatus, setAssetApplyStatus] = useState('');
  const [query, setQuery] = useState('');
  /** 已选业务场景（多选，数组顺序即用户选择顺序）；空数组等价于「全部」。 */
  const [scenes, setScenes] = useState<readonly string[]>([]);
  /** 是否内置筛选（单选）；undefined 等价于「全部」。技能市场页签保留该筛选。 */
  const [builtinFilter, setBuiltinFilter] = useState<boolean>();
  /** 是否查看客户端内置技能：默认关闭，选择结果持久化；关闭时本地与市场都隐藏客户端内置技能。 */
  const [showClientBuiltin, setShowClientBuiltin] = useState<boolean>(() => readStoredShowClientBuiltin());
  /** 安装状态在本机判定、客户端过滤；授权状态与申请状态下发给服务端。undefined 均等价于「全部」。 */
  const [installFilter, setInstallFilter] = useState<'installed' | 'uninstalled'>();
  const [authFilter, setAuthFilter] = useState<'Y' | 'N'>();
  const [applyFilter, setApplyFilter] = useState<SkillApplyStatus>();
  /** 授权技能索引：本地技能的业务场景标签与内置属性都来自后台，后台不可用时为空。 */
  const [authorized, setAuthorized] = useState<readonly SkillMarketAuthorized[]>([]);
  /** 索引是否取到了市场数据：为真时内置属性以市场为准，为假时按本机安装记录快照兜底。 */
  const [authorizedReady, setAuthorizedReady] = useState(false);
  // 市场：可用性来自宿主绑定，不可用时整条链路（页签、数据、筛选）都不出现。
  const [marketOn, setMarketOn] = useState(false);
  /** 市场可用性已判定：对话产物交接的上架请求等判定后再消费，避免误报未接入后台。 */
  const [marketReady, setMarketReady] = useState(false);
  /**
   * 闸门是否生效（主闸门 + 技能子闸门）。默认按开启处理，拉取成功后按实际值切换；
   * 关闸时把后台 isAuthorized 一律按 Y 处理：隐藏授权/申请标签与入口、放开安装按钮。
   */
  const [gateEnforced, setGateEnforced] = useState(true);
  const refreshGate = useCallback(async () => {
    try { setGateEnforced((await management.assetGateState()).enforced); }
    catch (cause) { console.error('[workdsh:skills:gate-state]', cause); }
  }, [management]);
  useEffect(() => { void refreshGate(); }, [refreshGate]);
  // 关闸后授权类筛选立即失效并清空已选值，避免继续用旧条件过滤服务端结果。
  useEffect(() => {
    if (gateEnforced) return;
    setAuthFilter(undefined);
    setApplyFilter(undefined);
  }, [gateEnforced]);
  const [marketDict, setMarketDict] = useState<readonly SkillScene[]>([]);
  const [market, setMarket] = useState<SkillMarketListState>(emptySkillMarketList);
  // 三种加载状态分开：首屏/筛选重置（marketBusy）、滚动加载更多（marketMore）、失败（marketError / marketMoreError）。
  const [marketBusy, setMarketBusy] = useState(false);
  const [marketMore, setMarketMore] = useState(false);
  const [marketError, setMarketError] = useState('');
  const [marketMoreError, setMarketMoreError] = useState('');
  /** 打开详情的市场条目 id；条目列表翻页后仍按 id 定位。 */
  const [marketDetailId, setMarketDetailId] = useState<string>();
  /** 市场详情页的说明附件与正文：正文可能取不到（非 md/zip 或解包失败），界面降级为只显示文件信息。 */
  const [marketDoc, setMarketDoc] = useState<SkillMarketDocument>();
  const [marketDocBusy, setMarketDocBusy] = useState(false);
  const [marketDocError, setMarketDocError] = useState('');
  /** 正在安装的市场条目 id：安装按钮进入加载态，卡片显示进度条。 */
  const [marketInstalling, setMarketInstalling] = useState<string>();
  /** 正在预读依赖的条目：无依赖时保持原来的一键安装，不额外弹确认。 */
  const [marketPreparing, setMarketPreparing] = useState<string>();
  /** 各条目上一次安装失败的原因：就地显示在卡片/详情上，重试时清除。 */
  const [marketFailures, setMarketFailures] = useState<Record<string, string>>({});
  /** 依赖确认弹窗：entry 始终指向当前市场条目，plan 为空时表示依赖查询失败后的降级安装。 */
  const [dependencyInstall, setDependencyInstall] = useState<{
    entry: SkillMarketItem;
    plan?: SkillDependencyPlan;
    preparing: boolean;
    result?: SkillMarketInstallResult;
    error?: string;
  }>();
  const [selected, setSelected] = useState<ManagedSkillDetail>();
  const [editing, setEditing] = useState(false);
  const [skillDocument, setSkillDocument] = useState('');
  const [resource, setResource] = useState<(ManagedSkillResource & { isNew?: boolean })>();
  const [resourceDocument, setResourceDocument] = useState('');
  const [newResourcePath, setNewResourcePath] = useState('');
  const [trash, setTrash] = useState<readonly TrashedSkillSummary[]>([]);
  const [trashOpen, setTrashOpen] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState<{ skill: ManagedSkillSummary; impact: SkillDependencyImpact; market?: { id: string; slug: string; name: string } }>();
  const [creating, setCreating] = useState(false);
  /** 试用失败按技能分别记录：错误显示在对应卡片/详情上，不占用列表顶部的全局提示。 */
  const [trialErrors, setTrialErrors] = useState<Record<string, string>>({});
  /** 正在执行「恢复原状」的客户端内置技能名。 */
  const [restoring, setRestoring] = useState<string>();
  /** 上架申请跳转的请求占用：与创建流程分开，避免互相禁用。 */
  const [ssoBusy, setSsoBusy] = useState(false);
  /** 绑定不可用时待确认打开的单点地址，非空即弹出提醒。 */
  const [ssoPromptUrl, setSsoPromptUrl] = useState<string>();
  /** 授权申请弹窗占用。 */
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authTarget, setAuthTarget] = useState<{ readonly id: string; readonly title: string; readonly mode: AssetApplyMode }>();
  const [listingOpen, setListingOpen] = useState(false);
  // 上架申请：表单字典（技能类型 / 审批状态 / 来源节点 / 业务场景树）与我的申请列表。
  const [listingOptions, setListingOptions] = useState<SkillListingOptions>();
  const [listingOptionsBusy, setListingOptionsBusy] = useState(false);
  const [listingOptionsError, setListingOptionsError] = useState('');
  const [applications, setApplications] = useState<SkillListingListState>(emptySkillListingList);
  const [applicationBusy, setApplicationBusy] = useState(false);
  const [applicationMore, setApplicationMore] = useState(false);
  const [applicationError, setApplicationError] = useState('');
  const [applicationMoreError, setApplicationMoreError] = useState('');
  /** 审批状态筛选：空串表示全部；选项来自 ai_status 字典（已剔除草稿）。 */
  const [applicationStatus, setApplicationStatus] = useState('');
  /** 审批状态筛选浮层：与上架表单 scene-select 同口径。 */
  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  /** 打开详情的技能资产 id：列表刷新后仍按 id 定位。 */
  const [applicationId, setApplicationId] = useState<string>();
  /** 我的申请：撤回 / 删除 / 下架二次确认目标。 */
  const [pendingWithdraw, setPendingWithdraw] = useState<SkillListingItem>();
  const [pendingDelete, setPendingDelete] = useState<SkillListingItem>();
  const [pendingOffline, setPendingOffline] = useState<SkillListingItem>();
  /** 我的申请：再次上架弹窗目标。 */
  const [relistTarget, setRelistTarget] = useState<SkillListingItem>();
  /** 编辑回显：从「我的申请」卡片带入已有上架档案。 */
  const [listingSeed, setListingSeed] = useState<SkillListingItem>();
  /** 本机自建「申请上架」：自动打包回显，与「我的申请」编辑种子互斥。 */
  const [listingLocalSeed, setListingLocalSeed] = useState<ManagedSkillSummary>();
  /** 对话产物「上架申请」：宿主按产物动作地址读取并暂存，与其它种子互斥。 */
  const [listingDeliverableUrl, setListingDeliverableUrl] = useState<string>();
  const [listingActionBusy, setListingActionBusy] = useState(false);
  const [listingActionError, setListingActionError] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedNames, setSelectedNames] = useState<readonly string[]>([]);
  const [confirmBatchUninstall, setConfirmBatchUninstall] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  /** 分类字典的同步快照：发请求时立即读取，避免等待 state 更新。 */
  const dictionaryRef = useRef<readonly SkillScene[]>([]);
  /** 查看客户端内置技能的同步快照：首屏与请求回调里立即读取最新选择。 */
  const showClientBuiltinRef = useRef(showClientBuiltin);
  /** 请求代号：筛选变化时递增，用于丢弃过期响应，避免旧结果覆盖新筛选。 */
  const generationRef = useRef(0);
  /** 我的申请请求代号：与市场分开，两个页签互不影响。 */
  const applicationGenerationRef = useRef(0);
  /** 关键词防抖计时器：市场关键词由服务端筛选，输入停顿后才发请求。 */
  const queryTimerRef = useRef<number>(undefined);
  /** 点过申请/取消申请后置位：用户从后台回到页面时消费一次，补拉一次市场列表。 */
  const pendingAuthRefresh = useRef(false);

  /** `silent`：后台重拉（如回到窗口），不切到骨架屏，避免列表闪一下。 */
  const refresh = useCallback(async (silent = false) => {
    if (!silent) setBusy(true);
    setError('');
    try { setSkills(await management.list()); }
    catch (cause) { console.error('[workdsh:skills:list]', cause); setError(messageOf(cause)); }
    finally { if (!silent) setBusy(false); }
  }, [management]);
  useEffect(() => { void refresh(); }, [refresh]);
  // 切回「我的技能 / 我的创建」时静默重拉：用户可能刚在文件夹里手加/删除技能，列表要直接体现。
  useEffect(() => { if (tab === 'mine' || tab === 'created') void refresh(true); }, [tab, refresh]);
  /**
   * 用户经常通过「打开文件夹」在外部改技能文件：回到应用窗口时重拉一次本地列表，
   * 让「文件已被修改 / 已缺失」这类状态立即显示在卡片上，而不是等到调用时才被拒绝。
   * 5 秒内的连续聚焦只刷新一次，避免来回切窗口反复请求。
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
  // 面板卸载时取消还没发出的关键词请求。
  useEffect(() => () => window.clearTimeout(queryTimerRef.current), []);

  /** 首屏与筛选变化：业务场景与关键词都交给服务端，一律从第 1 页重新取，并用新结果替换旧列表。 */
  const loadMarket = useCallback(async (next: SkillMarketFilter) => {
    const generation = ++generationRef.current;
    setMarketBusy(true);
    setMarketError('');
    setMarketMoreError('');
    // 重置会作废进行中的「加载更多」（它的 finally 因代号不匹配不会再清标志）。
    setMarketMore(false);
    try {
      // 业务场景字典是静态参考数据：首次取到后常驻，后续刷新与筛选不再重复请求。
      const dictionary = dictionaryRef.current.length ? dictionaryRef.current : await management.marketCategories();
      let listed = startSkillMarketList(await management.marketList(skillMarketQuery(next, 1, dictionary)));
      // 安装状态是客户端过滤：可见条目不足一页时继续向后取，避免筛选结果只剩零星几条或空白。
      for (let fetched = 1; needsFill(listed.items, next.install) && listed.hasMore && fetched < MARKET_FILL_MAX_PAGES; fetched++) {
        if (generationRef.current !== generation) return;
        listed = appendSkillMarketList(listed, await management.marketList(skillMarketQuery(next, listed.page + 1, dictionary)));
      }
      if (generationRef.current !== generation) return;
      if (!dictionaryRef.current.length) { dictionaryRef.current = dictionary; setMarketDict(dictionary); }
      setMarket(listed);
    } catch (cause) {
      if (generationRef.current !== generation) return;
      console.error('[workdsh:skills:market]', cause);
      setMarketError(messageOf(cause));
    } finally {
      if (generationRef.current === generation) setMarketBusy(false);
    }
  }, [management]);

  useEffect(() => {
    let active = true;
    void (async () => {
      let available = false;
      try { available = (await management.marketAvailable()).available; } catch { available = false; }
      if (!active) return;
      setMarketOn(available);
      setMarketReady(true);
      if (available) await loadMarket({ scenes: [], keyword: '', showClientBuiltin: showClientBuiltinRef.current });
    })();
    return () => { active = false; };
  }, [management, loadMarket]);
  useEffect(() => {
    if (!marketOn && (tab === 'market' || tab === 'applications' || tab === 'created')) setTab('mine');
  }, [marketOn, tab]);

  /** 表单字典：技能类型 / 审批状态 / 来源节点 / 业务场景树。后台不可用时保持空，入口照常展示但表单会提示。 */
  const loadListingOptions = useCallback(async () => {
    if (!marketOn) return;
    setListingOptionsBusy(true); setListingOptionsError('');
    try { setListingOptions(await management.listingOptions()); }
    catch (cause) { console.error('[workdsh:skills:listing-options]', cause); setListingOptionsError(messageOf(cause)); }
    finally { setListingOptionsBusy(false); }
  }, [management, marketOn]);
  useEffect(() => { void loadListingOptions(); }, [loadListingOptions]);

  /**
   * 我的创建 / 我的申请首屏与筛选变化：关键词、审批状态、是否内置、业务场景都交给服务端，一律从第 1 页重新取。
   * 页签上的数字跟着当前查询条件走（服务端返回的 total）。
   */
  const loadApplications = useCallback(async (next: {
    keyword: string;
    status: string;
    builtin?: boolean;
    scenes?: readonly string[];
  }) => {
    const generation = ++applicationGenerationRef.current;
    setApplicationBusy(true);
    setApplicationError('');
    setApplicationMoreError('');
    setApplicationMore(false);
    try {
      const keyword = next.keyword.trim();
      const dictionary = dictionaryRef.current.length ? dictionaryRef.current : await management.marketCategories();
      if (!dictionaryRef.current.length) { dictionaryRef.current = dictionary; setMarketDict(dictionary); }
      const sceneCodes = skillSceneCodes(next.scenes ?? [], dictionary);
      const listed = await management.listingList({
        page: 1,
        pageSize: SKILL_LISTING_PAGE_SIZE,
        ...(next.status ? { status: next.status } : {}),
        ...(keyword ? { keyword } : {}),
        ...(sceneCodes.length ? { scene: sceneCodes.join(',') } : {}),
        ...(next.builtin === undefined ? {} : { builtin: next.builtin }),
      });
      if (applicationGenerationRef.current !== generation) return;
      setApplications(startSkillListingList(listed));
    } catch (cause) {
      if (applicationGenerationRef.current !== generation) return;
      console.error('[workdsh:skills:applications]', cause);
      setApplicationError(messageOf(cause));
    } finally {
      if (applicationGenerationRef.current === generation) setApplicationBusy(false);
    }
  }, [management]);

  // 首屏同时取一页申请：页签上的数量不必等用户点开才是准确值。
  useEffect(() => { if (marketOn) void loadApplications({ keyword: '', status: '' }); }, [marketOn, loadApplications]);

  /** 授权技能索引：本地技能的业务场景标签与内置属性来自它；失败时保持为空，内置属性退回本地快照。 */
  const loadAuthorized = useCallback(async (refresh?: boolean) => {
    if (!marketOn) { setAuthorized([]); setAuthorizedReady(false); return; }
    try { setAuthorized(await management.marketIndex(refresh)); setAuthorizedReady(true); }
    catch (cause) { console.error('[workdsh:skills:market-index]', cause); setAuthorized([]); setAuthorizedReady(false); }
  }, [management, marketOn]);
  useEffect(() => { void loadAuthorized(); }, [loadAuthorized]);

  /**
   * 切屏刷新：市场列表平时完全不做隐式轮询；只有用户点过申请/取消申请，
   * 从后台回到本页时才补拉一次，之后继续回到「不自动查询」。
   *
   * 本地列表的「申请/取消申请」按钮读的是授权索引（`loadAuthorized`），不是本地快照，
   * 所以无论当前在哪个页签，回来都必须重取索引——否则要等用户切一次页签或索引 TTL
   * 过期，本地卡片上的申请状态才会变。
   */
  useEffect(() => {
    // Electron 切回窗口通常只有 window focus，没有 visibilitychange，两个信号都听。
    const onReturn = (): void => {
      if (!pendingAuthRefresh.current) return;
      pendingAuthRefresh.current = false;
      void loadAuthorized(true);
      if (!marketOn) return;
      if (tab === 'market') {
        void loadMarket({ scenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: authFilter, apply: applyFilter });
      } else if (tab === 'applications' && applyKind === 'listing') {
        void loadApplications({ keyword: query, status: applicationStatus });
      }
    };
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible') return;
      onReturn();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onReturn);
    };
  }, [tab, applyKind, marketOn, loadMarket, loadAuthorized, loadApplications, scenes, query, builtinFilter, installFilter, showClientBuiltin, authFilter, applyFilter, applicationStatus]);

  /**
   * 刷新：只重取当前页签真正展示的数据，避免一次点击同时打本地索引、市场页与快照校验。
   * - 本地页签：本地列表 + 授权索引（索引请求在宿主侧顺带做一次触发式快照校验）；
   * - 市场页签：市场首页（宿主侧同样触发快照校验），业务场景字典常驻后不再重复请求；
   * - 我的申请：申请列表。
   * 单飞：同一轮未结束时再点只是复用它，防止连点叠出多轮请求。
   */
  const reloadingRef = useRef<Promise<void> | undefined>(undefined);
  const reloadAll = () => {
    if (reloadingRef.current) return reloadingRef.current;
    const task = (async () => {
      // 闸门开关可能刚在后台变更：先取一次状态，后续列表与按钮按新状态渲染。
      await refreshGate();
      await refresh();
      if (!marketOn) return;
      if (tab === 'market') await loadMarket(filter);
      else if (tab === 'applications' && applyKind === 'listing') await loadApplications({ keyword: query, status: applicationStatus });
      else if (tab === 'created') await loadApplications({ keyword: query, status: '', builtin: builtinFilter, scenes });
      // 用户主动刷新时绕过索引缓存：后台刚改过的内置属性要立刻生效。
      else await loadAuthorized(true);
    })().finally(() => { reloadingRef.current = undefined; });
    reloadingRef.current = task;
    return task;
  };
  // 加载更多：滚动接近底部时按当前筛选追加下一页；失败只影响加载更多，不清空已有列表。
  const loadMoreMarket = async () => {
    if (marketBusy || marketMore || !market.hasMore) return;
    const generation = generationRef.current;
    setMarketMore(true);
    setMarketMoreError('');
    try {
      let next = appendSkillMarketList(market, await management.marketList(skillMarketQuery(filter, market.page + 1, dictionaryRef.current)));
      // 安装状态是客户端过滤：追加一页后仍不满一页时继续补拉，保持滚动加载的连贯。
      for (let fetched = 1; needsFill(next.items, filter.install) && next.hasMore && fetched < MARKET_FILL_MAX_PAGES; fetched++) {
        if (generationRef.current !== generation) return;
        next = appendSkillMarketList(next, await management.marketList(skillMarketQuery(filter, next.page + 1, dictionaryRef.current)));
      }
      if (generationRef.current !== generation) return;
      setMarket(next);
    } catch (cause) {
      if (generationRef.current !== generation) return;
      setMarketMoreError(messageOf(cause));
    } finally {
      if (generationRef.current === generation) setMarketMore(false);
    }
  };
  /** 我的创建 / 我的申请加载更多：与市场同款滚动加载，筛选条件与首屏一致。 */
  const loadMoreApplications = async () => {
    if (applicationBusy || applicationMore || !applications.hasMore) return;
    const generation = applicationGenerationRef.current;
    setApplicationMore(true);
    setApplicationMoreError('');
    try {
      const keyword = query.trim();
      const status = tab === 'created' ? '' : applicationStatus;
      const sceneCodes = skillSceneCodes(activeScenes, dictionaryRef.current);
      const listed = await management.listingList({
        page: applications.page + 1,
        pageSize: SKILL_LISTING_PAGE_SIZE,
        ...(status ? { status } : {}),
        ...(keyword ? { keyword } : {}),
        ...(sceneCodes.length ? { scene: sceneCodes.join(',') } : {}),
        ...(builtinFilter === undefined ? {} : { builtin: builtinFilter }),
      });
      if (applicationGenerationRef.current !== generation) return;
      setApplications(current => appendSkillListingList(current, listed));
    } catch (cause) {
      if (applicationGenerationRef.current !== generation) return;
      setApplicationMoreError(messageOf(cause));
    } finally {
      if (applicationGenerationRef.current === generation) setApplicationMore(false);
    }
  };

  const openDetail = async (name: string) => {
    setError('');
    try { const detail = await management.detail(name); setSelected(detail); setSkillDocument(detail.document ?? ''); setEditing(false); setResource(undefined); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const beginSkillTask = async (kind: SkillTaskKind) => {
    setCreating(true); setError('');
    try { await startSkillTask(kind); }
    catch (cause) { setError(messageOf(cause)); setCreating(false); }
  };
  const trial = async (name: string) => {
    setCreating(true);
    setTrialErrors(current => { if (!(name in current)) return current; const next = { ...current }; delete next[name]; return next; });
    try { await startSkillTrial(name); }
    catch (cause) { setTrialErrors(current => ({ ...current, [name]: messageOf(cause) })); setCreating(false); }
  };
  /** 上架申请：只开本机表单弹窗；后台不可用时提示，不再跳转管理系统。 */
  const openListingApply = (seed?: SkillListingItem) => {
    setError('');
    if (!marketOn) {
      setNotice('当前未接入业务后台，无法提交上架申请。');
      return;
    }
    setListingLocalSeed(undefined);
    setListingDeliverableUrl(undefined);
    setListingSeed(seed);
    if (!listingOptions && !listingOptionsBusy) void loadListingOptions();
    setListingOpen(true);
  };
  /** 本机自建卡片「申请上架」：带上技能，弹窗自动打包回显英文名与技能包。 */
  const openListingFromLocal = (skill: ManagedSkillSummary) => {
    setError('');
    if (!marketOn) {
      setNotice('当前未接入业务后台，无法提交上架申请。');
      return;
    }
    setListingSeed(undefined);
    setListingDeliverableUrl(undefined);
    setListingLocalSeed(skill);
    if (!listingOptions && !listingOptionsBusy) void loadListingOptions();
    setListingOpen(true);
  };
  /** 对话产物卡片「上架申请」：从技能面板打开弹窗，宿主按产物动作地址读取并暂存。 */
  const openListingFromDeliverable = useCallback((actionUrl: string) => {
    setError('');
    if (!marketOn) {
      setNotice('当前未接入业务后台，无法提交上架申请。');
      return;
    }
    setListingSeed(undefined);
    setListingLocalSeed(undefined);
    setListingDeliverableUrl(actionUrl);
    if (!listingOptions && !listingOptionsBusy) void loadListingOptions();
    setListingOpen(true);
  }, [marketOn, listingOptions, listingOptionsBusy, loadListingOptions]);
  // 对话产物卡片跳转过来：技能面板就绪后消费待处理的上架请求并打开弹窗。
  useEffect(() => {
    if (!marketReady) return;
    const consume = () => {
      const actionUrl = takePendingDeliverableListing();
      if (actionUrl) openListingFromDeliverable(actionUrl);
    };
    const unsubscribe = subscribeDeliverableListing(consume);
    consume();
    return unsubscribe;
  }, [marketReady, openListingFromDeliverable]);
  const setEnabled = async (skill: ManagedSkillSummary, enabled: boolean) => {
    setError('');
    try { await management.setEnabled(skill.name, enabled); await refresh(); if (selected?.name === skill.name) await openDetail(skill.name); }
    catch (cause) { setError(messageOf(cause)); }
  };
  /** 恢复客户端内置技能到安装包原始副本：不依赖技能市场或后台。 */
  const restoreClientBuiltin = async (skill: ManagedSkillSummary | ManagedSkillDetail) => {
    if (restoring) return;
    setError(''); setNotice('');
    setRestoring(skill.name);
    try {
      const receipt = await management.restoreClientBuiltin(skill.name);
      await refresh();
      if (selected?.name === skill.name) await openDetail(skill.name);
      setNotice(receipt.restartRequired
        ? `已恢复「${skill.name}」的原始文件，请重启客户端后使用。`
        : `已恢复「${skill.name}」为客户端内置版本。`);
    } catch (cause) { setError(messageOf(cause)); }
    finally { setRestoring(undefined); }
  };
  /** 打开技能根目录：工具栏入口，直接定位共享技能安装位置。 */
  const openRootDirectory = async () => {
    setError('');
    try { await management.openDirectory(await management.rootPath()); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const openDirectory = async (skill: ManagedSkillSummary) => {
    setError('');
    try { const detail = selected?.name === skill.name ? selected : await management.detail(skill.name); if (!detail.directoryPath) throw new Error('该技能来源不提供可打开的本地目录。'); await management.openDirectory(detail.directoryPath); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const save = async () => {
    if (!selected?.revision) return;
    setBusy(true); setError('');
    try { const next = await management.update({ name: selected.name, document: skillDocument, expectedRevision: selected.revision }); setSelected(next); setSkillDocument(next.document ?? ''); setEditing(false); await refresh(); }
    catch (cause) { setError(messageOf(cause)); setBusy(false); }
  };
  const uninstall = async () => {
    if (!confirmUninstall) return;
    const { skill, impact, market } = confirmUninstall;
    setBusy(true); setError('');
    try {
      // 宿主在本机卸载成功后统一上报市场卸载记录（非市场技能自动跳过），reported 表示后台是否已记账。
      const receipt = await management.uninstall(skill.name, impact.revision);
      if (selected?.name === skill.name) setSelected(undefined);
      setConfirmUninstall(undefined);
      await refresh();
      // 市场卸载：重取市场列表让条目回到可安装状态，并如实反馈后台上报结果。
      if (market) {
        if (marketOn) await loadMarket(filter);
        setNotice(receipt.reported === false
          ? `已从本机卸载「${skill.title ?? skill.name}」，但后台卸载上报失败，后台记录可能未同步。`
          : `已卸载「${skill.title ?? skill.name}」`);
      }
    }
    catch (cause) { setError(messageOf(cause)); setBusy(false); setConfirmUninstall(undefined); }
  };
  const prepareUninstall = async (skill: ManagedSkillSummary) => {
    setError('');
    try { setConfirmUninstall({ skill, impact: await management.dependencyImpact(skill.name) }); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const openTrash = async () => {
    setError('');
    try { setTrash(await management.listTrash()); setTrashOpen(true); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const restore = async (entry: TrashedSkillSummary) => {
    setBusy(true); setError('');
    try { await management.restore(entry.id); setTrash(await management.listTrash()); await refresh(); }
    catch (cause) { setError(messageOf(cause)); setBusy(false); }
  };
  const openResource = async (path: string) => {
    if (!selected) return;
    setError('');
    try { const next = await management.resource(selected.name, path); setResource(next); setResourceDocument(next.document); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const beginResource = () => {
    const path = newResourcePath.trim();
    if (!path) return;
    setResource({ path, document: '', revision: '', isNew: true }); setResourceDocument(''); setNewResourcePath('');
  };
  const saveResource = async () => {
    if (!selected || !resource) return;
    setBusy(true); setError('');
    try {
      const next = await management.writeResource({ name: selected.name, path: resource.path, document: resourceDocument, expectedRevision: resource.isNew ? undefined : resource.revision });
      const detail = await management.detail(selected.name); setSelected(detail); setResource(next); setResourceDocument(next.document); await refresh();
    } catch (cause) { setError(messageOf(cause)); setBusy(false); }
  };
  const toggleBatchSelection = (name: string) => setSelectedNames(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]);
  const toggleBatch = () => { setBatchMode(value => !value); setSelectedNames([]); };
  const runBatch = async (action: 'enable' | 'disable' | 'uninstall') => {
    if (!selectedNames.length) return;
    setBusy(true); setError('');
    try {
      const result = await management.batch(selectedNames, action);
      const failed = result.results.filter(item => !item.ok);
      await refresh();
      setSelectedNames(failed.map(item => item.name));
      if (failed.length) setError(`${result.results.length - failed.length} 项成功，${failed.length} 项失败：${failed.map(item => `${item.name}（${item.error}）`).join('；')}`);
      else { setBatchMode(false); setSelectedNames([]); }
      setConfirmBatchUninstall(false);
    } catch (cause) { setError(messageOf(cause)); setBusy(false); setConfirmBatchUninstall(false); }
  };
  /** 打开市场详情：先展示条目信息，同时让宿主下载附件并取出 SKILL.md 正文。 */
  const openMarketDetail = async (entry: SkillMarketItem) => {
    setError(''); setNotice('');
    setMarketDetailId(entry.id);
    setMarketDoc(undefined); setMarketDocError(''); setMarketDocBusy(true);
    try { setMarketDoc(await management.marketDocument(entry.id)); }
    catch (cause) { setMarketDocError(messageOf(cause)); }
    finally { setMarketDocBusy(false); }
  };
  /**
   * 从市场安装到本机：宿主完成「后台安装上报 → 下载附件 → 官方导入链路」。
   * 期间卡片显示加载态与进度条；成功后刷新本地列表与市场列表（条目转为「已安装」），
   * 失败把原因留在该条目上（卡片可就地重试），不打断整个列表。
   */
  const finishMarketInstall = useCallback(async (entry: SkillMarketItem, result: SkillMarketInstallResult) => {
    // 就地更新这一条：安装后重拉整页会把列表闪成空白，安装过程的反馈也就白做了。
    setMarket(current => ({
      ...current,
      items: current.items.map(item => item.id === entry.id ? { ...item, installed: true, installedName: result.name } : item),
    }));
    // 本地列表仍要刷新（新技能要出现在「本地技能」里），但它不影响正在展示的市场页签。
    await refresh(true);
    const failed = result.dependencies?.filter(item => item.state === 'failed' || item.state === 'unresolved').length ?? 0;
    const installing = result.dependencies?.filter(item => item.state === 'installing').length ?? 0;
    setNotice(result.state === 'existing'
      ? `本机已有该技能（${result.name}），已标记为「已安装」。${failed ? `另有 ${failed} 个关联连接器未完成。` : ''}`
      : `已从市场安装「${result.name}」。${failed ? ` ${failed} 个关联连接器未完成，请在安装结果中查看。` : installing ? ` ${installing} 个关联连接器正在后台安装。` : ''}`);
  }, [refresh]);

  /** 点击安装先取依赖计划；查询失败不阻断原安装，确认弹窗会明确提示无法预演依赖。 */
  const installFromMarket = async (entry: SkillMarketItem) => {
    if (marketInstalling || marketPreparing) return;
    setError(''); setNotice('');
    setMarketFailures(current => {
      if (!(entry.id in current)) return current;
      const next = { ...current }; delete next[entry.id]; return next;
    });
    setMarketPreparing(entry.id);
    try {
      const plan = await management.marketDependencyPlan(entry.id);
      if (!plan.dependencies.length) {
        // 没有关联 MCP：不增加确认步骤，直接走原有安装与提示。
        await runMarketInstall(entry);
        return;
      }
      setDependencyInstall({ entry, plan, preparing: false });
    } catch (cause) {
      // 旧宿主/市场索引暂时不可用时仍允许安装；让用户在降级确认后继续，正式安装再由宿主解析。
      const message = `暂时无法预读关联连接器：${messageOf(cause)}。仍可继续安装技能。`;
      setDependencyInstall({
        entry, preparing: false, error: message,
        plan: { skill: { id: entry.id, title: entry.title, slug: entry.slug, ...(entry.version ? { version: entry.version } : {}) }, dependencies: [] },
      });
    } finally { setMarketPreparing(undefined); }
  };

  /** 真正执行市场安装；无依赖直装与弹窗确认共用。 */
  const runMarketInstall = async (entry: SkillMarketItem) => {
    setMarketInstalling(entry.id);
    try {
      const result = await management.marketInstall(entry.id);
      await finishMarketInstall(entry, result);
      if (result.dependencies?.length) {
        setDependencyInstall(current => current?.entry.id === entry.id
          ? { ...current, result, error: undefined }
          : { entry, plan: current?.plan, preparing: false, result });
      }
      setMarketDetailId(undefined);
    } catch (cause) {
      const message = messageOf(cause);
      setMarketFailures(all => ({ ...all, [entry.id]: message }));
      setDependencyInstall(latest => latest?.entry.id === entry.id ? { ...latest, error: message, result: undefined } : latest);
    } finally { setMarketInstalling(undefined); }
  };

  /** 用户确认后才真正下载技能；主技能失败保留原卡片错误，依赖失败则在结果弹窗逐项展示。 */
  const confirmMarketInstall = async () => {
    const current = dependencyInstall;
    if (!current || current.preparing || marketInstalling) return;
    setDependencyInstall({ ...current, error: undefined, result: undefined });
    await runMarketInstall(current.entry);
  };
  /**
   * 卸载市场安装的技能：直接复用本地技能卸载流程（依赖影响确认 → 移入回收目录），
   * 本机卸载完成后再上报 uninstall；不再在卸载前上报。
   */
  const uninstallFromMarket = async (entry: SkillMarketItem) => {
    setError(''); setNotice('');
    const local = skills.find(skill => skill.name === entry.installedName);
    if (!local) { setError('本机未找到该技能，请刷新后重试。'); return; }
    setMarketDetailId(undefined);
    try {
      setConfirmUninstall({
        skill: local,
        impact: await management.dependencyImpact(local.name),
        market: { id: entry.id, slug: entry.slug, name: entry.title },
      });
    }
    catch (cause) { setError(messageOf(cause)); }
  };
  /** 待审批上架申请可撤销（与专家台账 / 资产 status=2 同口径）。 */
  const listingWithdrawable = (item: SkillListingItem) => String(item.status ?? '') === '2';
  /** 已驳回：卡片 / 详情 / 编辑弹窗仅在此状态展示「驳回原因」。 */
  const listingRejected = (item: SkillListingItem) =>
    String(item.status ?? '') === '4' || /驳回|拒绝|不通过/u.test(item.statusText ?? '');
  /** 草稿 / 已驳回 / 已下架可再次申请、删除、编辑 / 再次上传。 */
  const listingRelistable = (item: SkillListingItem) => ['1', '4', '5'].includes(String(item.status ?? ''));
  const listingDeletable = listingRelistable;
  const listingEditable = listingRelistable;
  /** 审批通过已上架：可在「我的申请」直接安装到本机「我的技能」。 */
  const listingInstallable = (item: SkillListingItem) => String(item.status ?? '') === '3';
  const listingInstalledLocally = (item: SkillListingItem) =>
    skills.some(skill => skill.name === item.slug)
    || market.items.some(entry => entry.id === item.id && entry.installed === true);
  /** 已上架且本机未安装时可下架；已装需先卸载（对齐市场装卸）。 */
  /** 已上架即可下架；本机已装时与「卸载」并列，不互相遮蔽。 */
  const listingOfflinable = (item: SkillListingItem) => listingInstallable(item);
  /** 把申请台账条目转成市场安装入参：优先复用已加载的市场条目（含 mcpIds）。 */
  const marketEntryFromListing = (item: SkillListingItem): SkillMarketItem => {
    const fromMarket = market.items.find(entry => entry.id === item.id);
    if (fromMarket) return fromMarket;
    const local = skills.find(skill => skill.name === item.slug);
    return {
      id: item.id,
      title: item.title,
      slug: item.slug,
      description: item.description,
      ...(item.version ? { version: item.version } : {}),
      scenes: item.scenes,
      sceneLabels: item.sceneLabels,
      ...(item.icon ? { icon: item.icon } : {}),
      ...(item.color ? { color: item.color } : {}),
      mcpIds: [],
      authorized: true,
      applyStatus: 'none',
      ...(local ? { installed: true, installedName: local.name } : { installed: false }),
    };
  };
  /** 资产授权通过：把授权索引转成市场安装入参。 */
  const marketEntryFromAuthorized = (item: SkillMarketAuthorized): SkillMarketItem => {
    const fromMarket = market.items.find(entry => entry.id === item.id);
    if (fromMarket) return fromMarket;
    const local = skills.find(skill => skill.name === item.slug);
    return {
      id: item.id,
      title: item.title,
      slug: item.slug,
      description: '',
      scenes: [],
      sceneLabels: item.sceneLabels ?? [],
      ...(item.icon ? { icon: item.icon } : {}),
      mcpIds: [],
      authorized: true,
      applyStatus: item.applyStatus ?? 'approved',
      ...(item.builtin === undefined ? {} : { builtin: item.builtin }),
      ...(item.clientBuiltin === undefined ? {} : { clientBuiltin: item.clientBuiltin }),
      ...(local ? { installed: true, installedName: local.name } : { installed: false }),
    };
  };
  const confirmWithdrawListing = async () => {
    if (!pendingWithdraw || listingActionBusy) return;
    setListingActionBusy(true); setError(''); setNotice(''); setListingActionError('');
    try {
      const message = await management.withdrawListing({ id: pendingWithdraw.id });
      setPendingWithdraw(undefined);
      setApplicationId(current => current === pendingWithdraw.id ? undefined : current);
      setNotice(message?.trim() || '申请已撤回，技能已退回草稿，可再次申请上架。');
      void loadApplications({ keyword: query, status: applicationStatus });
    } catch (cause) { setListingActionError(messageOf(cause)); }
    finally { setListingActionBusy(false); }
  };
  const confirmDeleteListing = async () => {
    if (!pendingDelete || listingActionBusy) return;
    setListingActionBusy(true); setError(''); setNotice(''); setListingActionError('');
    try {
      const message = await management.deleteListing({ id: pendingDelete.id });
      setPendingDelete(undefined);
      setApplicationId(current => current === pendingDelete.id ? undefined : current);
      setNotice(message?.trim() || '技能档案已删除。');
      void loadApplications({ keyword: query, status: applicationStatus });
    } catch (cause) { setListingActionError(messageOf(cause)); }
    finally { setListingActionBusy(false); }
  };
  const submitRelist = async (reason: string) => {
    if (!relistTarget || listingActionBusy) return;
    setListingActionBusy(true); setListingActionError(''); setError(''); setNotice('');
    try {
      const message = await management.relistListing({ id: relistTarget.id, reason });
      setRelistTarget(undefined);
      setNotice(message?.trim() || '上架申请已提交，等待管理员审批。');
      void loadApplications({ keyword: query, status: applicationStatus });
    } catch (cause) { setListingActionError(messageOf(cause)); }
    finally { setListingActionBusy(false); }
  };
  const confirmOfflineListing = async (reason: string) => {
    if (!pendingOffline || listingActionBusy) return;
    setListingActionBusy(true); setError(''); setNotice(''); setListingActionError('');
    try {
      const message = await management.offlineListing({ id: pendingOffline.id, reason });
      setPendingOffline(undefined);
      setApplicationId(current => current === pendingOffline.id ? undefined : current);
      setNotice(message?.trim() || '技能已下架，可删除、编辑或再次上传。');
      void loadApplications({ keyword: query, status: applicationStatus });
    } catch (cause) { setListingActionError(messageOf(cause)); }
    finally { setListingActionBusy(false); }
  };
  /** 授权申请 / 取消申请：桌面弹窗直提。 */
  const openAuthApply = (mode: AssetApplyMode, entry: { readonly id: string; readonly title?: string }) => {
    setError(''); setNotice(''); setAuthError('');
    setAuthTarget({ id: entry.id, title: entry.title?.trim() || entry.id, mode });
  };
  const submitAuthApply = async (reason: string) => {
    if (!authTarget || authBusy) return;
    setAuthBusy(true); setAuthError('');
    try {
      if (authTarget.mode === 'apply') await management.applyAsset({ assetId: authTarget.id, reason });
      else await management.withdrawAsset({ assetId: authTarget.id });
      setAuthTarget(undefined);
      setNotice(authTarget.mode === 'apply' ? '授权申请已提交。' : '授权申请已撤回。');
      pendingAuthRefresh.current = true;
      void loadAuthorized(true);
      if (tab === 'market') void loadMarket({ scenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: authFilter, apply: applyFilter });
    } catch (cause) { setAuthError(messageOf(cause)); }
    finally { setAuthBusy(false); }
  };
  const switchTab = (next: 'mine' | 'created' | 'applications' | 'market') => {
    window.clearTimeout(queryTimerRef.current);
    setBatchMode(false);
    setSelectedNames([]);
    setStatusFilterOpen(false);
    // 提示属于上一个页签的操作结果，切页签时一并清掉，否则出错信息会跟到另一个页签上。
    setError('');
    setNotice('');
    // 用户主动点页签：每次进入都按当前筛选重新取数，但保留已选业务场景/内置筛选/关键词。
    setTab(next);
    if (next === 'market' && marketOn) void loadMarket({ scenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: authFilter, apply: applyFilter });
    if (next === 'mine' && marketOn) void loadAuthorized(true);
    // 「我的创建」只拉 create_by 档案；顺带刷新授权索引，供「我的申请」页签合计用。
    if (next === 'created' && marketOn) {
      void loadAuthorized(true);
      void loadApplications({ keyword: query, status: '', builtin: builtinFilter, scenes });
    }
    if (next === 'applications' && marketOn) {
      void loadAuthorized(true);
      if (applyKind === 'listing') void loadApplications({ keyword: query, status: applicationStatus });
    }
  };
  const switchApplyKind = (next: 'listing' | 'asset') => {
    window.clearTimeout(queryTimerRef.current);
    setError('');
    setNotice('');
    setStatusFilterOpen(false);
    setApplyKind(next);
    if (next === 'listing' && marketOn) void loadApplications({ keyword: query, status: applicationStatus });
    if (next === 'asset' && marketOn) void loadAuthorized(true);
  };
  /**
   * 查看客户端内置技能：本地页签直接按本地结论过滤；市场页签关闭时把 excludeClientBuiltin
   * 下发给后台，只返回非客户端内置记录，开启时不下发该条件、返回全部。
   */
  const toggleShowClientBuiltin = () => {
    const next = !showClientBuiltin;
    showClientBuiltinRef.current = next;
    setShowClientBuiltin(next);
    persistShowClientBuiltin(next);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    void loadMarket({ scenes: activeScenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin: next, auth: authFilter, apply: applyFilter });
  };
  /** 是否内置是单选：胶囊栏只在「选中一个」与「全部」之间切换。 */
  const changeBuiltin = (next: readonly string[]) => {
    const value = next.length ? next[next.length - 1] === BUILTIN_YES : undefined;
    setBuiltinFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (!marketOn) return;
    if (tab === 'market') {
      void loadMarket({ scenes: activeScenes, keyword: query, builtin: value, install: installFilter, showClientBuiltin, auth: authFilter, apply: applyFilter });
      return;
    }
    if (tab === 'created') void loadApplications({ keyword: query, status: '', builtin: value, scenes: activeScenes });
  };
  /**
   * 安装状态：本机判定，只改客户端过滤条件。其它服务端条件不变，因此不重新请求后台，
   * 但需要保证已加载的数据够展示一页，不足时补拉。
   */
  const changeInstall = (next: readonly string[]) => {
    const label = next[next.length - 1];
    const value = next.length ? (label === INSTALL_OPTIONS[0] ? 'installed' as const : 'uninstalled' as const) : undefined;
    setInstallFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    if (!needsFill(market.items, value) || !market.hasMore) return;
    void loadMarket({ scenes: activeScenes, keyword: query, builtin: builtinFilter, install: value, showClientBuiltin, auth: authFilter, apply: applyFilter });
  };
  /** 授权状态是服务端条件：明确的一次点击，立即从第 1 页重新取数。 */
  const changeAuth = (next: readonly string[]) => {
    const label = next[next.length - 1];
    const value = next.length ? (label === AUTH_OPTIONS[0] ? 'Y' as const : 'N' as const) : undefined;
    setAuthFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    void loadMarket({ scenes: activeScenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: value, apply: applyFilter });
  };
  /** 申请状态是服务端条件：与授权状态同口径，点击即重新取数。 */
  const changeApply = (next: readonly string[]) => {
    const label = next[next.length - 1];
    const value = next.length ? APPLY_VALUE[label] : undefined;
    setApplyFilter(value);
    window.clearTimeout(queryTimerRef.current);
    if (tab !== 'market' || !marketOn) return;
    void loadMarket({ scenes: activeScenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: authFilter, apply: value });
  };
  const changeScene = (next: readonly string[]) => {
    setScenes(next);
    // 业务场景是明确的一次点击，立即取数；同时作废还在等待中的关键词请求，避免重复请求。
    window.clearTimeout(queryTimerRef.current);
    if (!marketOn) return;
    if (tab === 'market') {
      void loadMarket({ scenes: next, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: authFilter, apply: applyFilter });
      return;
    }
    if (tab === 'created') void loadApplications({ keyword: query, status: '', builtin: builtinFilter, scenes: next });
  };
  const changeQuery = (next: string) => {
    setQuery(next);
    // 「我的技能 / 资产申请」关键词即时本地过滤；「我的创建」上架档案与市场 /「上架申请」交给服务端。
    if (tab === 'mine' || (tab === 'applications' && applyKind === 'asset')) return;
    window.clearTimeout(queryTimerRef.current);
    queryTimerRef.current = window.setTimeout(() => {
      if (tab === 'market' && marketOn) void loadMarket({ scenes: activeScenes, keyword: next, builtin: builtinFilter, install: installFilter, showClientBuiltin, auth: authFilter, apply: applyFilter });
      else if (tab === 'created' && marketOn) void loadApplications({ keyword: next, status: '', builtin: builtinFilter, scenes: activeScenes });
      else if (tab === 'applications' && applyKind === 'listing' && marketOn) void loadApplications({ keyword: next, status: applicationStatus });
    }, MARKET_QUERY_DEBOUNCE_MS);
  };
  /** 审批状态是明确的一次点击，立即取数，并让页签数字跟着新的查询条件更新。 */
  const changeApplicationStatus = (next: string) => {
    setApplicationStatus(next);
    setStatusFilterOpen(false);
    setNotice('');
    setError('');
    window.clearTimeout(queryTimerRef.current);
    void loadApplications({ keyword: query, status: next });
  };
  /** 提交申请成功后：回到「我的申请 → 上架申请」全量第一页，确保刚提交的记录可见。 */
  const focusApplications = () => {
    setTab('applications');
    setApplyKind('listing');
    setQuery('');
    setScenes([]);
    setBuiltinFilter(undefined);
    setInstallFilter(undefined);
    setAuthFilter(undefined);
    setApplyFilter(undefined);
    setBatchMode(false);
    setSelectedNames([]);
    setApplicationStatus('');
    setError('');
    setNotice('');
    window.clearTimeout(queryTimerRef.current);
    if (marketOn) void loadApplications({ keyword: '', status: '' });
  };

  /** 授权技能索引：标识（skillNameEn）优先、名称（skillName）兜底，用于本地技能的业务场景匹配。 */
  const slugScenes = useMemo(() => new Map(authorized.map(row => [row.slug.trim().toLowerCase(), row.sceneLabels])), [authorized]);
  const titleScenes = useMemo(() => new Map(authorized.map(row => [row.title.trim().toLowerCase(), row.sceneLabels])), [authorized]);
  /** 授权技能索引里的内置属性：口径与业务场景一致，标识优先、名称兜底。 */
  const slugBuiltin = useMemo(() => new Map(authorized.map(row => [row.slug.trim().toLowerCase(), row.builtin === true])), [authorized]);
  const titleBuiltin = useMemo(() => new Map(authorized.map(row => [row.title.trim().toLowerCase(), row.builtin === true])), [authorized]);
  /** 市场授权条目标识 → 中文名称：本地 SKILL.md 没有 title 时用它兜底显示。 */
  const marketTitles = useMemo(() => new Map(authorized.flatMap(row => {
    const slug = row.slug.trim().toLowerCase();
    const title = row.title.trim();
    return slug && title ? [[slug, title] as const] : [];
  })), [authorized]);
  /** 市场授权条目的图标：标识优先、名称兜底，本地技能没有自带图标时与技能市场保持一致。 */
  const slugIcons = useMemo(() => new Map(authorized.flatMap(row => {
    const slug = row.slug.trim().toLowerCase();
    return row.icon && slug ? [[slug, row.icon] as const] : [];
  })), [authorized]);
  const titleIcons = useMemo(() => new Map(authorized.flatMap(row => {
    const title = row.title.trim().toLowerCase();
    return row.icon && title ? [[title, row.icon] as const] : [];
  })), [authorized]);
  /** 本地技能的展示图标：自带图标优先，其次市场同名条目，都没有时由 SkillMark 回退名称首字符。 */
  const marketIconOf = (skill: ManagedSkillSummary): string | undefined =>
    skill.iconUrl
    ?? slugIcons.get(skill.name.trim().toLowerCase())
    ?? titleIcons.get((skill.title ?? '').trim().toLowerCase())
    ?? titleIcons.get(skill.name.trim().toLowerCase());
  /**
   * 本地技能的展示名称：SKILL.md 自带 title 优先，其次用市场下发的中文名称，
   * 两者都没有时回退到技能标识（name）。安装不改写 SKILL.md，标识始终保持官方口径。
   */
  const titleOf = (skill: ManagedSkillSummary): string => {
    const local = skill.title?.trim();
    if (local && local !== skill.name) return local;
    return marketTitles.get(skill.name.trim().toLowerCase()) ?? local ?? skill.name;
  };
  /** 本地技能的业务场景文案：匹配不到后台授权条目时为空，界面不显示占位。 */
  const scenesOf = (skill: ManagedSkillSummary): readonly string[] =>
    slugScenes.get(skill.name.trim().toLowerCase())
    ?? titleScenes.get((skill.title ?? '').trim().toLowerCase())
    ?? titleScenes.get(skill.name.trim().toLowerCase())
    ?? [];
  /**
   * 本地技能的「是否内置」：市场索引里有该技能时以它为准（管理员后台改动即时生效，市场是唯一真相）；
   * 索引里没有时（随包内置技能不在市场索引中）退回本机安装记录里的最后一次同步结果，
   * 市场索引整体不可用时同样用安装记录兜底。
   */
  const builtinOf = (skill: ManagedSkillSummary): boolean => {
    const indexed = authorizedReady
      ? slugBuiltin.get(skill.name.trim().toLowerCase())
        ?? titleBuiltin.get((skill.title ?? '').trim().toLowerCase())
        ?? titleBuiltin.get(skill.name.trim().toLowerCase())
      : undefined;
    return indexed ?? skill.builtin === true;
  };
  /**
   * 授权索引里的「是否客户端内置」：按后台 id、技能标识、名称三张表分别聚合。
   * 同名多条记录时取「或」（任一为 1 即按客户端内置处理），避免把随包资产误放开成可卸载。
   */
  const clientBuiltinIndex = useMemo(() => {
    const ids = new Map<string, boolean>();
    const slugs = new Map<string, boolean>();
    const titles = new Map<string, boolean>();
    const add = (map: Map<string, boolean>, key: string | undefined, value: boolean) => {
      const normalized = key?.trim().toLowerCase();
      if (!normalized) return;
      map.set(normalized, (map.get(normalized) ?? false) || value);
    };
    for (const row of authorized) {
      const value = row.clientBuiltin === true;
      add(ids, row.id, value); add(slugs, row.slug, value); add(titles, row.title, value);
    }
    return { ids, slugs, titles };
  }, [authorized]);
  /**
   * 本地技能的「是否客户端内置」：按后台 id（安装清单 assetId）优先，其次技能标识、名称；
   * 索引里完全匹配不到或市场不可用时回退到宿主按随包来源给出的本地兜底。
   */
  const clientBuiltinOf = (skill: ManagedSkillSummary): boolean => {
    // 宿主按客户端基线/随包来源给出的本地结论优先，避免市场索引缺少运行时技能时误判为非内置。
    if (skill.clientBuiltin === true) return true;
    const id = skill.assetId?.trim().toLowerCase();
    const indexed = authorizedReady
      ? (id ? clientBuiltinIndex.ids.get(id) : undefined)
        ?? clientBuiltinIndex.slugs.get(skill.name.trim().toLowerCase())
        ?? clientBuiltinIndex.titles.get((skill.title ?? '').trim().toLowerCase())
        ?? clientBuiltinIndex.titles.get(skill.name.trim().toLowerCase())
      : undefined;
    return indexed ?? false;
  };
  /**
   * 本地技能对应的市场索引项：按后台 id（安装清单 assetId）优先，其次技能标识、名称。
   * 用于在本地卡片上展示授权/申请状态并给出申请入口，口径与技能市场一致。
   */
  const marketRefOf = (skill: ManagedSkillSummary): SkillMarketAuthorized | undefined => {
    if (!authorizedReady) return undefined;
    const id = skill.assetId?.trim().toLowerCase();
    const byId = id ? authorized.find(row => row.id.trim().toLowerCase() === id) : undefined;
    if (byId) return byId;
    const slug = skill.name.trim().toLowerCase();
    const title = (skill.title ?? '').trim().toLowerCase();
    return authorized.find(row => row.slug.trim().toLowerCase() === slug)
      ?? (title ? authorized.find(row => row.title.trim().toLowerCase() === title) : undefined);
  };
  /**
   * 市场条目的「已安装」状态由宿主判定（安装记录 + 本机技能标识/名称匹配，见 SkillMarketService），
   * 界面只负责展示，因此卡片上的「＋」与详情页的「安装 / 卸载」始终跟着它走。
   */
  const isInstalled = (entry: SkillMarketItem) => entry.installed === true;
  /** 关闸时后台 isAuthorized 一律按 Y：安装按钮不因未授权置灰，申请类入口隐藏。 */
  const authorizedOf = (entry: SkillMarketItem): boolean => gateEnforced ? entry.authorized === true : true;
  /**
   * 技能不可用的原因文案：授权问题优先（后台撤权需要先重新申请），
   * 其次才是完整性（本地文件被修改，需要重新安装）。两者都只在各自卡片上展示。
   */
  const blockedReasonOf = (skill: ManagedSkillSummary): string | undefined =>
    skill.authState !== undefined ? skill.authReason : skill.integrityReason;

  const dictTexts = marketDict.map(item => item.text);
  /**
   * 业务场景栏只展示后台字典项：字典是筛选的唯一口径（文案要映射回 value 才能下发 bizScene）。
   * 技能列表里出现、但字典没有的场景不再追加，避免出现「选中了却筛不出来」的胶囊。
   */
  const options = dictTexts;
  /** 只保留当前页签仍存在的选中项：切页签或字典变化后，失效的选择自动丢弃。 */
  const activeScenes = scenes.filter(name => options.includes(name));
  const filter: SkillMarketFilter = { scenes: activeScenes, keyword: query, builtin: builtinFilter, install: installFilter, showClientBuiltin, ...(gateEnforced ? { auth: authFilter, apply: applyFilter } : {}) };
  /** 安装状态是客户端过滤：卡片渲染只用这里的可见条目。 */
  const marketEntries = marketItemsByInstall(market.items, installFilter);

  // 技能列表只在用户主动操作时取数：进入页面、点击页签、点刷新、改筛选/检索、安装或卸载之后。
  // 窗口焦点、visibilitychange 等隐式信号不触发任何查询。

  /**
   * 尚未进入上架台账的本机自建：可直接点「申请上架」。
   * 已上架/已装市场的账号作品改由上架台账（applications）表达，避免被 assetId 滤空。
   */
  const isListingCandidate = (skill: ManagedSkillSummary): boolean =>
    skill.manageable && !skill.assetId && skill.clientBuiltin !== true && skill.ownedByMe !== false;
  const listingCandidates = skills.filter(isListingCandidate);
  const normalizedQuery = query.trim().toLowerCase();
  const matchesLocalFilter = (skill: ManagedSkillSummary): boolean => {
    const sceneLabels = scenesOf(skill);
    const text = `${skill.name} ${titleOf(skill)} ${skill.localizedDescription ?? skill.description} ${skill.whenToUse ?? ''} ${sceneLabels.join(' ')}`;
    return text.toLowerCase().includes(normalizedQuery) && (!activeScenes.length || sceneLabels.some(label => activeScenes.includes(label)));
  };
  /** 本地技能：开关关闭时隐藏客户端内置技能。 */
  const visibleLocal = skills.filter(skill => matchesLocalFilter(skill) && (showClientBuiltin || !clientBuiltinOf(skill)));
  const localList = visibleLocal;
  /** 当前筛选条件下被开关隐藏的本地客户端内置技能数量：用于空状态引导。 */
  const hiddenLocalClientBuiltin = showClientBuiltin ? 0 : skills.filter(skill => clientBuiltinOf(skill) && matchesLocalFilter(skill)).length;
  /** 标题行开关旁的数量角标：随当前页签展示对应的客户端内置技能数量。 */
  const clientBuiltinCount = tab === 'mine'
    ? skills.filter(skill => clientBuiltinOf(skill)).length
    : tab === 'market' && authorizedReady
      ? authorized.filter(row => row.clientBuiltin === true).length
      : undefined;
  /**
   * 「我的创建」：只展示当前账号 create_by 的后台档案；是否内置 / 业务场景已由服务端筛选。
   * 本机未入账自建不进此页签。
   */
  const createdListings = applications.items;
  const marketEntry = marketDetailId ? market.items.find(entry => entry.id === marketDetailId) : undefined;
  /**
   * 已有数据时后台静默刷新：重取列表（切页签、换筛选）不把正在展示的卡片换成空白或「读取中」，
   * 只有首次加载（还没有任何数据）才显示读取提示。
   */
  const marketVisible = !marketError && marketEntries.length > 0;
  const marketEmpty = !marketBusy && !marketError && marketEntries.length === 0;
  /** 我的申请：详情按申请单 id 定位；状态文案优先字典，字典缺失时回退后台下发的 status_dictText。 */
  const applicationEntry = applicationId ? applications.items.find(item => item.id === applicationId) : undefined;
  // 列表刷新后申请单不再存在（被筛掉或已删除）时关掉详情，避免下次加载时意外弹出。
  useEffect(() => {
    if (applicationId && !applications.items.some(item => item.id === applicationId)) setApplicationId(undefined);
  }, [applicationId, applications]);
  const applicationStatusOptions = listingOptions?.statuses ?? [];
  const statusTextOf = (item: SkillListingItem) =>
    applicationStatusOptions.find(option => option.value === item.status)?.label
    ?? item.statusText
    ?? LISTING_STATUS_LABEL[String(item.status ?? '')]
    ?? (item.status ? `状态 ${item.status}` : '未知状态');
  const applicationVisible = !applicationError && applications.items.length > 0;
  const applicationEmpty = !applicationBusy && !applicationError && applications.items.length === 0;
  const capabilityTabs = [['experts', '专家'], ['skills', '技能'], ['connectors', '连接器']] as const;
  const capabilityKey: Record<string, string> = { experts: 'workdsh-experts', skills: 'workdsh-skills', connectors: 'workdsh-connectors' };
  /** 资产授权申请总数（不计当前筛选），供「我的申请」一级页签合计。 */
  const assetApplyTotal = authorized.filter(row => Boolean(row.applyStatus) && row.applyStatus !== 'none').length;
  const assetApplications = authorized.filter(row => {
    if (!row.applyStatus || row.applyStatus === 'none') return false;
    if (assetApplyStatus && row.applyStatus !== assetApplyStatus) return false;
    const q = normalizedQuery;
    if (!q) return true;
    return `${row.title} ${row.slug}`.toLowerCase().includes(q);
  });
  /** 「我的申请」一级计数：上架申请 + 资产授权申请。 */
  const myApplicationsCount = (applications.total || 0) + assetApplyTotal;
  const createdTotal = createdListings.length;
  const createdBusy = applicationBusy;
  const mineBusy = tab === 'applications' && applyKind === 'listing'
    ? applicationBusy
    : tab === 'created'
      ? createdBusy
      : busy;
  const counts = tab === 'mine'
    ? `共 ${skills.length} 个本机技能 · 当前显示 ${visibleLocal.length} 个${listingCandidates.length ? ` · 其中 ${listingCandidates.length} 个可申请上架` : ''}`
    : tab === 'created'
      ? `共 ${applications.total || createdListings.length} 条我上架创建的 · 当前显示 ${createdTotal} 个`
      : tab === 'applications'
        ? (applyKind === 'listing'
          ? `共 ${applications.total} 条上架申请 · 当前显示 ${applications.items.length} 条`
          : `共 ${assetApplications.length} 条资产申请`)
        : `共 ${market.total} 个技能 · 当前显示 ${marketEntries.length} 个`;
  const countsLine = <div role="status" aria-live="polite" className={error ? 'error counts' : notice ? 'notice counts' : 'muted counts'}>{(tab === 'market' ? marketBusy : mineBusy) ? '正在读取…' : error || notice || counts}</div>;
  /**
   * 查询覆盖层：只统计当前页签的列表请求。
   * 请求一发出就显示；请求结束（成功、失败、超时）或组件卸载时随状态复位立即移除。
   */
  const listingBusy = tab === 'market' ? marketBusy : mineBusy;
  /**
   * 首屏骨架：只有当前页签还没有任何数据且正在加载时才用；
   * 已有数据时仍用覆盖层，避免刷新把正在看的内容换成占位卡。
   */
  const localSkeleton = tab === 'mine' && busy && !skills.length;
  const createdSkeleton = tab === 'created' && createdBusy && !createdTotal;
  const marketSkeleton = tab === 'market' && marketBusy && !market.items.length;
  const skeletonVisible = localSkeleton || createdSkeleton || marketSkeleton;
  /** 骨架屏已经表达了加载态，不再叠加覆盖层。 */
  const overlayVisible = listingBusy && !skeletonVisible;
  const batchBar = <div className="batch-bar" role="toolbar" aria-label="批量管理技能"><span>已选择 {selectedNames.length} 项</span><Button disabled={!selectedNames.length || busy} onClick={() => void runBatch('enable')}>启用</Button><Button disabled={!selectedNames.length || busy} onClick={() => void runBatch('disable')}>停用</Button><Button tone="danger" className="danger" disabled={!selectedNames.length || busy} onClick={() => setConfirmBatchUninstall(true)}>卸载</Button></div>;
  const renderSkillCard = (skill: ManagedSkillSummary) => {
    const sceneText = scenesOf(skill).join(' · ');
    const title = titleOf(skill);
    const blocked = skill.authState !== undefined || skill.integrityState !== undefined;
    // 随客户端内置：默认启用、不允许停用和卸载；索引不可用时由宿主按随包来源兜底。
    const clientBuiltin = clientBuiltinOf(skill);
    // 只有「授权已失效」的技能才展示授权/申请状态与申请入口，其它技能保持原样。
    const revoked = gateEnforced && skill.authState === 'revoked';
    const unlisted = skill.authState === 'unlisted';
    const expired = expiryNoticeOf(skill.expiresAt);
    const marketRef = revoked ? marketRefOf(skill) : undefined;
    const applyRef = marketRef?.applyStatus;
    const applyApplicable = revoked && applyRef !== 'pending';
    const applyCancelable = revoked && applyRef === 'pending';
    const version = skill.version ? `v${skill.version.replace(/^v/iu, '')}` : undefined;
    return <article className={`card local-card ${skill.state === 'disabled' || blocked ? 'disabled' : skill.state === 'invalid' ? 'invalid' : ''}`} key={skill.name}>
      <div className="card-top">{batchMode && skill.manageable ? <button className="batch-check" role="checkbox" aria-checked={selectedNames.includes(skill.name)} aria-label={`选择技能 ${skill.name}`} onClick={() => toggleBatchSelection(skill.name)}>{selectedNames.includes(skill.name) ? '✓' : ''}</button> : null}<button className="card-open" aria-label={`查看技能 ${skill.name}`} onClick={() => batchMode && skill.manageable ? toggleBatchSelection(skill.name) : void openDetail(skill.name)}><SkillMark name={skill.name} title={title} iconUrl={marketIconOf(skill)} /><span className="card-title"><strong title={title}>{title}</strong>{title !== skill.name ? <small className="market-slug" title={skill.name}>{skill.name}</small> : null}</span></button>
        {!batchMode && !clientBuiltin && <button className="switch" role="switch" disabled={!skill.manageable || skill.state === 'invalid' || blocked} aria-checked={skill.state === 'enabled' && !blocked} aria-label={`${skill.state === 'enabled' ? '停用' : '启用'}技能 ${skill.name}`} onClick={() => void setEnabled(skill, skill.state !== 'enabled')} />}
      </div>
      {sceneText ? <span className="skill-scene" title={sceneText}>{sceneText}</span> : null}
      <p className="card-summary">{skill.localizedDescription ?? skill.description}</p>
      {skill.state === 'invalid' && <small className="diagnostic">需要修复 · {skill.diagnostics?.[0]?.message}</small>}{blockedReasonOf(skill) ? <small className="auth-reason">{blockedReasonOf(skill)}</small> : null}{trialErrors[skill.name] ? <small className="auth-reason" role="alert">{trialErrors[skill.name]}</small> : null}
      {/* 与技能市场一致：第一行状态标签靠左，第二行操作按钮靠右。 */}
      <div className="market-card-foot">
        <div className="market-card-tags">
          {clientBuiltin ? <TongyunTagSingle tone="green">已启用</TongyunTagSingle> : null}
          {version ? <TongyunTagSingle>{formatTagVersion(version)}</TongyunTagSingle> : null}
          {revoked ? <TongyunTagSingle auth={false}>未授权</TongyunTagSingle> : null}
          {unlisted ? <TongyunTagSingle auth={false}>未登记</TongyunTagSingle> : null}
          {expired ? <TongyunTagSingle auth={false}>{expired}</TongyunTagSingle> : null}
          {revoked && applyRef ? <TongyunTagSingle tone={applyStatusTone(applyRef)}>{APPLY_LABEL[applyRef]}</TongyunTagSingle> : null}
        </div>
        <div className="market-card-actions">
          {/* 客户端内置技能被修改后提供一键还原；其他技能不展示该入口。 */}
          {clientBuiltin && skill.integrityState !== undefined
            ? <button type="button" className="market-action primary" aria-label={`恢复原状 ${title}`} disabled={Boolean(restoring)} onClick={() => void restoreClientBuiltin(skill)}>{restoring === skill.name ? '恢复中…' : '恢复原状'}</button>
            : null}
          {/* 不可用的技能不展示「去试试」：试用只对当前真正可调用的技能有意义。 */}
          {(skill.state === 'enabled' || skill.state === 'readonly') && !blocked
            ? <button type="button" className="market-action primary" aria-label={`试用技能 ${title}`} onClick={() => void trial(skill.name)}>去试试</button>
            : null}
          {applyCancelable && marketRef ? <button type="button" className="market-action primary" aria-label={`取消申请 ${title}`} disabled={authBusy} onClick={() => openAuthApply('withdraw', { id: marketRef.id, title })}>取消申请</button> : null}
          {applyApplicable && marketRef ? <button type="button" className="market-action primary" aria-label={`申请技能 ${title}`} disabled={authBusy} onClick={() => openAuthApply('apply', { id: marketRef.id, title })}>申请</button> : null}
          {/* 自建未上架：从「我的创建」直接发起上架申请（走本机表单，不是授权申请）。 */}
          {isListingCandidate(skill) && marketOn ? <button type="button" className="market-action primary" aria-label={`申请上架 ${title}`} disabled={listingOptionsBusy} onClick={() => void openListingFromLocal(skill)}>申请上架</button> : null}
          {skill.manageable && !clientBuiltin ? <button type="button" className="market-action danger" aria-label={`卸载技能 ${title}`} onClick={() => void prepareUninstall(skill)}>卸载</button> : null}
        </div>
      </div>
    </article>;
  };
  const renderMarketCard = (entry: SkillMarketItem) => {
    const sceneText = skillMarketSceneText(entry, marketDict);
    const installing = marketInstalling === entry.id;
    const preparing = marketPreparing === entry.id;
    const failure = marketFailures[entry.id];
    const installed = isInstalled(entry);
    const authorized = authorizedOf(entry);
    // 申请状态只在未授权时参与按钮：只有「申请中」是取消申请；已通过但被后台撤权的仍要能重新申请。
    const applicable = gateEnforced && !authorized && entry.applyStatus !== 'pending';
    const cancelable = gateEnforced && !authorized && entry.applyStatus === 'pending';
    return <article className={`card market-card${installing ? ' is-installing' : ''}`} key={entry.id}>
      <button className="card-open" aria-label={`查看技能 ${entry.title}`} onClick={() => void openMarketDetail(entry)}><SkillMark name={entry.slug} title={entry.title} iconUrl={entry.icon} /><span className="card-title"><strong title={entry.title}>{entry.title}</strong><small className="market-slug" title={entry.slug}>{entry.slug}</small></span></button>
      {sceneText ? <small className="tag" title={sceneText}>{sceneText}</small> : null}
      <p className="muted">{entry.description}</p>
      <div className="market-card-foot">
        {/* 第一行：状态标签靠左；第二行：操作按钮靠右。 */}
        <div className="market-card-tags">
          {entry.version ? <TongyunTagSingle>{formatTagVersion(entry.version)}</TongyunTagSingle> : null}
          <TongyunTagSingle tone={entry.builtin ? 'gray' : 'cyan'}>{entry.builtin ? '内置' : '非内置'}</TongyunTagSingle>
          <TongyunTagSingle tone={installed ? 'green' : 'gray'}>{installed ? '已安装' : '未安装'}</TongyunTagSingle>
          {/* 授权状态只看 isAuthorized；关闸时不做授权判定，隐藏授权与申请状态标签。 */}
          {gateEnforced ? <>
            <TongyunTagSingle auth={authorized}>{authorized ? '已授权' : '未授权'}</TongyunTagSingle>
            <TongyunTagSingle tone={applyStatusTone(entry.applyStatus)}>{APPLY_LABEL[entry.applyStatus]}</TongyunTagSingle>
          </> : null}
        </div>
        <div className="market-card-actions">
          {!installed && authorized
            ? installing || preparing
              ? <span className="plus installing" role="status" aria-label={preparing ? `正在检查 ${entry.title} 的关联依赖` : `正在安装 ${entry.title}`}><i className="spinner" /></span>
              : <button type="button" className="install" aria-label={`安装技能 ${entry.title}`} title="安装到本机" disabled={Boolean(marketInstalling) || Boolean(marketPreparing)} onClick={() => void installFromMarket(entry)}>安装</button>
            : null}
          {cancelable ? <button type="button" className="install" aria-label={`取消申请 ${entry.title}`} disabled={authBusy} onClick={() => openAuthApply('withdraw', entry)}>取消申请</button> : null}
          {applicable ? <button type="button" className="install" aria-label={`申请技能 ${entry.title}`} disabled={authBusy} onClick={() => openAuthApply('apply', entry)}>申请</button> : null}
          {/* 危险操作固定靠右：随客户端内置的技能随安装包发布，市场侧不提供卸载入口。 */}
          {installed && entry.clientBuiltin !== true ? <button type="button" className="market-action danger" aria-label={`卸载技能 ${entry.title}`} onClick={() => void uninstallFromMarket(entry)}>卸载</button> : null}
        </div>
      </div>
      {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${entry.title}`}><i className="install-bar-fill" /></div> : null}
      {failure && !installed ? <p className="card-error" role="alert">{failure}</p> : null}
    </article>;
  };
  /** 我的一条上架申请：与「我的技能」本地卡同构（图标/场景/摘要 + 标签行 + market-action 操作行）。 */
  const renderApplicationCard = (item: SkillListingItem) => {
    const sceneText = item.sceneLabels.join(' · ');
    const statusText = statusTextOf(item);
    const listed = listingInstallable(item);
    const installed = listingInstalledLocally(item);
    const installing = marketInstalling === item.id;
    const preparing = marketPreparing === item.id;
    return <article className={`card local-card${installing ? ' is-installing' : ''}`} key={item.id}>
      <div className="card-top">
        <button className="card-open" aria-label={`查看申请 ${item.title}`} onClick={() => setApplicationId(item.id)}>
          <SkillMark name={item.slug} title={item.title} iconUrl={item.icon} />
          <span className="card-title">
            <strong title={item.title}>{item.title}</strong>
            <small className="market-slug" title={item.slug}>{item.slug}</small>
          </span>
        </button>
      </div>
      {sceneText ? <span className="skill-scene" title={sceneText}>{sceneText}</span> : null}
      <p className="card-summary">{item.description || '（暂无简介）'}</p>
      {listingRejected(item) && item.comments?.trim() ? <small className="auth-reason" title={item.comments}>驳回原因：{item.comments.trim()}</small> : null}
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
            ? installing || preparing
              ? <span className="plus installing" role="status" aria-label={preparing ? `正在检查 ${item.title}` : `正在安装 ${item.title}`}><i className="spinner" /></span>
              : <button type="button" className="market-action primary" aria-label={`安装技能 ${item.title}`} disabled={listingActionBusy || Boolean(marketInstalling) || Boolean(marketPreparing)} onClick={() => void installFromMarket(marketEntryFromListing(item))}>安装</button>
            : null}
          {listed && installed
            ? <button type="button" className="market-action danger" aria-label={`卸载技能 ${item.title}`} disabled={listingActionBusy || busy} onClick={() => void uninstallFromMarket(marketEntryFromListing(item))}>卸载</button>
            : null}
          {listingEditable(item) ? <button type="button" className="market-action" aria-label={`编辑 ${item.title}`} disabled={listingActionBusy || listingOptionsBusy} onClick={() => void openListingApply(item)}>编辑</button> : null}
          {listingRelistable(item) ? <button type="button" className="market-action primary" aria-label={`再次上传 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setRelistTarget(item); }}>再次上传</button> : null}
          {listingWithdrawable(item) ? <button type="button" className="market-action danger" aria-label={`撤销申请 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingWithdraw(item); }}>撤销申请</button> : null}
          {listingOfflinable(item) ? <button type="button" className="market-action danger" aria-label={`下架 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingOffline(item); }}>下架</button> : null}
          {listingDeletable(item) ? <button type="button" className="market-action danger" aria-label={`删除 ${item.title}`} disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingDelete(item); }}>删除</button> : null}
        </div>
      </div>
      {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${item.title}`}><i className="install-bar-fill" /></div> : null}
    </article>;
  };
  return <section className="wd-skills" data-testid="workdsh-skills">
    <style>{skillsCss + skillsActionsCss + skillsMarketCss + skillsListingCss + cardSkeletonCss + tongyunTagSingleCss + queryOverlayCss + skillDependencyDialogCss}</style>
    {/* 面板内容整体滚动；查询覆盖层作为同级绝对定位层，才能始终罩满可视区并居中。 */}
    <div className="skill-panel-scroll" onScroll={event => {
      const node = event.currentTarget;
      if (node.scrollHeight - node.scrollTop - node.clientHeight >= MARKET_SCROLL_THRESHOLD) return;
      if (tab === 'market' && marketOn && !marketBusy && !marketMore && market.hasMore) void loadMoreMarket();
      if ((tab === 'created' || (tab === 'applications' && applyKind === 'listing')) && marketOn && !applicationBusy && !applicationMore && applications.hasMore) void loadMoreApplications();
    }}>
    <header className="cap-header">
      <button className="nav-toggle" onClick={toggleNavigation} aria-label="切换导航">导航</button>
      {capabilityTabs.map(([key, label]) => {
        const active = key === 'skills';
        const target = capabilityKey[key];
        const enabled = active || (target !== undefined && hasCapability(target));
        return <button key={key} className={`cap-tab ${active ? 'active' : ''}`} disabled={!enabled}
          aria-current={active ? 'page' : undefined}
          onClick={() => { if (!active && target) openCapability(target); }}>{icon(key)}{label}</button>;
      })}
      <Input ref={search} className="search" aria-label="搜索技能" placeholder={tab === 'applications' ? (applyKind === 'listing' ? '搜索我的上架申请' : '搜索我的资产申请') : tab === 'created' ? '搜索我创建的技能' : '请输入技能名称/标识/描述'} value={query} onChange={event => changeQuery(event.currentTarget.value)} />
      <Button className="refresh" onClick={() => void reloadAll()} disabled={busy || applicationBusy || marketBusy}>刷新列表</Button>
      {/* 批量管理入口暂时隐藏（连接与批量接口保留，打开开关即可恢复）。 */}
      {BATCH_UI_ENABLED ? <Button className={batchMode ? 'batch-toggle active' : 'batch-toggle'} onClick={toggleBatch}>{batchMode ? '退出批量' : '批量管理'}</Button> : null}
      <Button className="trash-button" onClick={() => void openTrash()}>最近卸载</Button>
      <Button className="create-skill" disabled={creating} onClick={() => void beginSkillTask('create')}>创建技能</Button>
      <Button variant="primary" className="add-skill" disabled={listingOptionsBusy && marketOn} onClick={() => void openListingApply()}>上架申请</Button>
      {tab === 'mine' || tab === 'created' ? <Button className="open-root" onClick={() => void openRootDirectory()}>打开文件夹</Button> : null}
    </header>
    <div className="section-head"><h1>技能管理</h1>{tab !== 'applications' ? <div className="view-option">
      <span className="view-option-label" id="show-client-builtin-label">查看客户端内置技能</span>
      {clientBuiltinCount !== undefined ? <i className="count" title="客户端内置技能数量">{clientBuiltinCount}</i> : null}
      <button type="button" className="switch" role="switch" aria-checked={showClientBuiltin} aria-labelledby="show-client-builtin-label" onClick={toggleShowClientBuiltin} />
    </div> : null}</div>
    <nav className="source-tabs" aria-label="技能来源">
      <button className={tab === 'mine' ? 'active' : ''} aria-current={tab === 'mine' ? 'page' : undefined} onClick={() => switchTab('mine')}>我的技能<i className="count" title="本机技能数量">{skills.length}</i></button>
      {marketOn ? <button className={tab === 'created' ? 'active' : ''} aria-current={tab === 'created' ? 'page' : undefined} onClick={() => switchTab('created')}>我的创建<i className="count" title="当前账号上架创建的技能">{applications.total || createdTotal}</i></button> : null}
      {marketOn ? <button className={tab === 'applications' ? 'active' : ''} aria-current={tab === 'applications' ? 'page' : undefined} onClick={() => switchTab('applications')}>我的申请{applicationBusy && !applications.items.length && !assetApplyTotal ? null : <i className="count" title="上架申请与资产授权申请合计">{myApplicationsCount}</i>}</button> : null}
      {marketOn ? <button className={tab === 'market' ? 'active' : ''} aria-current={tab === 'market' ? 'page' : undefined} onClick={() => switchTab('market')}>技能市场{marketBusy && !market.items.length ? null : <i className="count" title="技能总数">{market.total}</i>}</button> : null}
    </nav>
    {tab === 'applications' ? <nav className="source-tabs mine-subtabs" aria-label="申请类型">
      <button className={applyKind === 'listing' ? 'active' : ''} aria-current={applyKind === 'listing' ? 'page' : undefined} onClick={() => switchApplyKind('listing')}>上架申请{applicationBusy && !applications.items.length ? null : <i className="count">{applications.total}</i>}</button>
      <button className={applyKind === 'asset' ? 'active' : ''} aria-current={applyKind === 'asset' ? 'page' : undefined} onClick={() => switchApplyKind('asset')}>资产申请<i className="count">{assetApplications.length}</i></button>
    </nav> : null}
    {tab === 'applications' && applyKind === 'listing'
      ? <div className="listing-toolbar">
        <div className="listing-status-filter">
          <span>审批状态</span>
          <div className="scene-select">
            <button type="button" className={`scene-trigger${statusFilterOpen ? ' open' : ''}`} aria-label="审批状态" aria-haspopup="listbox" aria-expanded={statusFilterOpen} disabled={listingOptionsBusy}
              onClick={() => setStatusFilterOpen(value => !value)}>
              <span>{applicationStatusOptions.find(option => option.value === applicationStatus)?.label ?? '全部'}</span>
              <Icon name="chevron" size={14} />
            </button>
            {statusFilterOpen ? <div className="scene-panel" role="listbox" aria-label="审批状态">
              <button type="button" role="option" aria-selected={!applicationStatus} className={`scene-option${!applicationStatus ? ' selected' : ''}`} onClick={() => changeApplicationStatus('')}>全部</button>
              {applicationStatusOptions.map(option => <button type="button" role="option" aria-selected={applicationStatus === option.value} className={`scene-option${applicationStatus === option.value ? ' selected' : ''}`} key={option.value} onClick={() => changeApplicationStatus(option.value)}>{option.label}</button>)}
            </div> : null}
          </div>
        </div>
        {listingOptionsError ? <span className="muted">状态字典读取失败，可按「刷新」重试。</span> : null}
      </div>
      : tab === 'applications' && applyKind === 'asset'
        ? <div className="listing-toolbar">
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
        : <div className="skill-filters">
        {/* 是否内置、业务场景与本机/服务端状态条件都是「胶囊栏 + 前置说明」，各自独立、可同时生效。 */}
        <div className="filter-group builtin-filter"><span className="filter-label">是否内置：</span><CategoryBar categories={BUILTIN_OPTIONS} values={builtinFilter === undefined ? [] : [builtinFilter ? BUILTIN_YES : BUILTIN_OPTIONS[1]]} onChange={changeBuiltin} /></div>
        {/* 三个状态条件只作用于技能市场；「我的技能 / 我的创建」页签里它们没有意义。 */}
        {tab === 'market' ? <>
          <div className="filter-group builtin-filter"><span className="filter-label">是否内置：</span><CategoryBar categories={BUILTIN_OPTIONS} values={builtinFilter === undefined ? [] : [builtinFilter ? BUILTIN_YES : BUILTIN_OPTIONS[1]]} onChange={changeBuiltin} /></div>
          {/* 三个状态条件只作用于技能市场；本地技能页签里它们没有意义。 */}
          <div className="filter-group"><span className="filter-label">安装状态：</span><CategoryBar categories={INSTALL_OPTIONS} values={installFilter === undefined ? [] : [installFilter === 'installed' ? INSTALL_OPTIONS[0] : INSTALL_OPTIONS[1]]} onChange={changeInstall} /></div>
          {gateEnforced ? <>
            <div className="filter-group"><span className="filter-label">授权状态：</span><CategoryBar categories={AUTH_OPTIONS} values={authFilter === undefined ? [] : [authFilter === 'Y' ? AUTH_OPTIONS[0] : AUTH_OPTIONS[1]]} onChange={changeAuth} /></div>
            <div className="filter-group"><span className="filter-label">申请状态：</span><CategoryBar categories={APPLY_OPTIONS} values={applyFilter === undefined ? [] : [APPLY_LABEL[applyFilter]]} onChange={changeApply} /></div>
          </> : null}
        </> : null}
        <div className="filter-group scenes-filter"><span className="filter-label">业务场景：</span><CategoryBar categories={options} values={activeScenes} onChange={changeScene} /></div>
      </div>}
    <div className="skill-content">
    {tab === 'mine' && batchMode ? batchBar : null}
    {countsLine}

    {tab === 'mine' ? <>
      {localSkeleton ? <div className="grid"><CardSkeleton /></div> : <>
        {!busy && !localList.length ? <div className="empty">
          <span className="empty-text">{hiddenLocalClientBuiltin > 0 ? '当前筛选下没有可显示的技能' : normalizedQuery || activeScenes.length ? '没有找到与查询条件匹配的技能' : '还没有本机技能'}</span>
          {hiddenLocalClientBuiltin > 0 ? <>
            <span className="muted">还有 {hiddenLocalClientBuiltin} 个客户端内置技能已隐藏，打开右上角「查看客户端内置技能」后可查看。</span>
            <div className="empty-action"><Button variant="primary" onClick={toggleShowClientBuiltin}>打开「查看客户端内置技能」</Button></div>
          </> : normalizedQuery || activeScenes.length
            ? <span className="empty-text muted">换个关键词或筛选条件再试。</span>
            : <span className="empty-text muted">点「创建技能」做好后，可在卡片上发起上架申请。</span>}
        </div> : null}
        {localList.length ? <div className="grid">{localList.map(renderSkillCard)}</div> : null}
      </>}
    </> : tab === 'created' ? <>
      {applicationError ? <p className="error" role="alert">{applicationError}<Button className="secondary" disabled={applicationBusy} onClick={() => void loadApplications({ keyword: query, status: '', builtin: builtinFilter, scenes: activeScenes })}>重试</Button></p> : null}
      {createdSkeleton ? <div className="grid"><CardSkeleton /></div> : null}
      {!createdBusy && !createdTotal ? <div className="empty">
        <span className="empty-text">{normalizedQuery || builtinFilter !== undefined || activeScenes.length ? '没有匹配的创建' : '还没有我上架创建的技能'}</span>
        <span className="empty-text muted">{normalizedQuery || builtinFilter !== undefined || activeScenes.length ? '换个关键词或筛选条件再试。' : '点顶部「上架申请」或本机自建卡片上的「申请上架」提交后，当前账号创建的上架档案会出现在这里。'}</span>
      </div> : null}
      {createdTotal ? <div className="grid">{createdListings.map(renderApplicationCard)}</div> : null}
      {createdListings.length && !applicationBusy ? <div className="market-foot" role="status">{applicationMore ? <span className="muted">正在加载更多…</span> : applications.hasMore ? <span className="muted">继续向下滚动加载更多</span> : <span className="muted">已加载全部 {applications.total} 条我上架创建的</span>}</div> : null}
    </> : tab === 'applications' && applyKind === 'listing' ? <>
      {applicationError ? <p className="error" role="alert">{applicationError}<Button className="secondary" disabled={applicationBusy} onClick={() => void loadApplications({ keyword: query, status: applicationStatus })}>重试</Button></p> : null}
      {applicationMoreError ? <p className="error" role="alert">{applicationMoreError}<Button className="secondary" disabled={applicationMore} onClick={() => void loadMoreApplications()}>重试</Button></p> : null}
      {applicationBusy && !applications.items.length ? <div className="market-foot" role="status"><span className="muted">正在读取我的申请…</span></div> : null}
      {applicationVisible ? <div className="grid">{applications.items.map(renderApplicationCard)}</div> : null}
      {applicationVisible && !applicationBusy ? <div className="market-foot" role="status">{applicationMore ? <span className="muted">正在加载更多…</span> : applications.hasMore ? <span className="muted">继续向下滚动加载更多</span> : <span className="muted">已加载全部 {applications.total} 条申请</span>}</div> : null}
      {applicationEmpty ? <div className="empty"><strong>{applications.total ? '没有匹配的申请' : '还没有上架申请'}</strong><span className="muted">{applications.total ? '换个关键词或审批状态再试。' : '在「我的创建」点「申请上架」，或点顶部「上架申请」提交；审批通过后可在技能市场安装。'}</span></div> : null}
    </> : tab === 'applications' && applyKind === 'asset' ? <>
      {assetApplications.length ? <div className="grid">{assetApplications.map(item => {
        const status = item.applyStatus ?? 'none';
        const pending = status === 'pending';
        const sceneText = (item.sceneLabels ?? []).join(' · ');
        const statusLabel = status === 'pending' ? '待审批' : status === 'approved' ? '已通过' : status === 'rejected' ? '已驳回' : APPLY_LABEL[status];
        const installed = skills.some(skill => skill.assetId === item.id || skill.name === item.slug);
        const installing = marketInstalling === item.id;
        const preparing = marketPreparing === item.id;
        return <article className={`card local-card${installing ? ' is-installing' : ''}`} key={item.id}>
          <div className="card-top">
            <button type="button" className="card-open" aria-label={`查看资产申请 ${item.title}`} onClick={() => void openMarketDetail(marketEntryFromAuthorized(item))}>
              <SkillMark name={item.slug} title={item.title} iconUrl={item.icon} />
              <span className="card-title">
                <strong title={item.title}>{item.title}</strong>
                <small className="market-slug" title={item.slug}>{item.slug}</small>
              </span>
            </button>
          </div>
          {sceneText ? <span className="skill-scene" title={sceneText}>{sceneText}</span> : null}
          <p className="card-summary">（暂无简介）</p>
          <div className="market-card-foot">
            <div className="market-card-tags">
              <TongyunTagSingle tone={applyStatusTone(status)}>{statusLabel}</TongyunTagSingle>
              <TongyunTagSingle auth={item.authorized}>{item.authorized ? '已授权' : '未授权'}</TongyunTagSingle>
            </div>
            <div className="market-card-actions">
              {item.authorized
                ? (!installed
                  ? (installing || preparing
                    ? <span className="plus installing" role="status" aria-label={preparing ? `正在检查 ${item.title}` : `正在安装 ${item.title}`}><i className="spinner" /></span>
                    : <button type="button" className="market-action primary" aria-label={`安装 ${item.title}`} disabled={Boolean(marketInstalling) || Boolean(marketPreparing) || busy} onClick={() => void installFromMarket(marketEntryFromAuthorized(item))}>安装</button>)
                  : (item.clientBuiltin !== true
                    ? <button type="button" className="market-action danger" aria-label={`卸载 ${item.title}`} disabled={busy} onClick={() => void uninstallFromMarket(marketEntryFromAuthorized(item))}>卸载</button>
                    : null))
                : (pending
                  ? <button type="button" className="market-action danger" disabled={authBusy} onClick={() => openAuthApply('withdraw', item)}>撤回</button>
                  : status === 'rejected' || status === 'approved'
                    ? <button type="button" className="market-action primary" disabled={authBusy} onClick={() => openAuthApply('apply', item)}>再次申请</button>
                    : null)}
            </div>
          </div>
          {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${item.title}`}><i className="install-bar-fill" /></div> : null}
        </article>;
      })}</div> : <div className="empty"><span className="empty-text">{normalizedQuery || assetApplyStatus ? '没有匹配的资产申请' : '还没有资产申请'}</span>
        <span className="empty-text muted">{normalizedQuery || assetApplyStatus ? '换个关键词或审批状态再试。' : '在技能市场对未授权条目发起授权申请后，记录会出现在这里。'}</span>
      </div>}
    </> : <>
      {marketError ? <p className="error" role="alert">{marketError}<Button className="secondary" disabled={marketBusy} onClick={() => void loadMarket(filter)}>重试</Button></p> : null}
      {marketMoreError ? <p className="error" role="alert">{marketMoreError}<Button className="secondary" disabled={marketMore} onClick={() => void loadMoreMarket()}>重试</Button></p> : null}
      {/* 首次加载用骨架占位；已有卡片时后台静默重取，列表原地保留直到新结果替换它。 */}
      {marketSkeleton ? <div className="grid"><CardSkeleton /></div> : null}
      {marketVisible ? <div className="grid">{marketEntries.map(renderMarketCard)}</div> : null}
      {marketVisible && !marketBusy ? <div className="market-foot" role="status">{marketMore ? <span className="muted">正在加载更多…</span> : market.hasMore ? <span className="muted">继续向下滚动加载更多</span> : <span className="muted">已加载全部 {marketEntries.length} 个技能</span>}</div> : null}
      {marketEmpty ? <div className="empty">
        <span className="empty-text">{normalizedQuery || builtinFilter !== undefined || activeScenes.length || installFilter !== undefined || authFilter !== undefined || applyFilter !== undefined ? '没有找到与查询条件匹配的技能' : '暂无技能数据'}</span>
        {!showClientBuiltin ? <span className="muted">客户端内置技能已隐藏，可在右上角打开「查看客户端内置技能」查看。</span> : null}
      </div> : null}
    </> : null}
    </div>
    </div>
    {/* 查询覆盖层罩住整个面板可视区，不随内容滚动，因此始终在可视区正中。 */}
    {overlayVisible ? <QueryOverlay /> : null}

    <Modal open={Boolean(marketEntry)} label={marketEntry ? `${marketEntry.title} 技能详情` : '技能详情'} className="skill-detail-dialog" onClose={() => { setMarketDetailId(undefined); setMarketDoc(undefined); setMarketDocError(''); }}>
      {marketEntry && <article data-testid="skill-market-detail"><div className="detail-hero"><SkillMark large name={marketEntry.slug} title={marketEntry.title} iconUrl={marketEntry.icon} /><div className="detail-title"><h1>{marketEntry.title}</h1><p className="slug">{marketEntry.slug}</p><div className="detail-actions">{isInstalled(marketEntry) ? <><Button className="installed-action" disabled>已安装</Button>{gateEnforced && !authorizedOf(marketEntry) && marketEntry.applyStatus === 'pending' ? <Button className="try" disabled={authBusy} onClick={() => openAuthApply('withdraw', marketEntry)}>取消申请</Button> : null}{gateEnforced && !authorizedOf(marketEntry) && marketEntry.applyStatus !== 'pending' ? <Button variant="primary" className="try" disabled={authBusy} onClick={() => openAuthApply('apply', marketEntry)}>申请</Button> : null}{marketEntry.clientBuiltin !== true && <Button tone="danger" className="danger" onClick={() => void uninstallFromMarket(marketEntry)}>卸载</Button>}</> : authorizedOf(marketEntry) ? <Button variant="primary" className="try" disabled={Boolean(marketInstalling) || Boolean(marketPreparing)} onClick={() => void installFromMarket(marketEntry)}>{marketInstalling === marketEntry.id ? '正在安装…' : marketPreparing === marketEntry.id ? '检查依赖…' : marketFailures[marketEntry.id] ? '重试安装' : '安装'}</Button> : marketEntry.applyStatus === 'pending' ? <Button className="try" disabled={authBusy} onClick={() => openAuthApply('withdraw', marketEntry)}>取消申请</Button> : <Button variant="primary" className="try" disabled={authBusy} onClick={() => openAuthApply('apply', marketEntry)}>申请</Button>}</div></div></div>
        <p className="detail-summary">{marketEntry.description}</p>
        {marketInstalling === marketEntry.id ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${marketEntry.title}`}><i className="install-bar-fill" /></div> : null}
        {marketFailures[marketEntry.id] && !isInstalled(marketEntry) && marketInstalling !== marketEntry.id ? <p className="error" role="alert">{marketFailures[marketEntry.id]}</p> : null}
        <h2 className="detail-section-title">{icon('library')}概述</h2>
        <div className="detail-body"><dl><dt>名称</dt><dd>{marketEntry.slug}</dd><dt>业务场景</dt><dd>{skillMarketSceneText(marketEntry, marketDict) || '未标注'}</dd><dt>版本</dt><dd>{marketEntry.version ?? '未标注'}</dd></dl></div>
        <h2 className="detail-section-title">{icon('library')}详细说明</h2>
        <div className="detail-body">
          {marketDocBusy ? <p className="muted" role="status">正在读取技能说明…</p> : null}
          {marketDocError ? <p className="error" role="alert">{marketDocError}</p> : null}
          {marketDoc ? <><dl><dt>说明文件</dt><dd>{marketDoc.fileName}{marketDoc.size ? `（${sizeOf(marketDoc.size)}）` : ''}</dd></dl>{marketDoc.text ? <pre className="skill-document">{marketDoc.text}</pre> : <p className="muted">该附件不是可直接展示的 SKILL.md，或解包失败；安装后可在「本地技能」详情中查看完整内容。</p>}</> : null}
        </div>
      </article>}
    </Modal>
    <Modal open={Boolean(selected)} label={selected ? `${selected.name} 技能详情` : '技能详情'} className="skill-detail-dialog" onClose={() => { setSelected(undefined); setEditing(false); setResource(undefined); }}>
      {selected && <article data-testid="skill-detail"><div className="detail-hero"><SkillMark large name={selected.name} title={titleOf(selected)} iconUrl={marketIconOf(selected)} /><div className="detail-title"><h1>{titleOf(selected)}</h1>{titleOf(selected) !== selected.name ? <p className="slug">{selected.name}</p> : null}<div className="detail-actions"><Button className="try" disabled={(selected.state !== 'enabled' && selected.state !== 'readonly') || selected.authState !== undefined || selected.integrityState !== undefined} onClick={() => void trial(selected.name)}>去试试</Button>{clientBuiltinOf(selected) && selected.integrityState !== undefined ? <Button className="try" disabled={Boolean(restoring)} onClick={() => void restoreClientBuiltin(selected)}>{restoring === selected.name ? '恢复中…' : '恢复原状'}</Button> : null}{(selected.manageable || selected.directoryPath) && <Button disabled={!selected.directoryPath} onClick={() => void openDirectory(selected)}>打开文件夹</Button>}{selected.manageable && !clientBuiltinOf(selected) && <Button tone="danger" className="danger" onClick={() => void prepareUninstall(selected)}>卸载</Button>}</div></div>{clientBuiltinOf(selected) ? <TongyunTagSingle tone="green">已启用</TongyunTagSingle> : <button className="switch" role="switch" disabled={!selected.manageable || selected.state === 'invalid'} aria-checked={selected.state === 'enabled'} onClick={() => void setEnabled(selected, selected.state !== 'enabled')} />}</div>
        <p className="detail-summary">{selected.localizedDescription ?? selected.description}</p>
        {blockedReasonOf(selected) ? <p className="error" role="alert">{blockedReasonOf(selected)}</p> : null}
        {expiryNoticeOf(selected.expiresAt) ? <p className="error" role="alert">{expiryNoticeOf(selected.expiresAt)}</p> : null}
        {trialErrors[selected.name] ? <p className="error" role="alert">{trialErrors[selected.name]}</p> : null}
        <h2 className="detail-section-title">{icon('library')}概述</h2>
        <div className="detail-body">{resource ? <><div className="resource-editor-head"><Button onClick={() => setResource(undefined)}>返回概述</Button><strong>{resource.path}</strong></div><label className="editor-label" htmlFor="resource-document">资源文件</label><Textarea id="resource-document" className="skill-editor" value={resourceDocument} onChange={event => setResourceDocument(event.currentTarget.value)} spellCheck={false} /><div className="editor-actions"><Button onClick={() => { setResourceDocument(resource.document); setResource(undefined); }}>取消</Button><Button variant="primary" className="save" disabled={busy || (!resource.isNew && resourceDocument === resource.document)} onClick={() => void saveResource()}>保存资源</Button></div></> : editing ? <><label className="editor-label" htmlFor="skill-document">SKILL.md</label><Textarea id="skill-document" className="skill-editor" value={skillDocument} onChange={event => setSkillDocument(event.currentTarget.value)} spellCheck={false} /><div className="editor-actions"><Button onClick={() => { setSkillDocument(selected.document ?? ''); setEditing(false); }}>取消</Button><Button variant="primary" className="save" disabled={busy || skillDocument === selected.document} onClick={() => void save()}>保存并重新发现</Button></div></> : <><dl><dt>名称</dt><dd>{selected.name}</dd><dt>业务场景</dt><dd>{scenesOf(selected).join(' · ') || '未标注'}</dd><dt>状态</dt><dd>{clientBuiltinOf(selected) ? '已启用' : selected.state === 'enabled' ? '已启用' : selected.state === 'disabled' ? '已停用' : selected.state === 'invalid' ? '需要修复' : '只读'}</dd><dt>调用方式</dt><dd><code className="command">/{selected.name}</code></dd></dl>{selected.diagnostics?.length ? <section className="validation-errors"><h3>校验问题</h3><ul>{selected.diagnostics.map(item => <li key={`${item.code}-${item.path ?? ''}`}>{item.message}</li>)}</ul><Button onClick={() => setEditing(true)}>修复 SKILL.md</Button></section> : null}{selected.manageable && <section className="resource-section"><h3>资源文件</h3>{selected.resources.length ? <div className="resource-list">{selected.resources.map(path => <Button key={path} onClick={() => void openResource(path)}>{path}</Button>)}</div> : <p className="muted">暂无附加资源</p>}<div className="new-resource"><Input aria-label="新资源路径" placeholder="例如 references/guide.md" value={newResourcePath} onChange={event => setNewResourcePath(event.currentTarget.value)} /><Button disabled={!newResourcePath.trim()} onClick={beginResource}>新建资源</Button></div></section>}<pre className="skill-document">{selected.document ?? selected.whenToUse ?? selected.description}</pre></>}{error && <p className="error" role="alert">{error}</p>}</div>
      </article>}
    </Modal>
    <Modal open={Boolean(applicationEntry)} label={applicationEntry ? `${applicationEntry.title} 上架申请` : '上架申请详情'} className="skill-detail-dialog" onClose={() => setApplicationId(undefined)}>
      {applicationEntry && <article data-testid="skill-listing-detail"><div className="detail-hero"><SkillMark large name={applicationEntry.slug} title={applicationEntry.title} iconUrl={applicationEntry.icon} /><div className="detail-title"><h1>{applicationEntry.title}</h1><p className="slug">{applicationEntry.slug}</p><div className="detail-actions"><TongyunTagSingle tone={statusToneOf(statusTextOf(applicationEntry))}>{statusTextOf(applicationEntry)}</TongyunTagSingle>{listingInstallable(applicationEntry) && listingInstalledLocally(applicationEntry) ? <Button tone="danger" className="danger withdraw" disabled={listingActionBusy || busy} onClick={() => void uninstallFromMarket(marketEntryFromListing(applicationEntry))}>卸载</Button> : null}{listingInstallable(applicationEntry) && !listingInstalledLocally(applicationEntry) ? <Button variant="primary" className="try" disabled={listingActionBusy || Boolean(marketInstalling) || Boolean(marketPreparing)} onClick={() => void installFromMarket(marketEntryFromListing(applicationEntry))}>{marketInstalling === applicationEntry.id ? '正在安装…' : marketPreparing === applicationEntry.id ? '检查依赖…' : '安装到本机'}</Button> : null}{listingOfflinable(applicationEntry) ? <Button tone="danger" className="danger withdraw" disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingOffline(applicationEntry); }}>下架</Button> : null}{listingEditable(applicationEntry) ? <Button className="relist" disabled={listingActionBusy || listingOptionsBusy} onClick={() => { setApplicationId(undefined); void openListingApply(applicationEntry); }}>编辑</Button> : null}{listingRelistable(applicationEntry) ? <Button variant="primary" className="relist" disabled={listingActionBusy} onClick={() => { setListingActionError(''); setRelistTarget(applicationEntry); }}>再次上传</Button> : null}{listingWithdrawable(applicationEntry) ? <Button tone="danger" className="danger withdraw" disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingWithdraw(applicationEntry); }}>撤销申请</Button> : null}{listingDeletable(applicationEntry) ? <Button tone="danger" className="danger withdraw" disabled={listingActionBusy} onClick={() => { setListingActionError(''); setPendingDelete(applicationEntry); }}>删除</Button> : null}</div></div></div>
        <p className="detail-summary">{applicationEntry.description}</p>
        <h2 className="detail-section-title">{icon('library')}申请信息</h2>
        <div className="detail-body"><dl><dt>名称</dt><dd>{applicationEntry.title}</dd><dt>英文名称</dt><dd>{applicationEntry.slug}</dd><dt>版本</dt><dd>{applicationEntry.version ?? '未标注'}</dd><dt>技能类型</dt><dd>{applicationEntry.skillTypeText ?? applicationEntry.skillType ?? '未标注'}</dd><dt>业务场景</dt><dd>{applicationEntry.sceneLabels.join(' · ') || '未标注'}</dd><dt>来源节点</dt><dd>{applicationEntry.sourceNodeText ?? applicationEntry.sourceNode ?? '未标注'}</dd><dt>自定义标签</dt><dd>{applicationEntry.tags.join(' · ') || '未标注'}</dd><dt>审批状态</dt><dd>{statusTextOf(applicationEntry)}</dd><dt>提交时间</dt><dd>{applicationEntry.createdAt ?? '未标注'}</dd><dt>上架原因</dt><dd>{applicationEntry.reason ?? '未填写'}</dd>{listingRejected(applicationEntry) ? <><dt>驳回原因</dt><dd>{applicationEntry.comments?.trim() || '暂无'}</dd></> : null}{String(applicationEntry.status ?? '') === '5' ? <><dt>下架原因</dt><dd>{applicationEntry.offlineReason?.trim() || '暂无'}</dd></> : null}<dt>附件</dt><dd>{applicationEntry.files.length ? applicationEntry.files.map(file => `${file.fileName}${file.size ? `（${sizeOf(file.size)}）` : ''}`).join('、') : '无'}</dd></dl></div>
      </article>}
    </Modal>
    {dependencyInstall ? <SkillDependencyDialog
      plan={dependencyInstall.plan}
      fallbackSkill={{ id: dependencyInstall.entry.id, title: dependencyInstall.entry.title, slug: dependencyInstall.entry.slug, ...(dependencyInstall.entry.version ? { version: dependencyInstall.entry.version } : {}) }}
      installing={marketInstalling === dependencyInstall.entry.id}
      preparing={dependencyInstall.preparing}
      result={dependencyInstall.result}
      error={dependencyInstall.error}
      onClose={() => setDependencyInstall(undefined)}
      onConfirm={() => void confirmMarketInstall()}
      onRetry={() => void confirmMarketInstall()}
      onOpenConnectors={hasCapability('workdsh-connectors') ? () => {
        setDependencyInstall(undefined);
        openCapability('workdsh-connectors');
      } : undefined}
    /> : null}
    <TongyunConfirmModal
      open={Boolean(confirmUninstall)}
      label="确认卸载技能"
      title={`卸载 ${confirmUninstall?.skill.name ?? '该技能'}？`}
      subtitle="技能将移入回收目录，并从所有任务的可调用技能中移除。"
      width={480}
      onClose={() => setConfirmUninstall(undefined)}
      buttons={[
        { text: '取消', tone: 'secondary', onClick: () => setConfirmUninstall(undefined) },
        {
          text: '确认卸载',
          tone: 'danger',
          disabled: Boolean(confirmUninstall?.impact.dependents.some(item => item.blocking)),
          loading: busy,
          onClick: () => void uninstall(),
        },
      ]}
    >
      {confirmUninstall ? (confirmUninstall.impact.dependents.length
        ? <div className="dependency-impact"><strong>依赖影响</strong><ul>{confirmUninstall.impact.dependents.map(item => <li key={`${item.kind}-${item.id}`}>{item.label}{item.blocking ? '（需先解除）' : ''}</li>)}</ul></div>
        : <p className="dependency-clear">未发现依赖此技能的对象。</p>) : null}
    </TongyunConfirmModal>
    <TongyunConfirmModal
      open={confirmBatchUninstall}
      label="确认批量卸载技能"
      title={`卸载所选 ${selectedNames.length} 个技能？`}
      subtitle="每个成功卸载的技能会分别进入可恢复目录；失败项会保留选择并显示原因。"
      width={480}
      onClose={() => setConfirmBatchUninstall(false)}
      buttons={[
        { text: '取消', tone: 'secondary', onClick: () => setConfirmBatchUninstall(false) },
        { text: '确认卸载', tone: 'danger', loading: busy, onClick: () => void runBatch('uninstall') },
      ]}
    />
    <Modal open={trashOpen} label="最近卸载的技能" className="trash-dialog" onClose={() => setTrashOpen(false)}><h2>最近卸载</h2>{trash.length ? <div className="trash-list">{trash.map(entry => <div key={entry.id}><div><strong>{entry.name}</strong><small>{new Date(entry.removedAt).toLocaleString()} · {entry.previousState === 'enabled' ? '原为启用' : '原为停用'}</small></div><Button disabled={busy} onClick={() => void restore(entry)}>恢复</Button></div>)}</div> : <p className="muted">没有可恢复的技能。</p>}{error && <p className="error" role="alert">{error}</p>}</Modal>
    <AssetApplyModal
      open={Boolean(authTarget)}
      mode={authTarget?.mode ?? 'apply'}
      assetName={authTarget?.title ?? ''}
      busy={authBusy}
      error={authError}
      onClose={() => { if (!authBusy) { setAuthTarget(undefined); setAuthError(''); } }}
      onSubmit={submitAuthApply}
    />
    <TongyunConfirmModal
      open={Boolean(pendingWithdraw)}
      label="确认撤销上架申请"
      title={`撤销「${pendingWithdraw?.title ?? '该技能'}」的上架申请？`}
      subtitle="确认后申请将撤回，技能退回草稿状态，可再次申请上架。"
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
      label="确认删除技能档案"
      title={`删除「${pendingDelete?.title ?? '该技能'}」？`}
      subtitle="将删除该技能在后台的档案记录，删除后无法恢复。"
      width={480}
      onClose={() => { if (!listingActionBusy) { setPendingDelete(undefined); setListingActionError(''); } }}
      buttons={[
        { text: '取消', tone: 'secondary', onClick: () => { if (!listingActionBusy) { setPendingDelete(undefined); setListingActionError(''); } } },
        { text: listingActionBusy ? '删除中…' : '确认删除', tone: 'danger', loading: listingActionBusy, onClick: () => void confirmDeleteListing() },
      ]}
    >
      {listingActionError ? <p className="error" role="alert">{listingActionError}</p> : null}
    </TongyunConfirmModal>
    <SkillOfflineModal
      open={Boolean(pendingOffline)}
      skillName={pendingOffline?.title ?? ''}
      busy={listingActionBusy}
      error={listingActionError}
      onClose={() => { if (!listingActionBusy) { setPendingOffline(undefined); setListingActionError(''); } }}
      onSubmit={confirmOfflineListing}
    />
    <SkillRelistModal
      open={Boolean(relistTarget)}
      skillName={relistTarget?.title ?? ''}
      busy={listingActionBusy}
      error={listingActionError}
      onClose={() => { if (!listingActionBusy) { setRelistTarget(undefined); setListingActionError(''); } }}
      onSubmit={submitRelist}
    />
    <SkillListingModal open={listingOpen} management={management} options={listingOptions} optionsError={listingOptionsError} seed={listingSeed} localSeed={listingLocalSeed} deliverableActionUrl={listingDeliverableUrl} onReloadOptions={() => void loadListingOptions()} onClose={() => { setListingOpen(false); setListingSeed(undefined); setListingLocalSeed(undefined); setListingDeliverableUrl(undefined); }} onSubmitted={focusApplications} />
  </section>;
}
