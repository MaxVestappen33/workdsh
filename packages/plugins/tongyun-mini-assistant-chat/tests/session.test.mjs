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

test('优先复用已保存的会话，不新建也不改名', async () => {
  const { port, state } = makePort({
    stored: 'kept',
    snapshot: snapshot('ready', [['kept', { title: '你好' }]]),
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'kept', forceRename: false }])
  assert.equal(state.created, 0)
  assert.equal(state.stored, 'kept')
  assert.equal(state.refreshed, 1)
})

test('已保存会话被判定不可复用（如不在悬浮球工作区）时新建', async () => {
  const { port, state } = makePort({
    stored: 'legacy',
    snapshot: snapshot('ready', [['legacy', { title: '普通会话' }]]),
    create: () => 'fresh',
  })
  port.isReusable = () => false
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'fresh', forceRename: true }])
  assert.equal(state.created, 1)
  assert.equal(state.stored, 'fresh')
})

test('保存的会话不存在时直接新建，不再按标题找回', async () => {
  const { port, state } = makePort({
    stored: 'deleted',
    snapshot: snapshot('ready', [['titled', { displayTitle: ASSISTANT_SESSION_TITLE }]]),
    create: () => 'created-1',
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.deepEqual(state.opened, [{ sessionId: 'created-1', forceRename: true }])
  assert.equal(state.created, 1)
  assert.equal(state.stored, 'created-1')
})

test('会话被删除后自动新建并写回存储', async () => {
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
    { sessionId: 'stale', forceRename: false },
    { sessionId: 'rebuilt', forceRename: true },
  ])
})

test('Host 预热期间按节奏重试，就绪后新建会话', async () => {
  const { port, state } = makePort({
    snapshot: snapshot('loading', []),
    onRefresh: (refreshed) => (refreshed >= 3 ? snapshot('ready', []) : snapshot('loading', [])),
    create: () => 'warm',
  })
  assert.equal(await ensureAssistantSessionWith(port), true)
  assert.equal(state.refreshed, 3)
  assert.deepEqual(state.opened, [{ sessionId: 'warm', forceRename: true }])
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
