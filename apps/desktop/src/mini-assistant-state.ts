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
  /** 用户是否启用悬浮球；缺省关闭，首次安装不显示，只有用户显式开启后才记住。 */
  readonly ballEnabled?: boolean
  /** 可见白底圆形的显示比例（百分比）；缺省为 100%。 */
  readonly ballScale?: number
  /** 面板是否置顶；缺省不置顶，只有用户显式点击置顶后才记住。 */
  readonly panelPinned?: boolean
  /** 上次使用的面板模式，用于按模式还原窗口宽度。 */
  readonly panelMode?: PanelMode
}

export interface Size {
  readonly width: number
  readonly height: number
}

export const MINI_ASSISTANT_STATE_FILENAME = 'mini-assistant-state.json'

/** 面板模式：三种模式共用同一窗口，各自记住宽度。 */
export const PANEL_MODES = ['assistant', 'task', 'web'] as const
export type PanelMode = (typeof PANEL_MODES)[number]

export function normalizePanelMode(value: unknown): PanelMode {
  return value === 'assistant' || value === 'task' || value === 'web' ? value : 'task'
}

/** 悬浮球显示比例范围与默认值：100% 即原始尺寸。 */
export const MIN_BALL_SCALE = 60
export const MAX_BALL_SCALE = 150
export const DEFAULT_BALL_SCALE = 100
/** 100% 时可见白底圆形的直径（DIP）。 */
export const BALL_BASE_TILE = 42
/** 圆形四周透明留白：容纳投影，同时作为拖拽热区。 */
export const BALL_MARGIN = 5
/** 图标相对圆形的比例：100% 时 42 直径对应 30 图标。 */
const BALL_ICON_RATIO = 30 / 42

export interface BallMetrics {
  /** 可见白底圆形直径。 */
  readonly tile: number
  /** 悬浮球窗口边长（圆形 + 两侧留白）。 */
  readonly window: number
  /** 球内品牌标识边长。 */
  readonly icon: number
}

/** 把外部输入（滑杆、旧状态文件）收敛到合法比例，非法值回落默认。 */
export function normalizeBallScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_BALL_SCALE
  return Math.min(MAX_BALL_SCALE, Math.max(MIN_BALL_SCALE, Math.round(value)))
}

/** 读取悬浮球比例；状态文件缺省或损坏时用默认值。 */
export function readBallScale(state: MiniAssistantState): number {
  return normalizeBallScale(state.ballScale)
}

/** 面板置顶开关：默认不置顶，只有用户显式开启过才置顶。 */
export function readPanelPinned(state: MiniAssistantState): boolean {
  return state.panelPinned === true
}

/** 上次使用的面板模式，缺省按任务面板处理（旧版本只有任务面板）。 */
export function readPanelMode(state: MiniAssistantState): PanelMode {
  return normalizePanelMode(state.panelMode)
}

/** 窗口、圆形与图标按同一比例联动，避免只放大点击热区而图形不变。 */
export function ballMetrics(scale: number): BallMetrics {
  const normalized = normalizeBallScale(scale)
  const tile = Math.round(BALL_BASE_TILE * normalized / 100)
  return {
    tile,
    window: tile + BALL_MARGIN * 2,
    icon: Math.max(12, Math.round(tile * BALL_ICON_RATIO)),
  }
}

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
      ...(typeof record.ballScale === 'number' ? { ballScale: normalizeBallScale(record.ballScale) } : {}),
      ...(typeof record.panelPinned === 'boolean' ? { panelPinned: record.panelPinned } : {}),
      ...(record.panelMode === undefined ? {} : { panelMode: normalizePanelMode(record.panelMode) }),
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

/** 悬浮球开关：默认关闭，只有用户显式开启过才显示。 */
export function isMiniAssistantBallEnabled(state: MiniAssistantState): boolean {
  return state.ballEnabled === true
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

export interface TaskPillPlacementOptions {
  readonly ball: Bounds
  readonly pill: Size
  readonly display: Bounds
  /** 需要避开的遮挡区域（例如可见的悬浮面板）。 */
  readonly obstacle?: Bounds | undefined
  readonly gap?: number
}

const TASK_PILL_OBSTACLE_MARGIN = 4

function rectanglesOverlap(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/**
 * 计算任务胶囊相对悬浮球的位置：优先球下方，其次上方，再尝试左右两侧。
 * 传入 obstacle 时自动避开与遮挡区域重叠的位置，避免胶囊压在面板上。
 */
export function placeTaskPill(options: TaskPillPlacementOptions): Point {
  const gap = options.gap ?? 6
  const { ball, pill, display, obstacle } = options
  const clamp = (point: Point): Point => clampToBounds(point, pill.width, pill.height, display)
  const centeredX = Math.round(ball.x + ball.width / 2 - pill.width / 2)
  const centeredY = Math.round(ball.y + ball.height / 2 - pill.height / 2)
  const belowY = ball.y + ball.height + gap
  const below = clamp({ x: centeredX, y: belowY })
  const above = clamp({ x: centeredX, y: ball.y - pill.height - gap })
  const right = clamp({ x: ball.x + ball.width + gap, y: centeredY })
  const left = clamp({ x: ball.x - pill.width - gap, y: centeredY })
  const fallback = belowY + pill.height <= display.y + display.height
    ? below
    : above
  if (obstacle === undefined) return fallback
  const blocked: Bounds = {
    x: obstacle.x - TASK_PILL_OBSTACLE_MARGIN,
    y: obstacle.y - TASK_PILL_OBSTACLE_MARGIN,
    width: obstacle.width + TASK_PILL_OBSTACLE_MARGIN * 2,
    height: obstacle.height + TASK_PILL_OBSTACLE_MARGIN * 2,
  }
  for (const candidate of [below, above, right, left]) {
    const rect: Bounds = { ...candidate, width: pill.width, height: pill.height }
    if (!rectanglesOverlap(rect, blocked)) return candidate
  }
  return fallback
}
