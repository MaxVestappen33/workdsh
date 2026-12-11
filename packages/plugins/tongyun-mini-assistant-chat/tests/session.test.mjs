import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ASSISTANT_SESSION_TITLE,
  assistantTitleMismatch,
  ensureAssistantSessionWith,
  findAssistantSession,
  mainViewSessionId,
} from '../dist/session.js'

const snapshot = (phase, sessions) => ({
  phase,
  ids: sessions.map(([id]) => id),
  byId: Object.fromEntries(sessions),
})

/** 最小端口：只记录复用状态机实际读取与写入的行为。 */
function makePort(options = {}) {
  const state = {
    stored: options.stored ?? null,
    named: options.named ?? false,
    refreshed: 0,
    opened: [],
    created: 0,
  }
  let current = options.snapshot ?? snapshot('ready', [])
  const port = {
    refresh: async () => {
      state.refreshed += 1
      if (options.onRefresh) current = options.onRefresh(state.refreshed, current) ?? current
    },
    snapshot: () => current,
    open: async (sessionId, forceRename) => {
      state.opened.push({ sessionId, forceRename })
      return options.open ? options.open(sessionId, forceRename, state) : true
    },
    create: async () => {
      state.created += 1
      return options.create ? options.create(state) : 'created-1'
    },
    getStored: () => state.stored,
    setStored: (sessionId) => { state.stored = sessionId },
    clearStored: () => { state.stored = null },
    isNamed: () => state.named,
    clearNamed: () => { state.named = false },
    sleep: async () => {},
  }
  return { port, state }
}

test('按标题找回时同时识别 title 与 displayTitle', () => {
  const byTitle = snapshot('ready', [['a', { title: ASSISTANT_SESSION_TITLE }]])
  const byDisplay = snapshot('ready', [['b', { displayTitle: ASSISTANT_SESSION_TITLE }]])
  assert.equal(findAssistantSession(byTitle), 'a')
  assert.equal(findAssistantSession(byDisplay), 'b')
  assert.equal(findAssistantSession(snapshot('ready', [['c', { title: '其他会话' }]])), undefined)
})

test('优先复用已保存的会话，不新建', async () => {
  const { port, state } = makePort({
    stored: 'kept',
    named: true,
    snapshot: snapshot('ready', [['kept', { title: '旧标题' }]]),
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  // 标题被自动生成覆盖过，复用时要补写一次固定名称。
  assert.deepEqual(state.opened, [{ sessionId: 'kept', forceRename: true }])
  assert.equal(state.created, 0)
  assert.equal(state.stored, 'kept')
  assert.equal(state.refreshed, 1)
})

test('遗留的普通会话 id 不被改名占用，改为新建独立的悬浮球会话', async () => {
  const { port, state } = makePort({
    stored: 'legacy',
    named: false,
    snapshot: snapshot('ready', [['legacy', { title: '普通会话' }]]),
    create: () => 'fresh',
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'fresh', forceRename: true }])
  assert.equal(state.created, 1)
  assert.equal(state.stored, 'fresh')
})

test('已保存会话标题正确时不再重复改名', async () => {
  const { port, state } = makePort({
    stored: 'kept',
    snapshot: snapshot('ready', [['kept', { title: ASSISTANT_SESSION_TITLE }]]),
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'kept', forceRename: false }])
  assert.equal(state.created, 0)
})

test('保存的会话不存在时按标题找回并写回存储', async () => {
  const { port, state } = makePort({
    stored: 'deleted',
    snapshot: snapshot('ready', [['titled', { displayTitle: ASSISTANT_SESSION_TITLE }]]),
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'titled', forceRename: false }])
  assert.equal(state.created, 0)
  assert.equal(state.stored, 'titled')
})

test('会话被删除后自动新建并强制写入标题', async () => {
  const { port, state } = makePort({
    stored: 'deleted',
    named: true,
    snapshot: snapshot('ready', []),
    create: () => 'fresh',
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'fresh', forceRename: true }])
  assert.equal(state.created, 1)
  assert.equal(state.stored, 'fresh')
  assert.equal(state.named, false)
})

test('保存的会话引用失效时清掉记录并在下次尝试中重建', async () => {
  let attempts = 0
  const { port, state } = makePort({
    stored: 'stale',
    named: true,
    snapshot: snapshot('ready', [['stale', { title: '旧标题' }]]),
    open: () => {
      attempts += 1
      // 第一次打开旧引用失败，之后重建出来的会话可以打开。
      return attempts > 1
    },
    create: () => 'rebuilt',
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.equal(state.created, 1)
  assert.equal(state.stored, 'rebuilt')
  assert.equal(state.named, false)
  assert.deepEqual(state.opened, [
    { sessionId: 'stale', forceRename: true },
    { sessionId: 'rebuilt', forceRename: true },
  ])
})

test('Host 预热期间按节奏重试，就绪后复用已有会话', async () => {
  const { port, state } = makePort({
    snapshot: snapshot('loading', []),
    onRefresh: (refreshed) => (refreshed >= 3
      ? snapshot('ready', [['warm', { title: ASSISTANT_SESSION_TITLE }]])
      : snapshot('loading', [])),
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.equal(state.refreshed, 3)
  assert.deepEqual(state.opened, [{ sessionId: 'warm', forceRename: false }])
})

test('无法创建也不抛错，用尽次数后返回 false', async () => {
  const { port, state } = makePort({
    snapshot: snapshot('ready', []),
    create: () => undefined,
  })
  assert.equal(await ensureAssistantSessionWith(port, 3), false)
  assert.equal(state.refreshed, 3)
  assert.equal(state.created, 3)
  assert.equal(state.stored, null)
})

test('会话控制器仍不可用时等待重试而不报错', async () => {
  const { port, state } = makePort({ snapshot: snapshot('loading', []) })
  assert.equal(await ensureAssistantSessionWith(port, 2), false)
  assert.equal(state.refreshed, 2)
  assert.equal(state.opened.length, 0)
})

test('识别当前主视图绑定的会话', () => {
  const snap = snapshot('ready', [
    ['blank', { title: '新会话', retainedBy: { mainView: 0 } }],
    ['bound', { title: ASSISTANT_SESSION_TITLE, retainedBy: { mainView: 1 } }],
  ])
  assert.equal(mainViewSessionId(snap), 'bound')
  assert.equal(mainViewSessionId(snapshot('ready', [['idle', { title: '其他' }]])), undefined)
})

test('标题与固定名称不一致时需要补写', () => {
  const snap = snapshot('ready', [
    ['auto', { title: '你好' }],
    ['display', { displayTitle: ASSISTANT_SESSION_TITLE }],
    ['titled', { title: ASSISTANT_SESSION_TITLE }],
  ])
  assert.equal(assistantTitleMismatch(snap, 'auto'), true)
  // 只有 displayTitle 命中时真实标题仍不是固定名称，需要补写。
  assert.equal(assistantTitleMismatch(snap, 'display'), true)
  assert.equal(assistantTitleMismatch(snap, 'titled'), false)
})
