import * as React from 'react';
import { createPortal } from 'react-dom';
import { tongyunDatePickerCss } from '../styles/tongyun-date-picker.js';

/** 统一的日期时间值格式；输入可接受 `YYYY-MM-DD HH:mm:ss` 或 `YYYY-MM-DDTHH:mm:ss`。 */
export interface TongyunDatePickerProps {
  /** 受控值，格式 `YYYY-MM-DD HH:mm:ss`；空字符串表示未选择。 */
  readonly value?: string;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  /** 点击「确定」或「清空」时提交的最终值。 */
  readonly onChange?: (value: string) => void;
  /** 点击「确定」时的回调，便于筛选场景只在确认后刷新。 */
  readonly onOk?: (value: string) => void;
}

interface DateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface CalendarCell {
  readonly key: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly inMonth: boolean;
  readonly today: boolean;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** 解析日期时间文案；不合法时返回 undefined。 */
function parseDateTime(value?: string): DateTimeParts | undefined {
  if (!value) return undefined;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/u.exec(value.trim());
  if (!match) return undefined;
  return {
    year: Number(match[1]),
    month: Number(match[2]) - 1,
    day: Number(match[3]),
    hour: Number(match[4] ?? 0),
    minute: Number(match[5] ?? 0),
    second: Number(match[6] ?? 0),
  };
}

/** 输出 `YYYY-MM-DD HH:mm:ss`。 */
function formatDateTime(parts: DateTimeParts): string {
  return `${parts.year}-${pad(parts.month + 1)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
}

function nowParts(): DateTimeParts {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth(), day: now.getDate(), hour: now.getHours(), minute: now.getMinutes(), second: now.getSeconds() };
}

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

/**
 * 同云日期时间选择器：日期 + 时分秒，带确定 / 清空，面板通过 Portal 渲染到 body，
 * 不会被筛选区或弹窗容器裁剪。交互参考 Ant Design Vue `<a-date-picker show-time>`。
 */
export function TongyunDatePicker({
  value,
  placeholder = '请选择时间',
  ariaLabel = '选择日期时间',
  disabled = false,
  className,
  onChange,
  onOk,
}: TongyunDatePickerProps) {
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<DateTimeParts>(() => parseDateTime(value) ?? nowParts());
  const [view, setView] = React.useState(() => {
    const base = parseDateTime(value) ?? nowParts();
    return { year: base.year, month: base.month };
  });
  const [position, setPosition] = React.useState<{ left: number; top: number }>();

  React.useEffect(() => {
    const parsed = parseDateTime(value);
    if (parsed) setDraft(parsed);
  }, [value]);

  const place = React.useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = 540;
    const height = 392;
    const margin = 12;
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, window.innerWidth - width - margin));
    const below = rect.bottom + 8;
    const top = below + height > window.innerHeight - margin && rect.top - height - 8 >= margin
      ? rect.top - height - 8
      : below;
    setPosition({ left, top });
  }, []);

  React.useEffect(() => {
    if (!open) return;
    place();
    const reposition = () => place();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => { window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true); };
  }, [open, place]);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    // 等触发这次点击冒泡结束再挂监听，避免面板刚打开就被同一次点击关掉。
    const timer = window.setTimeout(() => window.addEventListener('mousedown', onPointerDown), 0);
    window.addEventListener('keydown', onKeyDown);
    return () => { window.clearTimeout(timer); window.removeEventListener('mousedown', onPointerDown); window.removeEventListener('keydown', onKeyDown); };
  }, [open]);

  // 打开时把已选中的时分秒滚动到列中间，避免每次从 00 开始找。
  React.useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    for (const item of panel.querySelectorAll<HTMLElement>('.wd-tdp-time-item[data-active="true"]')) {
      const column = item.parentElement;
      if (!column) continue;
      column.scrollTop = item.offsetTop - column.clientHeight / 2 + item.offsetHeight / 2;
    }
  }, [open]);

  const toggle = (): void => {
    if (disabled) return;
    if (open) { setOpen(false); return; }
    const base = parseDateTime(value) ?? nowParts();
    setDraft(base);
    setView({ year: base.year, month: base.month });
    setOpen(true);
  };

  const confirm = (): void => {
    const text = formatDateTime(draft);
    setOpen(false);
    onChange?.(text);
    onOk?.(text);
  };

  const clear = (): void => {
    setOpen(false);
    onChange?.('');
  };

  const cells = React.useMemo<CalendarCell[]>(() => {
    const first = new Date(view.year, view.month, 1);
    const offset = (first.getDay() + 6) % 7;
    const today = new Date();
    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(view.year, view.month, first.getDate() - offset + index);
      return {
        key: `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`,
        year: date.getFullYear(),
        month: date.getMonth(),
        day: date.getDate(),
        inMonth: date.getFullYear() === view.year && date.getMonth() === view.month,
        today: date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate(),
      };
    });
  }, [view]);

  const pickDay = (cell: CalendarCell): void => {
    setDraft(current => ({ ...current, year: cell.year, month: cell.month, day: cell.day }));
    if (!cell.inMonth) setView({ year: cell.year, month: cell.month });
  };

  const shiftMonth = (delta: number): void => setView(current => {
    const date = new Date(current.year, current.month + delta, 1);
    return { year: date.getFullYear(), month: date.getMonth() };
  });

  const shiftYear = (delta: number): void => setView(current => {
    const date = new Date(current.year + delta, current.month, 1);
    return { year: date.getFullYear(), month: date.getMonth() };
  });

  const keepNow = (): void => {
    const current = nowParts();
    setDraft(current);
    setView({ year: current.year, month: current.month });
  };

  const timeColumn = (label: string, count: number, selected: number, onPick: (next: number) => void) => (
    <div className="wd-tdp-time-col">
      <div className="wd-tdp-time-head">{label}</div>
      {Array.from({ length: count }, (_, value) => (
        <button
          key={value}
          type="button"
          className="wd-tdp-time-item"
          data-active={value === selected ? 'true' : 'false'}
          onClick={() => onPick(value)}
        >
          {pad(value)}
        </button>
      ))}
    </div>
  );

  const parsedValue = parseDateTime(value);
  const display = parsedValue ? formatDateTime(parsedValue) : (value ?? '');

  return (
    <>
      <style>{tongyunDatePickerCss}</style>
      <span ref={triggerRef} className={className ? `wd-tdp ${className}` : 'wd-tdp'}>
        <button
          type="button"
          className="wd-tdp-trigger"
          data-empty={display ? 'false' : 'true'}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
        >
          <span className="wd-tdp-value">{display || placeholder}</span>
        </button>
        {display && !disabled ? (
          <button type="button" className="wd-tdp-clear-icon" aria-label="清空时间" onClick={clear}>×</button>
        ) : null}
      </span>
      {open ? createPortal(
        <div
          ref={panelRef}
          className="wd-tdp-panel"
          role="dialog"
          aria-label={ariaLabel}
          style={position ? { left: position.left, top: position.top } : { visibility: 'hidden' }}
        >
          <div className="wd-tdp-main">
            <div className="wd-tdp-calendar">
              <div className="wd-tdp-cal-head">
                <div className="wd-tdp-cal-nav">
                  <button type="button" className="wd-tdp-nav-btn" aria-label="上一年" onClick={() => shiftYear(-1)}>«</button>
                  <button type="button" className="wd-tdp-nav-btn" aria-label="上个月" onClick={() => shiftMonth(-1)}>‹</button>
                </div>
                <div className="wd-tdp-cal-title">{`${view.year}年 ${view.month + 1}月`}</div>
                <div className="wd-tdp-cal-nav">
                  <button type="button" className="wd-tdp-nav-btn" aria-label="下个月" onClick={() => shiftMonth(1)}>›</button>
                  <button type="button" className="wd-tdp-nav-btn" aria-label="下一年" onClick={() => shiftYear(1)}>»</button>
                </div>
              </div>
              <div className="wd-tdp-week">{WEEK_LABELS.map(label => <span key={label}>{label}</span>)}</div>
              <div className="wd-tdp-grid">
                {cells.map(cell => {
                  const active = cell.year === draft.year && cell.month === draft.month && cell.day === draft.day;
                  return (
                    <button
                      key={cell.key}
                      type="button"
                      className="wd-tdp-day"
                      data-outside={cell.inMonth ? 'false' : 'true'}
                      data-today={cell.today ? 'true' : 'false'}
                      data-active={active ? 'true' : 'false'}
                      onClick={() => pickDay(cell)}
                    >
                      {cell.day}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="wd-tdp-time">
              {timeColumn('时', 24, draft.hour, next => setDraft(current => ({ ...current, hour: next })))}
              {timeColumn('分', 60, draft.minute, next => setDraft(current => ({ ...current, minute: next })))}
              {timeColumn('秒', 60, draft.second, next => setDraft(current => ({ ...current, second: next })))}
            </div>
          </div>
          <div className="wd-tdp-foot">
            <button type="button" className="wd-tdp-link" onClick={keepNow}>此刻</button>
            <span className="wd-tdp-foot-spacer" />
            <button type="button" className="wd-tdp-link" onClick={clear}>清空</button>
            <button type="button" className="wd-tdp-ok" onClick={confirm}>确定</button>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
