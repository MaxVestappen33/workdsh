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
  }): () => void
}

/** Host half is intentionally empty: the floating assistant is a client-only surface. */
export class TongyunMiniAssistantChat extends Service {
  constructor(ctx: Context) {
    super(ctx, 'workdshTongyunMiniAssistantChat')
  }
}

export function apply(ctx: Context): void {
  ctx.plugin(TongyunMiniAssistantChat)
  // 页面分析的流程与输出格式作为内置技能注册：属于系统级指令，用户消息里看不到。
  const skills = ctx.get('skills') as SkillRegistry | undefined
  if (skills === undefined) return
  ctx.effect(() => skills.register({ ...PAGE_ANALYSIS_SKILL, source: 'bundled' }))
}
