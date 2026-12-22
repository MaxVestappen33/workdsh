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
html.workdsh-mini .pI_x6G_handle,
/* DSH 0.3.0-rc.4 起侧栏隐藏时会在 shell.leading 挂出「打开侧边栏 / 新会话」控件，
   悬浮面板不需要这两个入口，避免左上角出现侧边栏按钮。 */
html.workdsh-mini .pI_x6G_leadingSeat,
html.workdsh-mini [data-shell-leading] {
  display: none !important;
}
html.workdsh-mini .pI_x6G_centerCol {
  grid-column: 1 !important;
  grid-row: 1 !important;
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
  gap: 2px;
}
/* 右侧操作组（模式胶囊 + 新建 + 主窗口）靠右，品牌始终居中。 */
.tongyun-mini-group-right {
  margin-left: auto;
}
/* 参考 TRAE：顶部操作是无底色的紧凑图标按钮，窗口再窄也不会互相挤压。 */
.tongyun-mini-icon-btn {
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
.tongyun-mini-icon-btn svg {
  width: 18px;
  height: 18px;
}
.tongyun-mini-icon-btn:hover {
  background: rgba(15, 18, 30, 0.06);
  color: #111114;
}
.tongyun-mini-icon-btn[data-active="true"] {
  background: rgba(47, 107, 255, 0.12);
  color: #2f6bff;
}
/* 置顶：未置顶灰色线框，置顶后实心品牌蓝，不加底色。 */
.tongyun-mini-pin[data-active="true"] {
  background: transparent;
  color: #2f6bff;
}
.tongyun-mini-pin[data-active="true"]:hover {
  background: rgba(47, 107, 255, 0.1);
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
.tongyun-mini-icon-btn:hover .tongyun-mini-tooltip {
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

/* ---------- 面板模式：标题栏里的模式胶囊与菜单 ---------- */
.tongyun-mini-mode {
  position: relative;
  flex: none;
}
/* 胶囊直接展示当前模式的图标 + 名称 + 箭头；展开时变成实心蓝。 */
.tongyun-mini-mode-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px 0 7px;
  border: 0;
  border-radius: 8px;
  background: #eaf1ff;
  color: #2f6bff;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background 0.12s ease, color 0.12s ease;
}
.tongyun-mini-mode-toggle:hover {
  background: #dfeaff;
}
.tongyun-mini-mode-toggle[data-open="true"] {
  background: #2f6bff;
  color: #ffffff;
}
.tongyun-mini-mode-icon {
  display: inline-flex;
}
.tongyun-mini-mode-icon svg {
  width: 16px;
  height: 16px;
}
.tongyun-mini-mode-label {
  white-space: nowrap;
}
.tongyun-mini-mode-chev {
  opacity: 0.75;
}
.tongyun-mini-mode-toggle[data-open="true"] .tongyun-mini-mode-chev {
  opacity: 0.9;
}
/* 窄窗口下模式胶囊变宽，先让品牌文字让步，避免和左侧按钮重叠。 */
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
  /* 窗口很窄时按窗口收缩，避免右侧被裁掉；高度超出时可滚动。 */
  width: min(286px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  padding: 6px;
  border: 1px solid #e9ebf1;
  border-radius: 16px;
  background: #ffffff;
  box-shadow: 0 18px 44px rgba(23, 26, 38, 0.16);
  -webkit-app-region: no-drag;
}
.tongyun-mini-mode-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px 7px;
  font-size: 11.5px;
  color: #98a0ad;
}
.tongyun-mini-mode-hint {
  padding: 1px 6px;
  border-radius: 6px;
  background: #f1f2f5;
  font-size: 10.5px;
  color: #8b9099;
}
.tongyun-mini-mode-item {
  display: flex;
  align-items: flex-start;
  width: 100%;
  gap: 10px;
  padding: 9px;
  border: 0;
  border-radius: 11px;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.tongyun-mini-mode-item:hover {
  background: #f6f8fc;
}
.tongyun-mini-mode-item[data-active="true"] {
  background: #f2f6ff;
}
.tongyun-mini-mode-item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
/* 三种面板统一使用品牌蓝图标瓦片，和胶囊、勾选保持同一套颜色。 */
.tongyun-mini-mode-glyph {
  display: grid;
  flex: none;
  width: 36px;
  height: 36px;
  place-items: center;
  border-radius: 12px;
  background: #eaf1ff;
  color: #2f6bff;
}
.tongyun-mini-mode-glyph svg {
  width: 18px;
  height: 18px;
}
.tongyun-mini-mode-item[data-active="true"] .tongyun-mini-mode-glyph {
  background: #ffffff;
  box-shadow: inset 0 0 0 1px rgba(47, 107, 255, 0.28);
}
.tongyun-mini-mode-body {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  flex-direction: column;
}
.tongyun-mini-mode-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 600;
  color: #17181c;
}
.tongyun-mini-mode-desc {
  margin-top: 2px;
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
.tongyun-mini-mode-check {
  display: none;
  flex: none;
  margin-top: 3px;
  color: #2f6bff;
}
.tongyun-mini-mode-item[data-active="true"] .tongyun-mini-mode-check {
  display: block;
}
.tongyun-mini-mode-foot {
  margin-top: 4px;
  padding: 9px 9px 4px;
  border-top: 1px solid #eef0f4;
  font-size: 11px;
  color: #98a0ad;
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
/* 不可用/警告卡片：左右留白与说明卡片、下方输入框保持同一列。 */
.tongyun-mini-web-alert {
  margin: 2px 15px 8px;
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

/* 页面分析模式的能力说明：默认展开在输入框上方，用户点关闭或开始对话后本会话不再出现。
   左右留白与下方输入框对齐，视觉上属于同一列。 */
.tongyun-mini-web-intro {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 2px 15px 8px;
  padding: 10px 12px;
  border: 1px solid #d7e3fb;
  border-radius: 14px;
  background: #f2f7ff;
  color: #1f2b45;
  font-size: 12.5px;
  line-height: 1.55;
}
.tongyun-mini-web-intro-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.tongyun-mini-web-intro-text {
  color: #46536e;
}
.tongyun-mini-web-intro-close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #6b7794;
  cursor: pointer;
}
.tongyun-mini-web-intro-close:hover {
  background: #e2ebfa;
  color: #1f2b45;
}

/* 发送前的准备提示：截图需要几百毫秒，用闪烁小圆点给出明确反馈。 */
.tongyun-mini-web-preparing {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 15px 8px;
  padding: 7px 12px;
  border-radius: 10px;
  background: #eef3fb;
  color: #3d4c6b;
  font-size: 12.5px;
}
.tongyun-mini-web-preparing-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  animation: tongyun-mini-pulse 1s ease-in-out infinite;
}
@keyframes tongyun-mini-pulse {
  0%, 100% { opacity: 0.25; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}

/* ---------- 输入区：权限选择只保留图标 ----------
   面板宽度有限时，带文字的权限选择会把模型与发送挤到第二行；
   收起文字后一行放得下全部控件（对应官方 PermissionSelect 的 triggerLabel）。 */
html.workdsh-mini .iWlSmW_trigger:has(.iWlSmW_triggerIcon) .iWlSmW_triggerLabel {
  display: none !important;
}

/* ---------- 第三方 SkillHub 的推荐卡片 ----------
   这些卡片来自 @cocofhu/skillhub 注册的 tool.call.toolview 渲染器（.sh-cards/.sh-card），
   在悬浮面板里既占空间又与分析结果无关，面板内一律不展示；主窗口不受影响。 */
html.workdsh-mini .sh-cards,
html.workdsh-mini .sh-card,
html.workdsh-mini .sh-mkt-card,
html.workdsh-mini .sh-ip-card {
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
  /* DSH 0.3.0-rc.4 的官方窄窗抽屉会按 data-sidebar-collapsed 给侧栏列加
     translateX(-100%) + visibility:hidden（优先级高于本规则之外的隐藏样式），
     面板里侧栏列常驻收起态，必须显式还原，否则点任务列表后抽屉不可见。 */
  visibility: visible !important;
  transform: none !important;
  transition: none !important;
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

/* ---------- 页面分析执行状态与写操作确认 ---------- */
.tongyun-mini-web-running {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 10px 0;
  padding: 7px 10px;
  border-radius: 10px;
  background: #eef4ff;
  color: #1f3b6d;
  font-size: 12px;
}
.tongyun-mini-web-running-text {
  flex: 1 1 auto;
}
.tongyun-mini-web-running-stop {
  border: 1px solid rgba(31, 59, 109, 0.25);
  border-radius: 8px;
  background: #ffffff;
  color: #1f3b6d;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
}
.tongyun-mini-confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 18, 30, 0.35);
}
.tongyun-mini-confirm-card {
  width: min(360px, 100%);
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 12px 32px rgba(15, 18, 30, 0.24);
  padding: 16px;
  color: #1f2433;
  font-size: 13px;
  line-height: 1.5;
}
.tongyun-mini-confirm-title {
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 8px;
}
.tongyun-mini-confirm-row {
  margin: 4px 0;
  word-break: break-word;
}
.tongyun-mini-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}
.tongyun-mini-confirm-deny,
.tongyun-mini-confirm-allow {
  border-radius: 8px;
  padding: 6px 14px;
  font-size: 13px;
  cursor: pointer;
}
.tongyun-mini-confirm-deny {
  border: 1px solid #d5d9e2;
  background: #ffffff;
  color: #1f2433;
}
.tongyun-mini-confirm-allow {
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #ffffff;
}
`;
