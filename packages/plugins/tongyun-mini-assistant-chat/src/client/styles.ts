/**
 * Mini-only presentation. The official Conversation stays the only chat engine;
 * this module only trims the desktop shell down to a Trae-like assistant window.
 */
export const MINI_STYLES = `
html.workdsh-mini,
html.workdsh-mini body,
html.workdsh-mini #root {
  background: transparent !important;
}
html.workdsh-mini {
  --dsh-frame-top-clearance: 0px !important;
  --dsh-frame-overlay-top: 0px !important;
}
html.workdsh-mini .pI_x6G_frame {
  grid-template-columns: minmax(0, 1fr) !important;
  background: #f6f6f7 !important;
  border-radius: 18px !important;
  overflow: hidden !important;
}
html.workdsh-mini .pI_x6G_sidebarCol,
html.workdsh-mini .pI_x6G_rightbarCol,
html.workdsh-mini .pI_x6G_handle {
  display: none !important;
}
html.workdsh-mini .pI_x6G_centerCol {
  background: #f6f6f7 !important;
  border-radius: 18px !important;
}
html.workdsh-mini .wSkVaW_header {
  position: relative;
  z-index: 20;
  height: auto !important;
  min-height: 0 !important;
  padding: 6px 12px 0 !important;
  overflow: visible !important;
  background: transparent !important;
  border-bottom: 0 !important;
}
html.workdsh-mini .wSkVaW_headerActions,
html.workdsh-mini .wSkVaW_headerUtilities,
html.workdsh-mini .wSkVaW_headerCorner,
html.workdsh-mini .wSkVaW_headerLeading,
html.workdsh-mini .wSkVaW_headerBlank,
html.workdsh-mini .wSkVaW_crumbs,
html.workdsh-mini .wSkVaW_titleRow,
html.workdsh-mini .wSkVaW_viewTabs,
html.workdsh-mini .wSkVaW_tabs {
  display: none !important;
}
html.workdsh-mini .wSkVaW_scrollBody {
  padding: 0 12px !important;
}
html.workdsh-mini .wSkVaW_composerSeat {
  padding: 6px 12px 14px !important;
  /* 与大会话窗口一致使用白色不透明背景：既遮挡滚动消息，又不会在输入卡片
     周围形成灰色底带（灰底会被误看成卡片阴影）。 */
  background: #ffffff !important;
}
html.workdsh-mini .wSkVaW_composerStack {
  max-width: none !important;
}
html.workdsh-mini .uV2eYG_modes,
html.workdsh-mini .uV2eYG_standardControls {
  display: none !important;
}
html.workdsh-mini .uV2eYG_card {
  border-radius: 24px !important;
  /* 与大会话窗口完全一致：无边框，使用官方 soft 阴影（白底上肉眼几乎不可见）。 */
  border: 0 !important;
  background: #ffffff !important;
  box-shadow: var(--dsw-elevation-soft) !important;
}
html.workdsh-mini .uV2eYG_row {
  padding: 4px 6px 6px !important;
}
html.workdsh-mini .Sixlwa_bubble {
  background: #eeeef2 !important;
  border-radius: 16px !important;
  padding: 9px 12px !important;
}
.tongyun-mini-header {
  position: relative;
  z-index: 20;
  width: 100%;
  height: 56px;
  -webkit-app-region: drag;
}
.tongyun-mini-collapse,
.tongyun-mini-open-main {
  position: fixed;
  top: 8px;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid rgba(15, 18, 30, 0.08);
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(20, 20, 40, 0.08);
  color: #2b2b33;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.tongyun-mini-collapse {
  left: 8px;
}
.tongyun-mini-open-main {
  right: 8px;
}
.tongyun-mini-collapse:hover,
.tongyun-mini-open-main:hover {
  background: #f1f1f4;
  border-color: rgba(15, 18, 30, 0.14);
  color: #111114;
}
.tongyun-mini-tooltip {
  position: absolute;
  top: calc(100% + 9px);
  left: 0;
  z-index: 30;
  padding: 6px 10px;
  border-radius: 8px;
  background: #1f1f24;
  color: #ffffff;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.2;
  white-space: nowrap;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transform: translateY(-2px);
  transition: opacity 0.12s ease, transform 0.12s ease, visibility 0.12s;
}
.tongyun-mini-tooltip::before {
  content: "";
  position: absolute;
  top: -4px;
  left: 20px;
  width: 8px;
  height: 8px;
  border-radius: 1px;
  background: #1f1f24;
  transform: translateX(-50%) rotate(45deg);
}
.tongyun-mini-open-main .tongyun-mini-tooltip {
  left: auto;
  right: 0;
}
.tongyun-mini-open-main .tongyun-mini-tooltip::before {
  left: auto;
  right: 20px;
  transform: translateX(50%) rotate(45deg);
}
.tongyun-mini-collapse:hover .tongyun-mini-tooltip,
.tongyun-mini-open-main:hover .tongyun-mini-tooltip {
  opacity: 1;
  visibility: visible;
  transform: translateY(0);
}
.tongyun-mini-brand {
  position: fixed;
  top: 8px;
  left: 50%;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40px;
  gap: 8px;
  color: #18181b;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  transform: translateX(-50%);
  -webkit-app-region: drag;
}
`;
