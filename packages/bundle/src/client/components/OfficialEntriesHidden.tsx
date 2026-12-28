import { useEffect, type ReactNode } from 'react';

/**
 * 官方没有提供移除第三方设置 tab 的 API，这里只做一层视觉隐藏，不改官方文件：
 * - 设置 → 内置插件里 dsh-market 注册的「插件市场」tab：官方 tab 按钮 id 以 `-tab-dsh-market` 结尾。
 * - 侧栏里 dshmarket 自己注册的「插件市场」行（sidebar.panellist id=dsh-market）：
 *   该行按钮由官方 SidebarRoot 渲染为 `button[aria-label=<市场标签>]`，外层是 panelEntry 容器。
 *   市场仍从插件页「发现社区插件」等入口进入，这里只隐藏侧栏重复入口。
 * - 设置导航里的「远程连接」行（官方 settings.section id=remote-connection）：
 *   官方设置外壳的导航按钮没有 section id/data 属性，按各语言标签文案定位并隐藏；
 *   若当前恰好停在该分区，自动切回第一个可见分区。仅隐藏导航入口，不卸载远程连接插件。
 * - 侧栏官方「插件」入口（官方 ui-plugin-manager 的 sidebar.panellist）：
 *   按各语言标签隐藏整个面板行；插件继续加载，「功能设置」分区提供自动电脑操作与会话标题设置页入口。
 *   插件页内的联网入口（顶部刷新/添加插件工具栏、dshmarket 注册的「插件市场」页签、发现社区插件内置项）
 *   同步视觉隐藏，避免从设置项跳回插件页时再次出现。
 * - 通用设置里的「数据管理」分组（官方 settings.general.group id=data）：
 *   该分组包含 Session Log 上传开关与「导入 DeepSeek 会话」，按各语言分组标题定位整块 section 隐藏；
 *   对应 Host 侧 session-log-deepseek.enabled 默认值由 bundle cordis.patch.yml 置为 false。
 * 官方/市场调整 DOM 或标签文案后需要同步核对选择器。
 */
const css = `
[id$="-tab-dsh-market"]{display:none!important}
nav div:has(> button[aria-label="插件市场"]){display:none!important}
nav div:has(> button[aria-label="Plugin Market"]){display:none!important}
nav div:has(> button[aria-label="プラグインマーケット"]){display:none!important}
nav div:has(> button[aria-label="Магазин плагинов"]){display:none!important}
nav div:has(> button[aria-label="插件"]){display:none!important}
nav div:has(> button[aria-label="Plugins"]){display:none!important}
nav div:has(> button[aria-label="Complementos"]){display:none!important}
nav div:has(> button[aria-label="Плагины"]){display:none!important}
nav div:has(> button[aria-label="Plug-ins"]){display:none!important}
[data-plugin-panel] [data-plugin-toolbar]{display:none!important}
[data-plugin-panel] [role="tab"]:has(> span[data-text="插件市场"]){display:none!important}
[data-plugin-panel] [role="tab"]:has(> span[data-text="Plugin Market"]){display:none!important}
[data-plugin-panel] [role="tab"]:has(> span[data-text="プラグインマーケット"]){display:none!important}
[data-plugin-panel] [role="tab"]:has(> span[data-text="Магазин плагинов"]){display:none!important}
[data-plugin-panel] [data-plugin-item="workdsh-community-market"]{display:none!important}
/* 公安内网用不到联网的「网页搜索与获取」设置，仅隐藏入口，模型 web_search 工具不受影响 */
[data-plugin-panel] [data-plugin-item="web-search"]{display:none!important}
[data-plugin-panel] [data-plugin-package="@deepseek-ai/dsh-subagent-codex"]{display:none!important}
[data-plugin-panel] [data-plugin-package="@deepseek-ai/dsh-subagent-claude-code"]{display:none!important}
/* 实验性分组隐藏两项后，官方仍按隐藏前条目数显示「展开其余 2 项 / 收起」，一并隐藏该按钮 */
[data-plugin-panel] [data-mine-group="experimental"] button[aria-controls$="-experimental"]{display:none!important}
`;

/** 插件页「实验性」分组中需要隐藏的包（Codex / Claude Code 子智能体）。 */
const HIDDEN_PLUGIN_PACKAGES = new Set([
  '@deepseek-ai/dsh-subagent-codex',
  '@deepseek-ai/dsh-subagent-claude-code',
]);

const SETTINGS_DIALOG = '[role="dialog"][data-shortcut-modal="settings"]';

/** 远程连接设置分区的全部语言标签（官方 dsh-client-remote-connection 的 title 文案）。 */
const HIDDEN_SETTINGS_LABELS = new Set([
  '远程连接',
  'Remote connection',
  'リモート接続',
  'Conexión remota',
  'Connexion à distance',
  'Fernverbindung',
  'Удалённое подключение',
  'Conexão remota',
]);

/** 通用设置「数据管理」分组的全部语言标题（官方 settings.general.group id=data）。 */
const HIDDEN_GENERAL_GROUP_LABELS = new Set([
  '数据管理',
  'Data management',
  'データ管理',
  'Gestión de datos',
  'Gestion des données',
  'Datenverwaltung',
  'Управление данными',
  'Gerenciamento de dados',
]);

/** 设置导航中需要隐藏的远程连接行；卸载时恢复。 */
const hiddenRows = new Set<HTMLElement>();

/** 通用设置中需要隐藏的数据管理分组；卸载时恢复。 */
const hiddenGroups = new Set<HTMLElement>();

/** 在已打开的设置弹窗里隐藏远程连接导航行。 */
function syncHiddenSettingsRows(dialog: HTMLElement): void {
  for (const node of hiddenRows) if (!node.isConnected) hiddenRows.delete(node);
  const buttons = [...dialog.querySelectorAll<HTMLElement>('nav button')];
  for (const button of buttons) {
    if (!HIDDEN_SETTINGS_LABELS.has(button.textContent?.trim() ?? '')) continue;
    hiddenRows.add(button);
    if (button.style.display === 'none') continue;
    button.style.display = 'none';
    button.setAttribute('aria-hidden', 'true');
    button.tabIndex = -1;
    button.dataset.workdshHiddenSection = 'remote-connection';
  }
  const active = dialog.querySelector<HTMLElement>('nav button[aria-current="true"]');
  if (active?.dataset.workdshHiddenSection !== 'remote-connection') return;
  buttons.find(button => button !== active && button.style.display !== 'none')?.click();
}

/** 在已打开的设置弹窗里隐藏通用设置的「数据管理」分组。 */
function syncHiddenGeneralGroups(dialog: HTMLElement): void {
  for (const node of hiddenGroups) if (!node.isConnected) hiddenGroups.delete(node);
  for (const section of dialog.querySelectorAll<HTMLElement>('section')) {
    const heading = section.querySelector('h3')?.textContent?.trim() ?? '';
    if (!HIDDEN_GENERAL_GROUP_LABELS.has(heading)) continue;
    hiddenGroups.add(section);
    if (section.style.display === 'none') continue;
    section.style.display = 'none';
    section.setAttribute('aria-hidden', 'true');
    section.dataset.workdshHiddenGroup = 'data-management';
  }
}

/** 插件页里若当前选中的是已隐藏插件，切回第一个可见条目，避免右侧停留在隐藏详情。 */
function syncHiddenPluginSelection(): void {
  const panel = document.querySelector('[data-plugin-panel]');
  if (!(panel instanceof HTMLElement)) return;
  const rows = [...panel.querySelectorAll<HTMLElement>('[data-plugin-scroll-list] > section > div > div')];
  const hiddenSelected = rows.find((row) =>
    row.dataset.selected !== undefined
    && HIDDEN_PLUGIN_PACKAGES.has(row.dataset.pluginPackage ?? '')
    && getComputedStyle(row).display === 'none');
  if (!hiddenSelected) return;
  const fallback = rows.find((row) =>
    row.dataset.selected === undefined
    && !HIDDEN_PLUGIN_PACKAGES.has(row.dataset.pluginPackage ?? '')
    && getComputedStyle(row).display !== 'none');
  fallback?.querySelector<HTMLButtonElement>('button')?.click();
}

/** 同步设置弹窗中所有需要视觉隐藏的入口与分组。 */
function syncHiddenSettings(): void {
  const dialog = document.querySelector(SETTINGS_DIALOG);
  if (!(dialog instanceof HTMLElement)) return;
  syncHiddenSettingsRows(dialog);
  syncHiddenGeneralGroups(dialog);
}

export function OfficialEntriesHidden(): ReactNode {
  useEffect(() => {
    let frame = 0;
    const sync = (): void => {
      syncHiddenSettings();
      syncHiddenPluginSelection();
    };
    const schedule = (): void => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    sync();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      for (const button of hiddenRows) {
        button.style.display = '';
        button.removeAttribute('aria-hidden');
        button.removeAttribute('tabindex');
        delete button.dataset.workdshHiddenSection;
      }
      hiddenRows.clear();
      for (const section of hiddenGroups) {
        section.style.display = '';
        section.removeAttribute('aria-hidden');
        delete section.dataset.workdshHiddenGroup;
      }
      hiddenGroups.clear();
    };
  }, []);
  return <style>{css}</style>;
}
