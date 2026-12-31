/**
 * 对照 specs/page-analysis/windows-test-checklist.md 的自动化用例（悬浮面板：三种模式 + 页面分析主流程）。
 *
 * 两类断言：
 * 1. 行为断言：直接 import dist 下的纯模块（panel-mode / web-task / page-analysis-skill），验证可测逻辑。
 * 2. 静态断言：读取 src 源码/样式，验证界面上可观察的文案、结构与拦截逻辑（与仓库既有 mini.test.mjs 同一做法）。
 *
 * 静态断言不能替代 Windows 真机 GUI 验收；需要真实窗口、截图或模型的条目在验收报告里单独标注。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

import {
  DEFAULT_PANEL_MODE, PANEL_MODES, namedKeyFor, panelModeDefinition,
  readDefaultPanelMode, sessionKeyFor,
} from '../dist/panel-mode.js'
import { WEB_MODE_INTRO, composeWebTaskPrompt } from '../dist/web-task.js'
import { PAGE_ANALYSIS_SKILL } from '../dist/page-analysis-skill.js'

const read = (relative) => readFile(new URL(relative, import.meta.url), 'utf8')

const CLIENT = await read('../src/client.tsx')
const STYLES = await read('../src/client/styles.ts')
const CAPTURE_SERVICE = await read('../../../../apps/desktop/src/page-capture-service.ts')
const SKILLHUB_PATCH = await read('../../../../apps/desktop/scripts/catalog-defaults.patch.yml')

const emptySkill = { skillName: '', modelKey: 'market:1', modelLabel: '视觉模型' }
const withSkill = { ...emptySkill, skillName: 'web-analyze' }

function memoryStorage(value) {
  return { getItem: () => value }
}

/* ------------------------------------------------------------------ 1. 冒烟 / 模式 */

test('[1.2] 面板默认模式取自设置存储，三种模式都能作为默认值', () => {
  for (const mode of ['assistant', 'task', 'web']) {
    assert.equal(readDefaultPanelMode(memoryStorage(mode)), mode)
  }
  assert.equal(DEFAULT_PANEL_MODE, 'assistant')
  assert.equal(readDefaultPanelMode(memoryStorage(null)), 'assistant')
})

test('[1.4] 三种模式定义齐全且各自独立会话，切换互不覆盖', () => {
  assert.deepEqual(PANEL_MODES.map(mode => mode.value), ['assistant', 'task', 'web'])
  assert.equal(new Set(PANEL_MODES.map(mode => sessionKeyFor(mode.value))).size, 3)
  assert.equal(new Set(PANEL_MODES.map(mode => namedKeyFor(mode.value))).size, 3)
  assert.equal(panelModeDefinition('web').sessionTitle, '页面分析会话')
})

test('[1.4] 切换模式只对页面分析做可用性拦截，助理/任务始终可切换', () => {
  assert.match(CLIENT, /if \(mode === 'web' && !snapshot\.availability\.available\) return/u)
  // 切换即时生效：先发布模式并写 html 属性，再异步准备会话。
  assert.match(CLIENT, /publish\(\{ mode \}\);\s*\n\s*applyModeAttribute\(mode\);/u)
})

test('[1.4] 三个模式各自绑定独立会话，切换不会串会话', () => {
  assert.match(CLIENT, /const activeSessions = new Map<PanelMode, SessionId>\(\)/u)
  assert.match(CLIENT, /await ensureAssistantSessionWith\(assistantSessionPort\(ctx, sessions, mode\)\)/u)
})

test('[1.1] 悬浮球缺省为关闭，只有用户明确开启过才显示', async () => {
  const window = await read('../../../../apps/desktop/src/mini-assistant-window.ts')
  assert.match(window, /export function isMiniAssistantBallEnabled\(\): boolean \{\s*\n\s*return readBallEnabled/u)
  const main = await read('../../../../apps/desktop/src/workdsh-main.ts')
  assert.match(main, /function showMiniAssistantBallIfEnabled\(\): void \{\s*\n\s*if \(!isMiniAssistantBallEnabled\(\)\) return/u)
  const state = await read('../../../../apps/desktop/src/mini-assistant-state.ts')
  assert.match(state, /export function isMiniAssistantBallEnabled\(state: MiniAssistantState\): boolean \{\s*\n\s*return state\.ballEnabled === true/u)
  assert.match(state, /export function readPanelPinned\(state: MiniAssistantState\): boolean \{\s*\n\s*return state\.panelPinned === true/u)
})

test('[1.5] 面板可缩放，最小尺寸 400×480', async () => {
  const window = await read('../../../../apps/desktop/src/mini-assistant-window.ts')
  assert.match(window, /const PANEL_MIN_SIZE = \{ width: 400, height: 480 \}/u)
  assert.match(window, /minWidth: PANEL_MIN_SIZE\.width,\s*\n\s*minHeight: PANEL_MIN_SIZE\.height,/u)
  // 未显式设置 resizable:false，面板允许拖拽边缘缩放。
  const panel = window.slice(window.indexOf('export function showMiniAssistantWindow'))
  assert.doesNotMatch(panel.slice(0, 3000), /resizable: false/u)
})

/* ------------------------------------------------------------------ 3.1 说明卡片与空输入框 */

test('[3.1] 说明卡片挂在输入框上方（input.dock），可点 × 关闭', () => {
  assert.match(CLIENT, /ctx\.slots\.inject\('conversation\.input\.dock'/u)
  assert.match(CLIENT, /<WebModeNotice \/><WebModeIntro \/><WebPreparing \/>/u)
  assert.match(CLIENT, /aria-label="关闭说明"/u)
  assert.match(CLIENT, /className="tongyun-mini-web-intro"/u)
})

test('[3.1] 说明卡片为蓝色卡片，左右留白与输入框/提示卡同一列', () => {
  const intro = STYLES.slice(STYLES.indexOf('.tongyun-mini-web-intro {'))
  assert.match(intro, /background: #f2f7ff;/u)
  assert.match(intro, /border: 1px solid #d7e3fb;/u)
  assert.match(intro, /margin: 2px 15px 8px;/u)
  assert.match(STYLES, /\.tongyun-mini-web-alert \{[^}]*margin: 2px 15px 8px;/u)
  assert.match(STYLES, /\.tongyun-mini-web-preparing \{[^}]*margin: 0 15px 8px;/u)
})

test('[3.1] 说明卡片文案只有 1 段（清单写「两行」，需确认指分段还是折行）', () => {
  assert.equal(WEB_MODE_INTRO.lines.length, 1)
  assert.match(WEB_MODE_INTRO.lines[0], /本面板只做页面分析/u)
})

test('[3.1] 未配置技能时不预填内容，输入框为空；配置技能时会预填技能命令', () => {
  assert.match(CLIENT, /if \(skillName\.length === 0 \|\| seededSkillSessions\.has\(sessionId\)\) return/u)
  // 清单要求「输入框为空」，实现里配置了技能会写入 `/技能名 `，属实现与清单的差异，需产品确认。
  assert.match(CLIENT, /input\.setDraft\(`\/\$\{skillName\} `\)/u)
})

/* ------------------------------------------------------------------ 3.2 / 3.3 / 3.6 发送流程 */

test('[3.2] 按回车立即出现「正在截取当前页面」提示条（圆点闪烁）', () => {
  assert.match(CLIENT, /正在截取当前页面，马上开始分析…/u)
  assert.match(CLIENT, /role="status" aria-live="polite"/u)
  assert.match(STYLES, /\.tongyun-mini-web-preparing-dot \{[^}]*animation: tongyun-mini-pulse 1s ease-in-out infinite;/u)
  const submit = CLIENT.slice(CLIENT.indexOf('async function submitWebTask'))
  assert.match(submit, /publish\(\{ preparing: firstTurn \}\)/u)
  assert.match(submit, /await attachAutoScreenshot\(ctx, sessionId, input\)/u)
})

test('[3.3] 空输入时消息只发「分析当前页面」，不含任何内部提示词', () => {
  const message = composeWebTaskPrompt(emptySkill, '')
  assert.equal(message, '分析当前页面')
  assert.doesNotMatch(message, /workdsh_capture_window|workdsh_list_windows|【页面概要】|置信度/u)
})

test('[3.3] 首轮把窗口截图作为附件加到草稿上', () => {
  assert.match(CLIENT, /const captured = await bridge\.capturePage\(\)/u)
  assert.match(CLIENT, /ctx\.conversation as unknown as DraftAttachmentCreator/u)
  assert.match(CLIENT, /const attached = input\.addAttachments\(ids\)/u)
  assert.match(CLIENT, /new File\(\[bytes\], `页面截图-/u)
})

test('[3.4] 截图取自载体当前窗口，不是工作台（按窗口取图，不含悬浮层）', () => {
  assert.match(CLIENT, /captured\.result\.window\.title/u)
  assert.match(CLIENT, /if \(bridge\?\.capturePage === undefined\) return false/u)
  // 载体只把窗口截图交给渲染层，渲染层不做整屏捕获。
  assert.doesNotMatch(CLIENT, /desktopCapturer/u)
})

test('[3.6] 用户写了具体要求时原样发送，只回答该问题', () => {
  assert.equal(composeWebTaskPrompt(emptySkill, '这个弹窗让我填什么'), '这个弹窗让我填什么')
  assert.equal(composeWebTaskPrompt(emptySkill, '  重点看订单金额  '), '重点看订单金额')
  assert.equal(composeWebTaskPrompt(withSkill, '这个弹窗让我填什么'), '/web-analyze 这个弹窗让我填什么')
})

test('[3.5] 回答不再固定四段，但末尾必须有置信度', () => {
  const content = PAGE_ANALYSIS_SKILL.content
  assert.match(content, /置信度/u)
  assert.match(content, /高／中／低/u)
  assert.doesNotMatch(content, /页面概要|关键信息|建议动作/u)
  assert.match(content, /不要套用固定模板或固定段落标题/u)
})

/* ------------------------------------------------------------------ 3.7 / 3.8 说明卡片生命周期 */

test('[3.7] 发送后说明卡片立即收起，本会话不再显示', () => {
  const submit = CLIENT.slice(CLIENT.indexOf('async function submitWebTask'))
  assert.match(submit, /dismissWebIntro\(\)/u)
  assert.match(CLIENT, /const dismissed = key !== undefined && window\.localStorage\.getItem\(key\) === '1'/u)
  assert.match(CLIENT, /if \(dismissed\) return null/u)
})

test('[3.8] 新建会话后说明卡片重新出现（关闭状态按会话记录）', () => {
  assert.match(CLIENT, /const WEB_INTRO_DISMISS_PREFIX = 'workdsh\.tongyun-mini\.webIntroDismissed\.'/u)
  const key = CLIENT.slice(CLIENT.indexOf('function webIntroKey'))
  assert.match(key, /\$\{WEB_INTRO_DISMISS_PREFIX\}\$\{String\(sessionId\)\}/u)
  const create = CLIENT.slice(CLIENT.indexOf('async function createModeSession'))
  assert.match(create, /port\.clearNamed\(\)/u)
  assert.match(create, /await port\.open\(created, true\)/u)
})

/* ------------------------------------------------------------------ 5. 交互与边界 */

test('[5.1] 与技术无关的问题只回复模式边界，不执行任务', () => {
  assert.match(PAGE_ANALYSIS_SKILL.content, /本面板只做页面分析，请切换到助理模式或任务模式/u)
  assert.match(PAGE_ANALYSIS_SKILL.content, /只做当前页面\/窗口相关任务/u)
})

test('[5.2] 连续两次回车只提交一次（捕获期拦截 + 1.5s 去抖）', () => {
  assert.match(CLIENT, /if \(busy \|\| now - lastAccepted < 1500\) return/u)
  assert.match(CLIENT, /event\.preventDefault\(\);\s*\n\s*event\.stopPropagation\(\);/u)
  assert.match(CLIENT, /document\.addEventListener\('keydown', onKeyDown, true\)/u)
})

test('[5.3] 按窗口取图时不隐藏面板，拖动面板不影响取图', () => {
  const capture = CAPTURE_SERVICE.slice(CAPTURE_SERVICE.indexOf('export async function captureWindow'))
  const direct = capture.slice(0, capture.indexOf('// 兜底'))
  // 直取路径除 isEmpty 外还要排除 Windows 的图标占位图（looksLikePlaceholder），仍然不隐藏面板。
  assert.match(direct, /if \(direct !== undefined && !direct\.isEmpty\(\) && !looksLikePlaceholder\(direct, rect\)\)/u)
  assert.match(direct, /return captureResult\(target, direct\)/u)
  assert.doesNotMatch(direct, /hideSurfaces\(\)/u)
})

test('[5.4] 面板内不出现 SkillHub 技能推荐卡片', () => {
  assert.match(STYLES, /html\.workdsh-mini \.sh-cards,/u)
  assert.match(STYLES, /html\.workdsh-mini \.sh-card,/u)
  assert.match(STYLES, /html\.workdsh-mini \.sh-mkt-card,/u)
  assert.match(STYLES, /html\.workdsh-mini \.sh-ip-card \{/u)
  // 打包层同时把 SkillHub 出厂默认禁用（两层保险）。
  assert.match(SKILLHUB_PATCH, /disabled: true/u)
  assert.match(SKILLHUB_PATCH, /@cocofhu\/skillhub/u)
})

/* ------------------------------------------------------------------ 4. 页面分析专项（提示词层） */

test('[4.3.1] 多窗口先请用户确认，不按标题猜', () => {
  assert.match(PAGE_ANALYSIS_SKILL.content, /ask_user_question/u)
  assert.match(PAGE_ANALYSIS_SKILL.content, /禁止按标题猜测/u)
})

test('[4.4.2] 内容没显示全时要求自主滚动/翻页并校验，不凭猜测补全', () => {
  assert.match(PAGE_ANALYSIS_SKILL.content, /cua_run_code|翻页/u)
  assert.match(PAGE_ANALYSIS_SKILL.content, /不要猜测补全/u)
})

test('[4.4.3] 多步任务继续用官方 CUA 观察/操作，不再要求用户手动滚动', () => {
  assert.match(PAGE_ANALYSIS_SKILL.content, /规划 → 观察 → 行动 → 验证/u)
  assert.match(PAGE_ANALYSIS_SKILL.content, /cua_run_code/u)
})

test('[4.1] 截图缩略图最长边上限为 2560px（清晰度上限）', () => {
  assert.match(CAPTURE_SERVICE, /const MAX_THUMBNAIL_EDGE = 2560/u)
  assert.match(CAPTURE_SERVICE, /thumbnailSize: \{ width: MAX_THUMBNAIL_EDGE, height: MAX_THUMBNAIL_EDGE \}/u)
})
