import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../dist/index.js'

const PATH = '/api/workdsh-session-delete'
const header = (id, parentSession, origin) => ({
  header: {
    id,
    createdAt: 0,
    isSeeded: false,
    ...(parentSession === undefined ? {} : { parentSession }),
    ...(origin === undefined ? {} : { origin }),
  },
})

/** 最小 Host 组合：只实现删除流程实际读取的服务。 */
async function fixture({ snapshots, live = [], visible, enterprise = false }) {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-recycle-host-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const root = join(home, 'sessions')
  const visibleOf = visible ?? ((id) => existsSync(join(root, 'project-a', id)))
  const rows = new Map(snapshots.map((entry) => [entry.header.id, entry]))
  const calls = { unpin: [], unarchive: [], audit: [] }
  const routes = new Map()
  // 模拟官方运行时：打开过的会话 Agent 常驻 live，官方 AgentHandle 才是唯一释放能力。
  const liveIds = new Set(live)
  const runningIds = new Set()
  const disposed = []
  const makeHandle = (id) => ({
    dispose: async () => {
      disposed.push(id)
      liveIds.delete(id)
      runningIds.delete(id)
    },
  })
  const agents = {
    create: async (options) => makeHandle(options.sessionId),
    resume: async (options) => makeHandle(options.resumeSessionId),
    get: (id) => (liveIds.has(id) ? { id, status: runningIds.has(id) ? 'running' : 'idle' } : undefined),
  }
  const services = {
    workdshIdentity: {
      resolve: async () => ({ principalId: 'principal', organizationId: 'org', requestId: 'request' }),
      profile: () => ({ organization: { kind: enterprise ? 'team' : 'personal' } }),
    },
    sessionPersistence: {
      stat: async (id) => rows.has(id) && visibleOf(id) ? rows.get(id) : undefined,
      list: async () => [...rows.values()],
      open: async (id) => ({
        header: rows.get(id).header,
        close: async () => undefined,
      }),
    },
    sessions: { get: (id) => liveIds.has(id) ? { id } : undefined },
    agents,
    workspaceRegistry: {
      unpinSession: async (id) => { calls.unpin.push(id) },
      unarchiveSession: async (id) => { calls.unarchive.push(id) },
    },
    workdshAudit: { append: async (event) => { calls.audit.push(event) } },
  }
  const ctx = {
    connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => undefined } } },
    effect: (callback) => callback(),
    provide: () => undefined,
    get: (name) => services[name],
    inject: (names, callback) => {
      if (names.every((name) => services[name] !== undefined)) callback(ctx)
    },
    logger: { warn: () => undefined },
  }
  apply(ctx)
  const write = async (id) => {
    const directory = join(root, 'project-a', id)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'session.v4.jsonl.zstd'), id)
  }
  for (const id of rows.keys()) await write(id)
  return {
    home,
    root,
    routes,
    calls,
    liveIds,
    disposed,
    write,
    /** 走插件包装后的官方入口激活会话，让插件留存官方 AgentHandle。 */
    activate: async (id, { running = false } = {}) => {
      liveIds.add(id)
      if (running) runningIds.add(id)
      await agents.resume({ resumeSessionId: id })
    },
    async close() {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      await rm(home, { recursive: true, force: true })
    },
  }
}

const post = (sessionId) => new Request(`http://127.0.0.1${PATH}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionId }),
})

test('删除主会话时级联子智能体会话，分叉会话保留', async () => {
  const app = await fixture({
    snapshots: [header('root'), header('child', 'root', 'subagent'), header('fork', 'root')],
  })
  try {
    const response = await app.routes.get(PATH).fetch(post('root'))
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.deepEqual(body.subagents, ['child'])
    assert.equal(body.deleted, true)
    assert.equal(body.bytes, 'root'.length + 'child'.length)
    assert.deepEqual(await readdir(join(app.root, 'project-a')), ['fork'])
    assert.deepEqual(app.calls.unpin, ['root', 'child'])
    assert.deepEqual(app.calls.unarchive, ['root', 'child'])
    assert.equal(app.calls.audit[0].action, 'session.delete')
    assert.equal(app.calls.audit[0].references.subagents, '1')
    assert.equal(existsSync(join(app.home, '.workdsh-trash')), true)
    assert.deepEqual(await readdir(join(app.home, '.workdsh-trash')), [])
  } finally {
    await app.close()
  }
})

test('空闲但已打开过的会话先释放官方 Agent，再删除磁盘与列表', async () => {
  const app = await fixture({ snapshots: [header('root')] })
  try {
    await app.activate('root')
    assert.equal(app.liveIds.has('root'), true)
    const response = await app.routes.get(PATH).fetch(post('root'))
    assert.equal(response.status, 200)
    assert.deepEqual(app.disposed, ['root'])
    assert.equal(app.liveIds.has('root'), false)
    assert.deepEqual(await readdir(join(app.root, 'project-a')), [])
  } finally {
    await app.close()
  }
})

test('级联删除时同样释放仍在 live 的子智能体会话', async () => {
  const app = await fixture({
    snapshots: [header('root'), header('child', 'root', 'subagent')],
  })
  try {
    await app.activate('root')
    await app.activate('child')
    const response = await app.routes.get(PATH).fetch(post('root'))
    assert.equal(response.status, 200)
    assert.deepEqual([...app.disposed].sort(), ['child', 'root'])
    assert.deepEqual(await readdir(join(app.root, 'project-a')), [])
  } finally {
    await app.close()
  }
})

test('正在运行的会话拒绝删除且磁盘保持原样', async () => {
  const app = await fixture({ snapshots: [header('root')] })
  try {
    await app.activate('root', { running: true })
    const response = await app.routes.get(PATH).fetch(post('root'))
    assert.equal(response.status, 409)
    assert.equal((await response.json()).error.code, 'session/running')
    assert.deepEqual(app.disposed, [])
    assert.deepEqual(await readdir(join(app.root, 'project-a')), ['root'])
  } finally {
    await app.close()
  }
})

test('拿不到官方 AgentHandle 的 live 会话退回使用中拒绝', async () => {
  const app = await fixture({ snapshots: [header('root')], live: ['root'] })
  try {
    const response = await app.routes.get(PATH).fetch(post('root'))
    assert.equal(response.status, 409)
    assert.equal((await response.json()).error.code, 'session/live')
    assert.deepEqual(app.disposed, [])
    assert.deepEqual(await readdir(join(app.root, 'project-a')), ['root'])
  } finally {
    await app.close()
  }
})

test('删除后会话服务仍可见时整批回滚', async () => {
  const app = await fixture({ snapshots: [header('root')], visible: () => true })
  try {
    const response = await app.routes.get(PATH).fetch(post('root'))
    assert.equal(response.status, 500)
    assert.equal((await response.json()).error.code, 'session/delete-failed')
    assert.equal(existsSync(join(app.root, 'project-a', 'root')), true)
    assert.deepEqual(await readdir(join(app.home, '.workdsh-trash')), [])
  } finally {
    await app.close()
  }
})

test('确认弹窗读取个人/企业模式', async () => {
  const personal = await fixture({ snapshots: [] })
  const team = await fixture({ snapshots: [], enterprise: true })
  try {
    const read = async (app) => (await app.routes.get(PATH).fetch(new Request(`http://127.0.0.1${PATH}?mode=1`))).json()
    assert.deepEqual(await read(personal), { enterprise: false })
    assert.deepEqual(await read(team), { enterprise: true })
  } finally {
    await personal.close()
    await team.close()
  }
})
