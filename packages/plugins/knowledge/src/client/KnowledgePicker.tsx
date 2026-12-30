import * as React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import { Icon } from 'workdsh-ui';
import type { KnowledgeItem } from '../shared.js';
import type { KnowledgeClient } from './management.js';

type Props = PropsRuntime<'conversation.input.left'> & {
  knowledge: KnowledgeClient;
};

/** 首屏一次拉够常见清单，减少触底分页与滚动。 */
const PAGE_SIZE = 50;
/** 关键词输入停顿多久后查询后台：与服务端筛选的市场页同一口径。 */
const QUERY_DEBOUNCE_MS = 300;
/** 距离列表底部多少像素开始取下一页。 */
const SCROLL_THRESHOLD = 48;

const css = `
.wd-knowledge-picker{position:relative;display:flex;align-items:center}
.wd-knowledge-trigger{display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:10px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer}
.wd-knowledge-trigger:hover,.wd-knowledge-trigger[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-knowledge-popover{position:absolute;z-index:90;left:0;bottom:calc(100% + 10px);display:flex;flex-direction:column;width:368px;max-height:min(460px,62vh);padding:8px;border-radius:16px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-panel);font:14px/20px "PingFang SC","Microsoft YaHei",sans-serif}
.wd-knowledge-search{display:flex;align-items:center;gap:8px;flex:none;margin:0 2px 6px;padding:0 10px;height:34px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary)}
.wd-knowledge-search input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit}
.wd-knowledge-search input::placeholder{color:var(--dsw-alias-label-tertiary)}
.wd-knowledge-list{flex:1;min-height:0;overflow:auto;padding:0 2px;scrollbar-width:none;-ms-overflow-style:none}
.wd-knowledge-list::-webkit-scrollbar{width:0;height:0;display:none}
.wd-knowledge-row{display:grid;grid-template-columns:40px 248px 16px;align-items:center;justify-content:start;gap:12px;width:100%;box-sizing:border-box;padding:8px 14px 8px 6px;border:0;border-radius:12px;background:transparent;color:inherit;text-align:left;font:inherit;cursor:pointer}
.wd-knowledge-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-knowledge-mark{display:grid;place-items:center;width:40px;height:40px;border-radius:12px;background:linear-gradient(145deg,#146c7c,#11b7c8);color:#eafcff;font-size:17px;font-weight:700}
.wd-knowledge-copy{width:248px;min-width:0;max-width:248px;overflow:hidden}
.wd-knowledge-copy strong,.wd-knowledge-copy small{display:block;width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-knowledge-copy strong{font-size:14px;font-weight:600}
.wd-knowledge-copy small{margin-top:3px;color:var(--dsw-alias-label-secondary);font-size:12px}
.wd-knowledge-check{width:16px;height:16px;flex:none;margin:0;justify-self:start;accent-color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-knowledge-check:disabled{cursor:default}
.wd-knowledge-status{padding:12px;color:var(--dsw-alias-label-secondary);font-size:13px}
.wd-knowledge-footer{margin-top:6px;border-top:1px solid var(--dsw-alias-border-l2)}
.wd-knowledge-all{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 9px 1px;color:var(--dsw-alias-label-secondary);font-size:12px}
.wd-knowledge-all label{display:flex;align-items:center;gap:7px;cursor:pointer}
.wd-knowledge-all label:hover{color:var(--dsw-alias-label-primary)}
.wd-knowledge-all input{width:14px;height:14px;flex:none;margin:0;accent-color:var(--dsw-alias-label-primary);cursor:pointer}
.wd-knowledge-all input:disabled{cursor:default}
.wd-knowledge-tip{padding:6px 9px 4px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5}
@media(max-width:560px){.wd-knowledge-popover{position:fixed;left:12px;right:12px;bottom:86px;width:auto}}
`;

/** 知识库标题的首字：与提示词/连接器弹层同一套兜底样式。 */
const markOf = (row: KnowledgeItem): string => row.knowledgeName.trim().charAt(0).toUpperCase();

/** 描述固定宽度展示：过长直接截断，避免顶到右侧勾选。 */
const DESC_MAX = 28;
const describe = (row: KnowledgeItem): string => {
  const text = (row.description || row.tag || '暂无描述').trim().replace(/\s+/gu, ' ');
  return text.length > DESC_MAX ? `${text.slice(0, DESC_MAX)}…` : text;
};

export function KnowledgePicker({ knowledge, sessionId }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  /** 请求序号：关键词或页码变化后，旧请求的回包直接丢弃。 */
  const ticket = useRef(0);
  const selectAllBox = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState<readonly KnowledgeItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState(false);
  const [changing, setChanging] = useState<string>();
  const [changingAll, setChangingAll] = useState(false);
  const [error, setError] = useState('');

  const loadSelection = useCallback(async (): Promise<void> => {
    try {
      setSelectedIds(await knowledge.selection(String(sessionId)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法加载知识库选择，请重试。');
    }
  }, [knowledge, sessionId]);

  const load = useCallback(async (nextPage: number, nextKeyword: string, append: boolean): Promise<void> => {
    const current = ++ticket.current;
    setLoading(true); setError('');
    try {
      const result = await knowledge.list({ page: nextPage, pageSize: PAGE_SIZE, keyword: nextKeyword });
      if (current !== ticket.current) return;
      setItems(previous => {
        if (!append) return result.items;
        const seen = new Set(previous.map(row => row.id));
        return [...previous, ...result.items.filter(row => !seen.has(row.id))];
      });
      setPage(result.page); setHasMore(result.hasMore);
      // 打开或重筛时同步有效选择：无显式记录时 Host 返回全部可用 id，显式清空后返回空数组。
      if (!append) {
        const selection = await knowledge.selection(String(sessionId));
        if (current === ticket.current) setSelectedIds(selection);
      }
    } catch (cause) {
      if (current === ticket.current) setError(cause instanceof Error ? cause.message : '知识库加载失败，请重试。');
    } finally {
      if (current === ticket.current) setLoading(false);
    }
  }, [knowledge, sessionId]);

  // 会话切换时刷新有效选择（含新会话的默认全选），但不写死成显式记录。
  useEffect(() => { void loadSelection(); }, [loadSelection]);

  // 打开弹层或关键词变化：回到第一页重新取数；关键词走服务端筛选，输入停顿后再发请求。
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => { void load(1, keyword, false); }, keyword ? QUERY_DEBOUNCE_MS : 0);
    return () => window.clearTimeout(timer);
  }, [open, keyword, load]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  const selectedReady = items.filter(row => selectedIds.includes(row.id)).length;
  const allSelected = items.length > 0 && selectedReady === items.length;
  useEffect(() => {
    if (selectAllBox.current) selectAllBox.current.indeterminate = selectedReady > 0 && !allSelected;
  }, [selectedReady, allSelected]);

  const toggle = (): void => {
    if (open) { setOpen(false); return; }
    // 重新打开时清空上一次的筛选与结果，避免显示别的关键词的列表。
    setKeyword(''); setItems([]); setPage(1); setHasMore(false); setError('');
    setOpen(true);
  };

  const loadMore = (): void => {
    if (!hasMore || loading) return;
    void load(page + 1, keyword, true);
  };

  const onScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    const node = event.currentTarget;
    if (node.scrollHeight - node.scrollTop - node.clientHeight < SCROLL_THRESHOLD) loadMore();
  };

  const toggleAll = async (): Promise<void> => {
    setChangingAll(true);
    try {
      // 全选覆盖当前已加载项；取消全选写空数组，之后不会被默认全选覆盖。
      const next = allSelected ? [] : items.map(row => row.id);
      setSelectedIds(await knowledge.setSelection(String(sessionId), next));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法修改知识库选择，请重试。');
    } finally {
      setChangingAll(false);
    }
  };

  const changeSelection = async (row: KnowledgeItem): Promise<void> => {
    setChanging(row.id);
    try {
      const next = selectedIds.includes(row.id) ? selectedIds.filter(id => id !== row.id) : [...selectedIds, row.id];
      setSelectedIds(await knowledge.setSelection(String(sessionId), next));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法修改知识库选择，请重试。');
    } finally {
      setChanging(undefined);
    }
  };

  return <><style>{css}</style><div className="wd-knowledge-picker" ref={root}>
    <button ref={trigger} type="button" className="wd-knowledge-trigger" aria-label="知识库" aria-haspopup="dialog" aria-expanded={open} title="知识库" onClick={toggle}><Icon name="knowledge" size={22} /></button>
    {open && <div className="wd-knowledge-popover" role="dialog" aria-label="知识库">
      <div className="wd-knowledge-search">
        <Icon name="search" size={15} />
        <input autoFocus aria-label="搜索知识库" placeholder="搜索知识库…" value={keyword} onChange={event => setKeyword(event.currentTarget.value)} />
      </div>
      <div className="wd-knowledge-list" onScroll={onScroll}>
        {items.map(row => <label className="wd-knowledge-row" key={row.id}>
          <span className="wd-knowledge-mark" aria-hidden="true">{markOf(row)}</span>
          <span className="wd-knowledge-copy">
            <strong>{row.knowledgeName}</strong>
            <small title={row.description || row.tag || undefined}>{describe(row)}</small>
          </span>
          <input
            className="wd-knowledge-check"
            type="checkbox"
            checked={selectedIds.includes(row.id)}
            disabled={changingAll || changing === row.id}
            aria-label={`${selectedIds.includes(row.id) ? '取消选择' : '选择'} ${row.knowledgeName}`}
            onChange={() => void changeSelection(row)}
          />
        </label>)}
        {loading && <div className="wd-knowledge-status" role="status">正在加载知识库…</div>}
        {error && <div className="wd-knowledge-status" role="alert">{error}</div>}
        {!loading && !error && !items.length && <div className="wd-knowledge-status">暂无可用知识库。</div>}
      </div>
      <div className="wd-knowledge-footer">
        {items.length ? <div className="wd-knowledge-all">
          <label>
            <input ref={selectAllBox} type="checkbox" checked={allSelected} disabled={changingAll || Boolean(changing) || loading} onChange={() => void toggleAll()} />
            <span>{allSelected ? '取消全选' : '全选'}</span>
          </label>
          <span>已选 {selectedReady}/{items.length}</span>
        </div> : null}
        <p className="wd-knowledge-tip">检索依赖连接器 knowledge-mcp。请在「连接器」中安装并启用后，所选知识库才会参与回答；列表本身已直接对接后台。</p>
      </div>
    </div>}
  </div></>;
}
