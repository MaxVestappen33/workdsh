import * as React from 'react';
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type TongyunConfirmTone = 'primary' | 'secondary' | 'danger' | 'danger-outline';

export type TongyunConfirmButton = {
  readonly text: ReactNode;
  readonly tone?: TongyunConfirmTone;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  /** 显示按钮内 loading 图标，并禁用全部按钮，避免重复提交。 */
  readonly loading?: boolean;
  /** 覆盖按钮背景色；同时作为边框色。 */
  readonly background?: string;
  /** 覆盖按钮文字色。 */
  readonly color?: string;
  /** 覆盖按钮字号（px）。 */
  readonly fontSize?: number;
};

export type TongyunConfirmModalProps = {
  readonly open: boolean;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly children?: ReactNode;
  /** 0 – 3 个操作按钮；为空时只能通过关闭图标、遮罩或 Esc 关闭。 */
  readonly buttons?: readonly TongyunConfirmButton[];
  readonly onClose: () => void;
  /** 弹窗宽度（px），默认 480。 */
  readonly width?: number;
  /** 垂直居中，默认 true。 */
  readonly centered?: boolean;
  /** 显示右上角关闭图标，默认 true。 */
  readonly closable?: boolean;
  /** 遮罩点击关闭，默认 true。 */
  readonly maskClosable?: boolean;
  /** Esc 关闭，默认 true。 */
  readonly keyboard?: boolean;
  /** 确认 loading 态：主按钮显示加载图标并禁用全部按钮。 */
  readonly confirmLoading?: boolean;
  /** 关闭后销毁 DOM，默认 false（与 ant-design-vue 一致）。 */
  readonly destroyOnClose?: boolean;
  readonly className?: string;
  /** 无文本标题时用于 aria-label。 */
  readonly label?: string;
};

const CLOSE_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="m6 6 12 12M18 6 6 18" />
  </svg>
);

function buttonStyle(button: TongyunConfirmButton): CSSProperties | undefined {
  if (!button.background && !button.color && !button.fontSize) return undefined;
  const style: CSSProperties = {};
  if (button.background) {
    style.background = button.background;
    style.borderColor = button.background;
  }
  if (button.color) style.color = button.color;
  if (button.fontSize) style.fontSize = `${button.fontSize}px`;
  return style;
}

/** 公共确认弹窗：标题、副标题、内容与 0 – 3 个可覆盖样式的操作按钮。 */
export function TongyunConfirmModal({
  open,
  title,
  subtitle,
  children,
  buttons = [],
  onClose,
  width = 480,
  centered = true,
  closable = true,
  maskClosable = true,
  keyboard = true,
  confirmLoading = false,
  destroyOnClose = false,
  className = '',
  label,
}: TongyunConfirmModalProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const keyboardRef = useRef(keyboard);
  onCloseRef.current = onClose;
  keyboardRef.current = keyboard;

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => dialog.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && keyboardRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])',
      )];
      if (!focusable.length) {
        event.preventDefault();
        dialog.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
      document.documentElement.style.overflow = previousOverflow;
      returnFocus.current?.focus();
    };
  }, [open]);

  if (!open && destroyOnClose) return null;

  const anyLoading = confirmLoading || buttons.some(button => button.loading);
  const ariaLabel = label ?? (typeof title === 'string' ? title : '确认');

  // Portal to document.body so the overlay escapes any isolation/stacking context
  // in the host panel (e.g. the right sidebar document preview) and stays on top.
  return createPortal(
    <div
      className="wd-confirm-mask"
      data-centered={centered}
      hidden={!open}
      onMouseDown={event => {
        if (event.target === event.currentTarget && maskClosable) onClose();
      }}
    >
      <div
        ref={dialog}
        className={`wd-confirm-dialog ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-busy={anyLoading || undefined}
        tabIndex={-1}
        style={{ width: `${width}px` }}
      >
        <div className="wd-confirm-head" data-closable={closable}>
          <h2 className="wd-confirm-title">{title}</h2>
          {subtitle ? <p className="wd-confirm-subtitle">{subtitle}</p> : null}
        </div>
        {closable ? (
          <button type="button" className="wd-confirm-close" aria-label="关闭" onClick={onClose}>
            {CLOSE_ICON}
          </button>
        ) : null}
        {children != null ? <div className="wd-confirm-body">{children}</div> : null}
        {buttons.length ? (
          <div className="wd-confirm-footer">
            {buttons.map((button, index) => {
              const loading = Boolean(button.loading) || (confirmLoading && button.tone === 'primary');
              return (
                <button
                  key={index}
                  type="button"
                  className={`wd-confirm-btn wd-confirm-btn--${button.tone ?? 'secondary'}`}
                  disabled={anyLoading || button.disabled}
                  onClick={button.onClick}
                  style={buttonStyle(button)}
                >
                  {loading ? <span className="wd-confirm-spinner" aria-hidden="true" /> : null}
                  {button.text}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
