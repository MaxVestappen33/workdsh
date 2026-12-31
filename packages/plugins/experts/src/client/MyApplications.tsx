import { formatTagVersion, Icon, TongyunConfirmModal, TongyunTagSingle } from 'workdsh-ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as React from 'react';
import type { MyListingSummary, RemoteExpertScene } from '../shared.js';
import type { ExpertManagementClient } from './management.js';
import { ExpertOfflineModal } from './ExpertOfflineModal.js';
import { ExpertRelistModal } from './ExpertRelistModal.js';
import {
  appendExpertListingList,
  emptyExpertListingList,
  EXPERT_LISTING_PAGE_SIZE,
  startExpertListingList,
  type ExpertListingListState,
} from './listing-list.js';

/**
 * 「我的创建 / 我的申请」：当前成员 create_by 的专家/专家团上架台账。
 *
 * 操作与技能页同构：编辑 / 再次上传 / 撤销申请 / 下架 / 删除；
 * 已上架可安装到本机或卸载（由面板回调处理安装态）。
 */

export type ExpertListingMode = 'created' | 'applications';

interface MyApplicationsProps {
  readonly management: ExpertManagementClient;
  readonly kind: 'agent' | 'team';
  readonly keyword: string;
  /** created＝我的创建；applications＝我的申请（带审批状态筛选）。 */
  readonly mode?: ExpertListingMode;
  /** 「我的创建」：是否内置（与技能同口径，交给服务端）。 */
  readonly builtin?: boolean;
  /** 「我的创建」：业务场景文案多选；配合 sceneOptions 转成后台 value。 */
  readonly scenes?: readonly string[];
  /** 业务场景字典（label → value）；缺省时场景筛选仅做客户端兜底。 */
  readonly sceneOptions?: readonly RemoteExpertScene[];
  /** Bumped by the panel's 刷新 button. */
  readonly reloadKey?: number;
  /** 回填页签数量（未筛选的 total）。 */
  readonly onTotal?: (total: number) => void;
  /** 发现新的业务场景选项时回调（只增不减，供父级筛选栏累积）。 */
  readonly onScenes?: (scenes: readonly RemoteExpertScene[]) => void;
  /** 本机是否已安装该后台资产（remoteKey = `${expertType}-${remoteId}`）。 */
  readonly isInstalled?: (item: MyListingSummary) => boolean;
  /** 编辑回显：打开上架表单并带入已有档案。 */
  readonly onEdit?: (item: MyListingSummary) => void;
  /** 已上架 → 安装到本机。 */
  readonly onInstall?: (item: MyListingSummary) => void | Promise<void>;
  /** 已上架且本机已装 → 卸载。 */
  readonly onUninstall?: (item: MyListingSummary) => void | Promise<void>;
  /** 安装/卸载进行中的 remoteId。 */
  readonly installingId?: string;
  readonly actionBusy?: boolean;
}

/** 业务场景文案 → 后台 value；未命中字典的文案直接跳过。 */
function sceneCodesOf(scenes: readonly string[], options: readonly RemoteExpertScene[]): string {
  return scenes.flatMap(scene => {
    const value = options.find(item => item.label === scene)?.value;
    return value ? [value] : [];
  }).join(',');
}

/** 缺省 props 必须稳定引用：`scenes = []` 每次渲染都是新数组，会拖垮 queryArgs → load → effect 循环。 */
const EMPTY_SCENES: readonly string[] = [];
const EMPTY_SCENE_OPTIONS: readonly RemoteExpertScene[] = [];

/** 审批状态筛选项：与后台台账的 status 码一致。 */
const STATUS_OPTIONS = [
  ['1', '草稿'], ['2', '待审批'], ['3', '已上架'], ['4', '已驳回'], ['5', '已下架'],
] as const;

const listingWithdrawable = (item: MyListingSummary) => String(item.status ?? '') === '2';
/** 已驳回：卡片 / 编辑弹窗仅在此状态展示「驳回原因」（与技能同口径）。 */
const listingRejected = (item: MyListingSummary) =>
  String(item.status ?? '') === '4' || /驳回|拒绝|不通过/u.test(item.statusLabel ?? '');
const listingRelistable = (item: MyListingSummary) => ['1', '4', '5'].includes(String(item.status ?? ''));
const listingDeletable = listingRelistable;
const listingEditable = listingRelistable;
const listingInstallable = (item: MyListingSummary) => String(item.status ?? '') === '3';
/** 已上架即可下架；本机已装时与「卸载」并列，不互相遮蔽。 */
const listingOfflinable = (item: MyListingSummary) => listingInstallable(item);

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : '读取上架申请失败，请重试。';
}

function statusToneOf(text: string): 'gray' | 'cyan' | 'green' | 'blue' | 'red' {
  if (/驳回|拒绝|不通过/u.test(text)) return 'red';
  if (/通过|已上架/u.test(text)) return 'green';
  if (/草稿/u.test(text)) return 'gray';
  if (/撤销|撤回|取消|下架/u.test(text)) return 'gray';
  if (/审批|审核|待/u.test(text)) return 'blue';
  return 'gray';
}

function statusTextOf(item: MyListingSummary): string {
  return item.statusLabel?.trim()
    || STATUS_OPTIONS.find(([value]) => value === String(item.status ?? ''))?.[1]
    || (item.status ? `状态 ${item.status}` : '未知状态');
}

export function MyApplications({
  management, kind, keyword, mode = 'applications', builtin, scenes = EMPTY_SCENES, sceneOptions = EMPTY_SCENE_OPTIONS,
  reloadKey = 0, onTotal, onScenes, isInstalled, onEdit, onInstall, onUninstall, installingId, actionBusy,
}: MyApplicationsProps) {
  const [list, setList] = useState<ExpertListingListState>(emptyExpertListingList);
  const [available, setAvailable] = useState(true);
  const [reason, setReason] = useState<string>();
  const [busy, setBusy] = useState(true);
  /** 是否已完成过至少一次首屏拉取；刷新中保留旧列表，避免空台账反复闪「正在读取…」。 */
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [listingActionBusy, setListingActionBusy] = useState(false);
  const [listingActionError, setListingActionError] = useState('');
  const [pendingWithdraw, setPendingWithdraw] = useState<MyListingSummary>();
  const [pendingDelete, setPendingDelete] = useState<MyListingSummary>();
  const [pendingOffline, setPendingOffline] = useState<MyListingSummary>();
  const [relistTarget, setRelistTarget] = useState<MyListingSummary>();
  /** 审批状态筛选：空串表示全部；仅「我的申请」使用。 */
  const [statusFilter, setStatusFilter] = useState('');
  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  const sequence = useRef(0);
  const sentinel = useRef<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<() => void>(() => {});
  /** 父组件常传内联 onTotal / onScenes：用 ref 承接，避免 load 依赖抖动。 */
  const onTotalRef = useRef(onTotal);
  onTotalRef.current = onTotal;
  const onScenesRef = useRef(onScenes);
  onScenesRef.current = onScenes;
  const sceneOptionsRef = useRef(sceneOptions);
  sceneOptionsRef.current = sceneOptions;
  const scenesRef = useRef(scenes);
  scenesRef.current = scenes;
  const kindLabel = kind === 'team' ? '专家团' : '专家';
  const isApplications = mode === 'applications';
  const isCreated = mode === 'created';
  const opsBusy = listingActionBusy || Boolean(actionBusy);
  const items = list.items;
  const total = list.total;
  /** 按内容签名，避免父级传入同值新数组时重复拉列表。 */
  const scenesKey = isCreated ? scenes.join('\0') : '';
  const queryArgs = useCallback(() => {
    const bizScene = isCreated ? sceneCodesOf(scenesRef.current, sceneOptionsRef.current) : '';
    return {
      expertType: kind,
      pageSize: EXPERT_LISTING_PAGE_SIZE,
      ...(keyword ? { keyword } : {}),
      ...(bizScene ? { bizScene } : {}),
      ...(isCreated && builtin !== undefined ? { builtin } : {}),
    } as const;
  }, [kind, keyword, isCreated, builtin, scenesKey]);
  /**
   * 「我的创建 / 我的申请」：后台 queryMyListing* 已按登录 token 的 create_by 收窄，
   * 不再额外传 createBy（避免 QueryGenerator 二次条件把同账号档案滤丢）。
   */
  const load = useCallback(async () => {
    const current = ++sequence.current;
    setBusy(true); setError(''); setMoreError('');
    try {
      const result = await management.myListings({ ...queryArgs(), pageNo: 1 });
      if (current !== sequence.current) return;
      setAvailable(result.available);
      setReason(result.reason);
      const next = startExpertListingList(result);
      setList(next);
      setLoaded(true);
      onTotalRef.current?.(next.total);
      const discovered = next.items.flatMap(item => item.scenes ?? []);
      if (discovered.length) onScenesRef.current?.(discovered);
    } catch (cause) {
      if (current !== sequence.current) return;
      setAvailable(false);
      setReason(messageOf(cause));
      setList(emptyExpertListingList);
      setLoaded(true);
      onTotalRef.current?.(0);
    } finally {
      if (current === sequence.current) setBusy(false);
    }
  }, [management, queryArgs]);

  const loadMore = useCallback(async () => {
    if (busy || loadingMore || !list.hasMore) return;
    const current = sequence.current;
    setLoadingMore(true);
    setMoreError('');
    try {
      const result = await management.myListings({ ...queryArgs(), pageNo: list.page + 1 });
      if (current !== sequence.current) return;
      setList(currentList => {
        const next = appendExpertListingList(currentList, result);
        const discovered = result.items.flatMap(item => item.scenes ?? []);
        if (discovered.length) onScenesRef.current?.(discovered);
        return next;
      });
    } catch (cause) {
      if (current !== sequence.current) return;
      setMoreError(messageOf(cause));
    } finally {
      if (current === sequence.current) setLoadingMore(false);
    }
  }, [busy, loadingMore, list.hasMore, list.page, management, queryArgs]);
  loadMoreRef.current = () => { void loadMore(); };

  useEffect(() => { void load(); }, [load, reloadKey]);
  useEffect(() => {
    setStatusFilter('');
    setStatusFilterOpen(false);
    setLoaded(false);
    setList(emptyExpertListingList);
  }, [kind, mode]);
  useEffect(() => {
    const node = sentinel.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMoreRef.current();
    }, { rootMargin: '240px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const runListingAction = async (work: () => Promise<string>, successFallback: string) => {
    if (listingActionBusy) return;
    setListingActionBusy(true); setListingActionError(''); setError(''); setNotice('');
    try {
      const message = await work();
      setNotice(message?.trim() || successFallback);
      setPendingWithdraw(undefined);
      setPendingDelete(undefined);
      setPendingOffline(undefined);
      setRelistTarget(undefined);
      await load();
    } catch (cause) {
      setListingActionError(messageOf(cause));
    } finally {
      setListingActionBusy(false);
    }
  };

  const confirmWithdraw = () => {
    if (!pendingWithdraw) return;
    void runListingAction(
      () => management.withdrawListing({ expertType: kind, remoteId: pendingWithdraw.remoteId }),
      '申请已撤回，已退回草稿。',
    );
  };
  const confirmDelete = () => {
    if (!pendingDelete) return;
    void runListingAction(
      () => management.deleteListing({ expertType: kind, remoteId: pendingDelete.remoteId }),
      `${kindLabel}档案已删除。`,
    );
  };
  const confirmRelist = (relistReason: string) => {
    if (!relistTarget) return;
    void runListingAction(
      () => management.relistListing({ expertType: kind, remoteId: relistTarget.remoteId, reason: relistReason }),
      '上架申请已提交，等待管理员审批。',
    );
  };
  const confirmOffline = (offlineReason: string) => {
    if (!pendingOffline) return;
    void runListingAction(
      () => management.offlineListing({ expertType: kind, remoteId: pendingOffline.remoteId, reason: offlineReason }),
      `${kindLabel}已下架。`,
    );
  };

  const visible = useMemo(
    () => (isApplications && statusFilter ? items.filter(item => String(item.status ?? '') === statusFilter) : items),
    [items, statusFilter, isApplications],
  );
  const statusLabel = STATUS_OPTIONS.find(([value]) => value === statusFilter)?.[1];

  const summary = useMemo(() => {
    // 仅首屏未就绪时显示「正在读取…」；已加载过的刷新保持计数/空态，避免闪烁。
    if (busy && !loaded) return '正在读取…';
    if (items.length === 0) return '';
    if (isApplications) {
      const scope = statusLabel ? `（审批状态：${statusLabel}）` : '';
      return `共 ${total} 条上架申请 · 当前显示 ${visible.length} 条${scope}`;
    }
    return `共 ${total} 条我上架创建的 · 当前显示 ${visible.length} 个`;
  }, [busy, loaded, items.length, total, visible.length, statusLabel, isApplications]);

  if (!available && !busy) {
    return <div className="empty">
      <strong>{isApplications ? '上架申请不可用' : '我的创建不可用'}</strong>
      <span className="empty-text muted">{reason || '当前未接入业务后台。'}</span>
    </div>;
  }

  return <>
    {isApplications ? <div className="listing-toolbar">
      <div className="listing-status-filter">
        <span>审批状态</span>
        <div className="scene-select">
          <button type="button" className={`scene-trigger${statusFilterOpen ? ' open' : ''}`} aria-label="审批状态" aria-haspopup="listbox" aria-expanded={statusFilterOpen}
            onClick={() => setStatusFilterOpen(value => !value)}>
            <span>{STATUS_OPTIONS.find(([value]) => value === statusFilter)?.[1] ?? '全部'}</span>
            <Icon name="chevron" size={14} />
          </button>
          {statusFilterOpen ? <div className="scene-panel" role="listbox" aria-label="审批状态">
            <button type="button" role="option" aria-selected={!statusFilter} className={`scene-option${!statusFilter ? ' selected' : ''}`} onClick={() => { setStatusFilter(''); setStatusFilterOpen(false); }}>全部</button>
            {STATUS_OPTIONS.map(([value, label]) => <button type="button" role="option" aria-selected={statusFilter === value} className={`scene-option${statusFilter === value ? ' selected' : ''}`} key={value} onClick={() => { setStatusFilter(value); setStatusFilterOpen(false); }}>{label}</button>)}
          </div> : null}
        </div>
      </div>
    </div> : null}
    <div role="status" aria-live="polite" className={error || listingActionError ? 'error counts' : notice ? 'notice counts' : 'counts'}>
      {error || listingActionError || notice || summary}
    </div>
    {!busy && visible.length === 0
      ? <div className="empty">
        <strong>{keyword || (!isApplications && (builtin !== undefined || scenes.length))
          ? (isApplications ? `没有匹配的${kindLabel}申请` : `没有匹配的创建`)
          : statusLabel
            ? `没有「${statusLabel}」的申请`
            : (isApplications ? `还没有上架申请` : `还没有我创建的${kindLabel}`)}</strong>
        <span className="empty-text muted">{keyword || statusLabel || (!isApplications && (builtin !== undefined || scenes.length))
          ? (isApplications ? '换个关键词或审批状态再试。' : '换个关键词或筛选条件再试。')
          : isApplications
            ? `在「我的创建」点「再次上传」，或点顶部「上架${kindLabel}」提交；审批通过后可在${kindLabel}市场安装。`
            : `点顶部「上架${kindLabel}」或本机卡片上的「申请上架」提交后，当前账号 create_by 的档案会出现在这里。`}</span>
      </div>
      : null}
    {visible.length ? <div className="grid">{visible.map(item => {
      const key = `${item.expertType}-${item.remoteId}`;
      const statusText = statusTextOf(item);
      const listed = listingInstallable(item);
      const installed = Boolean(isInstalled?.(item));
      const installing = installingId === item.remoteId;
      return <article className={`card local-card expert-library-card${installing ? ' is-installing' : ''}`} key={key}>
        <div className="card-top">
          <div className="card-open">
            <span className="avatar" aria-hidden>{item.name.trim().charAt(0) || '专'}</span>
            <span className="card-title">
              <strong title={item.name}>{item.name}</strong>
              <span className="card-meta">{item.domain || kindLabel}{item.owner ? ` · ${item.owner}` : ''}</span>
            </span>
          </div>
        </div>
        <p className="desc">{item.capability || item.description || <span className="muted">（暂无简介）</span>}</p>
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
            {item.updatedAt ? <TongyunTagSingle tone="gray" title={item.updatedAt}>{item.updatedAt}</TongyunTagSingle> : null}
          </div>
          <div className="market-card-actions">
            {listed && !installed && onInstall
              ? installing
                ? <span className="plus installing" role="status" aria-label={`正在安装 ${item.name}`}><i className="spinner" /></span>
                : <button type="button" className="market-action primary" aria-label={`安装${kindLabel} ${item.name}`} disabled={opsBusy} onClick={() => void onInstall(item)}>安装</button>
              : null}
            {listed && installed && onUninstall
              ? <button type="button" className="market-action danger" aria-label={`卸载${kindLabel} ${item.name}`} disabled={opsBusy} onClick={() => void onUninstall(item)}>卸载</button>
              : null}
            {listingEditable(item) && onEdit
              ? <button type="button" className="market-action" aria-label={`编辑 ${item.name}`} disabled={opsBusy} onClick={() => onEdit(item)}>编辑</button>
              : null}
            {listingRelistable(item)
              ? <button type="button" className="market-action primary" aria-label={`再次上传 ${item.name}`} disabled={opsBusy} onClick={() => { setListingActionError(''); setRelistTarget(item); }}>再次上传</button>
              : null}
            {listingWithdrawable(item)
              ? <button type="button" className="market-action danger" aria-label={`撤销申请 ${item.name}`} disabled={opsBusy} onClick={() => { setListingActionError(''); setPendingWithdraw(item); }}>撤销申请</button>
              : null}
            {listingOfflinable(item)
              ? <button type="button" className="market-action danger" aria-label={`下架 ${item.name}`} disabled={opsBusy} onClick={() => { setListingActionError(''); setPendingOffline(item); }}>下架</button>
              : null}
            {listingDeletable(item)
              ? <button type="button" className="market-action danger" aria-label={`删除 ${item.name}`} disabled={opsBusy} onClick={() => { setListingActionError(''); setPendingDelete(item); }}>删除</button>
              : null}
          </div>
        </div>
        {installing ? <div className="install-bar" role="progressbar" aria-label={`正在安装 ${item.name}`}><i className="install-bar-fill" /></div> : null}
      </article>;
    })}</div> : null}
    {visible.length ? <div className="market-foot" role="status" ref={sentinel}>
      {moreError
        ? <span className="error" role="alert">{moreError}<button type="button" className="market-action" disabled={loadingMore} onClick={() => void loadMore()}>重试</button></span>
        : loadingMore
          ? <span className="muted">正在加载更多…</span>
          : list.hasMore
            ? <span className="muted">继续向下滚动加载更多</span>
            : <span className="muted">{isApplications ? `已加载全部 ${total} 条申请` : `已加载全部 ${total} 条我上架创建的`}</span>}
    </div> : null}

    <TongyunConfirmModal
      open={Boolean(pendingWithdraw)}
      label="撤销上架申请"
      title={`撤销「${pendingWithdraw?.name ?? ''}」的上架申请？`}
      subtitle="撤销后将退回草稿，可编辑后再次提交。"
      width={560}
      onClose={() => { if (!listingActionBusy) setPendingWithdraw(undefined); }}
      buttons={[
        { text: '取消', tone: 'secondary', disabled: listingActionBusy, onClick: () => setPendingWithdraw(undefined) },
        { text: listingActionBusy ? '撤销中…' : '确认撤销', tone: 'danger', loading: listingActionBusy, onClick: confirmWithdraw },
      ]}
    />
    <TongyunConfirmModal
      open={Boolean(pendingDelete)}
      label={`删除${kindLabel}`}
      title={`删除「${pendingDelete?.name ?? ''}」？`}
      subtitle="删除后档案不可恢复，需重新上传上架。"
      width={560}
      onClose={() => { if (!listingActionBusy) setPendingDelete(undefined); }}
      buttons={[
        { text: '取消', tone: 'secondary', disabled: listingActionBusy, onClick: () => setPendingDelete(undefined) },
        { text: listingActionBusy ? '删除中…' : '确认删除', tone: 'danger', loading: listingActionBusy, onClick: confirmDelete },
      ]}
    />
    <ExpertRelistModal
      open={Boolean(relistTarget)}
      expertName={relistTarget?.name ?? ''}
      kindLabel={kindLabel}
      busy={listingActionBusy}
      error={listingActionError}
      onClose={() => { if (!listingActionBusy) { setRelistTarget(undefined); setListingActionError(''); } }}
      onSubmit={confirmRelist}
    />
    <ExpertOfflineModal
      open={Boolean(pendingOffline)}
      expertName={pendingOffline?.name ?? ''}
      kindLabel={kindLabel}
      busy={listingActionBusy}
      error={listingActionError}
      onClose={() => { if (!listingActionBusy) { setPendingOffline(undefined); setListingActionError(''); } }}
      onSubmit={confirmOffline}
    />
  </>;
}
