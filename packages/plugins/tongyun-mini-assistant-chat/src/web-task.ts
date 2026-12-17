/**
 * 页面分析模式的用户消息（中档）。
 *
 * 流程约束、输出格式和模式边界全部放在 Host 侧工具描述里（模型可见、用户不可见），
 * 客户端只负责在发送时截一张当前窗口作为附件，并把用户自己的话原样发出去；
 * 输入框为空时就发一句最简短的「分析当前页面」，用户不会看到任何内部提示词。
 */

import type { WebModeConfig } from './panel-mode.js'

/** 输入框为空时真正发给模型的一句话。 */
export const WEB_TASK_MESSAGE = '分析当前页面'

/** 面板顶部的能力说明（最多三行）；用户关闭或开始对话后本会话不再显示。 */
export const WEB_MODE_INTRO = {
  lines: [
    '按回车或点发送按钮，我会截取你正在看的页面并按你的要求分析，必要时自动点击菜单、翻页、滚动和读取列表；提交、删除、保存等写操作会先弹窗确认。本面板只做页面分析，如有其他需求请切换到助理模式或任务模式。',
  ],
} as const

/**
 * 组装真正发给模型的消息：用户写了什么就发什么，没写就是「分析当前页面」。
 * 技能命令只在会话的第一个问题（初始化或新建会话）带上，追问不再重复；
 * 新建会话会预填技能命令，用户保留它继续输入时也不再重复加前缀。
 */
export function composeWebTaskPrompt(config: WebModeConfig, userText: string, firstTurn = true): string {
  const text = userText.trim()
  const token = config.skillName.length === 0 ? '' : `/${config.skillName}`
  const body = text === '' || text === token ? WEB_TASK_MESSAGE : text
  // 追问或未配置技能：只发用户这句话。只剩技能命令时按「分析当前页面」补全。
  if (!firstTurn || token === '') return body
  if (body.startsWith(`${token} `)) return body
  return `${token} ${body}`
}
