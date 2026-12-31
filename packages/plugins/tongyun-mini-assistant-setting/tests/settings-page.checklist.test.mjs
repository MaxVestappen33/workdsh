/**
 * 对照 specs/page-analysis/windows-test-checklist.md 第 2 节（设置 → 桌面悬浮球）的自动化用例。
 *
 * 行为断言走 dist 里的纯契约模块；界面细节（等宽下拉、必填星号、菜单宽度、防闪）用源码/样式静态断言，
 * 与仓库既有 settings-contract.test.mjs 同一做法。像素级观感仍需 Windows 真机确认。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

import {
  BALL_SCALE_DEFAULT, BALL_SCALE_MAX, BALL_SCALE_MIN, EMPTY_WEB_MODE_CONFIG, PANEL_MODES,
  clampBallScale, evaluateWebModeAvailability,
} from '../dist/settings-contract.js'

const SECTION = await readFile(new URL('../src/client/section.tsx', import.meta.url), 'utf8')
const STYLES = await readFile(new URL('../src/client/styles.ts', import.meta.url), 'utf8')
const CLIENT = await readFile(new URL('../src/client.tsx', import.meta.url), 'utf8')

const catalog = {
  loaded: true,
  skills: [{ name: 'web-analyze', label: '页面分析' }],
  models: [
    { key: 'market:1', label: '视觉模型', multimodal: true },
    { key: 'market:2', label: '文本模型', multimodal: false },
  ],
}
const readyConfig = { ...EMPTY_WEB_MODE_CONFIG, skillName: 'web-analyze', modelKey: 'market:1', modelLabel: '视觉模型' }

/* ------------------------------------------------------------------ 2.1 页面结构 */

test('[2.1] 设置导航名称为「桌面悬浮球」，且不再出现「默认方式 / 专家」等旧选项', () => {
  assert.match(CLIENT, /export const SETTINGS_LABEL = '桌面悬浮球'/u)
  assert.match(CLIENT, /'settings\.section'/u)
  assert.doesNotMatch(SECTION, /默认方式|专家|approach|expertId/u)
  // 默认面板模式只有三种新模式，没有旧的 approach 选项。
  assert.deepEqual(PANEL_MODES.map(mode => mode.value), ['assistant', 'task', 'web'])
  assert.match(SECTION, /options=\{PANEL_MODES\.map\(mode => \(\{/u)
})

test('[2.1] 悬浮球关闭时只保留开关，其余配置整组不展示', () => {
  assert.match(SECTION, /const ballOff = enabled !== true/u)
  assert.match(SECTION, /\{ballOff \? null : \(/u)
})

test('[2.1] 页面分析配置只在默认模式选中「页面分析」时展开', () => {
  assert.match(SECTION, /\{defaultMode === 'web' \? \(/u)
  assert.match(SECTION, /<div className="tset-group-title">页面分析助手<\/div>/u)
})

/* ------------------------------------------------------------------ 2.2 三个下拉等宽 */

test('[2.2] 三个下拉等宽 148px，长文案在按钮内省略', () => {
  assert.match(STYLES, /\.tset-select \{[\s\S]*?width: 148px;/u)
  assert.match(STYLES, /\.tset-select-root \{ position: relative; flex: none; \}/u)
  assert.match(STYLES, /\.tset-select-value \{[\s\S]*?overflow: hidden;[\s\S]*?text-overflow: ellipsis;[\s\S]*?white-space: nowrap;/u)
  // 恰好三个下拉：默认面板模式、分析技能、多模态模型。
  assert.equal(SECTION.match(/<SettingsSelect/g)?.length, 3)
})

/* ------------------------------------------------------------------ 2.3 菜单宽度 */

test('[2.3] 下拉菜单宽度不小于按钮且不小于 200px，浮层不挤压按钮', () => {
  assert.match(STYLES, /\.tset-select-menu \{[\s\S]*?min-width: max\(100%, 200px\);/u)
  assert.match(STYLES, /\.tset-select-menu \{[\s\S]*?position: absolute;[\s\S]*?z-index: 80;/u)
  // 菜单靠右对齐按钮右边界，向右扩宽不会把按钮撑变形。
  assert.match(STYLES, /\.tset-select-menu \{[\s\S]*?right: 0;/u)
})

/* ------------------------------------------------------------------ 2.4 必填标记 */

test('[2.4] 「多模态模型」标题前有红色必填星号', () => {
  const marker = SECTION.indexOf('tset-required')
  assert.ok(marker > 0)
  const title = SECTION.slice(marker, marker + 200)
  assert.match(title, /aria-hidden="true">\*<\/span>\s*多模态模型/u)
  assert.match(STYLES, /\.tset-required \{[\s\S]*?color: #e5484d;/u)
})

/* ------------------------------------------------------------------ 2.5 不使用技能 */

test('[2.5] 技能选择「不使用技能」时页面分析仍可用，不出现「不可用」', () => {
  const availability = evaluateWebModeAvailability({ ...readyConfig, skillName: '' }, catalog)
  assert.equal(availability.available, true)
  assert.deepEqual(availability.reasons, [])
  assert.match(SECTION, /label: '不使用技能'/u)
})

test('[2.5] 只有多模态模型是硬前提：模型不支持时才不可用', () => {
  const text = evaluateWebModeAvailability({ ...readyConfig, modelKey: 'market:2' }, catalog)
  assert.equal(text.available, false)
  assert.match(text.reasons[0], /不支持多模态/u)
})

/* ------------------------------------------------------------------ 2.6 首次进入不闪不可用 */

test('[2.6] 目录读取中不提示不可用：pending 期间保持可用且不渲染横幅', () => {
  const pending = evaluateWebModeAvailability(readyConfig, { loaded: false, skills: [], models: [] })
  assert.equal(pending.pending, true)
  assert.equal(pending.available, true)
  assert.deepEqual(pending.reasons, [])
  // 界面层：pending 时整块横幅不渲染，避免先闪「不可用」再消失。
  assert.match(SECTION, /\{availability\.pending \? null : \(/u)
})

test('[2.6] 读取完成后才展示真实状态（可用或逐条原因）', () => {
  assert.match(SECTION, /data-state=\{availability\.available \? 'ok' : 'bad'\}/u)
  assert.match(SECTION, /页面分析助手当前不可用/u)
  assert.match(SECTION, /availability\.reasons\.map\(reason => <li key=\{reason\}>\{reason\}<\/li>\)/u)
})

/* ------------------------------------------------------------------ 设置页开关与比例 */

test('[设置页] 悬浮球开关与大小滑杆接到载体 API，关闭后不显示旧值', () => {
  assert.match(SECTION, /getFloatingBallEnabled\?: \(\) => Promise<boolean>/u)
  assert.match(SECTION, /setFloatingBallEnabled\?: \(enabled: boolean\) => Promise<boolean>/u)
  assert.match(SECTION, /getFloatingBallScale\?: \(\) => Promise<number>/u)
  assert.match(SECTION, /setFloatingBallScale\?: \(scale: number\) => Promise<number>/u)
  assert.match(SECTION, /void shell\.getFloatingBallEnabled\(\)/u)
  assert.match(SECTION, /shell\?\.setFloatingBallEnabled\?\.\(next\)/u)
  assert.match(SECTION, /shell\?\.setFloatingBallScale\?\.\(ballScaleRef\.current\)/u)
  assert.match(SECTION, /type="range"/u)
  assert.match(SECTION, /min=\{BALL_SCALE_MIN\}/u)
  assert.match(SECTION, /max=\{BALL_SCALE_MAX\}/u)
  assert.match(SECTION, /aria-label="悬浮球大小"/u)
})

test('[设置页] 悬浮球比例默认 100%，限制在 60–150', () => {
  assert.equal(BALL_SCALE_DEFAULT, 100)
  assert.equal(BALL_SCALE_MIN, 60)
  assert.equal(BALL_SCALE_MAX, 150)
  assert.equal(clampBallScale(undefined), 100)
  assert.equal(clampBallScale(20), 60)
  assert.equal(clampBallScale(400), 150)
})

test('[设置页] 读取失败时按默认 100% 显示，不阻断页面；悬浮球开关默认关闭', () => {
  assert.match(SECTION, /\.catch\(\(\) => \{ \/\* 读取失败保持默认 100% \*\/ \}\)/u)
  assert.match(SECTION, /if \(shell\?\.getFloatingBallEnabled === undefined\) \{\s*\n\s*setEnabled\(false\)/u)
  assert.match(SECTION, /checked=\{enabled === true\}/u)
})
