/**
 * 悬浮面板模式需要的目录数据：本地技能与本机已安装模型。
 * 只走各插件已经公开的同源 HTTP 端点，不跨插件引用实现。
 */

import type { WebModeCatalogView } from '../panel-mode.js'

const SKILLS_PATH = '/api/workdsh-skills'
const MODELS_PATH = '/api/workdsh-model-market'
const TIMEOUT_MS = 20_000

export interface PanelCatalogModel {
  readonly key: string
  readonly label: string
  readonly multimodal: boolean
  /** 数据来源：市场模型与自定义模型的标识规则不同，反查时按它分流。 */
  readonly source: 'market' | 'custom'
  /** 自定义模型的 providerId；市场模型的 provider 是本机路由名，目录里拿不到，留空。 */
  readonly providerId: string
  /** 执行期模型标识：市场模型是后台 modelCode，自定义模型是模型 id。 */
  readonly modelCode: string
}

export interface PanelCatalog extends WebModeCatalogView {
  readonly models: readonly PanelCatalogModel[]
  /** 能力表：含未安装的市场记录，只用于反查「当前模型是否支持图片输入」。 */
  readonly capabilities: readonly PanelCapability[]
}

/** 多模态判定条目：市场模型按「本机路由 + modelCode」、自定义模型按 provider + 模型 id。 */
export interface PanelCapability {
  readonly source: 'market' | 'custom'
  /** 市场记录主键；自定义模型为空。 */
  readonly id: string
  readonly providerId: string
  readonly modelCode: string
  /** 市场记录对应的本机路由；未安装或解析失败时为空。 */
  readonly route: string
  readonly multimodal: boolean
  /** 市场记录是否已安装到本机：同一 modelCode 有多条时优先采信已安装的那条。 */
  readonly installed: boolean
}

export const EMPTY_CATALOG: PanelCatalog = {
  loaded: false,
  skills: [],
  models: [],
  capabilities: [],
}

interface Envelope<T> {
  readonly ok?: boolean
  readonly value?: T
  readonly error?: { readonly message?: string }
}

function messageOf(error: unknown): string {
  if (error instanceof DOMException && error.name === 'TimeoutError') return '读取超时，请检查连接后重试。'
  if (error instanceof Error) return error.message
  return '无法连接本地服务，请稍后重试。'
}

async function call<T>(
  path: string,
  endpoint: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
  })
  const body = await response.json().catch(() => null) as Envelope<T> | null
  if (body === null || body.ok !== true) {
    throw new Error(typeof body?.error?.message === 'string' ? body.error.message : '本地服务返回了无法识别的结果。')
  }
  return body.value as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 后台字段可能是数字或字符串：统一成字符串，否则记录 id 会被当成空值滤掉。 */
function text(value: unknown): string {
  if (typeof value === 'string') return value
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

/** 本地技能：只保留可用（启用）的条目，与「本地技能」列表口径一致。 */
function parseSkills(value: unknown): PanelCatalog['skills'] {
  if (!Array.isArray(value)) return []
  const rows: PanelCatalog['skills'][number][] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const name = text(item.name)
    if (name.length === 0) continue
    if (item.state !== 'enabled') continue
    const title = text(item.title)
    rows.push({ name, label: title.length > 0 ? title : name })
  }
  return rows
}

/**
 * 后台模型：`models` 只留本机已安装的条目（配置项只该出现这些）；
 * `capabilities` 收全部记录，因为内置路由（如 workdsh-deepseek）不一定在安装清单里，
 * 只按安装清单反查会漏掉它们的多模态结论。
 */
function parseMarketModels(value: unknown): { models: PanelCatalogModel[], capabilities: PanelCapability[] } {
  const empty = { models: [], capabilities: [] }
  if (!isRecord(value) || !Array.isArray(value.records)) return empty
  const installed = new Set(Array.isArray(value.installedIds) ? value.installedIds.map(text) : [])
  const models: PanelCatalogModel[] = []
  const capabilities: PanelCapability[] = []
  for (const item of value.records) {
    if (!isRecord(item)) continue
    const id = text(item.id)
    if (id.length === 0) continue
    if (item.modelType !== 'LLM' && item.modelType !== 'MLLM') continue
    const inputTypes = text(item.inputTypes)
    const multimodal = item.modelType === 'MLLM' || inputTypes.includes('image')
    const modelCode = text(item.modelCode)
    const isInstalled = installed.has(id)
    capabilities.push({
      source: 'market',
      id,
      providerId: '',
      modelCode,
      route: '',
      multimodal,
      installed: isInstalled,
    })
    if (!isInstalled) continue
    const name = text(item.modelName)
    const version = text(item.version)
    const label = version.length > 0 ? `${name}（${version}）` : (name.length > 0 ? name : id)
    models.push({
      key: `market:${id}`,
      label,
      multimodal,
      source: 'market',
      providerId: '',
      modelCode,
    })
  }
  return { models, capabilities }
}

/** 自定义模型：输入模态直接来自本机定义。 */
function parseCustomModels(value: unknown): { models: PanelCatalogModel[], capabilities: PanelCapability[] } {
  const empty = { models: [], capabilities: [] }
  if (!Array.isArray(value)) return empty
  const models: PanelCatalogModel[] = []
  const capabilities: PanelCapability[] = []
  for (const provider of value) {
    if (!isRecord(provider)) continue
    const providerId = text(provider.providerId)
    const providerName = text(provider.displayName) || providerId
    if (providerId.length === 0 || !Array.isArray(provider.models)) continue
    for (const model of provider.models) {
      if (!isRecord(model)) continue
      const id = text(model.id)
      if (id.length === 0) continue
      const name = text(model.name) || id
      const input = Array.isArray(model.input) ? model.input.map(text) : []
      const multimodal = input.includes('image')
      capabilities.push({ source: 'custom', id: '', providerId, modelCode: id, route: '', multimodal, installed: true })
      models.push({
        key: `custom:${providerId}:${id}`,
        label: `${providerName} · ${name}`,
        multimodal,
        source: 'custom',
        providerId,
        modelCode: id,
      })
    }
  }
  return { models, capabilities }
}

/** 多模态模型排在前面，其余保持插件给出的顺序。 */
function orderModels(rows: PanelCatalogModel[]): PanelCatalogModel[] {
  return [...rows].sort((left, right) => Number(right.multimodal) - Number(left.multimodal))
}

/**
 * 市场记录对应的本机路由：同一个 modelCode 可能有多条记录（直连、转发等接法），
 * 只有按路由对上才能拿到「这台机器上正在用的那条」的能力。
 */
async function marketRouteOf(
  id: string,
  signal?: AbortSignal,
): Promise<{ readonly route: string; readonly modelCode: string } | undefined> {
  try {
    const value = await call<unknown>(MODELS_PATH, 'detail', { id }, signal)
    if (!isRecord(value) || value.installed !== true) return undefined
    const route = text(value.route)
    const model = isRecord(value.model) ? value.model : undefined
    const modelCode = model === undefined ? '' : text(model.modelCode)
    if (route.length === 0 || modelCode.length === 0) return undefined
    return { route, modelCode }
  } catch {
    return undefined
  }
}

/** 给已安装的市场条目补上本机路由；解析失败保持空路由，由 modelCode 兜底。 */
async function withRoutes(
  capabilities: readonly PanelCapability[],
  signal?: AbortSignal,
): Promise<PanelCapability[]> {
  const rows = await Promise.all(capabilities.map(async (entry) => {
    if (entry.source !== 'market' || !entry.installed || entry.id.length === 0) return entry
    const target = await marketRouteOf(entry.id, signal)
    if (target === undefined) return entry
    return { ...entry, route: target.route, modelCode: target.modelCode }
  }))
  return rows
}

/**
 * 按会话当前生效的 provider/model 反查能力表，用来判断「当前模型是否多模态」。
 * 自定义模型按 provider + 模型 id 精确匹配；市场模型（含内置路由）先按本机路由精确匹配，
 * 匹配不到再按 modelCode 兜底，结论冲突则按未知处理。
 */
export function findCatalogModelBySelection(
  capabilities: readonly PanelCapability[],
  provider: string,
  model: string,
): PanelCapability | undefined {
  const custom = capabilities.find(entry => entry.source === 'custom'
    && entry.providerId === provider && entry.modelCode === model)
  if (custom !== undefined) return custom
  const routed = capabilities.find(entry => entry.source === 'market'
    && entry.installed && entry.route === provider && entry.modelCode === model)
  if (routed !== undefined) return routed
  if (model.length === 0) return undefined
  const matched = capabilities.filter(entry => entry.source === 'market' && entry.modelCode === model)
  if (matched.length === 0) return undefined
  const installed = matched.filter(entry => entry.installed)
  const pool = installed.length > 0 ? installed : matched
  const first = pool[0]
  if (pool.some(entry => entry.multimodal !== first.multimodal)) return undefined
  return first
}

/**
 * 读取面板模式配置所需的全部目录数据。单个数据源失败不阻断其它数据，
 * 但会把失败原因上抛给可用性判定，避免把「读不到」误判成「没配置」。
 */
export async function fetchPanelCatalog(signal?: AbortSignal): Promise<PanelCatalog> {
  const [skills, market, custom] = await Promise.allSettled([
    call<unknown>(SKILLS_PATH, 'list', {}, signal),
    call<unknown>(MODELS_PATH, 'list', { pageNo: 1, pageSize: 200 }, signal),
    call<unknown>(MODELS_PATH, 'custom-list', {}, signal),
  ])
  const failures = [skills, market, custom]
    .map(result => (result.status === 'rejected' ? messageOf(result.reason) : ''))
    .filter(message => message.length > 0)
  const marketRows = market.status === 'fulfilled' ? parseMarketModels(market.value) : { models: [], capabilities: [] }
  const customRows = custom.status === 'fulfilled' ? parseCustomModels(custom.value) : { models: [], capabilities: [] }
  const capabilities = await withRoutes([...marketRows.capabilities, ...customRows.capabilities], signal)
  return {
    loaded: failures.length === 0,
    ...(failures.length === 0 ? {} : { error: failures[0] }),
    skills: skills.status === 'fulfilled' ? parseSkills(skills.value) : [],
    models: orderModels([...marketRows.models, ...customRows.models]),
    capabilities,
  }
}
