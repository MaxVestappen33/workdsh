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
  assert.equal(writeDefaultPanelMode(storage, 'web'), 'web')
  assert.equal(readDefaultPanelMode(storage), 'web')
})

test('悬浮球设置页与悬浮面板使用同一组存储键', () => {
  assert.deepEqual(PANEL_MODES.map(mode => mode.value), ['assistant', 'task', 'web'])
  const storage = memoryStorage()
  writeDefaultPanelMode(storage, 'assistant')
  assert.equal(storage.getItem('workdsh.tongyun-mini.defaultPanelMode'), 'assistant')
  writeWebModeConfig(storage, { approach: 'expert', expertId: 'web-expert' })
  assert.equal(JSON.parse(storage.getItem('workdsh.tongyun-mini.webMode')).expertId, 'web-expert')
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
  const noExpert = evaluateWebModeAvailability({ ...readyConfig, skillName: '', approach: 'expert' }, catalog)
  assert.equal(noExpert.available, false)
  assert.match(noExpert.reasons[0], /未选择默认专家/u)
})

test('专家模式配置齐全时可用', () => {
  const result = evaluateWebModeAvailability(
    { ...readyConfig, skillName: '', approach: 'expert', expertId: 'web-expert' },
    catalog,
  )
  assert.equal(result.available, true)
})

test('目录读取失败或仍在读取时不误判为缺配置', () => {
  const failed = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false, error: '连接超时' })
  assert.equal(failed.available, false)
  assert.match(failed.reasons[0], /连接超时/u)
  const pending = evaluateWebModeAvailability(readyConfig, { ...catalog, loaded: false })
  assert.equal(pending.available, false)
  assert.match(pending.reasons[0], /正在读取/u)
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
