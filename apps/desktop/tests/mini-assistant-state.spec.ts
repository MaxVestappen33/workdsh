import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  clampToBounds,
  defaultBallPosition,
  isMiniAssistantBallEnabled,
  MINI_ASSISTANT_STATE_FILENAME,
  readMiniAssistantState,
  updateMiniAssistantState,
  writeMiniAssistantState,
} from '../src/mini-assistant-state.ts'

const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 }
const SECONDARY = { x: 1920, y: 0, width: 1280, height: 1024 }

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
