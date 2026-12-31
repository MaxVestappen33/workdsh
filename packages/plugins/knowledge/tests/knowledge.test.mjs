import assert from 'node:assert/strict';
import test from 'node:test';
import { KnowledgeClient, normalizeKnowledgePage, normalizeKnowledge } from '../dist/market.js';
import { buildKnowledgeSelectionContext } from '../dist/runtime/context-injection.js';
import { DEFAULT_KNOWLEDGE_PATHS, KNOWLEDGE_RETRIEVAL_MULTI_LIMIT } from '../dist/shared.js';

const row = {
  id: '2112849059777363969',
  knowledgeName: '法规知识库',
  description: '测试描述',
  tag: '法规',
};

test('归一化只保留界面需要的四个字段', () => {
  assert.deepEqual(normalizeKnowledge(row), {
    id: '2112849059777363969', knowledgeName: '法规知识库', description: '测试描述', tag: '法规',
  });
});

test('缺少主键或名称为空的行被丢弃', () => {
  assert.equal(normalizeKnowledge({ ...row, id: '' }), undefined);
  assert.equal(normalizeKnowledge({ ...row, knowledgeName: '' }), undefined);
  assert.equal(normalizeKnowledge(null), undefined);
});

test('分页结果按后台 pages 判定是否还有下一页', () => {
  const first = normalizeKnowledgePage({ current: 1, pages: 2, size: 10, total: 12, records: [row] }, { page: 1, pageSize: 10 });
  assert.equal(first.page, 1);
  assert.equal(first.total, 12);
  assert.equal(first.hasMore, true);
  assert.equal(first.items.length, 1);
  const last = normalizeKnowledgePage({ current: 2, pages: 2, size: 10, total: 12, records: [row] }, { page: 2, pageSize: 10 });
  assert.equal(last.hasMore, false);
});

test('回包不是分页结构时报可识别的错误', () => {
  assert.throws(() => normalizeKnowledgePage({ items: [] }, { page: 1, pageSize: 10 }), /无法识别/u);
});

test('查询只带非空关键词，分页参数固定下发', async () => {
  const calls = [];
  const client = new KnowledgeClient({
    paths: DEFAULT_KNOWLEDGE_PATHS,
    backend: {
      available: async () => true,
      get: async (path, query) => { calls.push({ path, query }); return { current: 1, pages: 1, size: 10, total: 0, records: [] }; },
    },
  });
  await client.list({ page: 1, pageSize: 10, keyword: '  ' });
  await client.list({ page: 2, pageSize: 10, keyword: '法规' });
  assert.equal(calls[0].path, DEFAULT_KNOWLEDGE_PATHS.list);
  assert.equal(calls[0].query.pageNo, 1);
  assert.equal(calls[0].query.pageSize, 10);
  assert.equal('keyword' in calls[0].query, false);
  assert.equal(calls[1].query.pageNo, 2);
  assert.equal(calls[1].query.keyword, '法规');
});

test('后台拒绝、会话失效与通道缺失分别给出独立错误码', async () => {
  const error = (code, message) => Object.assign(new Error(message), { name: 'BackendRequestError', code });
  const client = (code, message) => new KnowledgeClient({
    paths: DEFAULT_KNOWLEDGE_PATHS,
    backend: { available: async () => true, get: async () => { throw error(code, message); } },
  });
  await assert.rejects(client('backend/unauthorized', '登录已过期，请重新登录。').list(), failure => failure.code === 'knowledge/unauthorized');
  await assert.rejects(client('backend/rejected', '知识库不存在。').list(), failure => failure.code === 'knowledge/rejected' && failure.message === '知识库不存在。');
  await assert.rejects(client('backend/unavailable', '未接入').list(), failure => failure.code === 'knowledge/unavailable');
});

test('选择态口径：无记录视为默认全选，显式空数组保留为空', () => {
  /** 与 Host selection() 相同的有效选择判定，避免在单测里拉起 Cordis Service。 */
  const effective = (store, sessionId, available) => {
    const row = store.get(sessionId);
    return row ? [...row] : [...available];
  };
  const store = new Map();
  assert.deepEqual(effective(store, 's1', ['a', 'b']), ['a', 'b']);
  store.set('s1', []);
  assert.deepEqual(effective(store, 's1', ['a', 'b']), []);
  store.set('s1', ['b']);
  assert.deepEqual(effective(store, 's1', ['a', 'b']), ['b']);
});

test('空选择不注入知识库上下文', () => {
  assert.equal(buildKnowledgeSelectionContext([]), undefined);
});

test('单库选择注入单库检索工具说明', () => {
  const text = buildKnowledgeSelectionContext([row]);
  assert.match(text, /retrieveKnowledge/);
  assert.match(text, /knowledgeId 只能使用 2112849059777363969/);
  assert.doesNotMatch(text, /retrieveKnowledgeMulti/);
});

test('多库选择注入 Multi 工具；超过上限时提示补召', () => {
  const many = Array.from({ length: KNOWLEDGE_RETRIEVAL_MULTI_LIMIT + 2 }, (_, index) => ({
    id: `id-${index}`,
    knowledgeName: `库${index}`,
    description: '',
    tag: '',
  }));
  const text = buildKnowledgeSelectionContext(many);
  assert.match(text, /retrieveKnowledgeMulti/);
  assert.match(text, new RegExp(`一次最多 ${KNOWLEDGE_RETRIEVAL_MULTI_LIMIT}`));
  assert.match(text, /超出多库上限/);
  assert.match(text, /id-5/);
  assert.match(text, /id-6/);
});
