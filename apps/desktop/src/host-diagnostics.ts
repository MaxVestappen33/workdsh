import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 宿主诊断预加载。
 *
 * 官方 dsh-app-boot 用 `util.inspect(error)` 打印未处理拒绝；Node 24 的 inspect
 * 会把重复栈帧折叠成 `... collapsed N duplicate lines ...`。当故障是 Cordis
 * traceable Proxy 的 set 递归（`Reflect.set` 在 index.js:151 与 :101 之间反复）
 * 时，折叠后的日志只剩递归帧，看不到真正的调用方。
 *
 * 这里在宿主进程启动前注入一个极小的预加载：
 * - 调大 `Error.stackTraceLimit`，让 V8 在栈溢出时仍保留调用方帧；
 * - 自己写一份未折叠的 `err.stack`（含 cause / AggregateError），落到日志目录，
 *   随运行日志包一起导出。
 * 只在异常路径写文件，正常运行时没有额外开销；也不改变官方错误处理与退出行为。
 */
export const HOST_DIAGNOSTICS_FILENAME = 'host-diagnostics.cjs'
export const HOST_RAW_STACK_LOG = 'host-raw-stack.log'
/** V8 默认只保留 10 帧；栈溢出时调用方帧在底部，必须放大才能带出来。 */
export const HOST_STACK_TRACE_LIMIT = 100_000

const SOURCE = String.raw`'use strict'
const fs = require('node:fs')
const path = require('node:path')

try {
  const configured = Number(process.env.WORKDSH_HOST_STACK_LIMIT)
  Error.stackTraceLimit = Number.isFinite(configured) && configured > 0 ? configured : 100000
} catch {}

const MAX_BYTES = 8 * 1024 * 1024

function describe(value) {
  try {
    if (value === null) return 'null'
    const kind = typeof value
    if (kind !== 'object' && kind !== 'function') return kind
    const name = value.constructor && value.constructor.name
    return name ? 'object:' + name : 'object'
  } catch {
    return 'unknown'
  }
}

function record(label, error) {
  try {
    const directory = process.env.WORKDSH_LOG_DIR
    if (!directory) return
    fs.mkdirSync(directory, { recursive: true })
    const file = path.join(directory, 'host-raw-stack.log')
    try {
      if (fs.statSync(file).size > MAX_BYTES) fs.writeFileSync(file, '')
    } catch {}
    const parts = []
    const seen = new Set()
    const visit = (value, depth) => {
      if (!(value instanceof Error) || seen.has(value) || depth > 8) {
        parts.push(String(value))
        return
      }
      seen.add(value)
      // stack 已含 "Name: message" 首行；缺失时才自己拼，避免重复。
      parts.push(typeof value.stack === 'string' && value.stack ? value.stack : (value.name || 'Error') + ': ' + value.message)
      if (value.cause !== undefined) visit(value.cause, depth + 1)
      if (value instanceof AggregateError) {
        for (const item of value.errors) visit(item, depth + 1)
      }
    }
    visit(error, 0)
    fs.appendFileSync(file, '\n===== ' + new Date().toISOString() + ' ' + label
      + ' pid=' + process.pid + ' =====\n' + parts.join('\n-----\n') + '\n')
  } catch {}
}

// Cordis 的 traceable/withProps Proxy 在 setter 互相转发时会形成
// Reflect.set -> index.js:151 -> index.js:101 -> Reflect.set 的无限递归。
// 等栈溢出再抓只能看到递归帧；这里在深度阈值处主动抓一张带完整调用方的栈，
// 并记录属性名与目标类型，下一次现场即可直接指认触发的插件与赋值。
const originalSet = Reflect.set
let setDepth = 0
let setProbeDone = false
Reflect.set = function (target, property, value, receiver) {
  if (!setProbeDone && setDepth >= 300) {
    setProbeDone = true
    try {
      record('reflect.set-recursion depth=' + setDepth + ' property=' + String(property)
        + ' target=' + describe(target) + ' receiver=' + describe(receiver),
        new Error('Reflect.set recursion probe'))
    } catch {}
  }
  setDepth += 1
  try {
    return originalSet(target, property, value, receiver)
  } finally {
    setDepth -= 1
  }
}

// monitor 监听器不会阻止默认的未捕获异常退出，只负责把原始栈写出来。
process.on('uncaughtExceptionMonitor', (error, origin) => record('uncaughtException:' + origin, error))
process.on('unhandledRejection', error => {
  record('unhandledRejection', error)
  // 官方 app-boot 会注册自己的 unhandledRejection 并 exit(1)；只有它不在时才模拟
  // Node 默认的致命退出，避免因为多了一个监听器而改变宿主行为。
  if (process.listenerCount('unhandledRejection') === 1) process.exit(1)
})

record('preload-loaded stackTraceLimit=' + Error.stackTraceLimit, 'loaded')
`

let prepared: { directory: string, file: string } | undefined

/** 把诊断预加载写到日志目录并返回绝对路径；写失败返回 undefined，宿主照常启动。 */
export function prepareHostDiagnostics(directory: string): string | undefined {
  if (prepared?.directory === directory) return prepared.file
  const file = join(directory, HOST_DIAGNOSTICS_FILENAME)
  try {
    mkdirSync(directory, { recursive: true })
    let current = ''
    try { current = readFileSync(file, 'utf8') } catch { /* 首次写入或旧文件不可读 */ }
    if (current !== SOURCE) writeFileSync(file, SOURCE, 'utf8')
    prepared = { directory, file }
    return file
  } catch {
    return undefined
  }
}

/** 宿主 NODE_OPTIONS 里的诊断参数；路径带空格时 Node 依赖这层引号。 */
export function hostDiagnosticsNodeOptions(preload: string | undefined): string[] {
  // NODE_OPTIONS 会按转义规则处理反斜杠，Windows 路径需改用正斜杠才能被解析。
  const normalized = preload?.replace(/\\/gu, '/')
  return ['--stack-trace-limit=' + HOST_STACK_TRACE_LIMIT, ...(normalized ? ['--require', `"${normalized}"`] : [])]
}
