import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installability, installActionLabel, formatCapacity, mergeDiscoveredModels, modelRouteEntry, parseContextWindow, validateReasoningEfforts, inputTypes } from '../dist/shared.js';
import { normalizeModel } from '../dist/market.js';
import { marketDefaultsMarker, marketRecordFile, readMarketRecords, writeMarketDefaultsMarker, writeMarketRecords } from '../dist/records.js';

const model = {
  id: '1', provider: 'DEEPSEEK', providerName: 'DeepSeek', modelName: 'DeepSeek-V4.1-Flash', version: 'v1.0.0',
  modelCode: 'deepseek-flash', modelType: 'LLM', modelTypeName: '大语言模型', contextLength: '128K', icon: '',
  apiProtocol: '01', apiProtocolName: 'OpenAI 兼容', apiUrl: 'https://api.deepseek.com', isDefault: true,
  description: '', tag: '', owner: '', depart: '', departName: '', createTime: '', updateTime: '',
};

test('输入模态保留原始取值并翻译，未知取值原样展示', () => {
  assert.deepEqual(inputTypes('text,image'), [{ key: 'text', label: '文本' }, { key: 'image', label: '图片' }]);
  // 配色按原始取值匹配，大写输入也要能翻译成「图片」。
  assert.deepEqual(inputTypes('IMAGE'), [{ key: 'IMAGE', label: '图片' }]);
  assert.deepEqual(inputTypes('text,audio'), [{ key: 'text', label: '文本' }, { key: 'audio', label: 'audio' }]);
  assert.deepEqual(inputTypes(''), []);
});

test('上下文长度按十进制 K/M 归一化为 token 数', () => {
  assert.equal(parseContextWindow('128K'), 128000);
  assert.equal(parseContextWindow('1M'), 1000000);
  assert.equal(parseContextWindow('131,072'), 131072);
  assert.equal(parseContextWindow('未知'), undefined);
  assert.equal(parseContextWindow(undefined), undefined);
  assert.equal(formatCapacity(800000), '800K');
  assert.equal(formatCapacity(1000000), '1M');
  assert.equal(formatCapacity(32000), '32K');
  // 旧配置里按 1024 写入的值不做有损缩写，保持原样回显。
  assert.equal(formatCapacity(262144), '262144');
  assert.equal(formatCapacity(undefined), '');
});

test('对话模型可以安装，非对话模型与不支持的协议被拒绝', () => {
  assert.deepEqual(installability(model), { installable: true });
  assert.equal(installability({ ...model, modelType: 'ASR' }).installable, false);
  assert.equal(installability({ ...model, apiProtocol: '04' }).installable, false);
  assert.equal(installability({ ...model, apiUrl: '' }).installable, false);
});

test('不可安装时区分「不支持」与后台数据待完善', () => {
  assert.equal(installActionLabel(model, installability(model)), '添加');
  assert.equal(installActionLabel({ ...model, modelType: 'ASR' }, installability({ ...model, modelType: 'ASR' })), '不支持');
  assert.equal(installActionLabel({ ...model, apiProtocol: '04' }, installability({ ...model, apiProtocol: '04' })), '不支持');
  assert.equal(installActionLabel({ ...model, apiUrl: '' }, installability({ ...model, apiUrl: '' })), '待完善');
});

test('重新获取可用模型时按 id 合并：新增追加、同 id 更新、未选中的条目保留', () => {
  const current = [
    { id: 'a', name: 'A', context: '128K', maxTokens: '32K', text: true, image: false, expanded: true },
    { id: 'manual', name: '手工模型', context: '', maxTokens: '', text: true, image: false, expanded: false },
  ];
  const additions = [
    { id: 'a', name: 'A2', context: '256K', maxTokens: '32K', text: true, image: false, expanded: true },
    { id: 'b', name: 'B', context: '1M', maxTokens: '384K', text: true, image: false, expanded: true },
  ];
  const merge = (existing, addition) => {
    const merged = { ...existing, ...addition, expanded: existing.expanded };
    return merged.name === existing.name && merged.context === existing.context ? existing : merged;
  };
  const result = mergeDiscoveredModels(current, additions, merge);
  assert.equal(result.added, 1);
  assert.equal(result.updated, 1);
  assert.deepEqual(result.rows.map(row => row.id), ['a', 'manual', 'b']);
  assert.equal(result.rows[0].name, 'A2');
  assert.equal(result.rows[0].expanded, true);

  // 内容没有变化时不产生“更新”计数，界面可以据此提示“均已在列表中”。
  const unchanged = mergeDiscoveredModels(current, [current[0]], merge);
  assert.equal(unchanged.added, 0);
  assert.equal(unchanged.updated, 0);
  assert.deepEqual(unchanged.rows, current);
});

test('pi-ai 模型条目携带容量与输入类型', () => {
  assert.deepEqual(modelRouteEntry(model), {
    id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 128000, input: ['text'],
  });
  assert.deepEqual(modelRouteEntry({ ...model, modelType: 'MLLM' }).input, ['text', 'image']);
});

test('输入类型以后台声明为准：LLM 也能带图片，未知取值不写入', () => {
  // 后台把类别与输入类型分开维护：类别是 LLM、输入类型勾了图片时必须写进配置。
  assert.deepEqual(modelRouteEntry({ ...model, inputTypes: 'text,image' }).input, ['text', 'image']);
  assert.deepEqual(modelRouteEntry({ ...model, inputTypes: 'IMAGE' }).input, ['image']);
  // 后台没填输入类型时才退回按类别推断。
  assert.deepEqual(modelRouteEntry({ ...model, inputTypes: '', modelType: 'MLLM' }).input, ['text', 'image']);
  // 官方适配器不认识的模态不能写进配置。
  assert.deepEqual(modelRouteEntry({ ...model, inputTypes: 'audio' }).input, ['text']);
});

test('推理档位声明与官方适配器保持同一条拒绝规则', () => {
  assert.equal(validateReasoningEfforts({ off: null, low: 'low', high: 'high' }), undefined);
  assert.match(validateReasoningEfforts({ off: '', low: 'low' }), /需要填写 API 参数值/u);
  assert.match(validateReasoningEfforts({ low: '' }), /需要填写 API 参数值/u);
  assert.match(validateReasoningEfforts({ high: null }), /需要填写 API 参数值/u);
  assert.match(validateReasoningEfforts({ off: null }), /至少添加一个 Off 以外的档位/u);
  assert.match(validateReasoningEfforts({ turbo: 'high' }), /未知的推理档位/u);
  assert.match(validateReasoningEfforts([]), /格式无效/u);
});

test('列表模型不包含 apiKey', () => {
  const normalized = normalizeModel({ ...model, apiKey: 'sk-secret' });
  assert.ok(normalized);
  assert.equal('apiKey' in normalized, false);
});

test('注入状态目录后记录与完成标记落到该目录', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workdsh-model-market-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = join(directory, 'shared-home');
  try {
    const stateDir = join(directory, 'accounts', 'member-1');
    assert.equal(marketRecordFile(stateDir), join(stateDir, 'market-installs.json'));
    assert.equal(marketDefaultsMarker(stateDir), join(stateDir, 'defaults-ready.json'));
    // 未注入时回退到 DSH_HOME 下的共享目录，Web 与单机环境保持原行为。
    assert.equal(marketRecordFile(), join(process.env.DSH_HOME, '.workdsh-state', 'models', 'market-installs.json'));

    await writeMarketDefaultsMarker(stateDir);
    const marker = JSON.parse(await readFile(marketDefaultsMarker(stateDir), 'utf8'));
    assert.equal(marker.version, 1);
    assert.ok(marker.completedAt);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

test('安装记录落盘后不包含密钥字段', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workdsh-model-market-'));
  try {
    const file = join(directory, 'records.json');
    await writeMarketRecords({
      version: 1,
      installs: {
        1: { route: 'workdsh-deepseek', modelCode: 'deepseek-flash', groupHash: 'hash', credentialRef: 'WORKDSH_DEEPSEEK_API_KEY', installedAt: '2026-10-17T00:00:00.000Z' },
      },
      handledDefaults: ['1'],
      dismissedDefaults: [],
    }, file);
    const raw = await readFile(file, 'utf8');
    assert.equal(raw.includes('sk-'), false);
    const parsed = await readMarketRecords(file);
    assert.equal(parsed.installs['1']?.route, 'workdsh-deepseek');
    assert.deepEqual(parsed.handledDefaults, ['1']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
