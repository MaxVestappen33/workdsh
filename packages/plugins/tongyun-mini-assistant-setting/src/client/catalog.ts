/**
 * 悬浮面板模式需要的目录数据：本地技能、本地专家、本机已安装模型。
 * 只走各插件已经公开的同源 HTTP 端点，不跨插件引用实现。
 */

import type { WebModeCatalogView } from '../settings-contract.js'

const SKILLS_PATH = '/api/workdsh-skills'
const EXPERTS_PATH = '/api/workdsh-experts'
const MODELS_PATH = '/api/workdsh-model-market'
const TIMEOUT_MS = 20_000

export interface PanelCatalog extends WebModeCatalogView {
  readonly models: readonly {
    readonly key: string
    readonly label: string
    readonly multimodal: boolean
  }[]
}

export const EMPTY_CATALOG: PanelCatalog = {
  loaded: false,
  skills: [],
  experts: [],
  models: [],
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

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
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

function parseExperts(value: unknown): PanelCatalog['experts'] {
  const items = isRecord(value) && Array.isArray(value.items) ? value.items : []
  const rows: PanelCatalog['experts'][number][] = []
  for (const item of items) {
    if (!isRecord(item)) continue
    const id = text(item.id)
    if (id.length === 0) continue
    if (item.canUse === false) continue
    const display = text(item.displayName)
    const name = text(item.name)
    rows.push({ id, label: display.length > 0 ? display : (name.length > 0 ? name : id) })
  }
  return rows
}

/** 后台模型只收录本机已安装的条目；输入模态来自后台 inputTypes。 */
function parseMarketModels(value: unknown): PanelCatalog['models'][number][] {
  if (!isRecord(value) || !Array.isArray(value.records)) return []
  const installed = new Set(Array.isArray(value.installedIds) ? value.installedIds.map(text) : [])
  const rows: PanelCatalog['models'][number][] = []
  for (const item of value.records) {
    if (!isRecord(item)) continue
    const id = text(item.id)
    if (id.length === 0 || !installed.has(id)) continue
    if (item.modelType !== 'LLM' && item.modelType !== 'MLLM') continue
    const name = text(item.modelName)
    const version = text(item.version)
    const label = version.length > 0 ? `${name}（${version}）` : (name.length > 0 ? name : id)
    const inputTypes = text(item.inputTypes)
    rows.push({
      key: `market:${id}`,
      label,
      multimodal: item.modelType === 'MLLM' || inputTypes.includes('image'),
    })
  }
  return rows
}

/** 自定义模型：输入模态直接来自本机定义。 */
function parseCustomModels(value: unknown): PanelCatalog['models'][number][] {
  if (!Array.isArray(value)) return []
  const rows: PanelCatalog['models'][number][] = []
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
      rows.push({
        key: `custom:${providerId}:${id}`,
        label: `${providerName} · ${name}`,
        multimodal: input.includes('image'),
      })
    }
  }
  return rows
}

/** 多模态模型排在前面，其余保持插件给出的顺序。 */
function orderModels(rows: PanelCatalog['models'][number][]): PanelCatalog['models'][number][] {
  return [...rows].sort((left, right) => Number(right.multimodal) - Number(left.multimodal))
}

/**
 * 读取面板模式配置所需的全部目录数据。单个数据源失败不阻断其它数据，
 * 但会把失败原因上抛给可用性判定，避免把「读不到」误判成「没配置」。
 */
export async function fetchPanelCatalog(signal?: AbortSignal): Promise<PanelCatalog> {
  const [skills, experts, market, custom] = await Promise.allSettled([
    call<unknown>(SKILLS_PATH, 'list', {}, signal),
    call<unknown>(EXPERTS_PATH, 'list', {}, signal),
    call<unknown>(MODELS_PATH, 'list', { pageNo: 1, pageSize: 200 }, signal),
    call<unknown>(MODELS_PATH, 'custom-list', {}, signal),
  ])
  const failures = [skills, experts, market, custom]
    .map(result => (result.status === 'rejected' ? messageOf(result.reason) : ''))
    .filter(message => message.length > 0)
  const models = orderModels([
    ...(market.status === 'fulfilled' ? parseMarketModels(market.value) : []),
    ...(custom.status === 'fulfilled' ? parseCustomModels(custom.value) : []),
  ])
  return {
    loaded: failures.length === 0,
    ...(failures.length === 0 ? {} : { error: failures[0] }),
    skills: skills.status === 'fulfilled' ? parseSkills(skills.value) : [],
    experts: experts.status === 'fulfilled' ? parseExperts(experts.value) : [],
    models,
  }
}

/** 没有选择任何专家时清空绑定，避免把上一次的专家带到新配置。 */
export function expertPatch(expertId: string, experts: PanelCatalog['experts']): {
  expertId: string
  expertName: string
} {
  const found = experts.find(expert => expert.id === expertId)
  return { expertId, expertName: found?.label ?? '' }
}
