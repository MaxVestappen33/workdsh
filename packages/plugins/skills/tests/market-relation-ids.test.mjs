import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relationIdsOf, SkillMarketClient } from '../dist/market.js';

test('mcp_ids 兼容逗号字符串、数组、数字和重复项', () => {
  assert.deepEqual(relationIdsOf('101, 202,,101'), ['101', '202']);
  assert.deepEqual(relationIdsOf(['101', '202', '101']), ['101', '202']);
  assert.deepEqual(relationIdsOf(['101,202', ' 303 ']), ['101', '202', '303']);
  assert.deepEqual(relationIdsOf([101, 202.5, 101]), ['101', '202.5']);
  assert.deepEqual(relationIdsOf('101，202'), ['101，202']);
});

test('缺失或非法 mcp_ids 一律按无依赖处理', () => {
  assert.deepEqual(relationIdsOf(undefined), []);
  assert.deepEqual(relationIdsOf(null), []);
  assert.deepEqual(relationIdsOf(''), []);
  assert.deepEqual(relationIdsOf(['', null, undefined, {}, [], Number.NaN]), []);
});

test('市场列表把后台 mcp_ids 写入条目，缺省为空数组', async () => {
  const rows = [
    { id: 'skill-1', skillName: '技能一', skillNameEn: 'skill-one', mcp_ids: '101,202' },
    { id: 'skill-2', skillName: '技能二', skillNameEn: 'skill-two' },
    { id: 'skill-3', skillName: '技能三', skillNameEn: 'skill-three', mcpIds: [303] },
  ];
  const client = new SkillMarketClient({
    paths: {
      list: '/desktop-client/skill/queryAuthorizedSkillList',
      categories: '/desktop-client/queryBizSceneList',
    },
    backend: {
      get: async () => ({ records: rows, total: rows.length, current: 1 }),
      post: async () => ({}),
    },
  });
  const page = await client.list();
  assert.deepEqual(page.items.map(item => item.mcpIds), [['101', '202'], [], ['303']]);
  assert.equal(client.item('skill-1').mcpIds[0], '101');
});

test('按 ids 查询固定第一页，pageSize 取去重后的主键数量并下发 ids', async () => {
  const calls = [];
  const client = new SkillMarketClient({
    paths: {
      list: '/desktop-client/skill/queryAuthorizedSkillList',
      categories: '/desktop-client/queryBizSceneList',
    },
    backend: {
      get: async (path, query) => { calls.push({ path, query }); return { records: [], total: 0, current: 1 }; },
      post: async () => ({}),
    },
  });
  await client.list({ ids: ['101', ' 202 ', '', '101', '303'], page: 7, pageSize: 5 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/desktop-client/skill/queryAuthorizedSkillList');
  assert.equal(calls[0].query.get('ids'), '101,202,303');
  assert.equal(calls[0].query.get('pageNo'), '1');
  assert.equal(calls[0].query.get('pageSize'), '3');
});

test('关闭查看客户端内置技能时下发 excludeClientBuiltin=1，开启时不下发', async () => {
  const calls = [];
  const client = new SkillMarketClient({
    paths: {
      list: '/desktop-client/skill/queryAuthorizedSkillList',
      categories: '/desktop-client/queryBizSceneList',
    },
    backend: {
      get: async (path, query) => { calls.push({ path, query }); return { records: [], total: 0, current: 1 }; },
      post: async () => ({}),
    },
  });
  await client.list({ excludeClientBuiltin: true });
  await client.list({});
  await client.list({ excludeClientBuiltin: false });
  assert.equal(calls[0].query.get('excludeClientBuiltin'), '1');
  assert.equal(calls[1].query.has('excludeClientBuiltin'), false);
  assert.equal(calls[2].query.has('excludeClientBuiltin'), false);
});

test('未传 ids 时不带 ids 参数，分页沿用调用方参数', async () => {
  const calls = [];
  const client = new SkillMarketClient({
    paths: {
      list: '/desktop-client/skill/queryAuthorizedSkillList',
      categories: '/desktop-client/queryBizSceneList',
    },
    backend: {
      get: async (path, query) => { calls.push({ path, query }); return { records: [], total: 0, current: 2 }; },
      post: async () => ({}),
    },
  });
  await client.list({ ids: ['', '  '], page: 2, pageSize: 20 });
  assert.equal(calls[0].query.has('ids'), false);
  assert.equal(calls[0].query.get('pageNo'), '2');
  assert.equal(calls[0].query.get('pageSize'), '20');
});
