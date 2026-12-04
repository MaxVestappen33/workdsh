import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { HOST_DIAGNOSTICS_FILENAME, HOST_RAW_STACK_LOG, hostDiagnosticsNodeOptions, prepareHostDiagnostics } from '../src/host-diagnostics.ts'

const scratch = (): string => mkdtempSync(join(tmpdir(), 'workdsh-host-diagnostics-'))

it('writes the host preload into the log directory and enables a large stack', () => {
  const directory = scratch()
  const file = prepareHostDiagnostics(directory)
  expect(file).toBe(join(directory, HOST_DIAGNOSTICS_FILENAME))
  const source = readFileSync(file!, 'utf8')
  expect(source).toContain('uncaughtExceptionMonitor')
  expect(source).toContain('reflect.set-recursion')
  // NODE_OPTIONS 会吞掉反斜杠，Windows 路径以正斜杠传给 Node。
  expect(hostDiagnosticsNodeOptions(file)).toEqual(['--stack-trace-limit=100000', '--require', `"${file!.replace(/\\/gu, '/')}"`])
})

it('records the property and caller when Reflect.set recurses before the stack overflows', () => {
  const directory = scratch()
  const file = prepareHostDiagnostics(directory)!
  const script = [
    "const o = {}; let n = 0;",
    "Object.defineProperty(o, 'probeProp', { configurable: true, set(value) { if (n++ < 400) Reflect.set(o, 'probeProp', value, o) } });",
    "Reflect.set(o, 'probeProp', 1, o);",
  ].join('')
  spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, WORKDSH_LOG_DIR: directory, NODE_OPTIONS: hostDiagnosticsNodeOptions(file).join(' ') },
    encoding: 'utf8',
    timeout: 20_000,
  })
  const log = readFileSync(join(directory, HOST_RAW_STACK_LOG), 'utf8')
  expect(log).toContain('reflect.set-recursion')
  expect(log).toContain('property=probeProp')
  expect(log).toContain('Reflect.set recursion probe')
})

it('keeps the caller frames of an overflowing rejection outside the official collapsed log', () => {
  const directory = scratch()
  const file = prepareHostDiagnostics(directory)!
  const script = "function f(n){ if (n > 400) throw new Error('probe'); return f(n + 1) } Promise.resolve().then(() => f(0))"
  spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, WORKDSH_LOG_DIR: directory, NODE_OPTIONS: hostDiagnosticsNodeOptions(file).join(' ') },
    encoding: 'utf8',
    timeout: 20_000,
  })
  const log = readFileSync(join(directory, HOST_RAW_STACK_LOG), 'utf8')
  expect(log).toContain('unhandledRejection')
  expect(log).toContain('probe')
  // 原始栈不经过 util.inspect 的重复帧折叠，调用链应完整保留。
  expect(log.split('\n').length).toBeGreaterThan(400)
})
