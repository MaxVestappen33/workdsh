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
.tongyun-mini-header,
.tongyun-mini-header * {
  box-sizing: border-box;
}
.tongyun-mini-header {
  position: relative;
  z-index: 20;
  display: flex;
  align-items: center;
  width: 100%;
  height: 40px;
  padding: 0 12px;
  -webkit-app-region: drag;
}
.tongyun-mini-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}
.tongyun-mini-group {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
}
/* 品牌居中不参与 flex 分配，左右按钮组宽度不同也不会把标题挤偏。 */
.tongyun-mini-group:last-child {
  margin-left: auto;
}
/* 参考 TRAE：顶部操作是无底色的紧凑图标按钮，窗口再窄也不会互相挤压。 */
.tongyun-mini-collapse,
.tongyun-mini-open-main {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #4b5563;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background 0.12s ease, color 0.12s ease;
}
.tongyun-mini-collapse svg,
.tongyun-mini-open-main svg {
  width: 17px;
  height: 17px;
}
.tongyun-mini-collapse:hover,
.tongyun-mini-open-main:hover {
  background: rgba(15, 18, 30, 0.06);
  color: #111114;
}
.tongyun-mini-collapse[data-active="true"] {
  background: rgba(47, 107, 255, 0.12);
  color: #2f6bff;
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
  position: absolute;
  top: 50%;
  left: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  max-width: calc(100% - 220px);
  height: 26px;
  overflow: hidden;
  transform: translate(-50%, -50%);
  color: #18181b;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  -webkit-app-region: drag;
}
.tongyun-mini-brand span {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---------- 面板模式：标题栏里的模式切换图标与菜单 ---------- */
.tongyun-mini-mode {
  position: relative;
  flex: none;
}
/* 复用收起按钮的外观，位置与尺寸完全由 flex 行决定。 */
.tongyun-mini-mode-toggle {
  position: relative;
  /* 带上模式名后按钮按内容自适应宽度。 */
  width: auto;
  padding: 0 8px;
  gap: 5px;
}
.tongyun-mini-mode-label {
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
/* 窄窗口下模式按钮变宽，先让品牌文字让步，避免和左侧按钮重叠。 */
@media (max-width: 460px) {
  .tongyun-mini-brand span {
    display: none;
  }
}
.tongyun-mini-mode-menu {
  position: fixed;
  top: 44px;
  left: 8px;
  z-index: 55;
  width: 246px;
  padding: 5px;
  border: 1px solid #e6e7ec;
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 16px 38px rgba(23, 26, 38, 0.18);
  -webkit-app-region: no-drag;
}
.tongyun-mini-mode-title {
  padding: 6px 9px 4px;
  font-size: 11px;
  color: #a8aeb8;
}
.tongyun-mini-mode-item {
  display: flex;
  width: 100%;
  gap: 10px;
  padding: 8px 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.tongyun-mini-mode-item:hover {
  background: #f5f6f8;
}
.tongyun-mini-mode-item[data-active="true"] {
  background: #eef2fb;
}
.tongyun-mini-mode-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.tongyun-mini-mode-glyph {
  display: grid;
  flex: none;
  width: 28px;
  height: 28px;
  place-items: center;
  border-radius: 8px;
  background: #f5f6f8;
  color: #4b5563;
}
.tongyun-mini-mode-item[data-active="true"] .tongyun-mini-mode-glyph {
  background: #ffffff;
  color: #2f6bff;
}
.tongyun-mini-mode-body {
  display: flex;
  min-width: 0;
  flex-direction: column;
}
.tongyun-mini-mode-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #17181c;
}
.tongyun-mini-mode-desc {
  margin-top: 1px;
  font-size: 11.5px;
  line-height: 1.45;
  color: #8b9099;
}
.tongyun-mini-mode-warn {
  margin-top: 3px;
  font-size: 11px;
  line-height: 1.4;
  color: #d93025;
}
.tongyun-mini-mode-badge {
  padding: 0 4px;
  border-radius: 4px;
  background: #e9f0ff;
  color: #2f6bff;
  font-size: 10px;
  font-weight: 500;
}
.tongyun-mini-mode-badge.bad {
  background: #fdecea;
  color: #d93025;
}

/* ---------- 页面分析模式：输入框上方的配置与不可用提示 ---------- */
.tongyun-mini-web-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 2px 6px;
}
.tongyun-mini-web-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: #eef2fb;
  color: #2b4a8b;
  font-size: 11.5px;
}
.tongyun-mini-web-chip .k {
  color: #7b8aa8;
}
.tongyun-mini-web-alert {
  margin: 2px 2px 6px;
  padding: 11px 13px;
  border: 1px solid #f6c9c4;
  border-radius: 14px;
  background: #fdecea;
  color: #8f231a;
  font-size: 12.5px;
  line-height: 1.6;
}
.tongyun-mini-web-alert-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
}
.tongyun-mini-web-alert ul {
  margin: 7px 0 0;
  padding-left: 18px;
}

/* ---------- 输入区：权限选择只保留图标 ----------
   面板宽度有限时，带文字的权限选择会把模型与发送挤到第二行；
   收起文字后一行放得下全部控件（对应官方 PermissionSelect 的 triggerLabel）。 */
html.workdsh-mini .iWlSmW_trigger:has(.iWlSmW_triggerIcon) .iWlSmW_triggerLabel {
  display: none !important;
}

/* ---------- 助理面板：只保留附件、模型与发送 ----------
   注意 .uV2eYG_hero 是空会话输入卡片的整体容器，不能隐藏，否则输入框也没了。 */
html.workdsh-mini[data-workdsh-panel-mode="assistant"] .uV2eYG_modes,
html.workdsh-mini[data-workdsh-panel-mode="assistant"] .uV2eYG_tools,
html.workdsh-mini[data-workdsh-panel-mode="assistant"] .uV2eYG_cardWorkspaceTrigger {
  display: none !important;
}
/* 空白新会话（hero 布局）用的是另一套类名：工作区选择器与权限/计划整行都不展示。 */
html.workdsh-mini[data-workdsh-panel-mode="assistant"] .wSkVaW_heroWorkspaceRow,
html.workdsh-mini[data-workdsh-panel-mode="assistant"] .pXSMma_workspaceRow {
  display: none !important;
}
/* ---------- 页面分析助手：保留附件、专家/技能、模型与发送 ---------- */
/* 页面分析助手固定用悬浮球工作区 + 标准模式，工作区与权限选择一并隐藏。 */
html.workdsh-mini[data-workdsh-panel-mode="web"] .uV2eYG_modes,
html.workdsh-mini[data-workdsh-panel-mode="web"] .uV2eYG_cardWorkspaceTrigger,
html.workdsh-mini[data-workdsh-panel-mode="web"] .wSkVaW_heroWorkspaceRow,
html.workdsh-mini[data-workdsh-panel-mode="web"] .pXSMma_workspaceRow {
  display: none !important;
}
/* 配置不可用时发送不可点，避免发出无效请求。 */
html.workdsh-mini[data-workdsh-web-unavailable="1"] .uV2eYG_primary,
html.workdsh-mini[data-workdsh-model-unavailable="1"] .uV2eYG_primary {
  opacity: 0.45 !important;
  pointer-events: none !important;
}

/* ---------- 任务列表抽屉：直接展开官方左侧工作区，操作与主窗口一致 ---------- */
html.workdsh-mini[data-workdsh-task-drawer="open"] .pI_x6G_sidebarCol {
  display: block !important;
  position: fixed !important;
  top: 0 !important;
  bottom: 0 !important;
  left: 0 !important;
  /* 宽度跟随官方侧栏内容自身宽度（fit-content）：之前写死 320/420 都会比侧栏本体宽，
     多出来的部分只画了我们这层白底，就露出一条白色窄条。 */
  width: fit-content !important;
  max-width: 94% !important;
  min-width: 0 !important;
  z-index: 60 !important;
  overflow: hidden !important;
  border-radius: 0 14px 14px 0 !important;
  background: #ffffff !important;
  box-shadow: 0 0 0 1px rgba(15, 18, 30, 0.06), 8px 0 26px rgba(15, 18, 30, 0.14) !important;
}
/* 抽屉只保留品牌行（logo + 名称）、「新会话」按钮与工作区/会话列表：
   隐藏全局功能导航（panelList）与底部设置、账号区（footArea/settingsArea）。 */
html.workdsh-mini[data-workdsh-task-drawer="open"] .hHd-Xa_panelList,
html.workdsh-mini[data-workdsh-task-drawer="open"] .hHd-Xa_footArea,
html.workdsh-mini[data-workdsh-task-drawer="open"] .hHd-Xa_settingsArea {
  display: none !important;
}
/* 余下内容从抽屉顶部开始，工作区区域吃掉剩余高度。 */
html.workdsh-mini[data-workdsh-task-drawer="open"] .hHd-Xa_root {
  padding-top: 8px !important;
}
html.workdsh-mini[data-workdsh-task-drawer="open"] .hHd-Xa_regionArea {
  flex: 1 1 auto !important;
  min-height: 0 !important;
}
`;
