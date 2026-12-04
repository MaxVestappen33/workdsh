import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { ConnectorMarketService } from '../dist/market-entry.js';

const item = (id, title = id) => ({
  id, name: title, serviceId: `service_${id}`, description: `${title}说明`,
  transport: 'streamable-http', endpoint: `https://example.test/mcp/${id}`,
});

function backend(rows, { fail = false, calls = [] } = {}) {
  return {
    async available() { return true; },
    async get(path, query) {
      if (fail) throw new Error('market unavailable');
      calls.push(query);
      const page = Number(query.get('pageNo') ?? 1);
      assert.equal(page, 1, 'dependency plan should query the first page');
      return { records: rows, total: rows.length, current: 1 };
    },
    async post() { throw new Error('not used in dependency plan'); },
  };
}

async function setup({ locals = [], rows = [], fail = false, gate, calls } = {}) {
  const ctx = new Context();
  ctx.provide('workdshConnectors', { list: async () => locals });
  ctx.provide('workdshBackend', backend(rows, { fail, calls }));
  if (gate) ctx.provide('workdshAssetGate', gate);
  const market = new ConnectorMarketService(ctx);
  return { ctx, market, dispose: () => ctx.fiber.dispose() };
}

test('依赖计划优先复用本机连接器，未安装项按 ids 一次查后台并判授权', async () => {
  const calls = [];
  const { market, dispose } = await setup({
    calls,
    locals: [{ id: 'local-1', originId: 'mcp-1', title: '已有工具', serverName: 'service_mcp-1' }],
    rows: [item('mcp-2', '待装工具'), item('mcp-3', '无权限工具')],
    gate: {
      enabled: () => true,
      decide: async ({ assetId }) => assetId === 'mcp-3'
        ? { allow: false, reason: 'gate/denied-not-entitled', message: '未授权' }
        : { allow: true, reason: 'ok', message: '' },
      refreshSnapshotForced: async () => true,
    },
  });
  try {
    const plan = await market.dependencyPlan(['mcp-1', 'mcp-2', 'mcp-3', 'mcp-4']);
    assert.deepEqual(plan.map(row => [row.originId, row.state]), [
      ['mcp-1', 'existing'], ['mcp-2', 'new'], ['mcp-3', 'unauthorized'], ['mcp-4', 'unresolved'],
    ]);
    assert.equal(plan[1].title, '待装工具');
    assert.equal(plan[1].serverName, 'service_mcp-2');
    assert.equal(plan[2].code, 'gate/denied-not-entitled');
    // 只发一次后台请求，带上待查 ids，并跳过本机已有的 mcp-1。
    assert.equal(calls.length, 1);
    assert.equal(calls[0].get('ids'), 'mcp-2,mcp-3,mcp-4');
    assert.equal(calls[0].get('pageSize'), '3');
  } finally { dispose(); }
});

test('后台批量查询整体失败时逐项返回 unresolved，不抛出阻断技能安装', async () => {
  const { market, dispose } = await setup({ fail: true });
  try {
    const plan = await market.dependencyPlan(['mcp-1', 'mcp-2']);
    assert.deepEqual(plan.map(row => row.state), ['unresolved', 'unresolved']);
    assert.match(plan[0].message, /无法连接 MCP 市场/);
  } finally { dispose(); }
});

test('没有 mcp_ids 时不访问市场', async () => {
  const { market, dispose } = await setup({ fail: true });
  try { assert.deepEqual(await market.dependencyPlan([]), []); }
  finally { dispose(); }
});
