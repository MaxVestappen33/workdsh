import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_PANEL_MODE, EMPTY_WEB_MODE_CONFIG, evaluateWebModeAvailability, namedKeyFor,
  panelModeDefinition, parseWebModeConfig, readDefaultPanelMode, readWebModeConfig,
  sessionKeyFor, writeDefaultPanelMode, writeWebModeConfig,
} from '../dist/panel-mode.js'
import { WEB_MODE_INTRO, composeWebTaskPrompt } from '../dist/web-task.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

const catalog = {
  loaded: true,
  skills: [{ name: 'web-analyze', label: '页面分析' }],
  models: [
    { key: 'market:1', label: '视觉模型', multimodal: true },
    { key: 'market:2', label: '文本模型', multimodal: false },
  ],
}

const readyConfig = {
  ...EMPTY_WEB_MODE_CONFIG,
  skillName: 'web-analyze',
  modelKey: 'market:1',
  modelLabel: '视觉模型',
}

test('默认面板模式缺省为助理面板，非法值回退默认，用户选择后以选择为准', () => {
  const storage = memoryStorage()
  assert.equal(DEFAULT_PANEL_MODE, 'assistant')
  assert.equal(readDefaultPanelMode(storage), 'assistant')
  storage.setItem('workdsh.tongyun-mini.defaultPanelMode', 'unknown')
  assert.equal(readDefaultPanelMode(storage), 'assistant')
  assert.equal(writeDefaultPanelMode(storage, 'task'), 'task')
  assert.equal(readDefaultPanelMode(storage), 'task')
  assert.equal(writeDefaultPanelMode(storage, 'web'), 'web')
  assert.equal(readDefaultPanelMode(storage), 'web')
})

test('每个模式使用独立会话键，任务模式沿用旧键', () => {
  assert.equal(sessionKeyFor('task'), 'workdsh.tongyun-mini.sessionId')
  assert.equal(sessionKeyFor('assistant'), 'workdsh.tongyun-mini.sessionId.assistant')
  assert.equal(sessionKeyFor('web'), 'workdsh.tongyun-mini.sessionId.web')
  assert.equal(namedKeyFor('task'), 'workdsh.tongyun-mini.named')
  assert.equal(namedKeyFor('web'), 'workdsh.tongyun-mini.named.web')
})

test('页面分析配置可读写，损坏内容回退空配置', () => {
  const storage = memoryStorage()
  assert.deepEqual(readWebModeConfig(storage), EMPTY_WEB_MODE_CONFIG)
  const written = writeWebModeConfig(storage, {
    skillName: 'web-analyze', modelKey: 'market:1', modelLabel: '视觉模型',
  })
  assert.equal(written.skillName, 'web-analyze')
  assert.deepEqual(readWebModeConfig(storage), written)
  storage.setItem('workdsh.tongyun-mini.webMode', '{not json')
  assert.deepEqual(readWebModeConfig(storage), EMPTY_WEB_MODE_CONFIG)
  storage.setItem('workdsh.tongyun-mini.webMode', '[]')
  assert.deepEqual(readWebModeConfig(storage), EMPTY_WEB_MODE_CONFIG)
  assert.deepEqual(parseWebModeConfig({ approach: 'whatever', skillName: 7 }), EMPTY_WEB_MODE_CONFIG)
})

test('旧版 expert 配置迁移后只保留技能与模型', () => {
  const migrated = parseWebModeConfig({
    approach: 'expert', expertId: 'web-expert', expertName: '页面分析专家',
    skillName: 'web-analyze', modelKey: 'market:1', modelLabel: '视觉模型',
  })
  assert.deepEqual(migrated, { skillName: 'web-analyze', modelKey: 'market:1', modelLabel: '视觉模型' })
})

test('配置齐全且模型支持多模态时可用', () => {
  const result = evaluateWebModeAvailability(readyConfig, catalog)
  assert.equal(result.available, true)
  assert.deepEqual(result.reasons, [])
})

test('未配置多模态模型时给出具体原因', () => {
  const result = evaluateWebModeAvailability({ ...readyConfig, modelKey: '', modelLabel: '' }, catalog)
  assert.equal(result.available, false)
  assert.match(result.reasons[0], /未配置多模态模型/u)
})

test('所选模型不支持多模态时不可用', () => {
  const result = evaluateWebModeAvailability({ ...readyConfig, modelKey: 'market:2' }, catalog)
  assert.equal(result.available, false)
  assert.match(result.reasons[0], /不支持多模态/u)
})

test('未选择技能不影响可用性，技能是可选增强', () => {
  const result = evaluateWebModeAvailability({ ...readyConfig, skillName: '' }, catalog)
  assert.equal(result.available, true)
  assert.deepEqual(result.reasons, [])
})

test('目录读取失败时把原因交给调用方，不误判为缺配置', () => {
  const result = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false, error: '连接超时' })
  assert.equal(result.available, false)
  assert.match(result.reasons[0], /连接超时/u)
})

test('目录仍在读取时保持未定，不提示不可用', () => {
  const result = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false })
  assert.equal(result.pending, true)
  assert.equal(result.available, true)
  assert.deepEqual(result.reasons, [])
})

test('配置项已不在本机列表中时重新提示选择', () => {
  const missingSkill = evaluateWebModeAvailability({ ...readyConfig, skillName: 'gone' }, catalog)
  assert.equal(missingSkill.available, false)
  assert.match(missingSkill.reasons[0], /不在本地技能列表中/u)
  const missingModel = evaluateWebModeAvailability({ ...readyConfig, modelKey: 'market:9' }, catalog)
  assert.equal(missingModel.available, false)
  assert.match(missingModel.reasons[0], /已不在本机模型列表中/u)
})

test('用户消息只保留用户自己的话，输入框留空时用最短提示', () => {
  assert.equal(composeWebTaskPrompt(readyConfig, ''), '/web-analyze 分析当前页面')
  assert.equal(composeWebTaskPrompt({ ...readyConfig, skillName: '' }, '   '), '分析当前页面')
  assert.equal(composeWebTaskPrompt({ ...readyConfig, skillName: '' }, '重点看订单金额'), '重点看订单金额')
})

test('输入框已带技能命令时不再重复加前缀', () => {
  // 新建会话会把技能命令预填进输入框，用户保留它继续输入时只能有一个前缀。
  assert.equal(composeWebTaskPrompt(readyConfig, '/web-analyze'), '/web-analyze 分析当前页面')
  assert.equal(composeWebTaskPrompt(readyConfig, '/web-analyze '), '/web-analyze 分析当前页面')
  assert.equal(composeWebTaskPrompt(readyConfig, '/web-analyze 重点看订单金额'), '/web-analyze 重点看订单金额')
  assert.equal(composeWebTaskPrompt(readyConfig, '/web-analyze2 重点看订单金额'), '/web-analyze /web-analyze2 重点看订单金额')
})

test('技能命令只跟随首轮问题，追问不再重复带上', () => {
  assert.equal(composeWebTaskPrompt(readyConfig, '这里的金额对吗', false), '这里的金额对吗')
  assert.equal(composeWebTaskPrompt(readyConfig, '', false), '分析当前页面')
})

test('流程与输出格式不再出现在用户消息里', () => {
  assert.doesNotMatch(composeWebTaskPrompt(readyConfig, ''), /workdsh_capture_window|【页面概要】/u)
  assert.equal(WEB_MODE_INTRO.lines.some(line => /切换到助理模式或任务模式/u.test(line)), true)
})

test('模式定义覆盖三种面板模式', () => {
  assert.equal(panelModeDefinition('assistant').label, '助理面板')
  assert.equal(panelModeDefinition('task').sessionTitle, '悬浮球会话')
  assert.equal(panelModeDefinition('web').label, '页面分析面板')
})
