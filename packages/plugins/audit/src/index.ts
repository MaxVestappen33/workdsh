import { Context, Service } from '@deepseek-ai/cordis';
import { defineDomain, domainTable, type Domain, type KvTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import type { AuditEvent, AuditService } from 'workdsh-contracts';
import { GovernanceContractError } from './governance.js';

const bounded = z.string().min(1).max(256).refine((value) => !/[\u0000-\u001f]/.test(value));
const resourceRefSchema = z.object({ domain: bounded, id: bounded, revision: bounded.optional() });
const auditEventSchema: z.ZodType<AuditEvent> = z.object({
  id: bounded,
  occurredAt: z.iso.datetime(),
  requestId: bounded,
  principalId: bounded,
  organizationId: bounded,
  action: bounded,
  target: resourceRefSchema.optional(),
  outcome: z.enum(['succeeded', 'denied', 'failed', 'cancelled', 'unknown']),
  code: bounded,
  sessionId: bounded.optional(),
  runId: bounded.optional(),
  references: z.record(z.string(), z.string()).optional(),
});

const auditEventTable = domainTable<string, AuditEvent>(auditEventSchema);

/**
 * 插件配置。`enabled` 默认关闭：本地审计日志当前没有读取方（无上报、无查询、无导出），
 * 而官方 `per-record` 存储层在打开域时用 `Promise.all` 并发读取整表（一条事件一个文件），
 * 条数直接等于同时打开的文件数。默认关闭后审计插件连索引域都不会打开，从机制上消除
 * 句柄耗尽（EMFILE）。需要写入时在 Host 配置里显式传 `{ enabled: true }`（集成测试即如此）。
 */
/** 单个分片域的最大事件条数：任何一次打开最多并发读这么多个文件，远低于进程句柄预算。 */
export const MAX_SHARD_RECORDS = 500;
/** 全部分片累计的事件条数上限：超过后滚动淘汰最旧分片，磁盘占用恒定有界。 */
export const MAX_TOTAL_RECORDS = 800;

export interface AuditJournalConfig {
  readonly enabled?: boolean;
  /** 覆盖单片上限（默认 `MAX_SHARD_RECORDS`），主要用于容量策略的集成测试。 */
  readonly maxShardRecords?: number;
  /** 覆盖累计上限（默认 `MAX_TOTAL_RECORDS`），主要用于容量策略的集成测试。 */
  readonly maxTotalRecords?: number;
}
/** 保留月数：只保留上个月与本月，更早月份的分片在启动后台裁剪。 */
const RETENTION_MONTHS = 1;

/**
 * 分片事件域。按月域再加一个三位序号，`workdsh_audit_202612_000`；
 * 字典序即时间序，便于按最旧分片滚动淘汰。单片上限见 `MAX_SHARD_RECORDS`。
 */
function shardDomainSpec(shard: string) {
  return defineDomain({
    name: `workdsh_audit_${shard}`,
    version: 1,
    layout: 'per-record',
    tables: { events: auditEventTable },
  });
}

const shardIndexSchema = z.object({
  month: z.string().regex(/^\d{6}$/u),
  records: z.number().int().nonnegative(),
  lastEventAt: z.iso.datetime(),
});
type ShardIndex = z.infer<typeof shardIndexSchema>;

/**
 * 分片索引域。只有寥寥几条索引（最多两三片），用 `per-record` 也不会造成句柄压力；
 * 索引里带 `records`，无需打开所有分片就能算出总记录数。
 */
const shardsDomainSpec = defineDomain({
  name: 'workdsh_audit_shards',
  version: 1,
  layout: 'per-record',
  tables: { shards: domainTable<string, ShardIndex>(shardIndexSchema) },
});

/** `occurredAt` 的 UTC 月份键，`2026-11-19T...` → `202611`；字典序即时间序。 */
function monthKey(iso: string): string {
  return iso.slice(0, 7).replace('-', '');
}

function monthsAgoKey(count: number): string {
  const now = new Date();
  return monthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count, 1)).toISOString());
}

function shardId(month: string, seq: number): string {
  return `${month}_${String(seq).padStart(3, '0')}`;
}
function monthOfShard(id: string): string {
  return id.slice(0, 6);
}
function seqOfShard(id: string): number {
  const parsed = Number(id.slice(7));
  return Number.isFinite(parsed) ? parsed : 0;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workdshAudit: AuditService;
  }
}

const sensitiveReference = /(credential|password|prompt|secret|token)/i;

function validateEvent(event: AuditEvent): void {
  const parsed = auditEventSchema.safeParse(event);
  if (!parsed.success) {
    throw new GovernanceContractError('audit/invalid-event', 'Audit event does not satisfy the durable schema.');
  }
  for (const [key, value] of Object.entries(event.references ?? {})) {
    if (sensitiveReference.test(key)) {
      throw new GovernanceContractError('audit/sensitive-reference', `Audit reference '${key}' is forbidden.`);
    }
    if (key.length > 128 || value.length > 1024 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
      throw new GovernanceContractError('audit/invalid-reference', `Audit reference '${key}' is invalid.`);
    }
  }
}

interface ActiveShard {
  id: string;
  domain: Domain<ReturnType<typeof shardDomainSpec>>;
  events: KvTable<string, AuditEvent>;
}

export class AuditJournal extends Service implements AuditService {
  static inject = ['storageDomain'];
  private readonly enabled: boolean;
  private readonly maxShardRecords: number;
  private readonly maxTotalRecords: number;
  private shards?: KvTable<string, ShardIndex>;
  private active?: ActiveShard;
  /** 所有写入与维护动作的串行链：同一时刻只会打开一个事件分片域。 */
  private appendTail: Promise<void> = Promise.resolve();

  constructor(ctx: Context, config?: AuditJournalConfig) {
    super(ctx, 'workdshAudit');
    // 未传配置时保持关闭：产品默认不写审计，只有显式传 `{ enabled: true }` 才启用。
    this.enabled = config?.enabled === true;
    const positiveInt = (value: number | undefined, fallback: number): number =>
      value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
    this.maxShardRecords = positiveInt(config?.maxShardRecords, MAX_SHARD_RECORDS);
    this.maxTotalRecords = positiveInt(config?.maxTotalRecords, MAX_TOTAL_RECORDS);
  }

  async [Service.init](): Promise<void> {
    // 关闭时不打开任何存储域：既不留句柄风险，也不再产生本地审计文件。
    if (!this.enabled) return;
    const indexDomain = await this.ctx.storageDomain.open(shardsDomainSpec);
    this.ctx.effect(() => () => indexDomain.close(), 'workdshAudit.shardsClose');
    this.shards = indexDomain.table('shards');
    this.ctx.effect(() => async () => {
      await this.flush();
      await this.closeActive();
    }, 'workdshAudit.flush');
    // 过期月份裁剪排进串行链后台执行，不阻塞启动，也不与写入并发打开同名域。
    const prune = this.appendTail.then(async () => { await this.pruneExpired(); });
    this.appendTail = prune.then(() => undefined, () => undefined);
    void prune.catch((error: unknown) => {
      this.ctx.logger.warn(`审计：过期分片裁剪失败（${error instanceof Error ? error.message : String(error)}）。`);
    });
  }

  append(event: AuditEvent, signal?: AbortSignal): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    const result = this.appendTail.then(async () => {
      signal?.throwIfAborted();
      validateEvent(event);
      await this.activate(monthKey(event.occurredAt));
      const active = this.requireActive();
      if (active.events.get(event.id)) throw new GovernanceContractError('audit/duplicate-event', `Audit event '${event.id}' already exists.`);
      await active.events.put(event.id, Object.freeze({ ...event, references: event.references && Object.freeze({ ...event.references }) }));
      await this.bumpIndex(active.id, active.events.size);
      await this.enforceTotalLimit();
    });
    this.appendTail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** 当前已加载分片的事件快照（关闭时为空，跨分片历史不会为查询而整体载入）。 */
  snapshot(): readonly AuditEvent[] {
    if (!this.active) return Object.freeze([] as AuditEvent[]);
    return Object.freeze([...this.active.events.entries()]
      .map(([, event]) => event)
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id)));
  }

  async flush(): Promise<void> {
    await this.appendTail;
  }

  /**
   * 切到目标月份的可用分片：已满 500 条就开下一片，跨月则切到该月的最新分片。
   * 每次只打开一个 ≤500 条的域，因此启动期和写入期都不会出现整表并发加载。
   */
  private async activate(month: string): Promise<void> {
    const shards = this.requireShards();
    const owned = [...shards.entries()]
      .filter(([, index]) => index.month === month)
      .map(([id, index]) => ({ id, records: index.records }))
      .sort((left, right) => left.id.localeCompare(right.id));
    const latest = owned[owned.length - 1];

    if (latest && latest.records < this.maxShardRecords) {
      if (this.active?.id === latest.id) return;
      await this.closeActive();
      await this.openShard(latest.id);
      return;
    }

    await this.closeActive();
    const seq = latest ? seqOfShard(latest.id) + 1 : 0;
    const id = shardId(month, seq);
    await shards.put(id, { month, records: 0, lastEventAt: new Date().toISOString() });
    await this.openShard(id);
  }

  /** 打开分片域并用磁盘真实条数校正索引（异常退出后索引可能漂移）。 */
  private async openShard(id: string): Promise<void> {
    const domain = await this.ctx.storageDomain.open(shardDomainSpec(id));
    const events = domain.table('events');
    this.active = { id, domain, events };
    const index = this.requireShards().get(id);
    if (!index || index.records !== events.size) await this.bumpIndex(id, events.size);
  }

  private async closeActive(): Promise<void> {
    const active = this.active;
    this.active = undefined;
    if (active) await active.domain.close();
  }

  private async bumpIndex(id: string, records: number): Promise<void> {
    const shards = this.requireShards();
    const current = shards.get(id);
    await shards.put(id, {
      month: current?.month ?? monthOfShard(id),
      records,
      lastEventAt: new Date().toISOString(),
    });
  }

  /**
   * 方案 C 兜底：总记录数超过上限时整片淘汰最旧分片（逐条删完再删索引项）。
   * 分片本身 ≤500 条，逐条删除的代价有界，不会像以往那样面对十几万条记录。
   */
  private async enforceTotalLimit(): Promise<void> {
    const shards = this.requireShards();
    const all = [...shards.entries()]
      .map(([id, index]) => ({ id, records: index.records }))
      .sort((left, right) => left.id.localeCompare(right.id));
    let total = all.reduce((sum, shard) => sum + shard.records, 0);
    for (const shard of all) {
      if (total <= this.maxTotalRecords) break;
      if (shard.id === this.active?.id) continue;
      await this.dropShard(shard.id);
      total -= shard.records;
    }
  }

  /** 删除一个分片：逐条清空事件后移除索引项；活动分片由调用方跳过。 */
  private async dropShard(id: string): Promise<void> {
    let domain: Domain<ReturnType<typeof shardDomainSpec>> | undefined;
    try {
      domain = await this.ctx.storageDomain.open(shardDomainSpec(id));
      const events = domain.table('events');
      for (const key of [...events.keys()]) await events.delete(key);
      await this.requireShards().delete(id);
    } catch (error) {
      this.ctx.logger.warn(`审计：分片 ${id} 淘汰失败，保留待下次重试（${error instanceof Error ? error.message : String(error)}）。`);
    } finally {
      await domain?.close();
    }
  }

  /** 过期月份裁剪：按索引里的 month 判断，覆盖分片域，不再遗漏任何历史域。 */
  private async pruneExpired(): Promise<void> {
    const cutoff = monthsAgoKey(RETENTION_MONTHS);
    const expired = [...this.requireShards().entries()]
      .map(([id, index]) => ({ id, month: index.month }))
      .filter((shard) => shard.month < cutoff)
      .sort((left, right) => left.id.localeCompare(right.id));
    for (const shard of expired) {
      if (this.active?.id === shard.id) continue;
      await this.dropShard(shard.id);
    }
  }

  private requireShards(): KvTable<string, ShardIndex> {
    if (!this.shards) throw new GovernanceContractError('audit/not-ready', 'Audit journal is not ready.');
    return this.shards;
  }

  private requireActive(): ActiveShard {
    if (!this.active) throw new GovernanceContractError('audit/not-ready', 'Audit journal is not ready.');
    return this.active;
  }
}

export default AuditJournal;
