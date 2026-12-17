/**
 * 悬浮面板的三种模式：枚举、展示文案、localStorage 读写与「页面分析助手」可用性判定。
 * 刻意不依赖 React 与 Electron，便于直接做行为测试；真实目录数据由调用方注入。
 */

import { ASSISTANT_SESSION_TITLE } from './session.js'

export type PanelMode = 'assistant' | 'task' | 'web'

export interface PanelModeDefinition {
  readonly value: PanelMode
  readonly label: string
  readonly description: string
  /** 面板顶部提示与自动会话标题共用同一名称。 */
  readonly sessionTitle: string
}

export const PANEL_MODES: readonly PanelModeDefinition[] = [
  {
    value: 'assistant',
    label: '助理面板',
    description: '只保留附件、输入与发送，适合快速提问',
    sessionTitle: '助理会话',
  },
  {
    value: 'task',
    label: '任务面板',
    description: '完整对话与工具，可切换工作区、权限与模型',
    sessionTitle: ASSISTANT_SESSION_TITLE,
  },
  {
    value: 'web',
    label: '页面分析面板',
    description: '使用多模态模型分析页面',
    sessionTitle: '页面分析会话',
  },
]

export const DEFAULT_PANEL_MODE: PanelMode = 'assistant'

export function isPanelMode(value: unknown): value is PanelMode {
  return value === 'assistant' || value === 'task' || value === 'web'
}

export function panelModeDefinition(value: PanelMode): PanelModeDefinition {
  return PANEL_MODES.find(mode => mode.value === value) ?? PANEL_MODES[1]
}

/** 每个模式各自一条会话：任务模式沿用旧的单一键，已有会话不受升级影响。 */
const SESSION_KEY_LEGACY = 'workdsh.tongyun-mini.sessionId'
const SESSION_NAMED_KEY_LEGACY = 'workdsh.tongyun-mini.named'

export function sessionKeyFor(mode: PanelMode): string {
  return mode === 'task' ? SESSION_KEY_LEGACY : `${SESSION_KEY_LEGACY}.${mode}`
}

export function namedKeyFor(mode: PanelMode): string {
  return mode === 'task' ? SESSION_NAMED_KEY_LEGACY : `${SESSION_NAMED_KEY_LEGACY}.${mode}`
}

export const DEFAULT_PANEL_MODE_KEY = 'workdsh.tongyun-mini.defaultPanelMode'
export const WEB_MODE_CONFIG_KEY = 'workdsh.tongyun-mini.webMode'

export interface WebModeConfig {
  /** 可选：选中的分析技能；为空时不预填指令，仍可正常分析。 */
  readonly skillName: string
  readonly modelKey: string
  readonly modelLabel: string
}

export const EMPTY_WEB_MODE_CONFIG: WebModeConfig = {
  skillName: '',
  modelKey: '',
  modelLabel: '',
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 存储内容可能被旧版本或手工编辑破坏，逐字段兜底，绝不抛错。
 * 旧版本的 approach / expertId 等字段直接忽略，等同于按「只用技能」迁移。
 */
export function parseWebModeConfig(raw: unknown): WebModeConfig {
  if (typeof raw !== 'object' || raw === null) return EMPTY_WEB_MODE_CONFIG
  const record = raw as Record<string, unknown>
  return {
    skillName: text(record.skillName),
    modelKey: text(record.modelKey),
    modelLabel: text(record.modelLabel),
  }
}

type ReadableStorage = Pick<Storage, 'getItem'>
type WritableStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readDefaultPanelMode(storage: ReadableStorage): PanelMode {
  const value = storage.getItem(DEFAULT_PANEL_MODE_KEY)
  return isPanelMode(value) ? value : DEFAULT_PANEL_MODE
}

export function writeDefaultPanelMode(storage: WritableStorage, mode: PanelMode): PanelMode {
  const next = isPanelMode(mode) ? mode : DEFAULT_PANEL_MODE
  storage.setItem(DEFAULT_PANEL_MODE_KEY, next)
  return next
}

export function readWebModeConfig(storage: ReadableStorage): WebModeConfig {
  const raw = storage.getItem(WEB_MODE_CONFIG_KEY)
  if (raw === null) return EMPTY_WEB_MODE_CONFIG
  try {
    return parseWebModeConfig(JSON.parse(raw))
  } catch {
    return EMPTY_WEB_MODE_CONFIG
  }
}

export function writeWebModeConfig(storage: WritableStorage, patch: Partial<WebModeConfig>): WebModeConfig {
  const next = { ...readWebModeConfig(storage), ...patch }
  storage.setItem(WEB_MODE_CONFIG_KEY, JSON.stringify(next))
  return next
}

export interface PanelCatalogEntry {
  readonly label: string
}

export interface PanelCatalogModelEntry extends PanelCatalogEntry {
  readonly key: string
  readonly multimodal: boolean
}

export interface WebModeCatalogView {
  /** 目录是否已成功读取；未读取完成时按不可用提示，避免误判为缺配置。 */
  readonly loaded: boolean
  readonly error?: string
  readonly skills: readonly { readonly name: string; readonly label: string }[]
  readonly models: readonly PanelCatalogModelEntry[]
}

export interface WebModeAvailability {
  readonly available: boolean
  readonly reasons: readonly string[]
  /** 目录仍在读取：此时不判定为不可用，界面也不应提示，避免先闪一下错误再消失。 */
  readonly pending: boolean
}

/**
 * 页面分析模式的可用性：唯一硬前提是「当前会话用的是多模态模型」。
 * 优先看会话里实际选中的模型（用户在面板模型选择器里换的），它已经是多模态时
 * 就不再因为设置里配置的模型过时而拦住面板；技能是可选增强。
 */
export function evaluateWebModeAvailability(
  config: WebModeConfig,
  catalog: WebModeCatalogView,
  current?: { readonly multimodal: boolean | undefined },
): WebModeAvailability {
  // 首次读取还没结束时保持「未定」：既不算可用也不算不可用，界面不提示。
  const pending = !catalog.loaded && catalog.error === undefined
  const reasons: string[] = []
  if (catalog.error !== undefined) {
    reasons.push(`无法读取本地技能与模型列表：${catalog.error}`)
  }

  const settled = catalog.loaded && catalog.error === undefined
  // 会话里已经切到多模态模型：设置里的旧模型不再构成阻断理由。
  const sessionReady = current?.multimodal === true
  if (!sessionReady && config.modelKey.length === 0) {
    reasons.push('未配置多模态模型：页面分析需要能读取页面截图的多模态模型，请到「模型」中配置后在此选择。')
  } else if (!sessionReady) {
    const model = catalog.models.find(entry => entry.key === config.modelKey)
    if (model !== undefined && !model.multimodal) {
      reasons.push(`当前选择的模型「${model.label}」不支持多模态，请改选多模态模型。`)
    } else if (settled && model === undefined) {
      reasons.push('当前选择的模型已不在本机模型列表中，请重新选择多模态模型。')
    }
  }

  if (config.skillName.length > 0 && settled && !catalog.skills.some(skill => skill.name === config.skillName)) {
    reasons.push(`所选技能「${config.skillName}」不在本地技能列表中，请重新选择。`)
  }

  return { available: reasons.length === 0, reasons, pending }
}
