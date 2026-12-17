import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Service, type Context } from '@deepseek-ai/cordis'
import { PAGE_ANALYSIS_SKILL } from './page-analysis-skill.js'

export const name = 'workdsh-plugin-tongyun-mini-assistant-chat'

/** 技能注册面：只在装有 skills 插件时可用，缺失时面板照常工作。 */
interface SkillRegistry {
  register(definition: {
    name: string
    description: string
    content: string
    source: 'bundled'
    resourceBase?: { kind: 'directory'; path: string }
    invocation?: { modelInvocable?: boolean; userInvocable?: boolean }
  }): () => void
}

interface AgentLike {
  readonly id?: unknown
  readonly session?: { readonly id?: unknown }
}

interface PreStepDecision {
  readonly kind?: string
  readonly messages?: readonly unknown[]
}

const PAGE_ANALYSIS_SKILL_RESOURCE = fileURLToPath(
  new URL('../resources/skills/workdsh-page-analysis', import.meta.url),
)

function sessionIdOf(agent: AgentLike | undefined): string {
  const sessionId = agent?.session?.id
  if (typeof sessionId === 'string') return sessionId
  return typeof agent?.id === 'string' ? agent.id : ''
}

/** 页面分析会话由载体登记在文件中；只有这些会话自动加载页面分析技能。 */
function isPageAnalysisSession(sessionId: string): boolean {
  const file = process.env.WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE?.trim() ?? ''
  if (file === '' || sessionId === '') return false
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(parsed) && parsed.includes(sessionId)
  } catch {
    return false
  }
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 与官方 renderSkillContent 输出一致，作为系统注入消息进入模型上下文。 */
function renderPageAnalysisSkill(): string {
  return [
    `<skill_content name="${escapeText(PAGE_ANALYSIS_SKILL.name)}">`,
    '<skill_resources>',
    `Base directory for this skill: ${escapeText(PAGE_ANALYSIS_SKILL_RESOURCE)}`,
    'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
    '</skill_resources>',
    '',
    '<skill_instructions>',
    PAGE_ANALYSIS_SKILL.content,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n')
}

function createSkillInvocationMessage(): {
  id: string
  role: 'user'
  content: { type: 'text'; text: string }[]
  source: { kind: 'skill-invocation'; name: string; form: 'instructions' }
} {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: renderPageAnalysisSkill() }],
    source: { kind: 'skill-invocation', name: PAGE_ANALYSIS_SKILL.name, form: 'instructions' },
  }
}

/** Host half is intentionally empty: the floating assistant is a client-only surface. */
export class TongyunMiniAssistantChat extends Service {
  constructor(ctx: Context) {
    super(ctx, 'workdshTongyunMiniAssistantChat')
  }
}

export const inject = ['skills']

export function apply(ctx: Context): void {
  ctx.plugin(TongyunMiniAssistantChat)
  // 页面分析的流程与输出格式作为内置技能注册：属于系统级指令，用户消息里看不到。
  const skills = (ctx as unknown as { skills: SkillRegistry }).skills
  ctx.effect(() => skills.register({
    ...PAGE_ANALYSIS_SKILL,
    source: 'bundled',
    resourceBase: { kind: 'directory', path: PAGE_ANALYSIS_SKILL_RESOURCE },
    // 该技能只由页面分析会话自动注入，不进入其它会话的技能目录，避免影响助理/任务/主窗口提示词。
    invocation: { modelInvocable: false, userInvocable: false },
  }))

  // 页面分析会话自动注入技能指令：不依赖模型是否主动调用 skill 工具，也不污染用户消息。
  const injected = new Set<string>()
  ctx.effect(() => {
    const on = typeof ctx.on === 'function' ? ctx.on.bind(ctx) : undefined
    const offStep = on?.('agent/pre-step' as never, (async (
      input: { agent?: AgentLike },
      next: () => Promise<PreStepDecision>,
    ) => {
      const decision = await next()
      if (decision?.kind === 'reject') return decision
      const sessionId = sessionIdOf(input?.agent)
      if (sessionId === '' || !isPageAnalysisSession(sessionId) || injected.has(sessionId)) return decision
      injected.add(sessionId)
      return {
        ...decision,
        messages: [...(decision.messages ?? []), createSkillInvocationMessage()],
      }
    }) as never)
    return () => {
      offStep?.()
      injected.clear()
    }
  }, 'tongyun-mini-assistant-chat.page-analysis-skill')
}
