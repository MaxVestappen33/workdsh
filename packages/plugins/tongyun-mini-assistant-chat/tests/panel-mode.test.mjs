import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_PANEL_MODE, EMPTY_WEB_MODE_CONFIG, evaluateWebModeAvailability, namedKeyFor,
  panelModeDefinition, parseWebModeConfig, readDefaultPanelMode, readWebModeConfig,
  sessionKeyFor, webSkillDraft, writeDefaultPanelMode, writeWebModeConfig,
} from '../dist/panel-mode.js'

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
  experts: [{ id: 'web-expert', label: '页面分析专家' }],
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

test('默认面板模式缺省为任务面板，非法值回退默认', () => {
  const storage = memoryStorage()
  assert.equal(readDefaultPanelMode(storage), DEFAULT_PANEL_MODE)
  storage.setItem('workdsh.tongyun-mini.defaultPanelMode', 'unknown')
  assert.equal(readDefaultPanelMode(storage), DEFAULT_PANEL_MODE)
  assert.equal(writeDefaultPanelMode(storage, 'assistant'), 'assistant')
  assert.equal(readDefaultPanelMode(storage), 'assistant')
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
    approach: 'expert', expertId: 'web-expert', expertName: '页面分析专家', modelKey: 'market:1',
  })
  assert.equal(written.approach, 'expert')
  assert.deepEqual(readWebModeConfig(storage), written)
  storage.setItem('workdsh.tongyun-mini.webMode', '{not json')
  assert.deepEqual(readWebModeConfig(storage), EMPTY_WEB_MODE_CONFIG)
  storage.setItem('workdsh.tongyun-mini.webMode', '[]')
  assert.deepEqual(readWebModeConfig(storage), EMPTY_WEB_MODE_CONFIG)
  assert.deepEqual(parseWebModeConfig({ approach: 'whatever', skillName: 7 }), EMPTY_WEB_MODE_CONFIG)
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

test('未选择默认技能或默认专家时分别给出原因', () => {
  const noSkill = evaluateWebModeAvailability({ ...readyConfig, skillName: '' }, catalog)
  assert.equal(noSkill.available, false)
  assert.match(noSkill.reasons[0], /未选择默认技能/u)

  const noExpert = evaluateWebModeAvailability(
    { ...readyConfig, skillName: '', approach: 'expert' },
    catalog,
  )
  assert.equal(noExpert.available, false)
  assert.match(noExpert.reasons[0], /未选择默认专家/u)
})

test('专家模式配置齐全时可用，且忽略技能字段', () => {
  const result = evaluateWebModeAvailability(
    { ...readyConfig, skillName: '', approach: 'expert', expertId: 'web-expert' },
    catalog,
  )
  assert.equal(result.available, true)
})

test('目录读取失败时把原因交给调用方，不误判为缺配置', () => {
  const result = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false, error: '连接超时' })
  assert.equal(result.available, false)
  assert.match(result.reasons[0], /连接超时/u)
})

test('目录仍在读取时给出等待提示', () => {
  const result = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false })
  assert.equal(result.available, false)
  assert.match(result.reasons[0], /正在读取/u)
})

test('配置项已不在本机列表中时重新提示选择', () => {
  const missingSkill = evaluateWebModeAvailability({ ...readyConfig, skillName: 'gone' }, catalog)
  assert.equal(missingSkill.available, false)
  assert.match(missingSkill.reasons[0], /不在本地技能列表中/u)
  const missingModel = evaluateWebModeAvailability({ ...readyConfig, modelKey: 'market:9' }, catalog)
  assert.equal(missingModel.available, false)
  assert.match(missingModel.reasons[0], /已不在本机模型列表中/u)
})

test('页面分析模式把默认技能预填为斜杠指令', () => {
  assert.equal(webSkillDraft(readyConfig), '/web-analyze ')
  assert.equal(webSkillDraft({ ...readyConfig, skillName: '' }), '')
  assert.equal(webSkillDraft({ ...readyConfig, approach: 'expert', expertId: 'web-expert' }), '')
})

test('模式定义覆盖三种面板模式', () => {
  assert.equal(panelModeDefinition('assistant').label, '助理面板')
  assert.equal(panelModeDefinition('task').sessionTitle, '悬浮球会话')
  assert.equal(panelModeDefinition('web').label, '页面分析助手')
})
