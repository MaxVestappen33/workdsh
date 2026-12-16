import type { Context } from '@deepseek-ai/cordis'
import { ProfileSyncService } from './service.js'
import { registerProfileSyncConnection } from './connection-api.js'
import type { ProfileSyncOptions } from './constants.js'

export * from './constants.js'
export * from './contract.js'
export * from './paths.js'
export * from './service.js'
export * from './connection-api.js'

export const name = 'workdsh-plugin-profile-sync'
/** 只依赖 connection 注册 Host 路由；后台与身份通道经 ctx.reflect 按需读取。 */
export const inject = ['connection']

export function apply(ctx: Context, options: ProfileSyncOptions = {}): void {
  ctx.plugin(ProfileSyncService, options)
  ctx.plugin({
    name: 'workdsh-profile-sync-integration',
    inject: [...inject, 'workdshProfileSync'],
    apply(integration: Context) {
      registerProfileSyncConnection(integration)
    },
  })
}
