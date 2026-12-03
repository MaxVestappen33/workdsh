import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as JsonStorage from '@deepseek-ai/dsh-storage-json';
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain';
import { AccessManager } from '../../../../packages/plugins/access/dist/index.js';
import { AuditJournal } from '../../../../packages/plugins/audit/dist/index.js';

const membershipDirectory = new Map([
  ['organization-a', 'owner-a', 'owner'],
  ['organization-a', 'admin-a', 'admin'],
  ['organization-a', 'member-a', 'member'],
  ['organization-b', 'owner-b', 'owner'],
].map(([organizationId, principalId, role]) => [
  `${organizationId}:${principalId}`,
  { organizationId, principalId, principalKind: 'human', role, state: 'active', revision: `membership-${principalId}-1` },
]));

const identity = {
  id: 'test-identity',
  async resolve() { throw new Error('not used by this Host-side policy test'); },
  profile() { throw new Error('not used by this Host-side policy test'); },
  membership(organizationId, principalId) { return membershipDirectory.get(`${organizationId}:${principalId}`); },
};

const resource = { domain: 'skills', id: 'skill-private-a', revision: 'resource-1' };
const owner = { organizationId: 'organization-a', ownerPrincipalId: 'owner-a', scope: 'personal' };
const actor = (principalId, organizationId = 'organization-a') => ({
  principalId,
  organizationId,
  requestId: `request-${principalId}-${organizationId}`,
  resolvedBy: 'test-identity',
});

async function boot(root, auditConfig = { enabled: true }) {
  const ctx = new Context();
  try {
    ctx.provide('workdshIdentity', identity);
    await ctx.plugin(Storage);
    await ctx.plugin(JsonStorage, { root });
    await ctx.plugin(StorageDomain, { backend: 'json' });
    await ctx.plugin(AuditJournal, auditConfig);
    await ctx.plugin(AccessManager);
    return ctx;
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

test('access denies cross-organization and admin private reads, grants explicitly, then revokes immediately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-access-'));
  let ctx;
  try {
    ctx = await boot(root);
    assert.equal((await ctx.workdshAccess.authorize({ actor: actor('owner-a'), action: 'manage', resource, owner })).effect, 'allow');
    const adminDecision = await ctx.workdshAccess.authorize({ actor: actor('admin-a'), action: 'read', resource, owner });
    assert.equal(adminDecision.effect, 'deny');
    assert.equal(adminDecision.code, 'access/not-granted');
    const crossOrganization = await ctx.workdshAccess.authorize({
      actor: actor('owner-b', 'organization-b'), action: 'read', resource, owner,
    });
    assert.equal(crossOrganization.effect, 'deny');
    assert.equal(crossOrganization.code, 'access/cross-organization');

    const grant = {
      id: 'grant-member-a-read',
      organizationId: 'organization-a',
      subjectPrincipalId: 'member-a',
      resource,
      actions: ['read'],
      revision: 'grant-revision-1',
    };
    await ctx.workdshAccess.putGrant(actor('owner-a'), owner, grant);
    const granted = await ctx.workdshAccess.authorize({ actor: actor('member-a'), action: 'read', resource, owner });
    assert.equal(granted.effect, 'allow');
    assert.equal(granted.code, 'access/explicit-grant');
    assert.deepEqual(granted.grantIds, ['grant-member-a-read']);
    const activeMembership = membershipDirectory.get('organization-a:member-a');
    membershipDirectory.set('organization-a:member-a', { ...activeMembership, state: 'suspended', revision: 'membership-member-a-2' });
    try {
      const suspended = await ctx.workdshAccess.authorize({ actor: actor('member-a'), action: 'read', resource, owner });
      assert.equal(suspended.effect, 'deny');
      assert.equal(suspended.code, 'access/inactive-membership');
    } finally {
      membershipDirectory.set('organization-a:member-a', activeMembership);
    }
    assert.equal((await ctx.workdshAccess.authorize({ actor: actor('member-a'), action: 'edit', resource, owner })).effect, 'deny');
    await assert.rejects(
      ctx.workdshAccess.putGrant(actor('owner-a'), owner, { ...grant, revision: 'grant-revision-2' }),
      { code: 'access/revision-conflict' },
    );
    assert.equal(await ctx.workdshAccess.revokeGrant(actor('owner-a'), owner, grant.id, grant.revision), true);
    const revoked = await ctx.workdshAccess.authorize({ actor: actor('member-a'), action: 'read', resource, owner });
    assert.equal(revoked.effect, 'deny');
    assert.equal(revoked.code, 'access/not-granted');

    const events = ctx.workdshAudit.snapshot();
    assert.ok(events.some((event) => event.code === 'access/cross-organization' && event.outcome === 'denied'));
    assert.ok(events.some((event) => event.code === 'access/grant-succeeded'));
    assert.ok(events.some((event) => event.code === 'access/revoke-succeeded'));
    assert.ok(events.every((event) => !Object.keys(event.references ?? {}).some((key) => /prompt|secret|token|credential/i.test(key))));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('access grants and audit records survive a cold Host restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-access-cold-'));
  let first;
  let second;
  try {
    first = await boot(root);
    const grant = {
      id: 'grant-cold-restart', organizationId: 'organization-a', subjectPrincipalId: 'member-a',
      resource, actions: ['use'], revision: 'grant-cold-1',
    };
    await first.workdshAccess.putGrant(actor('owner-a'), owner, grant);
    const eventCount = first.workdshAudit.snapshot().length;
    await first.fiber.dispose();
    first = undefined;

    second = await boot(root);
    const decision = await second.workdshAccess.authorize({ actor: actor('member-a'), action: 'use', resource, owner });
    assert.equal(decision.effect, 'allow');
    assert.deepEqual(decision.grantIds, ['grant-cold-restart']);
    assert.ok(second.workdshAudit.snapshot().length > eventCount);
  } finally {
    if (first) await first.fiber.dispose();
    if (second) await second.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

const monthOf = (iso) => iso.slice(0, 7).replace('-', '');
function monthsAgoIso(count) {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count, 15, 12)).toISOString();
}

test('audit partitions events by month and prunes expired months', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-audit-month-'));
  let first;
  let second;
  const event = (id, occurredAt) => ({
    id, occurredAt, requestId: `request-${id}`, principalId: 'owner-a', organizationId: 'organization-a',
    action: 'test.audit', outcome: 'succeeded', code: 'test/succeeded',
  });
  const currentIso = new Date().toISOString();
  const oldIso = monthsAgoIso(8);
  // 分片域名是 `workdsh_audit_<YYYYMM>_<NNN>`，每月从 000 开始。
  const oldDir = join(root, `workdsh_audit_${monthOf(oldIso)}_000`, 'events');
  const currentDir = join(root, `workdsh_audit_${monthOf(currentIso)}_000`, 'events');
  try {
    first = await boot(root);
    await first.workdshAudit.append(event('audit-old', oldIso));
    await first.workdshAudit.append(event('audit-current', currentIso));
    assert.deepEqual(await readdir(oldDir), ['audit-old.json']);
    assert.deepEqual(await readdir(currentDir), ['audit-current.json']);
    await first.fiber.dispose();
    first = undefined;

    second = await boot(root);
    // 过期月份在后台裁剪：至少扫到一次 7 个月前以外的目录被清空。
    let remaining = await readdir(oldDir).catch(() => []);
    for (let attempt = 0; attempt < 60 && remaining.length > 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      remaining = await readdir(oldDir).catch(() => []);
    }
    assert.deepEqual(remaining, []);
    assert.deepEqual(await readdir(currentDir), ['audit-current.json']);
  } finally {
    if (first) await first.fiber.dispose();
    if (second) await second.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('audit rejects duplicate IDs and sensitive references', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-audit-'));
  let ctx;
  try {
    ctx = await boot(root);
    const event = {
      id: 'audit-fixed-id', occurredAt: new Date().toISOString(), requestId: 'request-audit',
      principalId: 'owner-a', organizationId: 'organization-a', action: 'test.audit',
      outcome: 'succeeded', code: 'test/succeeded', references: { operationId: 'safe-reference' },
    };
    await ctx.workdshAudit.append(event);
    await assert.rejects(ctx.workdshAudit.append(event), { code: 'audit/duplicate-event' });
    await assert.rejects(
      ctx.workdshAudit.append({ ...event, id: 'audit-sensitive', references: { accessToken: 'forbidden' } }),
      { code: 'audit/sensitive-reference' },
    );
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

const auditEventAt = (id, iso = new Date().toISOString()) => ({
  id, occurredAt: iso, requestId: `request-${id}`, principalId: 'owner-a', organizationId: 'organization-a',
  action: 'test.audit', outcome: 'succeeded', code: 'test/succeeded',
});

/** 列出 root 下的事件分片域（`workdsh_audit_<YYYYMM>_<NNN>`）。 */
async function shardNames(root) {
  return (await readdir(root)).filter((name) => /^workdsh_audit_\d{6}_\d{3}$/u.test(name)).sort();
}

test('audit writing is off by default and creates no domain at all', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-audit-off-'));
  let ctx;
  try {
    ctx = await boot(root, {}); // 未显式开启：产品默认配置
    await ctx.workdshAudit.append(auditEventAt('off-1'));
    await ctx.workdshAudit.flush();
    assert.deepEqual(ctx.workdshAudit.snapshot(), []);
    assert.deepEqual((await readdir(root)).filter((name) => name.startsWith('workdsh_audit')), []);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('audit shards at the per-shard limit so no single domain grows unbounded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-audit-shard-'));
  let ctx;
  try {
    ctx = await boot(root, { enabled: true, maxShardRecords: 3, maxTotalRecords: 100 });
    for (let index = 0; index < 7; index += 1) await ctx.workdshAudit.append(auditEventAt(`shard-${index}`));
    await ctx.workdshAudit.flush();
    const names = await shardNames(root);
    assert.equal(names.length, 3, '7 条按每片 3 条应分成 3 片');
    const counts = await Promise.all(names.map(async (name) => (await readdir(join(root, name, 'events'))).length));
    assert.deepEqual(counts, [3, 3, 1]);
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('audit enforces the total record ceiling by dropping the oldest shards', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-audit-total-'));
  let ctx;
  try {
    ctx = await boot(root, { enabled: true, maxShardRecords: 2, maxTotalRecords: 4 });
    for (let index = 0; index < 9; index += 1) await ctx.workdshAudit.append(auditEventAt(`total-${index}`));
    await ctx.workdshAudit.flush();
    const names = await shardNames(root);
    const counts = await Promise.all(names.map(async (name) => (await readdir(join(root, name, 'events'))).length));
    const total = counts.reduce((sum, count) => sum + count, 0);
    assert.ok(total <= 4, `累计记录 ${total} 条应不超过上限 4 条`);
    assert.ok(total >= 1, '最近写入的记录仍应保留');
    // 保留的是最新分片：最后一条事件必须还在。
    assert.ok(ctx.workdshAudit.snapshot().some((event) => event.id === 'total-8'));
  } finally {
    if (ctx) await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
