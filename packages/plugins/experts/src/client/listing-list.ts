import type { MyListingListResult, MyListingSummary } from '../shared.js';

/** 「我的创建 / 我的申请」每页条数：与技能 / MCP 同口径，滚动到底再取下一页。 */
export const EXPERT_LISTING_PAGE_SIZE = 24;

/** 界面侧的申请列表状态：逐页累积，`hasMore` 决定是否继续加载。 */
export interface ExpertListingListState {
  readonly items: readonly MyListingSummary[];
  readonly total: number;
  /** 已加载到的最新页码；尚未加载时为 0。 */
  readonly page: number;
  readonly hasMore: boolean;
}

export const emptyExpertListingList: ExpertListingListState = {
  items: [],
  total: 0,
  page: 0,
  hasMore: false,
};

/** 首屏或筛选变化：用新的一页替换已有列表。 */
export function startExpertListingList(page: MyListingListResult): ExpertListingListState {
  return {
    items: page.items,
    total: page.total,
    page: page.pageNo,
    hasMore: page.items.length > 0 && page.items.length < page.total,
  };
}

/** 加载更多：把下一页追加到已有列表，按 remoteId 去重；返回的记录为空时视为到底。 */
export function appendExpertListingList(
  state: ExpertListingListState,
  page: MyListingListResult,
): ExpertListingListState {
  const seen = new Set(state.items.map(item => item.remoteId));
  const items = [...state.items, ...page.items.filter(item => !seen.has(item.remoteId))];
  const total = Math.max(state.total, page.total);
  return {
    items,
    total,
    page: page.pageNo,
    hasMore: page.items.length > 0 && items.length < total,
  };
}
