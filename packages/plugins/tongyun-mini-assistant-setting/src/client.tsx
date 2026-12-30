import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { ReactElement } from 'react'
import { FloatingBallSettingSection, type SettingJumps } from './client/section.js'
import { WorkspaceSettingSection, WorkspaceSettingsIcon } from './client/workspace-section.js'
import { SETTING_STYLES } from './client/styles.js'

export const name = 'workdsh-tongyun-mini-assistant-setting-client'
export const inject = ['slots', 'layout']

/** 本页在 `settings.section` 中的分区 id。 */
export const SETTINGS_SECTION = 'workdsh-tongyun-mini-assistant-setting'
/** 设置导航中的页面名称。 */
export const SETTINGS_LABEL = '桌面悬浮球'
/** 排在官方「通用设置」(0)、「模型」(10) 与「模型管理」(11) 之后、「内置插件」(15) 之前。 */
const SETTINGS_ORDER = 12
/** 本页在 `settings.section` 中的分区 id。 */
export const WORKSPACE_SETTINGS_SECTION = 'workdsh-workspace-settings'
/** 设置导航中的页面名称。 */
export const WORKSPACE_SETTINGS_LABEL = '工作区设置'
/** 紧随「插件设置」(100) 之后，位于设置导航末尾。 */
const WORKSPACE_SETTINGS_ORDER = 101
/** 模型市场插件注册的模型管理分区 id。 */
const MODEL_MARKET_SECTION = 'workdsh-model-market'
/** 「专家 · 技能 · 连接器」页面里技能与专家两个能力面板的 main key。 */
const SKILLS_PANEL = 'workdsh-skills'
const EXPERTS_PANEL = 'workdsh-experts'

/** 导航图标：悬浮球 + 面板轮廓，与页面名称语义一致。 */
const NAV_ICON_PATHS = '<circle cx="8" cy="8" r="5.2"/><path d="M2.8 8h10.4M8 2.8c1.6 1.6 2.4 3.3 2.4 5.2S9.6 11.6 8 13.2C6.4 11.6 5.6 9.9 5.6 8S6.4 4.4 8 2.8Z"/>'

/** 找到导航中本页所在的按钮行。 */
function findNavCell(): HTMLElement | undefined {
  for (const span of document.querySelectorAll<HTMLElement>('button > span')) {
    if (span.textContent?.trim() === SETTINGS_LABEL) return span.parentElement ?? undefined
  }
  return undefined
}

/**
 * 官方设置外壳按 section id 写死导航图标，自定义分区拿到的是空图标位。
 * 这里在同一位置补一枚自己的图标，不隐藏、不改动其它官方行。
 */
function syncNavIcon(): void {
  if (!document.querySelector('[role="dialog"]')) return
  const cell = findNavCell()
  if (cell === undefined) return
  const existing = cell.querySelector('svg')
  if (!(existing instanceof SVGElement)) {
    const holder = document.createElement('span')
    holder.innerHTML = `<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">${NAV_ICON_PATHS}</svg>`
    const svg = holder.firstElementChild
    if (svg instanceof SVGElement) cell.insertBefore(svg, cell.firstChild)
    return
  }
  if (existing.dataset.workdsh === 'tongyun-setting') return
  existing.dataset.workdsh = 'tongyun-setting'
  existing.setAttribute('viewBox', '0 0 16 16')
  existing.setAttribute('fill', 'none')
  existing.setAttribute('stroke', 'currentColor')
  existing.setAttribute('stroke-width', '1.3')
  existing.innerHTML = NAV_ICON_PATHS
}

/** 官方设置外壳实例上需要的导航/关闭能力（外壳没有对外服务）。 */
interface SettingsShellActions {
  close?: () => void
  openSection?: (id: string) => void
}

/** 取设置外壳的已挂载实例；未挂载时返回 undefined，由调用方降级。 */
function settingsShellActions(ctx: Context): SettingsShellActions | undefined {
  const entry = ctx.slots.entriesOfSlot('sidebar.settings' as never)[0]
  const handle = entry?.store as { create?: () => { actions?: SettingsShellActions } } | undefined
  if (typeof handle?.create !== 'function') return undefined
  try {
    return handle.create().actions
  } catch {
    return undefined
  }
}

/** 目标面板是否已注册；未注册时入口置灰，避免点了没反应。 */
function hasMainPanel(ctx: Context, key: string): boolean {
  return ctx.slots.entriesOfSlot('main' as never).some(entry =>
    (entry.options as { key?: string }).key === key)
}

/** 跳到「专家 · 技能 · 连接器」里的指定页：先关设置弹窗，再切主面板。 */
function openCapability(ctx: Context, key: string): void {
  settingsShellActions(ctx)?.close?.()
  try {
    ctx.layout.selectPanel(key as Parameters<typeof ctx.layout.selectPanel>[0])
  } catch (error) {
    console.warn('[tongyun-mini-assistant-setting] open panel failed', key, error)
  }
}

/** 跳到设置里的模型管理分区（设置弹窗保持打开）。 */
function openModelSection(ctx: Context): void {
  const actions = settingsShellActions(ctx)
  if (actions?.openSection !== undefined) {
    actions.openSection(MODEL_MARKET_SECTION)
    return
  }
  // 外壳未就绪时退回点导航行：模型管理紧跟在官方「模型」之后。
  for (const span of document.querySelectorAll<HTMLElement>('button > span')) {
    if (span.textContent?.trim() === '模型管理') {
      span.parentElement?.click()
      return
    }
  }
  console.warn('[tongyun-mini-assistant-setting] model settings section unavailable')
}

/** 分区内容：样式只在本页挂载期间注入一次。 */
function SettingsSection(props: { readonly ctx: Context }): ReactElement {
  const { ctx } = props
  const jumps: SettingJumps = {
    skills: hasMainPanel(ctx, SKILLS_PANEL) ? () => openCapability(ctx, SKILLS_PANEL) : undefined,
    experts: hasMainPanel(ctx, EXPERTS_PANEL) ? () => openCapability(ctx, EXPERTS_PANEL) : undefined,
    models: () => openModelSection(ctx),
  }
  return (
    <>
      <style>{SETTING_STYLES}</style>
      <FloatingBallSettingSection jumps={jumps} />
    </>
  )
}

export function apply(ctx: Context): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: SETTINGS_SECTION,
    label: SETTINGS_LABEL,
    order: SETTINGS_ORDER,
  }, () => <SettingsSection ctx={ctx} />))

  // 工作区设置：内容与登录后的「设置工作区地址」弹窗一致，排在设置导航末尾。
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: WORKSPACE_SETTINGS_SECTION,
    label: WORKSPACE_SETTINGS_LABEL,
    order: WORKSPACE_SETTINGS_ORDER,
  }, () => <WorkspaceSettingSection onClose={() => { settingsShellActions(ctx)?.close?.() }} />))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: WORKSPACE_SETTINGS_SECTION,
  }, WorkspaceSettingsIcon))

  // 设置面板按需挂载：合并同一帧内的多次 DOM 变更后再补图标。
  ctx.effect(() => {
    let frame = 0
    const schedule = (): void => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        syncNavIcon()
      })
    }
    const observer = new MutationObserver(schedule)
    observer.observe(document.body, { childList: true, subtree: true })
    schedule()
    return () => {
      observer.disconnect()
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, 'workdsh.tongyun-mini-assistant-setting.nav-icon')
}
