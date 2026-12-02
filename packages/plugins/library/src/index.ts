import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-storage-domain';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-tools';
import { LibraryManager, type LibraryManagerOptions } from './services/library-manager.js';
import { registerLibraryConnection } from './remote/connection-api.js';
import { registerCloudLibraryConnection } from './remote/cloud-api.js';
import { registerLibraryTools } from './tools/library-tools.js';
import { registerLibraryContextInjection } from './runtime/context-injection.js';
import { CloudLibraryService, type CloudLibraryServiceOptions } from './cloud/service.js';

export * from './services/library-manager.js';
export * from './services/converters.js';
export * from './storage/domain.js';
export * from './runtime/context-injection.js';
export * from './remote/connection-api.js';
export * from './remote/cloud-api.js';
export * from './tools/library-tools.js';
export * from './cloud/service.js';
export * from './cloud/limits.js';
export * from './cloud/coordinates.js';
export * from './cloud/state.js';
export * from './cloud/contract.js';
export * from './cloud/resources.js';

/** 插件配置：资料库本体 + 云端资料库接口路径（由载体配置注入）。 */
export interface LibraryPluginOptions extends LibraryManagerOptions {
  readonly cloudLibrary?: CloudLibraryServiceOptions;
}

export const name = 'workdsh-plugin-library';
export const inject = ['storageDomain', 'connection', 'tools', 'systemPrompt', 'workdshIdentity'];

export async function apply(ctx: Context, options: LibraryPluginOptions = {}): Promise<void> {
  await ctx.plugin(LibraryManager, options);
  await ctx.plugin(CloudLibraryService, { ...(options.cloudLibrary ?? {}) });
  await ctx.plugin({ name: 'workdsh-library-integration', inject: [...inject, 'workdshLibrary', 'workdshCloudLibrary'], apply(integration: Context) { registerLibraryConnection(integration); registerCloudLibraryConnection(integration); registerLibraryTools(integration); registerLibraryContextInjection(integration); } });
}
