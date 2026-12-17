import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BALL_SCALE_DEFAULT, BALL_SCALE_MAX, BALL_SCALE_MIN, DEFAULT_PANEL_MODE, EMPTY_WEB_MODE_CONFIG, PANEL_MODES, clampBallScale, evaluateWebModeAvailability,
  parseWebModeConfig, readDefaultPanelMode, readWebModeConfig, writeDefaultPanelMode,
  writeWebModeConfig,
} from '../dist/settings-contract.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, value) },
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

test('悬浮球设置页与悬浮面板使用同一组存储键', () => {
  assert.deepEqual(PANEL_MODES.map(mode => mode.value), ['assistant', 'task', 'web'])
  const storage = memoryStorage()
  writeDefaultPanelMode(storage, 'assistant')
  assert.equal(storage.getItem('workdsh.tongyun-mini.defaultPanelMode'), 'assistant')
  writeWebModeConfig(storage, { skillName: 'web-analyze' })
  assert.equal(JSON.parse(storage.getItem('workdsh.tongyun-mini.webMode')).skillName, 'web-analyze')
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

test('目录读取失败时不误判为缺配置，读取中保持未定', () => {
  const failed = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false, error: '连接超时' })
  assert.equal(failed.available, false)
  assert.match(failed.reasons[0], /连接超时/u)
  const pending = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false })
  assert.equal(pending.pending, true)
  assert.equal(pending.available, true)
  assert.deepEqual(pending.reasons, [])
})

test('配置项已不在本机列表中时提示重新选择', () => {
  const missingSkill = evaluateWebModeAvailability({ ...readyConfig, skillName: 'gone' }, catalog)
  assert.match(missingSkill.reasons[0], /不在本地技能列表中/u)
  const missingModel = evaluateWebModeAvailability({ ...readyConfig, modelKey: 'market:9' }, catalog)
  assert.match(missingModel.reasons[0], /已不在本机模型列表中/u)
})

test('悬浮球比例默认 100%，范围 60–150', () => {
  assert.equal(BALL_SCALE_DEFAULT, 100)
  assert.equal(clampBallScale(undefined), 100)
  assert.equal(clampBallScale(BALL_SCALE_MIN - 10), BALL_SCALE_MIN)
  assert.equal(clampBallScale(BALL_SCALE_MAX + 30), BALL_SCALE_MAX)
  assert.equal(clampBallScale(112.4), 112)
})
