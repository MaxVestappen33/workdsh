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
