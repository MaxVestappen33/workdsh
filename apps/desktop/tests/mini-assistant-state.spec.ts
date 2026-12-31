import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  ballMetrics,
  clampToBounds,
  defaultBallPosition,
  fitPanelSize,
  isMiniAssistantBallEnabled,
  MINI_ASSISTANT_STATE_FILENAME,
  normalizeBallScale,
  normalizePanelMode,
  placeTaskPill,
  readBallScale,
  readMiniAssistantState,
  readPanelMode,
  readPanelPinned,
  updateMiniAssistantState,
  writeMiniAssistantState,
} from '../src/mini-assistant-state.ts'

const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 }
const SECONDARY = { x: 1920, y: 0, width: 1280, height: 1024 }
const PANEL_PREFERRED = { width: 420, height: 720 }
const PANEL_MIN = { width: 360, height: 480 }

function withDirectory(run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'workdsh-mini-assistant-state-'))
  try {
    run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

it('places the floating ball on the right edge, vertically centered', () => {
  expect(defaultBallPosition(PRIMARY, 52, 52)).toEqual({ x: 1844, y: 494 })
})

it('keeps the ball position and switch in one state file', () => {
  withDirectory((directory) => {
    expect(readMiniAssistantState(directory)).toEqual({})
    writeMiniAssistantState(directory, {
      ball: { x: 120, y: 240 },
      panel: { x: 400, y: 300 },
      ballEnabled: false,
    })
    expect(readMiniAssistantState(directory)).toEqual({
      ball: { x: 120, y: 240 },
      panel: { x: 400, y: 300 },
      ballEnabled: false,
    })
  })
})

it('preserves unrelated fields when only one value is updated', () => {
  withDirectory((directory) => {
    writeMiniAssistantState(directory, { panel: { x: 400, y: 300 }, ballEnabled: false })
    updateMiniAssistantState(directory, { ball: { x: 10, y: 20 } })
    expect(readMiniAssistantState(directory)).toEqual({
      ball: { x: 10, y: 20 },
      panel: { x: 400, y: 300 },
      ballEnabled: false,
    })
  })
})

it('treats a missing switch value as disabled and honours an explicit enable', () => {
  withDirectory((directory) => {
    expect(isMiniAssistantBallEnabled(readMiniAssistantState(directory))).toBe(false)
    writeMiniAssistantState(directory, { ballEnabled: true })
    expect(isMiniAssistantBallEnabled(readMiniAssistantState(directory))).toBe(true)
    updateMiniAssistantState(directory, { ballEnabled: false })
    expect(isMiniAssistantBallEnabled(readMiniAssistantState(directory))).toBe(false)
  })
})

it('ignores a corrupt state file instead of failing startup', () => {
  withDirectory((directory) => {
    writeFileSync(join(directory, MINI_ASSISTANT_STATE_FILENAME), '{ not json')
    expect(readMiniAssistantState(directory)).toEqual({})
    writeFileSync(join(directory, MINI_ASSISTANT_STATE_FILENAME), JSON.stringify({ ball: { x: 'a', y: 0 } }))
    expect(readMiniAssistantState(directory)).toEqual({})
  })
})

it('leaves an on-screen position untouched', () => {
  expect(clampToBounds({ x: 300, y: 400 }, 52, 52, PRIMARY)).toEqual({ x: 300, y: 400 })
})

it('pulls an off-screen position back into the nearest display', () => {
  expect(clampToBounds({ x: 5000, y: 5000 }, 52, 52, PRIMARY)).toEqual({ x: 1868, y: 988 })
  expect(clampToBounds({ x: -400, y: -80 }, 52, 52, PRIMARY)).toEqual({ x: 0, y: 0 })
})

it('clamps against the secondary display it was moved to', () => {
  expect(clampToBounds({ x: 3150, y: 1000 }, 420, 720, SECONDARY)).toEqual({ x: 2780, y: 304 })
})

it('keeps the preferred panel size on a normal work area', () => {
  expect(fitPanelSize(PRIMARY, PANEL_PREFERRED, PANEL_MIN)).toEqual(PANEL_PREFERRED)
})

it('defaults the panel mode to task and rejects unknown values', () => {
  expect(readPanelMode({})).toBe('task')
  expect(readPanelMode({ panelMode: 'web' })).toBe('web')
  expect(normalizePanelMode('assistant')).toBe('assistant')
  expect(normalizePanelMode('unknown')).toBe('task')
  expect(normalizePanelMode(undefined)).toBe('task')
})

it('shrinks the panel to fit a small work area without crossing the minimum', () => {
  expect(fitPanelSize({ x: 0, y: 0, width: 1024, height: 600 }, PANEL_PREFERRED, PANEL_MIN))
    .toEqual({ width: 420, height: 600 })
  expect(fitPanelSize({ x: 0, y: 0, width: 800, height: 400 }, PANEL_PREFERRED, PANEL_MIN))
    .toEqual({ width: 420, height: 480 })
})

it('maps 100% to the original ball size and keeps window/icon in sync', () => {
  expect(ballMetrics(100)).toEqual({ tile: 42, window: 52, icon: 30 })
  expect(ballMetrics(60)).toEqual({ tile: 25, window: 35, icon: 18 })
  expect(ballMetrics(150)).toEqual({ tile: 63, window: 73, icon: 45 })
})

it('clamps the ball scale to 60-150 and falls back to 100%', () => {
  expect(normalizeBallScale(200)).toBe(150)
  expect(normalizeBallScale(10)).toBe(60)
  expect(normalizeBallScale('big')).toBe(100)
  expect(normalizeBallScale(Number.NaN)).toBe(100)
  expect(normalizeBallScale(112.6)).toBe(113)
  expect(readBallScale({})).toBe(100)
  expect(readBallScale({ ballScale: 75 })).toBe(75)
})

it('round-trips the ball scale through the state file', () => {
  withDirectory((directory) => {
    writeMiniAssistantState(directory, { ballScale: 130, ballEnabled: true })
    expect(readMiniAssistantState(directory)).toEqual({ ballScale: 130, ballEnabled: true })
    writeMiniAssistantState(directory, { ballScale: 999 })
    expect(readMiniAssistantState(directory)).toEqual({ ballScale: 150 })
  })
})

it('does not pin the panel by default and honours an explicit opt-in', () => {
  expect(readPanelPinned({})).toBe(false)
  expect(readPanelPinned({ panelPinned: true })).toBe(true)
  expect(readPanelPinned({ panelPinned: false })).toBe(false)
})

it('places the task pill below the ball and flips above at the bottom edge', () => {
  const ball = { x: 1844, y: 494, width: 52, height: 52 }
  const pill = { width: 136, height: 34 }
  expect(placeTaskPill({ ball, pill, display: PRIMARY })).toEqual({ x: 1784, y: 552 })
  expect(placeTaskPill({ ball: { x: 1800, y: 960, width: 52, height: 52 }, pill, display: PRIMARY }))
    .toEqual({ x: 1758, y: 920 })
})

it('moves the task pill away from an overlapping panel', () => {
  const ball = { x: 100, y: 100, width: 52, height: 52 }
  const pill = { width: 136, height: 34 }
  const panel = { x: 0, y: 150, width: 300, height: 300 }
  expect(placeTaskPill({ ball, pill, display: PRIMARY, obstacle: panel })).toEqual({ x: 58, y: 60 })
  expect(placeTaskPill({ ball, pill, display: PRIMARY, obstacle: { x: 0, y: 0, width: 1920, height: 1040 } }))
    .toEqual({ x: 58, y: 158 })
})
