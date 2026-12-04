import type { Context } from '@deepseek-ai/cordis';

/** 连接器安装/启用前的资产闸门判定；手工 RPC 与技能级联依赖共用。 */
interface AssetAccessGate {
  enabled(assetType: 'mcp'): boolean;
  refreshSnapshotForced?(signal?: AbortSignal): Promise<boolean>;
  decide(request: { assetType: 'mcp'; assetId: string; usage: 'write' }): Promise<{ allow: boolean; reason: string; message: string }>;
}

export class AssetGateDenied extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'AssetGateDenied';
  }
}

const REFRESHABLE_GATE_REASONS = new Set<string>([
  'gate/denied-not-entitled',
  'gate/denied-expired',
  'gate/denied-snapshot-stale',
  'gate/denied-no-snapshot',
]);

/** 写操作前判授权；闸门关闭或未安装时直接放行。 */
export async function requireAsset(ctx: Context, assetId: string): Promise<void> {
  const gate = ctx.reflect.get('workdshAssetGate') as AssetAccessGate | undefined;
  if (!gate?.enabled('mcp')) return;
  const request = { assetType: 'mcp' as const, assetId, usage: 'write' as const };
  const decision = await gate.decide(request);
  if (decision.allow) return;
  if (!gate.refreshSnapshotForced || !REFRESHABLE_GATE_REASONS.has(decision.reason)) {
    throw new AssetGateDenied(decision.reason, decision.message);
  }
  const refreshed = await gate.refreshSnapshotForced();
  if (!refreshed) throw new AssetGateDenied(decision.reason, '授权状态刷新失败，请稍后重试。');
  const retried = await gate.decide(request);
  if (retried.allow) return;
  throw new AssetGateDenied(retried.reason, REFRESHABLE_GATE_REASONS.has(retried.reason)
    ? '授权尚未生效，请稍后再试。'
    : retried.message);
}
