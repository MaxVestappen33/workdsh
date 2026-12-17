/**
 * 页面分析助手统一工具集。
 *
 * 模型只调用 workdsh_* 工具：
 * - 观察：workdsh_snapshot_window / workdsh_extract_page（干净窗口截图 + CUA AX 元素）
 * - 动作：workdsh_click / workdsh_type / workdsh_press_key / workdsh_scroll / workdsh_wait
 * - 浏览器准备：workdsh_prepare_chrome_debug（中文 Chrome 远程调试开关）
 *
 * 内部动作通过 cua.ts 调用官方 CUA Driver 工具；后续阶段会在这里加入
 * 只读/写操作确认和审计策略，模型无需感知底层实现。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  callCuaTool,
  delay,
  extractStateText,
  readWindowState,
  resolveWindowTarget,
  summarizeElements,
  type CuaElement,
} from './cua.js'
import { enableChromeRemoteDebugging } from './chrome-debug.js'
import { captureWindow, CaptureUnavailableError, type CaptureEndpoint } from './endpoint.js'
import { guardPageAction } from './policy.js'

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

function deliveryMode(value: string | undefined): 'background' | 'foreground' {
  return value === 'foreground' ? 'foreground' : 'background'
}

/** 最近一次快照的截图尺寸：滚动未指定位置时按截图中心做鼠标滚轮，兼容嵌套滚动容器。 */
const windowViewports = new Map<number, { width: number; height: number }>()

/** 最近快照的元素表：静态文本/容器没有 AXPress 时，点击回退为元素中心的像素点击。 */
interface SnapshotRecord {
  readonly bounds?: { x: number; y: number; width: number; height: number }
  readonly scale: number
  readonly screenshotWidth: number
  readonly screenshotHeight: number
  readonly elements: readonly CuaElement[]
}
const snapshotRecords = new Map<string, SnapshotRecord>()

const TEXT_OUTPUT = {
  schema: {
    type: 'object' as const,
    additionalProperties: false as const,
    properties: { text: { type: 'string' as const, required: true as const } },
  },
  render: (_args: unknown, value: { text: string }): ContentBlock[] => [
    { type: 'text', text: value.text },
  ],
}

const ACTION_OUTPUT = {
  schema: {
    type: 'object' as const,
    additionalProperties: false as const,
    properties: {
      text: { type: 'string' as const, required: true as const },
      result_json: { type: 'string' as const, required: true as const },
    },
  },
  render: (_args: unknown, value: { text: string; result_json: string }): ContentBlock[] => [
    { type: 'text', text: value.text },
  ],
}

const DELIVERY_PARAM = {
  type: 'string' as const,
  enum: ['background', 'foreground'] as const,
  description: 'Delivery route. background (default) avoids stealing focus; foreground briefly focuses the target window and is required by some browser UI flows.',
}

const SNAPSHOT_ID_PARAM = {
  type: 'string' as const,
  description: 'snapshot_id from the latest workdsh_snapshot_window result. Required when using element_index.',
}

const ELEMENT_TOKEN_PARAM = {
  type: 'string' as const,
  description: 'element_token from the latest workdsh_snapshot_window result. Prefer this over raw coordinates.',
}

const WINDOW_ID_PARAM = {
  type: 'string' as const,
  required: true as const,
  description: 'Window id returned by workdsh_list_windows (or a CUA numeric window id for the same window). Never invent or guess an id.',
}

const INTENT_PARAM = {
  type: 'string' as const,
  description: 'Short description of why this action is needed, e.g. "点击左侧技能菜单进入技能列表" or "搜索技能". Read-only navigation/search intents run automatically; write intents trigger a user confirmation dialog.',
}

function sanitizeActions(actions: unknown): string {
  if (!Array.isArray(actions)) return ''
  const names: string[] = []
  for (const action of actions) {
    if (typeof action !== 'string') continue
    for (const token of action.split(/\r?\n/u)) {
      const trimmed = token.trim()
      // 只保留标准 AX 动作名，去掉 CUA 附带的多行调试信息（Target/Selector）。
      if (/^[A-Z][A-Za-z]+$/u.test(trimmed)) names.push(trimmed)
    }
  }
  return [...new Set(names)].join('|')
}

function clipText(value: unknown, max = 300): string {
  if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}…` : value
  if (value === undefined || value === null) return ''
  const raw = JSON.stringify(value)
  return raw.length > max ? `${raw.slice(0, max)}…` : raw
}

function elementInBounds(frame: { x: number; y: number; w: number; h: number }, bounds: { x: number; y: number; width: number; height: number }): boolean {
  return frame.x < bounds.x + bounds.width
    && frame.x + frame.w > bounds.x
    && frame.y < bounds.y + bounds.height
    && frame.y + frame.h > bounds.y
}

/** 把快照元素压成可读文本行，保证模型能直接拿到 element_index/element_token 用于后续动作。 */
function formatSnapshotElements(
  elements: readonly Record<string, unknown>[],
  bounds?: { x: number; y: number; width: number; height: number },
  limit = 20_000,
): string {
  const lines: string[] = []
  let length = 0
  let skipped = 0
  for (const element of elements) {
    const role = typeof element.role === 'string' ? element.role : ''
    let frame: { x: number; y: number; w: number; h: number } | undefined
    if (element.frame !== null && typeof element.frame === 'object') {
      const raw = element.frame as { x?: unknown; y?: unknown; w?: unknown; h?: unknown }
      if (typeof raw.x === 'number' && typeof raw.y === 'number' && typeof raw.w === 'number' && typeof raw.h === 'number') {
        frame = { x: raw.x, y: raw.y, w: raw.w, h: raw.h }
      }
    }
    if (bounds !== undefined) {
      if (frame !== undefined && !elementInBounds(frame, bounds)) {
        skipped += 1
        continue
      }
      // 无坐标的系统菜单项会淹没窗口内容，直接跳过。
      if (frame === undefined && /^AXMenu/u.test(role)) {
        skipped += 1
        continue
      }
    }
    const label = clipText(element.label)
    const value = clipText(element.value)
    const actions = sanitizeActions(element.actions)
    // 跳过没有文本也没有 AXPress 的结构容器，避免表格单元格噪声挤掉底部分页控件。
    if (label === '' && value === '' && !actions.split('|').includes('AXPress')) {
      skipped += 1
      continue
    }
    const parts: string[] = []
    if (element.element_index !== undefined) parts.push(`[${String(element.element_index)}]`)
    if (role !== '') parts.push(role)
    if (typeof element.element_token === 'string' && element.element_token !== '') parts.push(`token=${element.element_token}`)
    if (label !== '') parts.push(`label=${JSON.stringify(label)}`)
    if (value !== '') parts.push(`value=${JSON.stringify(value)}`)
    if (actions !== '') parts.push(`actions=${actions}`)
    if (frame !== undefined) parts.push(`frame=${frame.x},${frame.y},${frame.w},${frame.h}`)
    const line = parts.join(' ')
    if (line === '') continue
    if (length + line.length > limit) {
      lines.push(`... (${Math.max(0, elements.length - lines.length - skipped)} more elements omitted)`)
      break
    }
    lines.push(line)
    length += line.length + 1
  }
  return lines.join('\n')
}

export function registerUnifiedTools(ctx: Context, endpoint: CaptureEndpoint | undefined): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_snapshot_window',
    description: 'Observe one desktop window for a page task. Returns a clean window-only screenshot (never includes the WorkDSH floating panel) plus the current accessibility elements with element_token values and a snapshot_id. Use this after every action to verify the page changed as expected. Chromium pages may need a short moment before web content appears; this tool retries once automatically. If the request spans several windows and the user has not named one, ask the user which window to use instead of guessing.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      include_screenshot: {
        type: 'boolean',
        description: 'Include the clean window screenshot (default true).',
      },
      include_elements: {
        type: 'boolean',
        description: 'Include accessibility elements (default true).',
      },
      include_tree: {
        type: 'boolean',
        description: 'Include CUA tree_markdown when you need the raw indented tree (default false).',
      },
      max_elements: {
        type: 'integer',
        description: 'Maximum AX nodes walked, 20-2000 (default 2000). Large web pages need the full budget or bottom pagination controls get truncated.',
      },
      max_depth: {
        type: 'integer',
        description: 'Maximum accessibility tree depth, 4-60 (default 60).',
      },
      query: {
        type: 'string',
        description: 'Optional keyword filter: return only elements whose label/value matches the keyword (plus ancestors). Use it to locate pagination controls such as 下一页/页码 when the tree is truncated.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          snapshot_json: { type: 'string', required: true },
          image_json: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const blocks: ContentBlock[] = [{ type: 'text', text: value.text }]
        if (value.image_json !== undefined && value.image_json !== '') {
          try {
            blocks.push({ type: 'image', attachment: JSON.parse(value.image_json) })
          } catch {
            // 图片元数据损坏时保留文字与元素数据，不阻断整次调用。
          }
        }
        return blocks
      },
    },
    async execute(args, exec) {
      if (endpoint === undefined) throw new CaptureUnavailableError()
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id, { requireCarrier: true })
      await guardPageAction({
        endpoint,
        toolName: 'snapshot_window',
        args,
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const includeElements = args.include_elements !== false
      const includeScreenshot = args.include_screenshot !== false
      const maxElements = clamp(args.max_elements, 2000, 20, 2000)
      const maxDepth = clamp(args.max_depth, 60, 4, 60)
      const [state, capture] = await Promise.all([
        readWindowState(ctx, exec, target, {
          includeAccessibilityTree: includeElements,
          maxElements,
          maxDepth,
          ...(args.query !== undefined && args.query !== '' ? { query: args.query } : {}),
        }),
        includeScreenshot && target.carrierId !== undefined
          ? captureWindow(endpoint, target.carrierId, exec.signal)
          : Promise.resolve(undefined),
      ])

      const elements = includeElements ? summarizeElements(state.elements ?? []) : []
      const viewportWidth = capture?.width ?? state.screenshot_width
      const viewportHeight = capture?.height ?? state.screenshot_height
      if (typeof viewportWidth === 'number' && viewportWidth > 0 && typeof viewportHeight === 'number' && viewportHeight > 0) {
        windowViewports.set(target.cuaWindowId, { width: viewportWidth, height: viewportHeight })
      }
      if (state.snapshot_id !== undefined && state.snapshot_id !== '') {
        const bounds = state.window_bounds
        const width = state.screenshot_width ?? viewportWidth ?? 0
        const height = state.screenshot_height ?? viewportHeight ?? 0
        const scale = state.screenshot_scale ?? (bounds !== undefined && bounds.width > 0 && width > 0 ? width / bounds.width : 1)
        snapshotRecords.set(state.snapshot_id, {
          bounds,
          scale: scale > 0 ? scale : 1,
          screenshotWidth: width,
          screenshotHeight: height,
          elements: state.elements ?? [],
        })
        if (snapshotRecords.size > 12) {
          const oldest = snapshotRecords.keys().next().value
          if (oldest !== undefined) snapshotRecords.delete(oldest)
        }
      }
      const title = state.window_title ?? target.title
      const payload = {
        window: {
          id: target.carrierId ?? String(target.cuaWindowId),
          cua_window_id: target.cuaWindowId,
          pid: target.pid,
          app: target.app,
          title,
        },
        snapshot_id: state.snapshot_id,
        element_count: state.elements?.length ?? 0,
        elements_complete: state.elements_complete,
        degraded: state.degraded,
        degraded_reason: state.degraded_reason,
        elements,
        ...(args.include_tree === true ? { tree_markdown: state.tree_markdown ?? '' } : {}),
        ...(capture === undefined ? {} : { image: { width: capture.width, height: capture.height } }),
      }

      let imageJson: string | undefined
      if (capture !== undefined) {
        const image = await ctx.attachments.saveImage({
          data: Buffer.from(capture.png, 'base64'),
          mediaType: 'image/png',
          name: `page-snapshot-${Date.now()}.png`,
        })
        imageJson = JSON.stringify(image)
      }

      const notes: string[] = []
      if (state.degraded === true) {
        notes.push(`Accessibility degraded: ${state.degraded_reason ?? 'unknown reason'}. Use screenshot and pixel clicks if needed.`)
      }
      if (state.elements_complete === false) notes.push('Element tree was truncated; pass query (for example "下一页" or "页码") to locate off-screen controls, or increase max_elements/max_depth.')
      if (includeScreenshot && capture !== undefined) notes.push(`Clean screenshot attached (${capture.width}x${capture.height}).`)
      const textLines = [
        `Snapshot of window "${title}" (${target.app}, pid ${target.pid}): ${elements.length} elements, snapshot_id ${state.snapshot_id ?? 'none'}.`,
        'Use element_index (with snapshot_id) or element_token for workdsh_click/type/press_key/scroll, or x/y in window-local screenshot pixels for pixel clicks.',
        ...notes,
      ]
      if (includeElements && elements.length > 0) {
        const windowElement = elements.find(element =>
          element.role === 'AXWindow' && element.frame !== null && typeof element.frame === 'object')
        const windowFrame = windowElement?.frame as { x?: unknown; y?: unknown; w?: unknown; h?: unknown } | undefined
        const bounds = state.window_bounds ?? (
          typeof windowFrame?.x === 'number' && typeof windowFrame.y === 'number'
          && typeof windowFrame.w === 'number' && typeof windowFrame.h === 'number'
            ? { x: windowFrame.x, y: windowFrame.y, width: windowFrame.w, height: windowFrame.h }
            : undefined
        )
        textLines.push('Elements:', formatSnapshotElements(elements, bounds, 120_000))
      }
      const text = textLines.join('\n')

      return {
        text,
        snapshot_json: JSON.stringify(payload),
        ...(imageJson === undefined ? {} : { image_json: imageJson }),
      }
    },
  })), 'page-capture.snapshot')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_click',
    description: 'Click inside one desktop window. Prefer element_token + snapshot_id from the latest workdsh_snapshot_window; use x/y (window-local screenshot pixels) only for elements without an AX action, such as web sidebar items. ALWAYS provide intent describing the purpose. Read-only navigation/menu/pagination clicks run automatically; clicks whose intent or target involves submit/save/delete/send/confirm/settings will automatically trigger a user confirmation dialog and must not be retried if denied.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      snapshot_id: SNAPSHOT_ID_PARAM,
      element_token: ELEMENT_TOKEN_PARAM,
      element_index: {
        type: 'integer',
        description: 'Element index from snapshot_json; requires snapshot_id. Prefer element_token when available.',
      },
      x: { type: 'number', description: 'Window-local screenshot pixel x; requires y.' },
      y: { type: 'number', description: 'Window-local screenshot pixel y; requires x.' },
      action: {
        type: 'string',
        description: 'Accessibility action for element targets (default press).',
      },
      button: {
        type: 'string',
        enum: ['left', 'right', 'middle'] as const,
        description: 'Mouse button for pixel clicks (default left).',
      },
      count: { type: 'integer', description: 'Click count for pixel clicks (default 1).' },
      delivery_mode: DELIVERY_PARAM,
      intent: INTENT_PARAM,
    },
    output: ACTION_OUTPUT,
    async execute(args, exec) {
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id)
      await guardPageAction({
        endpoint,
        toolName: 'click',
        args,
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const hasToken = typeof args.element_token === 'string' && args.element_token !== ''
      const hasIndex = args.element_index !== undefined
      const hasPoint = args.x !== undefined && args.y !== undefined
      if (!hasToken && !hasIndex && !hasPoint) {
        throw new Error('workdsh_click 需要 element_token、element_index 或 x/y 坐标之一。')
      }
      if (hasIndex && !hasToken && (args.snapshot_id === undefined || args.snapshot_id === '')) {
        throw new Error('使用 element_index 时必须同时提供 snapshot_id。')
      }
      const cuaArgs: Record<string, unknown> = {
        pid: target.pid,
        window_id: target.cuaWindowId,
        delivery_mode: deliveryMode(args.delivery_mode),
      }
      let fallbackPoint: { x: number; y: number } | undefined
      if (hasToken || hasIndex) {
        const snapshotId = typeof args.snapshot_id === 'string' && args.snapshot_id !== ''
          ? args.snapshot_id
          : hasToken ? String(args.element_token).split(':')[0] ?? '' : ''
        const record = snapshotId !== '' ? snapshotRecords.get(snapshotId) : undefined
        const element = record?.elements.find((candidate) => (
          hasToken ? candidate.element_token === args.element_token : candidate.element_index === args.element_index
        ))
        const actions = element?.actions ?? []
        const hasAxPress = actions.some((action) => /AXPress|AXConfirm|AXOpen/u.test(action))
        if (element?.frame !== undefined && !hasAxPress && record?.bounds !== undefined && record.scale > 0) {
          const frame = element.frame
          const x = Math.round((frame.x - record.bounds.x + frame.w / 2) * record.scale)
          const y = Math.round((frame.y - record.bounds.y + frame.h / 2) * record.scale)
          const insideWindow = x >= 0 && y >= 0
            && (record.screenshotWidth === 0 || x <= record.screenshotWidth)
            && (record.screenshotHeight === 0 || y <= record.screenshotHeight)
          if (insideWindow) fallbackPoint = { x, y }
        }
      }
      if (fallbackPoint !== undefined) {
        // 网页里的静态文本/分页数字/容器通常没有 AXPress，改为点击元素中心的像素坐标。
        cuaArgs.x = fallbackPoint.x
        cuaArgs.y = fallbackPoint.y
      } else if (hasToken || hasIndex) {
        if (args.snapshot_id !== undefined && args.snapshot_id !== '') cuaArgs.snapshot_id = args.snapshot_id
        if (hasToken) cuaArgs.element_token = args.element_token
        else cuaArgs.element_index = args.element_index
        cuaArgs.action = args.action ?? 'press'
      } else {
        cuaArgs.x = args.x
        cuaArgs.y = args.y
        if (args.button !== undefined) cuaArgs.button = args.button
        if (args.count !== undefined) cuaArgs.count = args.count
        if (args.action !== undefined) cuaArgs.action = args.action
      }
      const result = await callCuaTool(ctx, exec, 'click', cuaArgs)
      // CUA 对没有声明 AXPress 的元素仍会执行按压/点击，原提示「may have been a no-op」会让模型误判失败，
      // 改为中性提示，要求用新的快照确认结果即可。
      const resultText = (result.text || 'Call workdsh_snapshot_window to verify the result.')
        .replace(/⚠️?\s*Element does not advertise AXPress[^\n]*/gu, '该元素未声明 AXPress，已尝试点击其中心位置；请用新的快照核对页面是否变化。')
      return {
        text: `Click sent to window "${target.title}". ${resultText}`.trim(),
        result_json: JSON.stringify(result.structured),
      }
    },
  })), 'page-capture.click')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_type',
    description: 'Type text into a desktop window. With element_token the text targets that field; without it, text goes to the focused field. Default delivery is background (does not steal focus). ALWAYS provide intent; search/filter intents run automatically, other typing may trigger a user confirmation dialog.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      text: { type: 'string', required: true, description: 'Text to type.' },
      snapshot_id: SNAPSHOT_ID_PARAM,
      element_token: ELEMENT_TOKEN_PARAM,
      element_index: {
        type: 'integer',
        description: 'Element index from snapshot_json; requires snapshot_id.',
      },
      delivery_mode: DELIVERY_PARAM,
      intent: INTENT_PARAM,
    },
    output: ACTION_OUTPUT,
    async execute(args, exec) {
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id)
      await guardPageAction({
        endpoint,
        toolName: 'type',
        args,
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const cuaArgs: Record<string, unknown> = {
        pid: target.pid,
        window_id: target.cuaWindowId,
        text: args.text,
        delivery_mode: deliveryMode(args.delivery_mode),
      }
      if (args.snapshot_id !== undefined && args.snapshot_id !== '') cuaArgs.snapshot_id = args.snapshot_id
      if (args.element_token !== undefined && args.element_token !== '') cuaArgs.element_token = args.element_token
      if (args.element_index !== undefined) cuaArgs.element_index = args.element_index
      const result = await callCuaTool(ctx, exec, 'type_text', cuaArgs)
      return {
        text: `Text sent to window "${target.title}". ${result.text || 'Call workdsh_snapshot_window to verify the result.'}`.trim(),
        result_json: JSON.stringify(result.structured),
      }
    },
  })), 'page-capture.type')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_press_key',
    description: 'Press one key or keyboard shortcut in a desktop window (for example Return, Escape, PageDown, or Cmd/Ctrl+A). Default delivery is background; use foreground when a browser or app ignores background keys. Provide intent; navigation keys like Escape/PageDown/arrows run automatically, while Return or other keys that may submit require user confirmation.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      key: { type: 'string', required: true, description: 'Key name, e.g. return, escape, page_down, a, f5.' },
      modifiers: {
        type: 'array',
        items: { type: 'string' as const },
        description: 'Modifier keys such as cmd, ctrl, shift, alt.',
      },
      snapshot_id: SNAPSHOT_ID_PARAM,
      element_token: ELEMENT_TOKEN_PARAM,
      element_index: {
        type: 'integer',
        description: 'Element index from snapshot_json; requires snapshot_id.',
      },
      delivery_mode: DELIVERY_PARAM,
      intent: INTENT_PARAM,
    },
    output: ACTION_OUTPUT,
    async execute(args, exec) {
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id)
      await guardPageAction({
        endpoint,
        toolName: 'press_key',
        args,
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const cuaArgs: Record<string, unknown> = {
        pid: target.pid,
        window_id: target.cuaWindowId,
        key: args.key,
        delivery_mode: deliveryMode(args.delivery_mode),
      }
      if (Array.isArray(args.modifiers) && args.modifiers.length > 0) cuaArgs.modifiers = args.modifiers
      if (args.snapshot_id !== undefined && args.snapshot_id !== '') cuaArgs.snapshot_id = args.snapshot_id
      if (args.element_token !== undefined && args.element_token !== '') cuaArgs.element_token = args.element_token
      if (args.element_index !== undefined) cuaArgs.element_index = args.element_index
      const result = await callCuaTool(ctx, exec, 'press_key', cuaArgs)
      return {
        text: `Key "${args.key}" sent to window "${target.title}". ${result.text || 'Call workdsh_snapshot_window to verify the result.'}`.trim(),
        result_json: JSON.stringify(result.structured),
      }
    },
  })), 'page-capture.press-key')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_scroll',
    description: 'Scroll inside one desktop window or a scrollable element. Read-only and safe to run automatically; call workdsh_snapshot_window afterwards to see the new content.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      direction: {
        type: 'string',
        required: true,
        enum: ['up', 'down', 'left', 'right'] as const,
        description: 'Scroll direction.',
      },
      amount: { type: 'number', description: 'Scroll amount (default 3).' },
      by: {
        type: 'string',
        enum: ['line', 'page'] as const,
        description: 'Scroll unit: line (default) or page.',
      },
      snapshot_id: SNAPSHOT_ID_PARAM,
      element_token: ELEMENT_TOKEN_PARAM,
      element_index: {
        type: 'integer',
        description: 'Element index from snapshot_json; requires snapshot_id.',
      },
      x: { type: 'number', description: 'Window-local screenshot pixel x to scroll at; requires y.' },
      y: { type: 'number', description: 'Window-local screenshot pixel y to scroll at; requires x.' },
      delivery_mode: DELIVERY_PARAM,
    },
    output: ACTION_OUTPUT,
    async execute(args, exec) {
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id)
      await guardPageAction({
        endpoint,
        toolName: 'scroll',
        args,
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const cuaArgs: Record<string, unknown> = {
        pid: target.pid,
        window_id: target.cuaWindowId,
        direction: args.direction,
        amount: args.amount ?? 3,
        by: args.by ?? 'line',
        delivery_mode: deliveryMode(args.delivery_mode),
      }
      if (args.snapshot_id !== undefined && args.snapshot_id !== '') cuaArgs.snapshot_id = args.snapshot_id
      if (args.element_token !== undefined && args.element_token !== '') cuaArgs.element_token = args.element_token
      if (args.element_index !== undefined) cuaArgs.element_index = args.element_index
      if (args.x !== undefined && args.y !== undefined) {
        cuaArgs.x = args.x
        cuaArgs.y = args.y
      } else if (args.element_token === undefined && args.element_index === undefined) {
        // 网页的 overflow:auto 区域不接收键盘翻页，默认改为在截图中心发真实滚轮事件。
        let viewport = windowViewports.get(target.cuaWindowId)
        if (viewport === undefined) {
          const state = await readWindowState(ctx, exec, target, {
            includeAccessibilityTree: false,
            includeScreenshot: true,
            maxElements: 20,
            maxDepth: 4,
          })
          const width = state.screenshot_width ?? 0
          const height = state.screenshot_height ?? 0
          if (width > 0 && height > 0) {
            viewport = { width, height }
            windowViewports.set(target.cuaWindowId, viewport)
          }
        }
        if (viewport !== undefined) {
          cuaArgs.x = Math.round(viewport.width / 2)
          cuaArgs.y = Math.round(viewport.height / 2)
        }
      }
      const result = await callCuaTool(ctx, exec, 'scroll', cuaArgs)
      return {
        text: `Scrolled ${args.direction} in window "${target.title}". ${result.text || 'Call workdsh_snapshot_window to see the new content.'}`.trim(),
        result_json: JSON.stringify(result.structured),
      }
    },
  })), 'page-capture.scroll')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_wait',
    description: 'Wait briefly for a page transition, loading state or animation before taking a fresh snapshot. Maximum 10 seconds.',
    parameters: {
      ms: {
        type: 'integer',
        description: 'Milliseconds to wait, 0-10000 (default 500).',
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      await guardPageAction({ endpoint, toolName: 'wait', args, exec })
      const ms = clamp(args.ms, 500, 0, 10_000)
      await delay(ms, exec.signal)
      return { text: `Waited ${ms}ms. Call workdsh_snapshot_window to observe the current state.` }
    },
  })), 'page-capture.wait')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_extract_page',
    description: 'Read the visible text/list content from one desktop window via the accessibility tree, without returning the screenshot. Use it after navigating to a list or table and on each page while paginating; combine results with snapshot checks to avoid missing or duplicating rows.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      max_elements: {
        type: 'integer',
        description: 'Maximum AX nodes walked, 20-2000 (default 2000).',
      },
      limit: {
        type: 'integer',
        description: 'Maximum characters of extracted text, 1000-100000 (default 40000).',
      },
      query: {
        type: 'string',
        description: 'Optional keyword filter to extract only matching text/elements (for example 下一页 or a skill name).',
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id)
      await guardPageAction({
        endpoint,
        toolName: 'extract_page',
        args,
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const maxElements = clamp(args.max_elements, 2000, 20, 2000)
      const limit = clamp(args.limit, 40_000, 1000, 100_000)
      const state = await readWindowState(ctx, exec, target, {
        maxElements,
        maxDepth: 60,
        ...(args.query !== undefined && args.query !== '' ? { query: args.query } : {}),
      })
      let extracted = extractStateText(state, limit)
      if (extracted === '' && typeof state.tree_markdown === 'string') {
        extracted = state.tree_markdown.slice(0, limit)
      }
      const title = state.window_title ?? target.title
      const notes: string[] = []
      if (state.degraded === true) notes.push(`Accessibility degraded: ${state.degraded_reason ?? 'unknown reason'}.`)
      if (state.elements_complete === false) notes.push('Tree truncated; increase max_elements if content looks incomplete.')
      const header = `Extracted text from window "${title}" (${state.elements?.length ?? 0} elements).${notes.length > 0 ? ` ${notes.join(' ')}` : ''}`
      return { text: extracted === '' ? `${header}\n(no visible text found in the accessibility tree)` : `${header}\n${extracted}` }
    },
  })), 'page-capture.extract')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_prepare_chrome_debug',
    description: 'Enable remote debugging for an already-running Chrome/Chromium/Edge window without restarting it. Works with Chinese and English browser UI: opens a temporary tab, visits chrome://inspect/#remote-debugging, toggles the "Allow remote debugging for this browser instance" checkbox, closes the temporary tab, and returns the debug port when available. The target window is briefly brought to the front. Use this only when browser-level DOM automation is needed and the user has confirmed the target browser window.',
    parameters: {
      window_id: WINDOW_ID_PARAM,
      close_tab: {
        type: 'boolean',
        description: 'Close the temporary debugging tab after toggling (default true).',
      },
    },
    output: ACTION_OUTPUT,
    async execute(args, exec) {
      const target = await resolveWindowTarget(ctx, exec, endpoint, args.window_id)
      await guardPageAction({
        endpoint,
        toolName: 'prepare_chrome_debug',
        args: { ...args, intent: '开启浏览器远程调试以读取页面结构' },
        exec,
        window: { id: target.carrierId ?? String(target.cuaWindowId), title: target.title, app: target.app },
      })
      const result = await enableChromeRemoteDebugging(ctx, exec, target, { closeTab: args.close_tab !== false })
      const lines = [
        `Remote debugging ${result.alreadyEnabled ? 'was already enabled' : 'enabled'} for "${result.window.title}" (${result.window.app}).`,
      ]
      if (result.endpoint !== undefined) {
        lines.push(`Debug endpoint: ${result.endpoint}${result.websocketPath !== undefined && result.websocketPath !== '' ? ` (ws ${result.websocketPath})` : ''}.`)
      } else {
        lines.push('The toggle is on, but DevToolsActivePort was not found yet; the browser may still be starting the endpoint or use a custom profile path.')
      }
      lines.push(result.tabClosed ? 'Temporary debugging tab closed.' : 'Temporary debugging tab was not closed; check the browser window.')
      if (result.warnings.length > 0) lines.push(`Warnings: ${result.warnings.join('; ')}`)
      return { text: lines.join(' '), result_json: JSON.stringify(result) }
    },
  })), 'page-capture.prepare-chrome-debug')
}
