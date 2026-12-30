import { expect, it, vi } from 'vitest'
import type { ServerConfig } from '../src/app-config.ts'

/**
 * 回归：后台改了用户姓名后，客户端点「刷新缓存」必须立刻拿到新值。
 * 旧的 /auth/me 只返回登录时的内存快照，不产生后台请求，所以按钮永远读到旧姓名，
 * 只能等 syncIntervalSeconds（默认 300 秒）的周期同步。这里新增 /auth/refresh 让 Main 回源。
 */
vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => false, encryptString: vi.fn(), decryptString: vi.fn() } }))

const config = {
  baseUrl: 'http://127.0.0.1:18080/ytsj-ai',
  loginPath: '/sys/pcClientLogin',
  logoutPath: '/sys/logout',
  mePath: '/sys/pcClientVerifyUser',
  syncIntervalSeconds: 300,
} as unknown as ServerConfig

const user = {
  userId: 'u-1', username: 'admin', displayName: '管理员',
  organizationId: 'org-1', organizationName: '某单位', role: 'member',
}

function backend(realname: string, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(status === 200
    ? { code: 200, result: { id: 'u-1', username: 'admin', realname, orgCode: 'org-1', orgCodeTxt: '某单位' } }
    : { code: 401, message: '登录已失效，请重新登录。' }), {
    status, headers: { 'content-type': 'application/json' },
  })) as unknown as typeof fetch
}

it('refreshes the Main snapshot from the backend before /auth/me serves the new name', async () => {
  const { AccountLogin, startAccountAuthority } = await import('../src/member-auth.ts')
  const login = AccountLogin.restore(config, user, 'token', { id: 'u-1' }, false, backend('系统管理员'))
  const authority = await startAccountAuthority(login, () => {})
  const headers = { authorization: `Bearer ${authority.key}` }
  try {
    expect((await (await fetch(`${authority.url}/auth/me`, { headers })).json()).displayName).toBe('管理员')
    const refreshed = await fetch(`${authority.url}/auth/refresh`, { method: 'POST', headers })
    expect(refreshed.status).toBe(200)
    expect(await refreshed.json()).toEqual({ ok: true, changed: true })
    expect((await (await fetch(`${authority.url}/auth/me`, { headers })).json()).displayName).toBe('系统管理员')
  } finally { await authority.close() }
})

it('reports a definitive backend rejection instead of leaving the snapshot stale silently', async () => {
  const { AccountLogin, startAccountAuthority } = await import('../src/member-auth.ts')
  const login = AccountLogin.restore(config, user, 'token', { id: 'u-1' }, false, backend('管理员', 401))
  const unauthorized = vi.fn()
  const authority = await startAccountAuthority(login, () => {}, unauthorized)
  try {
    const response = await fetch(`${authority.url}/auth/refresh`, { method: 'POST', headers: { authorization: `Bearer ${authority.key}` } })
    expect(response.status).toBe(401)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(unauthorized).toHaveBeenCalledOnce()
  } finally { await authority.close() }
})
