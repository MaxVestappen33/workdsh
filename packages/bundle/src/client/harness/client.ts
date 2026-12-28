import { ShellAppearance } from '../components/ShellAppearance.js';
import { ContextCompaction } from '../components/ContextCompaction.js';
import { requestCompaction } from './compaction.js';
import { installFreshSessionNavigation } from './fresh-session.js';
import { communityMarketView, type MarketHost } from '../components/CommunityMarket.js';
import { PlazaEntryInSidebarHidden } from '../components/PlazaEntry.js';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import * as workbench from 'workdsh-plugin-workbench';
import { DiagnosticsMark } from '../components/Brand.js';
import { DiagnosticsPanel, type Inventory } from '../components/DiagnosticsPanel.js';
import { NavigationLocation } from '../components/NavigationLocation.js';
import { OfficialEntriesHidden } from '../components/OfficialEntriesHidden.js';
import { PLUGIN_SETTINGS_LABEL, PluginSettingsRedirect, installPluginPageOpener } from '../components/FeatureSettingsPanel.js';
import { AgentBrowserPage, agentBrowserKind, readAgentBrowserFrame } from '../components/AgentBrowserPage.js';

declare module '@deepseek-ai/cordis' {
  interface Context { market: MarketHost; }
}

declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap { 'workdsh-agent-browser': Record<string, never>; }
}

export const name = 'workdsh-client';
export const inject = ['slots', 'layout', 'remote', 'remote.commands', 'remote.pluginInventory', 'sessions', 'sidebarRight', 'sidebarRightTabs'];

const productViews: Readonly<Record<string, string>> = {
  experts: 'workdsh-experts', skills: 'workdsh-skills', assistant: 'workdsh-assistant', projects: 'workdsh-projects', 'project-detail': 'workdsh-project-detail',
  library: 'workdsh-library', automation: 'workdsh-automation', more: 'workdsh-more',
};

export function apply(ctx: Context): void {
  installFreshSessionNavigation(ctx);
  ctx.inject(['market'], scope => {
    if (scope.market.version !== 1) return;
    scope.market.setSettingsVisible(false);
    scope.effect(() => () => scope.market.setSettingsVisible(true), 'workdsh.community-market.settings-visibility');
    scope.slots.inject('plugins.item', () => scope.slots.register({
      name: 'plugins.item', id: 'workdsh-community-market', order: -100,
      label: '发现社区插件',
    }, communityMarketView(scope.market)));
  });
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'workdsh-official-entries-hidden',
  }, OfficialEntriesHidden));
  // 侧栏「插件」入口隐藏后，在设置导航末尾保留单个「插件设置」入口；
  // 选中后直接打开官方插件页，再在插件页内切换具体插件配置（自动电脑操作、会话标题等）。
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'workdsh-plugin-settings',
    label: PLUGIN_SETTINGS_LABEL,
    order: 100,
  }, PluginSettingsRedirect as never));
  ctx.inject(['pluginNavigation'], scope => {
    installPluginPageOpener(() => scope.pluginNavigation.openList());
    scope.effect(() => () => installPluginPageOpener(undefined), 'workdsh.plugin-settings.opener');
  });
  // SkillHub keeps the plaza as a third-party overlay that positions itself
  // against the conversation. Its sidebar row duplicates the account-menu
  // entry that opens that same overlay, so hide the row and keep the overlay.
  ctx.effect(() => {
    let disposed = false;
    let unregister: (() => void) | undefined;
    void ctx.remote.pluginInventory.list().then(response => {
      if (disposed || !response.ok) return;
      if (!response.value.entries.some(row => row.moduleName === '@cocofhu/skillhub')) return;
      unregister = ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'workdsh-plaza-entry' }, PlazaEntryInSidebarHidden));
    }).catch(() => { /* Unknown inventory is not evidence that the plugin is absent. */ });
    return () => { disposed = true; unregister?.(); };
  }, 'workdsh.plaza.sidebar-entry');
  let legacyBrowserEnabled = false;
  ctx.effect(() => {
    let disposed = false;
    let unregister: (() => void) | undefined;
    const registerLegacy = () => {
      if (disposed || unregister) return;
      legacyBrowserEnabled = true;
      unregister = ctx.sidebarRightTabs.register({
        id: agentBrowserKind, kind: agentBrowserKind, title: () => '智能体浏览器',
        guide: [{ id: 'agent-browser', order: 25, title: () => '智能体浏览器', description: () => '查看并操作当前会话的网页' }],
      });
    };
    // The optional provider owns a different Session page. Read the official
    // inventory rather than making a request to a route that may not exist.
    void ctx.remote.pluginInventory.list().then(response => {
      if (disposed || !response.ok) return;
      const provider = response.value.entries.find(row => row.moduleName === 'workdsh-provider-browser-session');
      if (!provider?.enabled) registerLegacy();
    }).catch(() => { /* Unknown inventory is not evidence that a provider is absent. */ });
    return () => { disposed = true; unregister?.(); };
  }, 'workdsh.agent-browser.tab');
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: agentBrowserKind }, AgentBrowserPage));
  ctx.effect(() => {
    const sessions = ctx.sessions as unknown as ISessions;
    const observed = new Map<string, number>();
    let pending = false;
    let disposed = false;
    const selectedSession = () => Object.values(sessions.list.getSnapshot().byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id;
    let selection = selectedSession(), selectionRevision = 0;
    const changed = () => { const next = selectedSession(); if (next !== selection) { selection = next; selectionRevision++; } };
    const unsubscribe = sessions.list.subscribe(changed);
    const poll = async () => {
      if (pending || disposed || !legacyBrowserEnabled) return;
      changed(); const current = selection, requestedSelection = selectionRevision;
      if (!current) return;
      const hadOwnTab = ctx.sidebarRight.openTabs.getSnapshot().some(tab => tab.sessionId === current && tab.kind === agentBrowserKind);
      pending = true;
      try {
        const { frame, activity } = await readAgentBrowserFrame(String(current));
        if (disposed || !legacyBrowserEnabled || !activity) return;
        changed(); if (selection !== current || selectionRevision !== requestedSelection) return;
        const ownTabs = ctx.sidebarRight.openTabs.getSnapshot().filter(tab => tab.sessionId === current && tab.kind === agentBrowserKind);
        if (!activity.active) {
          if (observed.get(String(current)) === activity.revision) return;
          observed.set(String(current), activity.revision);
          for (const tab of ownTabs) ctx.sidebarRight.closeIn(current, tab.tabId);
          return;
        }
        if (!frame || frame.sessionId !== current || frame.revision !== activity.revision) return;
        if (ownTabs.length) { observed.set(String(current), activity.revision); return; }
        if (hadOwnTab) { observed.set(String(current), activity.revision); return; }
        if (observed.get(String(current)) === activity.revision) return;
        ctx.sidebarRight.openTabIn(current, agentBrowserKind, { params: {} });
        if (ctx.sidebarRight.openTabs.getSnapshot().some(tab => tab.sessionId === current && tab.kind === agentBrowserKind))
          observed.set(String(current), activity.revision);
      } catch { /* The browser provider is optional; retry on the next poll. */ }
      finally { pending = false; }
    };
    const timer = window.setInterval(() => { void poll(); }, 900);
    return () => { disposed = true; unsubscribe(); window.clearInterval(timer); };
  }, 'workdsh.agent-browser.auto-open');
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'workdsh-shell-appearance' }, ShellAppearance));
  // 手动压缩入口：官方上下文弹窗（ContextMeter）底部新增的渲染位。
  // 压缩本身仍由官方 `/compact` 命令完成，这里只负责触发并显示释放的 token 数。
  ctx.slots.inject('conversation.context.panel.footer', () => ctx.slots.register({
    name: 'conversation.context.panel.footer', id: 'workdsh-compact',
    inject: (sessionId) => ({ compact: () => requestCompaction(ctx, sessionId) }),
  }, ContextCompaction));
  const diagnostics = new URL(window.location.href).searchParams.get('diagnostics') === '1';
  const viewToPanel = diagnostics ? { ...productViews, diagnostics: 'workdsh-probe' } : productViews;
  const panelToView = Object.fromEntries(Object.entries(viewToPanel).map(([view, panel]) => [panel, view]));
  const selectView = (view: string | null) => {
    const target = view === 'projects' && new URL(window.location.href).searchParams.has('project') ? 'project-detail' : view;
    const requested = target ? viewToPanel[target] : undefined;
    const selected = requested && ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === requested)
      ? requested as Parameters<typeof ctx.layout.selectPanel>[0] : null;
    ctx.layout.selectPanel(selected);
    return selected;
  };

  // Appearance follows the official ThemeRuntime and the user's Settings and
  // system preference; the workbench must not pin a theme or veto theme/change.
  ctx.plugin(workbench);
  // 侧栏品牌标识由 workdsh-plugin-brand 统一接管（同一槽同 priority 重复注册会抛错）。
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'workdsh-location', inject: () => ({ panelToView, selectView }),
  }, NavigationLocation));

  ctx.slots.inject('main', () => {
    const dispose = diagnostics ? ctx.slots.register({
      name: 'main', key: 'workdsh-probe', inject: () => ({
        inspect: async (): Promise<Inventory> => {
          const response = await ctx.remote.pluginInventory.list();
          if (!response.ok) throw new Error(response.error.code);
          return { total: response.value.entries.length, modules: response.value.entries
            .filter(row => row.moduleName.startsWith('workdsh-'))
            .map(row => ({ module: row.moduleName, phase: row.fiberPhase })) };
        },
        returnToConversation: () => ctx.layout.selectPanel(null),
      }),
    }, DiagnosticsPanel) : () => {};
    return dispose;
  });
  if (diagnostics) ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'workdsh-probe', label: 'WorkDSH 接入验证', order: 90,
  }, DiagnosticsMark));
}
