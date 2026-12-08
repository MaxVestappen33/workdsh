import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  clampToBounds,
  defaultBallPosition,
  fitPanelSize,
  isMiniAssistantBallEnabled,
  MINI_ASSISTANT_STATE_FILENAME,
  readMiniAssistantState,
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

it('treats a missing switch value as enabled and honours an explicit disable', () => {
  withDirectory((directory) => {
    expect(isMiniAssistantBallEnabled(readMiniAssistantState(directory))).toBe(true)
    writeMiniAssistantState(directory, { ballEnabled: false })
    expect(isMiniAssistantBallEnabled(readMiniAssistantState(directory))).toBe(false)
    updateMiniAssistantState(directory, { ballEnabled: true })
    expect(isMiniAssistantBallEnabled(readMiniAssistantState(directory))).toBe(true)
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

it('shrinks the panel to fit a small work area without crossing the minimum', () => {
  expect(fitPanelSize({ x: 0, y: 0, width: 1024, height: 600 }, PANEL_PREFERRED, PANEL_MIN))
    .toEqual({ width: 420, height: 600 })
  expect(fitPanelSize({ x: 0, y: 0, width: 800, height: 400 }, PANEL_PREFERRED, PANEL_MIN))
    .toEqual({ width: 420, height: 480 })
})
