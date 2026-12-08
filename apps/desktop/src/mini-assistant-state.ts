/**
 * 悬浮助手的纯数据部分：位置/开关的持久化与几何计算。
 * 刻意不依赖 Electron，便于直接做行为测试；显示器归属由调用方传入。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Bounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface MiniAssistantState {
  readonly ball?: Point
  readonly panel?: Point
  /** 用户是否启用悬浮球；缺省视为启用，兼容旧版状态文件。 */
  readonly ballEnabled?: boolean
}

export interface Size {
  readonly width: number
  readonly height: number
}

export const MINI_ASSISTANT_STATE_FILENAME = 'mini-assistant-state.json'

function parsePoint(value: unknown): Point | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  if (
    typeof raw.x !== 'number' || !Number.isFinite(raw.x)
    || typeof raw.y !== 'number' || !Number.isFinite(raw.y)
  ) return undefined
  return { x: Math.round(raw.x), y: Math.round(raw.y) }
}

/** 读取状态；文件缺失或内容不合法都返回空对象，绝不阻断启动。 */
export function readMiniAssistantState(directory: string): MiniAssistantState {
  try {
    const file = join(directory, MINI_ASSISTANT_STATE_FILENAME)
    if (!existsSync(file)) return {}
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof raw !== 'object' || raw === null) return {}
    const record = raw as Record<string, unknown>
    const ball = parsePoint(record.ball)
    const panel = parsePoint(record.panel)
    return {
      ...(ball === undefined ? {} : { ball }),
      ...(panel === undefined ? {} : { panel }),
      ...(typeof record.ballEnabled === 'boolean' ? { ballEnabled: record.ballEnabled } : {}),
    }
  } catch {
    return {}
  }
}

/** 落盘失败只影响下次恢复，不影响本次运行。 */
export function writeMiniAssistantState(directory: string, state: MiniAssistantState): void {
  try {
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, MINI_ASSISTANT_STATE_FILENAME), `${JSON.stringify(state)}\n`)
  } catch { /* 下次启动回落到默认值 */ }
}

/** 读取后合并局部更新，避免位置与开关互相覆盖。 */
export function updateMiniAssistantState(directory: string, patch: MiniAssistantState): void {
  writeMiniAssistantState(directory, { ...readMiniAssistantState(directory), ...patch })
}

export function isMiniAssistantBallEnabled(state: MiniAssistantState): boolean {
  return state.ballEnabled !== false
}

/** 无保存位置时的悬浮球默认位置：右侧边缘、垂直居中。 */
export function defaultBallPosition(
  workArea: Bounds,
  width: number,
  height: number,
  margin = 24,
): Point {
  return {
    x: Math.round(workArea.x + workArea.width - width - margin),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
  }
}

/** 换屏或改分辨率后把保存的位置收敛到指定显示器的可见范围。 */
export function clampToBounds(point: Point, width: number, height: number, bounds: Bounds): Point {
  return {
    x: Math.min(Math.max(bounds.x, point.x), bounds.x + bounds.width - width),
    y: Math.min(Math.max(bounds.y, point.y), bounds.y + bounds.height - height),
  }
}

/** 面板尺寸适配小屏：不超过工作区，同时不低于最小可用尺寸。 */
export function fitPanelSize(workArea: Bounds, preferred: Size, minimum: Size): Size {
  return {
    width: Math.max(minimum.width, Math.min(preferred.width, Math.round(workArea.width))),
    height: Math.max(minimum.height, Math.min(preferred.height, Math.round(workArea.height))),
  }
}
