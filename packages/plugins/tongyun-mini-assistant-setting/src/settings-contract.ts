/**
 * 「悬浮球设置」页与悬浮面板共用的配置契约：模式枚举、localStorage 读写与
 * 页面分析助手的可用性判定。存储键必须与悬浮面板插件保持一致。
 * 刻意不依赖 React 与 Electron，便于直接做行为测试。
 */

export type PanelMode = 'assistant' | 'task' | 'web'

export interface PanelModeDefinition {
  readonly value: PanelMode
  readonly label: string
  readonly description: string
}

export const PANEL_MODES: readonly PanelModeDefinition[] = [
  { value: 'assistant', label: '助理面板', description: '只保留附件、输入与发送，适合快速提问' },
  { value: 'task', label: '任务面板', description: '完整对话与工具，可切换工作区、权限与模型' },
  { value: 'web', label: '页面分析助手', description: '按默认技能或专家与多模态模型分析页面' },
]

export const DEFAULT_PANEL_MODE: PanelMode = 'task'

export function isPanelMode(value: unknown): value is PanelMode {
  return value === 'assistant' || value === 'task' || value === 'web'
}

export const DEFAULT_PANEL_MODE_KEY = 'workdsh.tongyun-mini.defaultPanelMode'
export const WEB_MODE_CONFIG_KEY = 'workdsh.tongyun-mini.webMode'

/** 悬浮球显示比例范围与默认值（百分比），与载体侧保持一致。 */
export const BALL_SCALE_MIN = 60
export const BALL_SCALE_MAX = 150
export const BALL_SCALE_DEFAULT = 100

export function clampBallScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BALL_SCALE_DEFAULT
  return Math.min(BALL_SCALE_MAX, Math.max(BALL_SCALE_MIN, Math.round(value)))
}

export type WebApproach = 'skill' | 'expert'

export interface WebModeConfig {
  readonly approach: WebApproach
  readonly skillName: string
  readonly expertId: string
  readonly expertName: string
  readonly modelKey: string
  readonly modelLabel: string
}

export const EMPTY_WEB_MODE_CONFIG: WebModeConfig = {
  approach: 'skill',
  skillName: '',
  expertId: '',
  expertName: '',
  modelKey: '',
  modelLabel: '',
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 存储内容可能被旧版本或手工编辑破坏，逐字段兜底，绝不抛错。 */
export function parseWebModeConfig(raw: unknown): WebModeConfig {
  if (typeof raw !== 'object' || raw === null) return EMPTY_WEB_MODE_CONFIG
  const record = raw as Record<string, unknown>
  return {
    approach: record.approach === 'expert' ? 'expert' : 'skill',
    skillName: text(record.skillName),
    expertId: text(record.expertId),
    expertName: text(record.expertName),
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

export interface PanelCatalogModelEntry {
  readonly key: string
  readonly label: string
  readonly multimodal: boolean
}

export interface WebModeCatalogView {
  /** 目录是否已成功读取；未读取完成时按不可用提示，避免误判为缺配置。 */
  readonly loaded: boolean
  readonly error?: string
  readonly skills: readonly { readonly name: string; readonly label: string }[]
  readonly experts: readonly { readonly id: string; readonly label: string }[]
  readonly models: readonly PanelCatalogModelEntry[]
}

export interface WebModeAvailability {
  readonly available: boolean
  readonly reasons: readonly string[]
}

/**
 * 页面分析模式的可用性：缺默认技能（或专家）、缺多模态模型、
 * 所选模型不支持多模态、或配置项已不在本机列表中，都逐条给出原因。
 */
export function evaluateWebModeAvailability(
  config: WebModeConfig,
  catalog: WebModeCatalogView,
): WebModeAvailability {
  const reasons: string[] = []
  if (catalog.error !== undefined) {
    reasons.push(`无法读取本地技能、专家与模型列表：${catalog.error}`)
  } else if (!catalog.loaded) {
    reasons.push('正在读取本地技能、专家与模型列表…')
  }

  const settled = catalog.loaded && catalog.error === undefined
  if (config.modelKey.length === 0) {
    reasons.push('未配置多模态模型：页面分析需要能读取页面截图的多模态模型，请到「模型」中配置后在此选择。')
  } else {
    const model = catalog.models.find(entry => entry.key === config.modelKey)
    if (model !== undefined && !model.multimodal) {
      reasons.push(`当前选择的模型「${model.label}」不支持多模态，请改选多模态模型。`)
    } else if (settled && model === undefined) {
      reasons.push('当前选择的模型已不在本机模型列表中，请重新选择多模态模型。')
    }
  }

  if (config.approach === 'skill') {
    if (config.skillName.length === 0) {
      reasons.push('未选择默认技能：请从本地技能中选择一个作为页面分析模式的默认技能。')
    } else if (settled && !catalog.skills.some(skill => skill.name === config.skillName)) {
      reasons.push(`默认技能「${config.skillName}」不在本地技能列表中，请重新选择。`)
    }
  } else if (config.expertId.length === 0) {
    reasons.push('未选择默认专家：请从本地专家中选择一个作为页面分析模式的默认专家。')
  } else if (settled && !catalog.experts.some(expert => expert.id === config.expertId)) {
    reasons.push(`默认专家「${config.expertName || config.expertId}」不在本地专家列表中，请重新选择。`)
  }

  return { available: reasons.length === 0, reasons }
}
