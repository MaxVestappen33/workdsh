import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../dist/index.js'
import {
  checkboxEnabled,
  chromeUserDataDirs,
  findRemoteDebuggingCheckbox,
  isRemoteDebuggingCheckbox,
  parseDevToolsActivePort,
  parseUserDataDirArg,
} from '../dist/chrome-debug.js'
import {
  extractStateText,
  nativeIdFromWindowId,
  summarizeElements,
} from '../dist/cua.js'
import { classifyAction } from '../dist/policy.js'

const CHROME_WINDOW = {
  window_id: 19824,
  pid: 48468,
  app_name: 'Google Chrome',
  title: '工作驾驶舱',
  bounds: { x: 22, y: 55, width: 1671, height: 1084 },
}

function cuaSuccess(structuredContent, text = '') {
  return {
    isError: false,
    content: [{ type: 'text', text }],
    value: {
      content: [{ type: 'text', text }],
      structuredContent,
    },
  }
}

function createHarness({ cuaRoutes = {}, fetchRoutes = {} } = {}) {
  const tools = new Map()
  const calls = []
  const images = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
      async execute(input) {
        calls.push({ name: input.name, arguments: input.arguments })
        const route = cuaRoutes[input.name]
        if (route === undefined) throw new Error(`unexpected CUA tool ${input.name}`)
        const result = typeof route === 'function' ? route(input.arguments, calls) : route
        if (result instanceof Error) throw result
        return result
      },
    },
    attachments: {
      async saveImage(input) {
        images.push(input)
        return { id: `img-${images.length}`, mediaType: input.mediaType, name: input.name, width: 1000, height: 800 }
      },
    },
  }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${new URL(String(url)).pathname}`
    const route = fetchRoutes[key]
    if (route === undefined) throw new Error(`unexpected fetch ${key}`)
    const body = typeof route === 'function' ? route(init, url) : route
    return {
      status: body.status ?? 200,
      async json() {
        return body.json ?? body
      },
    }
  }
  return {
    ctx,
    tools,
    calls,
    images,
    restore() {
      globalThis.fetch = originalFetch
    },
  }
}

function execContext(overrides = {}) {
  return {
    callId: 'call-1',
    rootCallId: 'root-1',
    token: Symbol('token'),
    agent: { id: 'session-web', session: { id: 'session-web' } },
    signal: new AbortController().signal,
    ...overrides,
  }
}

const DEFAULT_FETCH = {
  'GET /windows': {
    ok: true,
    windows: [{ id: 'window:19824:0', title: '工作驾驶舱', app: 'Google Chrome', focused: true }],
    activeApp: 'Google Chrome',
    likelyTarget: { id: 'window:19824:0', title: '工作驾驶舱', app: 'Google Chrome' },
  },
  'POST /capture': {
    ok: true,
    result: {
      window: { id: 'window:19824:0', title: '工作驾驶舱', app: 'Google Chrome' },
      width: 1000,
      height: 800,
      png: Buffer.from('fake-png').toString('base64'),
    },
  },
  'POST /confirm': { ok: true, approved: true },
}

function withEndpoint(fn) {
  const previousUrl = process.env.WORKDSH_PAGE_CAPTURE_URL
  const previousToken = process.env.WORKDSH_PAGE_CAPTURE_TOKEN
  const previousSessions = process.env.WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE
  const dir = mkdtempSync(join(tmpdir(), 'page-capture-test-'))
  const sessionsFile = join(dir, 'sessions.json')
  writeFileSync(sessionsFile, JSON.stringify(['session-web']), 'utf8')
  process.env.WORKDSH_PAGE_CAPTURE_URL = 'http://127.0.0.1:43210'
  process.env.WORKDSH_PAGE_CAPTURE_TOKEN = 'test-token'
  process.env.WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE = sessionsFile
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      rmSync(dir, { recursive: true, force: true })
      if (previousUrl === undefined) delete process.env.WORKDSH_PAGE_CAPTURE_URL
      else process.env.WORKDSH_PAGE_CAPTURE_URL = previousUrl
      if (previousToken === undefined) delete process.env.WORKDSH_PAGE_CAPTURE_TOKEN
      else process.env.WORKDSH_PAGE_CAPTURE_TOKEN = previousToken
      if (previousSessions === undefined) delete process.env.WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE
      else process.env.WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE = previousSessions
    })
}

test('nativeIdFromWindowId extracts desktopCapturer native ids', () => {
  assert.equal(nativeIdFromWindowId('window:19824:0'), '19824')
  assert.equal(nativeIdFromWindowId('window:42'), '42')
  assert.equal(nativeIdFromWindowId(' 777 '), '777')
})

test('parseDevToolsActivePort parses valid files and rejects invalid ones', () => {
  assert.deepEqual(parseDevToolsActivePort('9222\n/devtools/browser/abc\n', '/tmp/port'), {
    port: 9222,
    websocketPath: '/devtools/browser/abc',
    portFile: '/tmp/port',
  })
  assert.equal(parseDevToolsActivePort('not-a-port\n/ws'), undefined)
  assert.equal(parseDevToolsActivePort('70000\n/ws'), undefined)
})

test('parseUserDataDirArg handles quoted and unquoted custom profile paths', () => {
  assert.equal(parseUserDataDirArg('chrome --user-data-dir=/tmp/cua-profile --no-first-run'), '/tmp/cua-profile')
  assert.equal(parseUserDataDirArg('chrome --user-data-dir="/tmp/with space"'), '/tmp/with space')
  assert.equal(parseUserDataDirArg('chrome --user-data-dir \'/tmp/quoted\''), '/tmp/quoted')
  assert.equal(parseUserDataDirArg('chrome about:blank'), undefined)
})

test('chromeUserDataDirs orders custom profile first and covers mac/windows defaults', () => {
  const mac = chromeUserDataDirs({
    platform: 'darwin',
    home: '/Users/test',
    env: {},
    appName: 'Google Chrome',
    commandLine: 'Google Chrome --user-data-dir=/tmp/custom',
  })
  assert.equal(mac[0], '/tmp/custom')
  assert.ok(mac.includes('/Users/test/Library/Application Support/Google/Chrome'))
  const win = chromeUserDataDirs({
    platform: 'win32',
    home: 'C:\\Users\\test',
    env: { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' },
    appName: 'Google Chrome',
  })
  assert.ok(win.includes('C:\\Users\\test\\AppData\\Local\\Google\\Chrome\\User Data'))
})

test('remote debugging checkbox matching works for English and Chinese labels', () => {
  const english = { role: 'AXCheckBox', label: 'Allow remote debugging for this browser instance', value: '0' }
  const chinese = { role: 'AXCheckBox', label: '允许远程调试此浏览器实例', value: '1' }
  assert.equal(isRemoteDebuggingCheckbox(english), true)
  assert.equal(isRemoteDebuggingCheckbox(chinese), true)
  assert.equal(findRemoteDebuggingCheckbox([{ role: 'AXStaticText', label: 'x' }, english]), english)
  const only = { role: 'AXCheckBox', label: '其它选项', value: '0' }
  assert.equal(findRemoteDebuggingCheckbox([only]), only)
  assert.equal(findRemoteDebuggingCheckbox([]), undefined)
  assert.equal(checkboxEnabled(chinese), true)
  assert.equal(checkboxEnabled(english), false)
  assert.equal(checkboxEnabled({ role: 'AXCheckBox', selected: true }), true)
})

test('element summarization truncates long text and extraction dedupes repeated lines', () => {
  const elements = [
    { element_token: 't1', role: 'AXStaticText', value: '技能1 - 描述1' },
    { element_token: 't2', role: 'AXStaticText', value: '技能1 - 描述1' },
    { element_token: 't3', role: 'AXStaticText', value: '技能2 - 描述2' },
  ]
  assert.equal(extractStateText({ elements }), '技能1 - 描述1\n技能2 - 描述2')
  const summarized = summarizeElements([{ role: 'AXStaticText', label: 'x'.repeat(30) }], 10)
  assert.equal(summarized[0].label.length, 10)
})

test('workdsh_snapshot_window resolves window, retries Chrome AX and returns clean image', async () => {
  let stateReads = 0
  const harness = createHarness({
    fetchRoutes: DEFAULT_FETCH,
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({ windows: [CHROME_WINDOW] }),
      'cua_driver_native__get_window_state': () => {
        stateReads += 1
        if (stateReads === 1) {
          return cuaSuccess({ snapshot_id: 's1', window_title: '工作驾驶舱', elements: [{ role: 'AXButton', label: '新标签页' }] })
        }
        return cuaSuccess({
          snapshot_id: 's2',
          window_title: '工作驾驶舱',
          window_bounds: { x: 0, y: 40, width: 1000, height: 700 },
          elements_complete: false,
          elements: [
            {
              element_token: 'e1',
              element_index: 1,
              role: 'AXWebArea',
              label: '工作驾驶舱',
              actions: ['AXPress', 'Name:获取, App 内购买\nTarget:0xdeadbeef\nSelector:click'],
              frame: { x: 10, y: 60, w: 900, h: 650 },
            },
            {
              element_token: 'e2',
              element_index: 2,
              role: 'AXStaticText',
              value: '共 12 个技能',
              frame: { x: 20, y: 70, w: 200, h: 20 },
            },
            {
              element_index: 3,
              role: 'AXMenuItem',
              label: '隐藏App Store',
              frame: { x: 0, y: 0, w: 100, h: 20 },
            },
          ],
        })
      },
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      assert.ok(harness.tools.has('workdsh_snapshot_window'))
      const tool = harness.tools.get('workdsh_snapshot_window')
      const result = await tool.execute({ window_id: 'window:19824:0' }, execContext())
      assert.equal(stateReads, 2, 'Chromium snapshot should retry when AXWebArea is missing')
      assert.equal(harness.images.length, 1)
      assert.match(result.text, /snapshot_id s2/u)
      assert.match(result.text, /\[2\] AXStaticText token=e2 value="共 12 个技能"/u)
      assert.match(result.text, /\[1\] AXWebArea token=e1 label="工作驾驶舱" actions=AXPress/u)
      assert.doesNotMatch(result.text, /Target:0x/u)
      assert.doesNotMatch(result.text, /隐藏App Store/u)
      const payload = JSON.parse(result.snapshot_json)
      assert.equal(payload.window.cua_window_id, 19824)
      assert.equal(payload.snapshot_id, 's2')
      assert.equal(payload.elements.length, 3)
      assert.equal(payload.elements_complete, false)
      assert.equal(payload.image.width, 1000)
      assert.ok(result.image_json !== undefined)
    })
  } finally {
    harness.restore()
  }
})

test('workdsh_click validates targets and forwards element tokens to CUA', async () => {
  const harness = createHarness({
    fetchRoutes: DEFAULT_FETCH,
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({ windows: [CHROME_WINDOW] }),
      'cua_driver_native__click': cuaSuccess({ delivery: 'background', effect: 'confirmed', route: 'accessibility' }, 'clicked'),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const click = harness.tools.get('workdsh_click')
      await assert.rejects(
        () => click.execute({ window_id: 'window:19824:0', intent: '点击菜单' }, execContext()),
        /element_token、element_index 或 x\/y/u,
      )
      await assert.rejects(
        () => click.execute({ window_id: 'window:19824:0', element_index: 2, intent: '点击菜单' }, execContext()),
        /snapshot_id/u,
      )
      const result = await click.execute({
        window_id: 'window:19824:0',
        snapshot_id: 's2',
        element_token: 'e1',
        intent: '点击左侧技能菜单',
      }, execContext())
      assert.match(result.text, /clicked/u)
      const call = harness.calls.find(item => item.name === 'cua_driver_native__click')
      assert.deepEqual(call.arguments, {
        pid: 48468,
        window_id: 19824,
        delivery_mode: 'background',
        snapshot_id: 's2',
        element_token: 'e1',
        action: 'press',
      })
      // 没有 AXPress 的静态文本（如分页数字）回退为元素中心的像素点击。
      harness.calls.length = 0
      const fallback = await click.execute({
        window_id: 'window:19824:0',
        snapshot_id: 's2',
        element_token: 'e2',
        intent: '点击第 2 页',
      }, execContext())
      assert.match(fallback.text, /clicked/u)
      const fallbackCall = harness.calls.find(item => item.name === 'cua_driver_native__click')
      assert.deepEqual(fallbackCall.arguments, {
        pid: 48468,
        window_id: 19824,
        delivery_mode: 'background',
        x: 120,
        y: 40,
      })
      await click.execute({
        window_id: 'window:19824:0',
        x: 120,
        y: 80,
        button: 'left',
        intent: '点击翻页',
      }, execContext())
      const pixelCall = harness.calls.filter(item => item.name === 'cua_driver_native__click').at(-1)
      assert.equal(pixelCall.arguments.x, 120)
      assert.equal(pixelCall.arguments.y, 80)
    })
  } finally {
    harness.restore()
  }
})

test('workdsh_extract_page returns deduped visible text', async () => {
  const harness = createHarness({
    fetchRoutes: DEFAULT_FETCH,
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({ windows: [CHROME_WINDOW] }),
      'cua_driver_native__get_window_state': cuaSuccess({
        snapshot_id: 's3',
        window_title: '工作驾驶舱',
        elements: [
          { role: 'AXWebArea' },
          { role: 'AXStaticText', value: '共 12 个技能' },
          { role: 'AXStaticText', value: '技能1 - 描述1' },
        ],
      }),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const tool = harness.tools.get('workdsh_extract_page')
      const result = await tool.execute({ window_id: 'window:19824:0' }, execContext())
      assert.match(result.text, /共 12 个技能/u)
      assert.match(result.text, /技能1 - 描述1/u)
    })
  } finally {
    harness.restore()
  }
})

test('workdsh_prepare_chrome_debug toggles Chinese Chrome checkbox and closes temp tab', async () => {
  let checkboxClicks = 0
  let enabled = false
  const harness = createHarness({
    fetchRoutes: DEFAULT_FETCH,
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({ windows: [CHROME_WINDOW] }),
      'cua_driver_native__bring_to_front': cuaSuccess({}),
      'cua_driver_native__hotkey': cuaSuccess({}),
      'cua_driver_native__type_text': cuaSuccess({}),
      'cua_driver_native__press_key': cuaSuccess({}),
      'cua_driver_native__click': () => {
        checkboxClicks += 1
        enabled = true
        return cuaSuccess({ effect: 'confirmed' })
      },
      'cua_driver_native__get_window_state': () => cuaSuccess({
        snapshot_id: enabled ? 's-enabled' : 's-disabled',
        window_title: 'chrome://inspect',
        elements: [
          { role: 'AXWebArea' },
          { element_token: 'cb', role: 'AXCheckBox', label: 'Allow remote debugging for this browser instance', value: enabled ? '1' : '0' },
        ],
      }),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const tool = harness.tools.get('workdsh_prepare_chrome_debug')
      const result = await tool.execute({ window_id: 'window:19824:0' }, execContext())
      assert.equal(checkboxClicks, 1)
      const parsed = JSON.parse(result.result_json)
      assert.equal(parsed.enabled, true)
      assert.equal(parsed.alreadyEnabled, false)
      assert.equal(parsed.tabClosed, true)
      assert.match(result.text, /Remote debugging enabled/u)
      const hotkeys = harness.calls
        .filter(item => item.name === 'cua_driver_native__hotkey')
        .map(item => item.arguments.keys.join('+'))
      assert.deepEqual(hotkeys.slice(0, 3), ['cmd+t', 'cmd+l', 'cmd+a'])
      assert.equal(hotkeys.at(-1), 'cmd+w')
      const typeCall = harness.calls.find(item => item.name === 'cua_driver_native__type_text')
      assert.equal(typeCall.arguments.text, 'chrome://inspect/#remote-debugging')
    })
  } finally {
    harness.restore()
  }
})

test('workdsh_prepare_chrome_debug rejects non-Chromium windows', async () => {
  const harness = createHarness({
    fetchRoutes: {
      ...DEFAULT_FETCH,
      'GET /windows': {
        ok: true,
        windows: [{ id: 'window:333:0', title: 'cua-test2.txt', app: 'TextEdit' }],
      },
    },
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({
        windows: [{ window_id: 333, pid: 444, app_name: 'TextEdit', title: 'cua-test2.txt' }],
      }),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const tool = harness.tools.get('workdsh_prepare_chrome_debug')
      await assert.rejects(
        () => tool.execute({ window_id: 'window:333:0' }, execContext()),
        /不是 Chrome\/Chromium 浏览器/u,
      )
    })
  } finally {
    harness.restore()
  }
})

test('write actions require carrier confirmation and deny stops execution', async () => {
  let confirmCalls = 0
  const harness = createHarness({
    fetchRoutes: {
      ...DEFAULT_FETCH,
      'POST /confirm': () => {
        confirmCalls += 1
        return { ok: true, approved: false }
      },
    },
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({ windows: [CHROME_WINDOW] }),
      'cua_driver_native__click': cuaSuccess({ effect: 'confirmed' }),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const click = harness.tools.get('workdsh_click')
      await assert.rejects(
        () => click.execute({
          window_id: 'window:19824:0',
          x: 10,
          y: 20,
          intent: '删除当前技能',
        }, execContext()),
        /用户拒绝/u,
      )
      assert.equal(confirmCalls, 1)
      assert.equal(harness.calls.filter(item => item.name === 'cua_driver_native__click').length, 0)
    })
  } finally {
    harness.restore()
  }
})

test('unified page tools reject sessions outside the page analysis panel', async () => {
  const harness = createHarness({
    fetchRoutes: DEFAULT_FETCH,
    cuaRoutes: {
      'cua_driver_native__list_windows': cuaSuccess({ windows: [CHROME_WINDOW] }),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const tool = harness.tools.get('workdsh_snapshot_window')
      await assert.rejects(
        () => tool.execute({ window_id: 'window:19824:0' }, execContext({
          agent: { id: 'session-other', session: { id: 'session-other' } },
        })),
        /页面分析面板/u,
      )
    })
  } finally {
    harness.restore()
  }
})

test('workdsh_snapshot_window restarts an ended CUA session and retries', async () => {
  let listCalls = 0
  let startCalls = 0
  const harness = createHarness({
    fetchRoutes: DEFAULT_FETCH,
    cuaRoutes: {
      'cua_driver_native__start_session': () => {
        startCalls += 1
        return cuaSuccess({ session: 'implicit' })
      },
      'cua_driver_native__list_windows': () => {
        listCalls += 1
        if (listCalls === 1) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'this session has ended; call start_session explicitly to reuse its label' }],
            error: { message: 'this session has ended; call start_session explicitly to reuse its label' },
            value: { content: [], structuredContent: {} },
          }
        }
        return cuaSuccess({ windows: [CHROME_WINDOW] })
      },
      'cua_driver_native__get_window_state': cuaSuccess({
        snapshot_id: 's-retry',
        window_title: '工作驾驶舱',
        elements: [{ role: 'AXWebArea', label: '工作驾驶舱' }],
      }),
    },
  })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const tool = harness.tools.get('workdsh_snapshot_window')
      const result = await tool.execute({ window_id: 'window:19824:0' }, execContext())
      assert.equal(startCalls, 1)
      assert.equal(listCalls, 2)
      assert.match(result.text, /snapshot_id s-retry/u)
    })
  } finally {
    harness.restore()
  }
})

test('all unified page tools are registered alongside legacy capture tools', async () => {
  const harness = createHarness({ fetchRoutes: DEFAULT_FETCH, cuaRoutes: {} })
  try {
    await withEndpoint(async () => {
      apply(harness.ctx)
      const expected = [
        'workdsh_list_windows',
        'workdsh_capture_window',
        'workdsh_snapshot_window',
        'workdsh_click',
        'workdsh_type',
        'workdsh_press_key',
        'workdsh_scroll',
        'workdsh_wait',
        'workdsh_extract_page',
        'workdsh_prepare_chrome_debug',
      ]
      for (const name of expected) assert.ok(harness.tools.has(name), `missing tool ${name}`)
    })
  } finally {
    harness.restore()
  }
})

test('write-operation policy covers create/update/unpublish actions', () => {
  for (const intent of [
    '点击右上角的“新建技能”按钮',
    '点击第 1 行的“下架”按钮',
    '编辑该技能配置',
    '修改技能描述',
    '保存并提交表单',
  ]) {
    assert.equal(classifyAction('click', { intent }).risk, 'write', intent)
  }
  for (const intent of ['点击左侧技能菜单', '点击第 2 页', '点击翻页']) {
    assert.equal(classifyAction('click', { intent }).risk, 'read', intent)
  }
})
