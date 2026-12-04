import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildExpertDependencyPlan, installExpertDependencies } from '../dist/services/connection-api.js';

/** 专家依赖计划只读 `ctx.reflect` 里的两个市场能力，测试用最小上下文。 */
function contextOf({ skillMarket, connectorMarket } = {}) {
  return {
    reflect: {
      get(key) {
        if (key === 'workdshSkillMarket') return skillMarket;
        if (key === 'workdshConnectorMarket') return connectorMarket;
        return undefined;
      },
    },
  };
}

function managerOf(remote) {
  return { remoteDetail: async () => remote };
}

test('依赖计划：技能主键去重、清理无效 ID，技能状态与连接器来源正确', async () => {
  let requestedSkillIds;
  let requestedConnectorIds;
  const remote = {
    name: '专家A',
    version: 'v1.0.0',
    skillIds: ['s1', ' s2 ', '', 's1'],
    mcpIds: ['11', '12', '11'],
  };
  const skillMarket = {
    list: async input => {
      requestedSkillIds = input.ids;
      return {
        items: [
          { id: 's1', title: '技能一', slug: 'skill-one', mcpIds: ['12', '13', '12'], installed: false, authorized: true },
        ],
      };
    },
    install: async () => ({}),
  };
  const connectorMarket = {
    dependencyPlan: async ids => {
      requestedConnectorIds = ids;
      return [
        { originId: '11', title: '连接器11', state: 'new' },
        { originId: '12', title: '连接器12', state: 'existing' },
        { originId: '13', title: '连接器13', state: 'unauthorized' },
      ];
    },
    install: async () => ({}),
  };

  const plan = await buildExpertDependencyPlan(contextOf({ skillMarket, connectorMarket }), managerOf(remote), 'agent', 'remote-1');

  assert.deepEqual(requestedSkillIds, ['s1', 's2']);
  assert.deepEqual(requestedConnectorIds, ['11', '12', '13']);
  assert.equal(plan.expert.remoteId, 'remote-1');
  assert.equal(plan.expert.title, '专家A');

  const s1 = plan.skills.find(item => item.skillId === 's1');
  const s2 = plan.skills.find(item => item.skillId === 's2');
  assert.equal(s1.state, 'new');
  assert.deepEqual(s1.connectors.map(item => item.originId), ['12', '13']);
  assert.equal(s2.state, 'unresolved');
  assert.equal(plan.warning, undefined);

  const c12 = plan.connectors.find(item => item.originId === '12');
  const c13 = plan.connectors.find(item => item.originId === '13');
  const c11 = plan.connectors.find(item => item.originId === '11');
  assert.equal(c12.direct, true);
  assert.deepEqual(c12.viaSkills, ['技能一']);
  assert.equal(c13.direct, false);
  assert.deepEqual(c13.viaSkills, ['技能一']);
  assert.equal(c11.direct, true);
  assert.deepEqual(c11.viaSkills, []);
});

test('依赖计划：技能市场读取失败降级为 unresolved 并给出警告', async () => {
  const remote = { name: '专家B', skillIds: ['s1'], mcpIds: ['11'] };
  const skillMarket = {
    list: async () => { throw new Error('market down'); },
    install: async () => ({}),
  };
  const connectorMarket = {
    dependencyPlan: async () => [{ originId: '11', title: '连接器11', state: 'new' }],
    install: async () => ({}),
  };

  const plan = await buildExpertDependencyPlan(contextOf({ skillMarket, connectorMarket }), managerOf(remote), 'agent', 'remote-2');

  assert.equal(plan.skills[0].state, 'unresolved');
  assert.match(plan.warning, /关联技能暂时无法读取/u);
  assert.equal(plan.connectors[0].state, 'new');
});

test('依赖安装：技能先于连接器，已存在/未授权项跳过，结果回填技能内嵌连接器', async () => {
  const order = [];
  const skillMarket = {
    list: async () => ({ items: [] }),
    install: async id => { order.push(`skill:${id}`); },
  };
  const connectorMarket = {
    dependencyPlan: async () => [],
    install: async id => { order.push(`mcp:${id}`); },
  };
  const plan = {
    expert: { remoteId: 'remote-3', title: '专家C', expertType: 'agent' },
    skills: [
      {
        skillId: 's1',
        title: '技能一',
        state: 'new',
        connectors: [{ originId: '11', title: '连接器11', state: 'new', direct: false, viaSkills: ['技能一'] }],
      },
    ],
    connectors: [
      { originId: '11', title: '连接器11', state: 'new', direct: true, viaSkills: ['技能一'] },
      { originId: '12', title: '连接器12', state: 'existing', direct: false, viaSkills: [] },
      { originId: '13', title: '连接器13', state: 'unauthorized', direct: false, viaSkills: [] },
    ],
  };

  const result = await installExpertDependencies(contextOf({ skillMarket, connectorMarket }), plan);

  assert.deepEqual(order, ['skill:s1', 'mcp:11']);
  assert.equal(result.skills[0].state, 'installed');
  assert.equal(result.skills[0].connectors[0].state, 'installed');
  assert.deepEqual(result.connectors.map(item => item.state), ['installed', 'existing', 'unauthorized']);
});

test('依赖安装：单项失败只记录，不阻断后续连接器安装', async () => {
  const skillMarket = {
    list: async () => ({ items: [] }),
    install: async () => { throw new Error('skill install failed'); },
  };
  const connectorMarket = {
    dependencyPlan: async () => [],
    install: async () => ({}),
  };
  const plan = {
    expert: { remoteId: 'remote-4', title: '专家D', expertType: 'agent' },
    skills: [{ skillId: 's1', title: '技能一', state: 'new', connectors: [] }],
    connectors: [{ originId: '11', title: '连接器11', state: 'new', direct: true, viaSkills: [] }],
  };

  const result = await installExpertDependencies(contextOf({ skillMarket, connectorMarket }), plan);

  assert.equal(result.skills[0].state, 'failed');
  assert.match(result.skills[0].message, /skill install failed/u);
  assert.equal(result.connectors[0].state, 'installed');
});

test('依赖安装：闸门拒绝技能时标记未授权，连接器照常安装', async () => {
  const skillMarket = { list: async () => ({ items: [] }), install: async () => ({}) };
  const connectorMarket = { dependencyPlan: async () => [], install: async () => ({}) };
  const gate = {
    enabled: () => true,
    decide: async request => request.assetType === 'mcp'
      ? { allow: true, reason: 'gate/allowed', message: '' }
      : { allow: false, reason: 'gate/denied-not-entitled', message: '当前账号未获得该项资产的授权。' },
  };
  const ctx = contextOf({ skillMarket, connectorMarket });
  const reflect = ctx.reflect.get.bind(ctx.reflect);
  ctx.reflect.get = key => (key === 'workdshAssetGate' ? gate : reflect(key));

  const plan = {
    expert: { remoteId: 'remote-5', title: '专家E', expertType: 'agent' },
    skills: [{ skillId: 's1', title: '技能一', state: 'new', connectors: [] }],
    connectors: [{ originId: '11', title: '连接器11', state: 'new', direct: true, viaSkills: [] }],
  };

  const result = await installExpertDependencies(ctx, plan);

  assert.equal(result.skills[0].state, 'unauthorized');
  assert.equal(result.skills[0].code, 'gate/denied-not-entitled');
  assert.equal(result.connectors[0].state, 'installed');
});
