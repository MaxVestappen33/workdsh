/**
 * 对照 specs/page-analysis/windows-test-checklist.md 第 4 节（Windows 专项）的自动化用例。
 *
 * 这里把 Electron 的 desktopCapturer / BrowserWindow 与 PowerShell 枚举替换成可控假数据，
 * 验证「选哪个窗口、什么时候问用户、拿不到窗口怎么报错」这些判定逻辑。
 * 真机的 DPI 缩放、HWND 真实映射与截图清晰度必须在 Windows 上验证，这里只覆盖判定逻辑。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeImage {
  readonly width: number
  readonly height: number
  readonly empty: boolean
}

interface FakeSource {
  readonly id: string
  readonly name: string
  readonly image: FakeImage | undefined
}

const state = vi.hoisted(() => ({
  sources: [] as FakeSource[],
  ownWindows: [] as { nativeId: string }[],
  getSourcesArgs: [] as unknown[],
  powershell: { fail: false, rows: [] as Record<string, unknown>[] },
  hidden: 0,
  restored: 0,
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => state.ownWindows.map(window => ({
      isDestroyed: () => false,
      getMediaSourceId: () => `window:${window.nativeId}:0`,
    })),
  },
  desktopCapturer: {
    getSources: async (args: unknown) => {
      state.getSourcesArgs.push(args)
      return state.sources.map(source => ({
        id: source.id,
        name: source.name,
        thumbnail: {
          isEmpty: () => source.image?.empty ?? true,
          getSize: () => ({ width: source.image?.width ?? 0, height: source.image?.height ?? 0 }),
          toPNG: () => Buffer.from(`png:${source.name}`),
        },
      }))
    },
  },
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  type Callback = (error: Error | null, stdout?: { stdout: string, stderr: string }) => void
  return {
    ...actual,
    execFile: (
      file: string,
      _args: readonly string[],
      _options: unknown,
      callback: Callback,
    ) => {
      if (file !== 'powershell') {
        callback(new Error(`unexpected command ${file}`))
        return
      }
      if (state.powershell.fail) {
        callback(new Error('powershell is blocked by policy'))
        return
      }
      callback(null, { stdout: JSON.stringify(state.powershell.rows), stderr: '' })
    },
  }
})

const { AmbiguousWindowError, captureLikelyTarget, captureWindow, collectWindows } = await import('../src/page-capture-service.ts')

const options = {
  hideSurfaces: () => {
    state.hidden += 1
    return () => { state.restored += 1 }
  },
  log: () => {},
  excludeNativeIds: () => ['100', '101'],
}

function source(id: string, name: string, width = 1280, height = 800, empty = false): FakeSource {
  return { id, name, image: { width, height, empty } }
}

const platform = (process as unknown as { platform: string }).platform

beforeEach(() => {
  state.sources = []
  state.ownWindows = []
  state.getSourcesArgs = []
  state.powershell = { fail: false, rows: [] }
  state.hidden = 0
  state.restored = 0
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  vi.restoreAllMocks()
})

describe('4.2 目标窗口判定', () => {
  it('[4.2.1] Chrome 在最前时自动截图落在 Chrome，而不是 Edge 或客户端', async () => {
    state.sources = [source('window:101:0', '悬浮球'), source('window:200:0', 'Chrome'), source('window:300:0', 'Edge')]
    state.powershell.rows = [
      { handle: '200', app: 'chrome', title: 'Chrome', focused: false },
      { handle: '300', app: 'msedge', title: 'Edge', focused: true },
      { handle: '101', app: 'PoliceAssistant', title: '悬浮球', focused: true },
    ]
    const outcome = await captureLikelyTarget(options)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.result.window.title).toBe('Chrome')
      expect(outcome.result.window.app).toBe('chrome')
      expect(outcome.result.png).toBe(Buffer.from('png:Chrome').toString('base64'))
    }
  })

  it('[4.2.2] 把 Edge 放在最前时自动截图落在 Edge', async () => {
    state.sources = [source('window:101:0', '悬浮球'), source('window:200:0', 'Chrome'), source('window:300:0', 'Edge')]
    state.powershell.rows = [
      { handle: '300', app: 'msedge', title: 'Edge', focused: true },
      { handle: '200', app: 'chrome', title: 'Chrome', focused: false },
      { handle: '101', app: 'PoliceAssistant', title: '悬浮球', focused: false },
    ]
    const outcome = await captureLikelyTarget(options)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.result.window.title).toBe('Edge')
  })

  it('[4.2.3] 客户端主窗口本身也是合法目标（只排除悬浮界面）', async () => {
    state.sources = [source('window:400:0', 'DeepSeek Harness')]
    state.powershell.rows = [
      { handle: '400', app: 'PoliceAssistant', title: 'DeepSeek Harness', focused: true },
      { handle: '101', app: 'PoliceAssistant', title: '悬浮球', focused: false },
    ]
    const result = await captureWindow(undefined, options)
    expect(result.window.title).toBe('DeepSeek Harness')
  })

  it('[4.2.4] 资源管理器窗口可被选中且带应用名', async () => {
    state.sources = [source('window:500:0', '下载')]
    state.powershell.rows = [{ handle: '500', app: 'explorer', title: '下载', focused: true }]
    const result = await captureWindow(undefined, options)
    expect(result.window).toMatchObject({ title: '下载', app: 'explorer' })
  })

  it('[4.2.5] 目标窗口最小化（无可截窗口）时明确报错，不崩溃', async () => {
    state.sources = []
    state.powershell.rows = [{ handle: '200', app: 'chrome', title: 'Chrome', focused: false }]
    const outcome = await captureLikelyTarget(options)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error).toContain('没有可截图的窗口')
  })
})

describe('4.3 多窗口与二次确认', () => {
  it('[4.3.1] 没有推荐窗口时不猜：直接失败并交出候选，由界面请用户确认', async () => {
    state.sources = [source('window:200:0', 'Chrome'), source('window:300:0', 'Edge')]
    state.powershell.fail = true
    await expect(captureWindow(undefined, options)).rejects.toBeInstanceOf(AmbiguousWindowError)
    const outcome = await captureLikelyTarget(options)
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error).toContain('需要用户确认')
      expect(outcome.candidates?.map(candidate => candidate.title)).toEqual(['Chrome', 'Edge'])
    }
  })

  it('[4.3.2] 用户选定窗口后按所选窗口截图', async () => {
    state.sources = [source('window:200:0', 'Chrome'), source('window:300:0', 'Edge')]
    state.powershell.rows = [
      { handle: '200', app: 'chrome', title: 'Chrome', focused: false },
      { handle: '300', app: 'msedge', title: 'Edge', focused: true },
    ]
    const result = await captureWindow('window:300:0', options)
    expect(result.window.title).toBe('Edge')
  })

  it('[4.3.3] 指定窗口已关闭时提示重新列出窗口，不静默截错', async () => {
    state.sources = [source('window:200:0', 'Chrome')]
    await expect(captureWindow('window:999:0', options)).rejects.toThrow('指定的窗口已不可用')
  })
})

describe('4.5 环境依赖', () => {
  it('[4.5.1] 平台枚举可用时窗口带应用名与前台标记，并给出推荐窗口', async () => {
    state.sources = [source('window:200:0', 'Chrome'), source('window:300:0', 'Edge')]
    state.powershell.rows = [
      { handle: '200', app: 'chrome', title: 'Chrome', focused: false },
      { handle: '300', app: 'msedge', title: 'Edge', focused: true },
    ]
    const listed = await collectWindows(options)
    expect(listed.likelyTarget?.title).toBe('Chrome')
    expect(listed.windows.map(window => window.app)).toEqual(['chrome', 'msedge'])
    expect(listed.windows.some(window => window.focused === true)).toBe(true)
  })

  it('[4.5.2] PowerShell 被策略禁用时仍能截图，窗口信息退化为只有标题', async () => {
    state.sources = [source('window:200:0', 'Chrome')]
    state.powershell.fail = true
    const listed = await collectWindows(options)
    expect(listed.windows).toHaveLength(1)
    expect(listed.windows[0]).toMatchObject({ title: 'Chrome' })
    expect(listed.windows[0]?.app).toBeUndefined()
    expect(listed.likelyTarget).toBeUndefined()
    const result = await captureWindow(undefined, options)
    expect(result.window.title).toBe('Chrome')
  })
})

describe('截图来源与面板遮挡', () => {
  it('只枚举窗口类型，并按 2560 最长边请求缩略图（清晰度上限）', async () => {
    state.sources = [source('window:200:0', 'Chrome', 1920, 1080)]
    await captureWindow(undefined, options)
    expect(state.getSourcesArgs[0]).toEqual({ types: ['window'], thumbnailSize: { width: 2560, height: 2560 }, fetchWindowIcons: false })
  })

  it('[5.3] 能直接取到窗口图像时不隐藏面板，悬浮层不会出现在截图里', async () => {
    state.sources = [source('window:200:0', 'Chrome')]
    const result = await captureWindow(undefined, options)
    expect(result.window.title).toBe('Chrome')
    expect(state.hidden).toBe(0)
    expect(state.restored).toBe(0)
  })

  it('窗口图像为空时才短暂隐藏悬浮界面并恢复', async () => {
    const empty = source('window:200:0', 'Chrome', 0, 0, true)
    state.sources = [empty]
    const pending = captureWindow(undefined, options)
    // 第二次取图返回正常图像，模拟隐藏后重试成功。
    setTimeout(() => { state.sources = [source('window:200:0', 'Chrome')] }, 20)
    const result = await pending
    expect(result.window.title).toBe('Chrome')
    expect(state.hidden).toBe(1)
    expect(state.restored).toBe(1)
  })

  it('截图内容为空时给出明确错误', async () => {
    state.sources = [source('window:200:0', 'Chrome', 0, 0, true)]
    await expect(captureWindow(undefined, options)).rejects.toThrow('截图内容为空')
  })
})
