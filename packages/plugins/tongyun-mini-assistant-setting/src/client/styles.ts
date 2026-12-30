/**
 * 「悬浮球设置」页样式：只在该分区的 <style> 内生效，
 * 行距与分隔线对齐官方设置页的通用行。
 */
export const SETTING_STYLES = `
.tset-page {
  display: flex;
  flex-direction: column;
  padding: 4px 0 32px;
  color: var(--dsw-alias-label-primary);
}
.tset-title {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
}
.tset-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 16px 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.tset-row-text { min-width: 0; }
.tset-required {
  /* 必填标记：与标题文字同排，红色醒目但不占额外行高。 */
  margin-right: -4px;
  color: #e5484d;
  font-weight: 600;
}
.tset-row-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.tset-row-desc {
  margin-top: 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

/* 行内跳转入口：文字 + 箭头，悬停给出具体去向。 */
.tset-jump {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #2f6bff;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}
.tset-jump:hover { text-decoration: underline; }

/* 大小调节：重置 + 当前比例 + 滑杆 + 上限，参照 TRAE 设置页的排布。 */
.tset-size {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
}
.tset-reset {
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: #f0f2f5;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.tset-reset:hover:not(:disabled) { background: #e6e9ee; color: var(--dsw-alias-label-primary); }
.tset-reset:disabled { opacity: 0.55; cursor: default; }
.tset-size-value {
  min-width: 38px;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  color: var(--dsw-alias-label-primary);
}
.tset-size-max {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.tset-range {
  -webkit-appearance: none;
  appearance: none;
  width: 168px;
  height: 4px;
  border-radius: 2px;
  outline: none;
  cursor: pointer;
}
.tset-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1px solid rgba(15, 23, 42, 0.18);
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(23, 26, 38, 0.24);
}
.tset-range::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1px solid rgba(15, 23, 42, 0.18);
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(23, 26, 38, 0.24);
}
.tset-group-title {
  margin: 18px 0 2px;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.tset-select-root { position: relative; flex: none; }
.tset-select {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 32px;
  /* 固定宽度：三个下拉保持一致，长文案在按钮内省略，避免被内容撑宽。 */
  width: 148px;
  padding: 0 10px 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  background: var(--dsw-alias-bg-l2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.tset-select:disabled { cursor: not-allowed; }
.tset-select-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tset-select-value[data-empty="true"] { color: var(--dsw-alias-label-tertiary); }
.tset-select-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 80;
  /* 按钮已固定为窄宽度，菜单按需要放宽，保证长选项能完整显示。 */
  min-width: max(100%, 200px);
  max-height: 260px;
  overflow: auto;
  padding: 5px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  /* 必须是实色：设置页背景变量带透明度，半透明会让下方面板内容透出来。 */
  background: #ffffff;
  box-shadow: 0 12px 32px rgba(23, 26, 38, 0.18);
}
.tset-select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  height: 32px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.tset-select-option:hover { background: #f4f5f7; }
.tset-select-option[aria-selected="true"] {
  background: #eef2f7;
  font-weight: 600;
}
.tset-select-note {
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary);
}
.tset-seg {
  display: inline-flex;
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: #f0f2f5;
}
.tset-seg-item {
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #5b6270;
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.tset-seg-item:hover { color: var(--dsw-alias-label-primary); }
.tset-seg-item[data-active="true"] {
  background: #ffffff;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(23, 26, 38, 0.12);
}
.tset-banner {
  margin-top: 14px;
  padding: 11px 13px;
  border-radius: 12px;
  font-size: 12.5px;
  line-height: 1.6;
}
.tset-banner[data-state="ok"] {
  background: rgba(30, 142, 87, 0.10);
  color: #14663e;
}
.tset-banner[data-state="bad"] {
  background: rgba(217, 48, 37, 0.09);
  color: #8f231a;
}
.tset-banner-title { font-weight: 600; }
.tset-banner ul { margin: 4px 0 0; padding-left: 18px; }
.tset-banner-hint { margin-top: 6px; }

/* 「工作区设置」页：内容与登录后的「设置工作区地址」弹窗一致。 */
.wset-hint {
  margin: 0 0 14px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.wset-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
}
.wset-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-l2);
}
.wset-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.wset-name-label {
  flex: none;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.wset-name-input {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: #ffffff;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
}
.wset-name-input::placeholder { color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.wset-name-input:focus { outline: none; border-color: #2f6bff; }
.wset-name-input:disabled { opacity: 0.5; }
.wset-path-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.wset-path {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: #f5f7fa;
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wset-pick {
  flex: none;
  padding: 7px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: #ffffff;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
}
.wset-pick:hover:not(:disabled) { border-color: #2f6bff; color: #2f6bff; }
.wset-pick:disabled { opacity: 0.5; cursor: default; }
.wset-empty {
  padding: 24px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-l2);
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  text-align: center;
}
.wset-error {
  margin-top: 12px;
  color: var(--dsw-alias-state-error-primary, #d92d20);
  font-size: 12px;
  line-height: 18px;
}
.wset-notice {
  margin-top: 12px;
  color: #14663e;
  font-size: 12px;
  line-height: 18px;
}
.wset-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  margin-top: 18px;
}
.wset-btn {
  padding: 8px 20px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: #ffffff;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
}
.wset-btn:hover:not(:disabled) { border-color: var(--dsw-alias-label-tertiary); }
.wset-btn-primary {
  border-color: #2f6bff;
  background: #2f6bff;
  color: #ffffff;
}
.wset-btn-primary:hover:not(:disabled) { border-color: #2f6bff; filter: brightness(1.05); }
.wset-btn:disabled { opacity: 0.5; cursor: default; }
`
