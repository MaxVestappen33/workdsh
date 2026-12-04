import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { SkillMarketService } from '../dist/services/market-entry.js';

/**
 * 这里只测宿主依赖编排，不下载技能包：
 * 预置市场条目缓存，让 install() 的本体阶段由测试替身完成。
 */
async function setup({ dependencies, install }) {
  const ctx = new Context();
  const calls = [];
  ctx.provide('workdshSkills', { list: async () => [], installManifest: async () => undefined });
  ctx.provide('workdshConnectorMarket', {
    dependencyPlan: async ids => ids.map(originId => {
      const dependency = dependencies.find(item => item.originId === originId);
      if (!dependency) throw new Error(`unexpected id ${originId}`);
      return dependency;
    }),
    install: async originId => {
      calls.push(originId);
      return install(originId);
    },
  });
  const market = new SkillMarketService(ctx);
  // 直接放入归一化条目，绕过列表请求；dependencyPlan 只需要这些字段。
  market.client = {
    item: id => id === 'skill-1' ? {
      id: 'skill-1', title: '数据分析', slug: 'data-analysis', mcpIds: dependencies.map(item => item.originId),
    } : undefined,
  };
  return { ctx, market, calls, dispose: () => ctx.fiber.dispose() };
}

const dependency = (originId, state, extra = {}) => ({ originId, title: originId, state, ...extra });

test('技能安装后串行处理 MCP：复用、装包中、失败与无法解析均逐项返回', async () => {
  const dependencies = [
    dependency('mcp-existing', 'existing'),
    dependency('mcp-installing', 'installing', { message: '后台安装中' }),
    dependency('mcp-ready', 'new'),
    dependency('mcp-failed', 'new'),
    dependency('mcp-missing', 'unresolved', { message: '已下架' }),
  ];
  const { ctx, market, calls, dispose } = await setup({
    dependencies,
    install: async id => {
      if (id === 'mcp-failed') throw new Error('connect failed');
      return { originId: id, title: id, state: 'ready' };
    },
  });
  try {
    // installMcpDependencies 是 connection-api 的私有编排；通过同源导出的测试入口验证，
    // 避免为了测试构造完整 RPC、下载和验签链路。
    const { installSkillMcpDependencies } = await import('../dist/services/connection-api.js');
    const results = await installSkillMcpDependencies(ctx, () => market, 'skill-1', new AbortController().signal);
    assert.deepEqual(calls, ['mcp-ready', 'mcp-failed']);
    assert.deepEqual(results.map(row => [row.originId, row.state]), [
      ['mcp-existing', 'existing'],
      ['mcp-installing', 'installing'],
      ['mcp-ready', 'installed'],
      ['mcp-failed', 'failed'],
      ['mcp-missing', 'unresolved'],
    ]);
    assert.equal(results[3].message, 'connect failed');
  } finally { dispose(); }
});
