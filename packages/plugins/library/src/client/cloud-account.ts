/** 账号登录模式探针：只对 /api/auth/me 的 desktop + 账号档案开放云端资料库入口。 */
import { useEffect, useState } from 'react'

const ACCOUNT_PATH = '/api/auth/me'
const PROBE_TIMEOUT_MS = 8_000

let cached: boolean | undefined
let pending: Promise<boolean> | undefined

async function probeAccount(): Promise<boolean> {
  try {
    const response = await fetch(ACCOUNT_PATH, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
    if (!response.ok) return false
    const value = await response.json() as { desktop?: unknown; displayName?: unknown }
    return value?.desktop === true && typeof value.displayName === 'string' && value.displayName.length > 0
  } catch {
    return false
  }
}

/**
 * 返回 true 表示桌面账号模式，false 表示其它形态（Web、未登录、企业等）。
 * undefined 表示探测尚未完成，调用方此时不渲染入口，避免先闪一下再消失。
 */
export function useDesktopAccount(): boolean | undefined {
  const [value, setValue] = useState<boolean | undefined>(cached)
  useEffect(() => {
    if (cached !== undefined) { setValue(cached); return }
    pending ??= probeAccount().then((result) => { cached = result; return result })
    let active = true
    void pending.then((result) => { if (active) setValue(result) })
    return () => { active = false }
  }, [])
  return value
}
