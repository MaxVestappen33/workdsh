/**
 * 页面操作策略：只读动作自动执行，写操作必须经载体确认；同时限制单会话操作步数。
 */
import { requestConfirmation, type CaptureEndpoint } from './endpoint.js'
import { requirePageAnalysisSession } from './session-scope.js'

export type ActionRisk = 'read' | 'write'

export interface PolicyDecision {
  readonly risk: ActionRisk
  readonly reason?: string
}

const DANGEROUS_WORDS = /提交|保存|删除|发送|确定|确认|授权|登录|退出|支付|购买|安装|卸载|重置|清空|关闭并|新建|创建|新增|编辑|修改|更新|下架|上架|启用|禁用|停用|发布|撤回|导入|上传|重命名|submit|save|delete|remove|send|confirm|authorize|login|logout|pay|install|uninstall|reset|clear|create|edit|modify|update|publish|unpublish|enable|disable|upload|import/iu
const SEARCH_WORDS = /搜索|查找|筛选|过滤|search|filter|query/iu
const SAFE_KEYS = new Set([
  'escape', 'esc', 'page_down', 'pagedown', 'page_up', 'pageup',
  'up', 'down', 'left', 'right', 'home', 'end', 'tab',
])
const COUNTED_ACTIONS = new Set(['click', 'type', 'press_key', 'scroll', 'prepare_chrome_debug'])
const MAX_ACTIONS_PER_SESSION = 30
const BUDGET_IDLE_RESET_MS = 60_000

interface SessionBudget {
  count: number
  lastAt: number
}

const budgets = new Map<string, SessionBudget>()

function sessionKey(exec: { readonly agent?: unknown }): string {
  const agent = exec.agent as { id?: unknown; session?: { id?: unknown } } | undefined
  if (typeof agent?.session?.id === 'string') return agent.session.id
  if (typeof agent?.id === 'string') return agent.id
  return 'unknown'
}

function intentOf(args: unknown): string {
  if (args === null || typeof args !== 'object') return ''
  const value = (args as Record<string, unknown>).intent
  return typeof value === 'string' ? value.trim() : ''
}

export function classifyAction(toolName: string, args: unknown): PolicyDecision {
  const intent = intentOf(args)
  const record = args !== null && typeof args === 'object' ? args as Record<string, unknown> : {}
  if (toolName === 'click') {
    if (intent === '') return { risk: 'write', reason: '点击缺少操作意图说明，默认按写操作确认' }
    if (DANGEROUS_WORDS.test(intent)) return { risk: 'write', reason: `点击意图涉及写操作：${intent}` }
    return { risk: 'read' }
  }
  if (toolName === 'type') {
    if (DANGEROUS_WORDS.test(intent)) return { risk: 'write', reason: `输入意图涉及写操作：${intent}` }
    if (SEARCH_WORDS.test(intent)) return { risk: 'read' }
    return { risk: 'write', reason: '向页面输入内容可能修改数据，需要确认' }
  }
  if (toolName === 'press_key') {
    if (DANGEROUS_WORDS.test(intent)) return { risk: 'write', reason: `按键意图涉及写操作：${intent}` }
    const key = typeof record.key === 'string' ? record.key.toLowerCase() : ''
    if (SAFE_KEYS.has(key)) return { risk: 'read' }
    return { risk: 'write', reason: `按键 ${key || 'unknown'} 可能提交或修改页面，需要确认` }
  }
  if (toolName === 'prepare_chrome_debug') {
    return { risk: 'write', reason: '开启浏览器远程调试会修改浏览器设置并短暂切换前台' }
  }
  return { risk: 'read' }
}

function consumeBudget(exec: { readonly agent?: unknown }, toolName: string): void {
  if (!COUNTED_ACTIONS.has(toolName)) return
  const key = sessionKey(exec)
  const now = Date.now()
  const current = budgets.get(key)
  if (current === undefined || now - current.lastAt > BUDGET_IDLE_RESET_MS) {
    budgets.set(key, { count: 1, lastAt: now })
    return
  }
  if (current.count >= MAX_ACTIONS_PER_SESSION) {
    throw new Error(`本会话页面操作步数已达上限（${MAX_ACTIONS_PER_SESSION} 步），请停止并让用户检查当前进度或新建会话。`)
  }
  current.count += 1
  current.lastAt = now
}

export interface ActionGuardOptions {
  readonly endpoint?: CaptureEndpoint
  readonly toolName: string
  readonly args: unknown
  readonly exec: { readonly agent?: unknown; readonly signal: AbortSignal }
  readonly window?: { readonly id?: string; readonly title?: string; readonly app?: string }
}

/** 校验会话作用域、步数预算；写操作请求载体确认，拒绝时抛出错误阻止执行。 */
export async function guardPageAction(options: ActionGuardOptions): Promise<PolicyDecision> {
  requirePageAnalysisSession(options.exec)
  const decision = classifyAction(options.toolName, options.args)
  consumeBudget(options.exec, options.toolName)
  if (decision.risk === 'read') return decision
  if (options.endpoint === undefined) {
    throw new Error('当前环境不支持写操作确认，已拒绝执行该写操作。')
  }
  const intent = intentOf(options.args)
  const approved = await requestConfirmation(options.endpoint, {
    action: options.toolName,
    risk: decision.risk,
    ...(intent === '' ? {} : { intent }),
    ...(decision.reason === undefined ? {} : { detail: decision.reason }),
    ...(options.window === undefined ? {} : { window: options.window }),
  }, options.exec.signal)
  if (!approved) {
    throw new Error('用户拒绝了本次写操作，已取消执行。请不要重复尝试，先向用户说明情况。')
  }
  return decision
}

/** 测试用：清空步数预算。 */
export function resetPolicyBudgets(): void {
  budgets.clear()
}
