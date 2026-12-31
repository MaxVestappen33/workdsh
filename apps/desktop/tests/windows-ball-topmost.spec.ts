import { expect, it } from 'vitest'
import { nativeWindowId } from '../src/windows-ball-topmost.ts'

it('reads an 8-byte little-endian HWND (win32/x64)', () => {
  const handle = Buffer.alloc(8)
  handle.writeBigUInt64LE(0x0000000000020e5cn, 0)
  expect(nativeWindowId({ getNativeWindowHandle: () => handle })).toBe('134748')
})

it('reads a 4-byte little-endian HWND (win32/ia32)', () => {
  const handle = Buffer.alloc(4)
  handle.writeUInt32LE(0x00020e5c, 0)
  expect(nativeWindowId({ getNativeWindowHandle: () => handle })).toBe('134748')
})

it('returns undefined for an undersized or empty handle', () => {
  expect(nativeWindowId({ getNativeWindowHandle: () => Buffer.alloc(0) })).toBeUndefined()
  expect(nativeWindowId({ getNativeWindowHandle: () => Buffer.alloc(2) })).toBeUndefined()
})

it('returns undefined when getNativeWindowHandle throws', () => {
  expect(
    nativeWindowId({
      getNativeWindowHandle: () => {
        throw new Error('boom')
      },
    }),
  ).toBeUndefined()
})
