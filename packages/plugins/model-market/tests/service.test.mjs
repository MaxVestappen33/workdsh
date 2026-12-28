import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Service } from '@deepseek-ai/cordis';
import { ModelMarketService } from '../dist/service.js';
import { modelRequestGuard } from '../dist/index.js';

async function until(check, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error('等待条件超时');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

const base = {
  provider: 'DEEPSEEK', provider_dictText: 'DeepSeek', version: 'v1.0.0', modelType: 'LLM',
  modelType_dictText: '大语言模型', contextLength: '128K', icon: '', apiProtocol: '01',
  apiProtocol_dictText: 'OpenAI 兼容', apiUrl: 'https://api.deepseek.com', owner: '管理员',
  depart_dictText: '同云数字', description: '测试模型', tag: 'deepseek,flash', status: '3',
  createTime: '2026-10-17 11:17:32', updateTime: '2026-10-17 11:17:32',
};

function applyOps(value, ops) {
  const next = structuredClone(value ?? {});
  for (const op of ops) {
    let target = next;
    for (const key of op.path.slice(0, -1)) {
      if (!target[key] || typeof target[key] !== 'object') target[key] = {};
      target = target[key];
    }
    const last = op.path.at(-1);
    if (op.op === 'set') target[last] = structuredClone(op.value);
    else delete target[last];
  }
  return next;
}

function harness(models, options = {}) {
  const defaults = options.defaults ?? [];
  // 多个账号共用同一份 llm-pi-ai 配置时复用同一个 sections，模拟整机共享的 Provider 配置。
  const sections = options.sections ?? new Map([
    ['llm-pi-ai', { value: { providers: {} }, revision: 1 }],
    ['agent-default-model', { value: {}, revision: 1 }],
  ]);
  const secrets = options.secrets ?? new Map();
  const calls = [];
  const settings = {
    writable: true,
    describe() {
      // user 与 value 一致：测试桩没有组成层，用同一份数据模拟用户层配置。
      return [...sections.entries()].map(([ns, row]) => ({
        ns, value: structuredClone(row.value), user: structuredClone(row.value), revision: row.revision,
      }));
    },
    async mutate(ns, ops, revision) {
      const row = sections.get(ns);
      assert.ok(row, `unknown namespace ${ns}`);
      assert.equal(revision, row.revision);
      row.value = applyOps(row.value, ops);
      row.revision += 1;
    },
  };
  const credentials = {
    async describe(ref) { return { configured: secrets.has(ref), writable: true }; },
    async resolve(ref) { return secrets.has(ref) ? { value: secrets.get(ref), source: 'file' } : undefined; },
    async set(ref, value) { secrets.set(ref, value); },
    async unset(ref) { secrets.delete(ref); },
  };
  const channel = {
    async available() { return true; },
    async get(_path, query) {
      if (options.fail?.value) throw new Error('backend down');
      // isDefault=1 的列表查询由 ensureDefaults 的种子流程使用。
      if (query?.isDefault === '1') {
        return { records: defaults, total: defaults.length, pages: defaults.length ? 1 : 0, size: 100, current: 1 };
      }
      const row = query?.id === undefined ? undefined : models[query.id];
      if (query?.id !== undefined) {
        return { records: row ? [row] : [], total: row ? 1 : 0, pages: row ? 1 : 0, size: 1, current: 1 };
      }
      const rows = Object.values(models);
      return { records: rows, total: rows.length, pages: rows.length ? 1 : 0, size: 100, current: 1 };
    },
    async post(path, body) { calls.push({ path, body }); },
  };
  // 事件与 effect 提供最小可用桩：让 [Service.init] 的事件订阅路径可以被真实触发。
  const listeners = new Map();
  const effects = [];
  const ctx = {
    reflect: {
      provide() {},
      get(name) {
        if (name === 'workdshBackend') return channel;
        if (name === 'workdshAssetGate') return options.gate;
        return undefined;
      },
    },
    effect(factory) {
      const dispose = typeof factory === 'function' ? factory() : undefined;
      if (typeof dispose === 'function') effects.push(dispose);
      return () => {};
    },
    on(name, handler) {
      listeners.set(name, [...(listeners.get(name) ?? []), handler]);
      return () => {
        listeners.set(name, (listeners.get(name) ?? []).filter(item => item !== handler));
      };
    },
    logger: { warn() {} },
    settings,
    credentials,
  };
  const emit = (name, ...args) => {
    for (const handler of listeners.get(name) ?? []) handler(...args);
  };
  const dispose = () => {
    for (const item of effects.splice(0)) item();
    listeners.clear();
  };
  return { ctx, sections, secrets, calls, emit, dispose };
}

test('列表不再按读权限过滤，未授权安装仍被闸门拒绝', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-service-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '0', apiKey: 'sk-1' },
      2: { ...base, id: '2', modelName: 'DeepSeek-R1', modelCode: 'deepseek-r1', isDefault: '0', apiKey: 'sk-1' },
    };
    const gate = {
      enabled: type => type === 'model',
      async decide({ assetId }) {
        return assetId === '1'
          ? { allow: true, reason: 'gate/allowed-entitled', message: '已授权。' }
          : { allow: false, reason: 'gate/denied-not-entitled', message: '当前账号未获得该项资产的授权。' };
      },
    };
    const { ctx } = harness(models, { gate });
    const service = new ModelMarketService(ctx, {});

    // 读阶段不再过滤：未授权条目必须留在列表里，界面才能展示「未授权 + 申请」。
    assert.deepEqual((await service.list({})).records.map(row => row.id), ['1', '2']);
    await assert.rejects(() => service.install('2'), error => error.code === 'gate/denied-not-entitled');
    // 已授权模型可安装，卸载始终放行。
    await service.install('1');
    await service.uninstall('1');
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('安装按供应商聚合、写凭据并同步会话默认', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-service-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '1', apiKey: 'sk-1' },
      2: { ...base, id: '2', modelName: 'DeepSeek-R1', modelCode: 'deepseek-r1', isDefault: '0', apiKey: 'sk-1' },
    };
    const { ctx, sections, secrets, calls } = harness(models);
    // clientId 来自插件配置（宿主从 server.appId 注入），不再取设备标识。
    const service = new ModelMarketService(ctx, { clientId: 'police-assistant' });

    const first = await service.install('1');
    assert.equal(first.route, 'workdsh-deepseek');
    const providers = () => sections.get('llm-pi-ai').value.providers;
    assert.deepEqual(providers()['workdsh-deepseek'].models.map(row => row.id), ['deepseek-flash']);
    assert.equal(providers()['workdsh-deepseek'].api, 'openai-completions');
    assert.equal(providers()['workdsh-deepseek'].apiKeyEnv, 'WORKDSH_DEEPSEEK_API_KEY');
    assert.equal(secrets.get('WORKDSH_DEEPSEEK_API_KEY'), 'sk-1');
    assert.deepEqual(sections.get('agent-default-model').value, { provider: 'workdsh-deepseek', model: 'deepseek-flash' });

    const second = await service.install('2');
    assert.equal(second.route, 'workdsh-deepseek');
    assert.deepEqual(providers()['workdsh-deepseek'].models.map(row => row.id), ['deepseek-flash', 'deepseek-r1']);
    assert.deepEqual((await service.list({})).installedIds.sort(), ['1', '2']);

    // 已安装的模型再次点击添加属于覆盖安装：不产生新的 install 上报。
    await service.install('1');
    assert.equal(calls.filter(call => call.body.assetId === '1' && call.body.operationType === 'install').length, 1);

    await service.uninstall('1');
    assert.deepEqual(sections.get('llm-pi-ai').value.providers['workdsh-deepseek'].models.map(row => row.id), ['deepseek-r1']);
    assert.equal(sections.get('agent-default-model').value.provider, undefined);

    await service.uninstall('2');
    assert.equal(sections.get('llm-pi-ai').value.providers['workdsh-deepseek'], undefined);
    assert.equal(secrets.has('WORKDSH_DEEPSEEK_API_KEY'), false);

    // 安装/卸载都实时上报到统一接口，一次一条且不带旧 useModel/unUseModel 路径。
    assert.deepEqual(
      calls.map(call => [call.path, call.body.assetType, call.body.assetId, call.body.operationType, call.body.operationResult]),
      [
        ['/desktop-client/asset/operation/report', 'model', '1', 'install', 'success'],
        ['/desktop-client/asset/operation/report', 'model', '2', 'install', 'success'],
        ['/desktop-client/asset/operation/report', 'model', '1', 'uninstall', 'success'],
        ['/desktop-client/asset/operation/report', 'model', '2', 'uninstall', 'success'],
      ],
    );
    assert.equal(calls[0].body.clientId, 'police-assistant');
    assert.match(calls[0].body.operationTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('安装失败上报 failed 与失败码，且失败不影响原有安装记录', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-service-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const models = {
      9: { ...base, id: '9', modelName: '缺密钥模型', modelCode: 'no-key', apiKey: '' },
    };
    const { ctx, calls } = harness(models);
    await assert.rejects(new ModelMarketService(ctx, { clientId: 'police-assistant' }).install('9'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, '/desktop-client/asset/operation/report');
    assert.equal(calls[0].body.assetType, 'model');
    assert.equal(calls[0].body.assetId, '9');
    assert.equal(calls[0].body.operationType, 'install');
    assert.equal(calls[0].body.operationResult, 'failed');
    assert.equal(calls[0].body.failReason, 'other');
    assert.match(calls[0].body.failDetail, /访问密钥/u);
    assert.equal(calls[0].body.clientId, 'police-assistant');
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('非默认模型安装不会改写会话默认', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-service-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const models = {
      3: { ...base, id: '3', modelName: 'Qwen3', modelCode: 'qwen3', provider: 'QWEN', apiProtocol: '02', apiUrl: 'https://qwen.example', isDefault: '0', apiKey: 'sk-3' },
    };
    const { ctx, sections } = harness(models);
    await new ModelMarketService(ctx, {}).install('3');
    assert.deepEqual(sections.get('agent-default-model').value, {});
    const provider = sections.get('llm-pi-ai').value.providers['workdsh-qwen'];
    assert.equal(provider.api, 'anthropic-messages');
    assert.deepEqual(provider.models[0].input, ['text']);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('执行期反查按 route + modelCode 命中，且按账号隔离', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-lookup-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '1', apiKey: 'sk-1' },
    };
    const accountA = join(home, 'accounts', 'member-a');
    const accountB = join(home, 'accounts', 'member-b');
    const serviceA = new ModelMarketService(harness(models).ctx, { stateDir: accountA });
    await serviceA.install('1');

    assert.deepEqual(await serviceA.installManifestOfModel('workdsh-deepseek', 'deepseek-flash'), {
      kind: 'market', source: 'market', assetId: '1',
    });
    assert.equal(await serviceA.installManifestOfModel('workdsh-deepseek', 'deepseek-r1'), undefined);
    assert.equal(await serviceA.installManifestOfModel('other-route', 'deepseek-flash'), undefined, 'route 不匹配不得命中');
    assert.equal(await serviceA.installManifestOfModel('', 'deepseek-flash'), undefined);

    const serviceB = new ModelMarketService(harness(models).ctx, { stateDir: accountB });
    assert.equal(await serviceB.installManifestOfModel('workdsh-deepseek', 'deepseek-flash'), undefined, '反查必须按账号隔离');

    await serviceA.customInstall({
      providerId: 'acme-gateway', displayName: 'Acme', apiUrl: 'https://gw.example/v1',
      apiProtocol: 'openai-completions', apiKey: 'sk-custom',
      models: [{ id: 'acme-think', name: 'Acme Think', input: ['text'] }],
    });
    assert.deepEqual(await serviceA.installManifestOfModel('acme-gateway', 'acme-think'), { kind: 'custom', source: 'local' });

    await serviceA.uninstall('1');
    assert.equal(await serviceA.installManifestOfModel('workdsh-deepseek', 'deepseek-flash'), undefined);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('执行期授权：默认模型直接放行，其余市场模型按授权快照判定，自建豁免', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-auth-'));
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '1', apiKey: 'sk-1' },
      2: { ...base, id: '2', modelName: 'DeepSeek-V4-Pro', modelCode: 'deepseek-pro', isDefault: '0', apiKey: 'sk-1' },
    };
    const snapshot = { current: { revision: 'r1', assets: { model: [{ id: '1' }, { id: '2' }] } } };
    let refreshes = 0;
    const gate = {
      enabled: () => true,
      async decide() { return { allow: true, reason: 'gate/allowed-entitled', message: '已授权。' }; },
      snapshot: () => snapshot.current,
      refreshNow() { refreshes += 1; },
    };
    const service = new ModelMarketService(harness(models, { gate }).ctx, { stateDir: home });
    await service.install('1');
    await service.install('2');

    // 快照命中即已授权；同时会触发一次快照刷新。
    snapshot.current = { revision: 'r2', assets: { model: [{ id: '2' }] } };
    assert.equal(await service.authorizationOf('workdsh-deepseek', 'deepseek-pro'), 'authorized');
    assert.ok(refreshes > 0, '判定前应触发快照刷新');

    // 本地不再有默认模型豁免：is_default=1 的模型不在快照里同样按未授权处理。
    assert.equal(await service.authorizationOf('workdsh-deepseek', 'deepseek-flash'), 'unauthorized');

    // revision 变化后按新快照重建：不在名单里的市场模型 → 未授权。
    snapshot.current = { revision: 'r3', assets: { model: [] } };
    assert.equal(await service.authorizationOf('workdsh-deepseek', 'deepseek-pro'), 'unauthorized');

    // 主闸门关闭 / 拿不到快照：市场模型一律未授权。
    const noGate = new ModelMarketService(harness(models).ctx, { stateDir: home });
    assert.equal(await noGate.authorizationOf('workdsh-deepseek', 'deepseek-flash'), 'unauthorized');
    assert.equal(await noGate.authorizationOf('workdsh-deepseek', 'deepseek-pro'), 'unauthorized');

    // 资产换过 route 后仍按模型认出同一 assetId；老记录没有 manifest 时用记录键兜底。
    const recordsFile = join(home, 'market-installs.json');
    const records = JSON.parse(await readFile(recordsFile, 'utf8'));
    records.installs['2'].route = 'workdsh-renamed';
    delete records.installs['2'].manifest;
    await writeFile(recordsFile, JSON.stringify(records), 'utf8');
    snapshot.current = { revision: 'r4', assets: { model: [{ id: '2' }] } };
    assert.equal(await service.authorizationOf('workdsh-renamed', 'deepseek-pro'), 'authorized');
    snapshot.current = { revision: 'r5', assets: { model: [] } };
    assert.equal(await service.authorizationOf('workdsh-renamed', 'deepseek-pro'), 'unauthorized');

    // 非市场来源（自建/未登记）完全豁免。
    await service.customInstall({
      providerId: 'acme-gateway', displayName: 'Acme', apiUrl: 'https://gw.example/v1',
      apiProtocol: 'openai-completions', apiKey: 'sk-custom',
      models: [{ id: 'acme-think', name: 'Acme Think', input: ['text'] }],
    });
    assert.equal(await service.authorizationOf('acme-gateway', 'acme-think'), 'authorized');
    assert.equal(await service.authorizationOf('unknown-route', 'whatever'), 'authorized');

    // 批量接口与单条口径一致。
    assert.deepEqual(await service.authorizationsOf([
      { provider: 'workdsh-renamed', model: 'deepseek-pro' },
      { provider: 'acme-gateway', model: 'acme-think' },
    ]), [
      { provider: 'workdsh-renamed', model: 'deepseek-pro', state: 'unauthorized' },
      { provider: 'acme-gateway', model: 'acme-think', state: 'authorized' },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('同一模型遗留多条安装记录时按任一已授权资产判定，重装会清理旧记录', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-auth-dup-'));
  try {
    const models = { 1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '0', apiKey: 'sk-1' } };
    const snapshot = { current: { revision: 'r1', assets: { model: [{ id: '900001' }] } } };
    const gate = {
      enabled: () => true,
      async decide() { return { allow: true, reason: 'gate/allowed-entitled', message: '已授权。' }; },
      snapshot: () => snapshot.current,
      refreshNow() {},
    };
    const service = new ModelMarketService(harness(models, { gate }).ctx, { stateDir: home });
    await service.install('1');

    // 模拟后台重新签发资产编号后遗留的旧记录：旧编号已不在授权快照里，
    // 但插入顺序在前的它不能把仍在授权的当前模型误判为未授权。
    const recordsFile = join(home, 'market-installs.json');
    const records = JSON.parse(await readFile(recordsFile, 'utf8'));
    const current = records.installs['1'];
    records.installs['900002'] = {
      ...current, installedAt: '2026-12-10T07:55:55.051Z',
      manifest: { assetType: 'model', source: 'market', installedAt: '2026-12-10T07:55:55.051Z', assetId: '900002' },
    };
    records.installs['900001'] = {
      ...current, installedAt: '2026-12-11T01:04:13.809Z',
      manifest: { assetType: 'model', source: 'market', installedAt: '2026-12-11T01:04:13.809Z', assetId: '900001' },
    };
    await writeFile(recordsFile, JSON.stringify(records), 'utf8');

    assert.equal(await service.authorizationOf('workdsh-deepseek', 'deepseek-flash'), 'authorized');
    assert.deepEqual(await service.authorizationsOf([
      { provider: 'workdsh-deepseek', model: 'deepseek-flash' },
    ]), [{ provider: 'workdsh-deepseek', model: 'deepseek-flash', state: 'authorized' }]);

    // 所有候选都不在快照里才算未授权。
    snapshot.current = { revision: 'r2', assets: { model: [] } };
    assert.equal(await service.authorizationOf('workdsh-deepseek', 'deepseek-flash'), 'unauthorized');

    // 重装同一模型时清掉同 route + modelCode 的历史记录，避免再次堆积。
    await service.install('1');
    assert.deepEqual(Object.keys(JSON.parse(await readFile(recordsFile, 'utf8')).installs), ['1']);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('多账号隔离：登录即切换为各自快照，模型配置与密钥互不可见', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-isolation-'));
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '0', apiKey: 'sk-1' },
      2: { ...base, id: '2', modelName: 'DeepSeek-V4-Pro', modelCode: 'deepseek-v4-pro', isDefault: '0', apiKey: 'sk-1' },
    };
    const snapshot = { current: { revision: 'r1', assets: { model: [{ id: '1' }, { id: '2' }] } } };
    const gate = {
      enabled: () => true,
      async decide() { return { allow: true, reason: 'gate/allowed-entitled', message: '已授权。' }; },
      snapshot: () => snapshot.current,
      refreshNow() {},
    };
    // A、B 共用同一份凭据存储：验证两个账号的 Key 不会互相覆盖。
    const secrets = new Map();
    const accountA = join(home, '.workdsh-state', 'models', 'accounts', 'account-a');
    const accountB = join(home, '.workdsh-state', 'models', 'accounts', 'account-b');

    // 账号 A 登录：安装模型 1、2，同时落下 A 的账号快照。
    const harnessA = harness(models, { gate, secrets });
    const serviceA = new ModelMarketService(harnessA.ctx, { stateDir: accountA });
    await serviceA.syncAccountConfig();
    await serviceA.install('1');
    await serviceA.install('2');
    const providersA = harnessA.sections.get('llm-pi-ai').value.providers;
    assert.deepEqual(Object.keys(providersA), ['workdsh-deepseek']);
    assert.deepEqual(providersA['workdsh-deepseek'].models.map(row => row.id), ['deepseek-flash', 'deepseek-v4-pro']);
    assert.ok(existsSync(join(accountA, 'model-config.json')), '安装后必须落账号快照');

    // 账号 B 登录：共享配置切换为 B 的空快照，看不到 A 的模型与安装记录。
    const harnessB = harness(models, { gate, sections: harnessA.sections, secrets });
    const serviceB = new ModelMarketService(harnessB.ctx, { stateDir: accountB });
    await serviceB.syncAccountConfig();
    assert.deepEqual(harnessB.sections.get('llm-pi-ai').value.providers, {}, 'B 不得继承 A 的 Provider');
    assert.deepEqual(await serviceB.customList(), []);
    assert.equal(await serviceB.installManifestOfModel('workdsh-deepseek', 'deepseek-flash'), undefined);

    // B 自己安装同一模型：路由复用共享索引，但密钥名带 B 的账号指纹，不覆盖 A 的 Key。
    await serviceB.install('1');
    const providersB = harnessB.sections.get('llm-pi-ai').value.providers;
    assert.deepEqual(providersB['workdsh-deepseek'].models.map(row => row.id), ['deepseek-flash']);
    assert.match(providersB['workdsh-deepseek'].apiKeyEnv, /_API_KEY_[0-9A-F]{8}$/u);
    assert.notEqual(providersB['workdsh-deepseek'].apiKeyEnv, providersA['workdsh-deepseek'].apiKeyEnv);
    assert.equal(secrets.get(providersA['workdsh-deepseek'].apiKeyEnv), 'sk-1', 'A 的密钥不得被覆盖');
    assert.equal(secrets.get(providersB['workdsh-deepseek'].apiKeyEnv), 'sk-1');

    // 账号 A 再登录：快照原样恢复，B 安装的记录不会混进来。
    const harnessA2 = harness(models, { gate, sections: harnessA.sections, secrets });
    const serviceA2 = new ModelMarketService(harnessA2.ctx, { stateDir: accountA });
    await serviceA2.syncAccountConfig();
    const providersA2 = harnessA2.sections.get('llm-pi-ai').value.providers;
    assert.deepEqual(providersA2['workdsh-deepseek'].models.map(row => row.id), ['deepseek-flash', 'deepseek-v4-pro']);
    assert.equal(providersA2['workdsh-deepseek'].apiKeyEnv, providersA['workdsh-deepseek'].apiKeyEnv);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('启动迁移清理：重复安装记录与重复 Provider 合并，并修正默认模型指向', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-migrate-'));
  try {
    const accountA = join(home, '.workdsh-state', 'models', 'accounts', 'account-a');
    const shared = join(home, '.workdsh-state', 'models');
    await mkdir(accountA, { recursive: true });

    const install = (assetId, installedAt) => ({
      kind: 'market', route: 'workdsh-deepseek-2', modelCode: 'deepseek-flash',
      groupHash: 'g1', credentialRef: 'WORKDSH_DEEPSEEK_2_API_KEY', installedAt,
      manifest: { assetType: 'model', assetId, source: 'market', installedAt },
    });
    await writeFile(join(accountA, 'market-installs.json'), JSON.stringify({
      version: 1,
      // 900002 更新但已不在授权快照里；900001 仍在授权，应保留后者。
      installs: {
        900002: install('900002', '2026-12-10T07:55:55.051Z'),
        900001: install('900001', '2026-12-11T01:04:13.809Z'),
      },
      handledDefaults: [], dismissedDefaults: [],
    }), 'utf8');
    await writeFile(join(shared, 'market-routes.json'), JSON.stringify({
      version: 1,
      groups: { g1: 'workdsh-deepseek-2', g2: 'workdsh-deepseek' },
      models: {
        'workdsh-deepseek-2\u0000deepseek-flash': { source: 'market' },
        'workdsh-deepseek\u0000deepseek-flash': { source: 'market' },
      },
    }), 'utf8');

    const provider = (apiKeyEnv, models) => ({
      displayName: 'DeepSeek', api: 'openai-completions', baseURL: 'https://api.deepseek.com', apiKeyEnv, models,
    });
    const sections = new Map([
      ['llm-pi-ai', {
        value: {
          providers: {
            'workdsh-deepseek': provider('WORKDSH_DEEPSEEK_API_KEY', [{ id: 'deepseek-flash', name: 'Flash' }]),
            'workdsh-deepseek-2': provider('WORKDSH_DEEPSEEK_2_API_KEY', [
              { id: 'deepseek-flash', name: 'Flash' },
              { id: 'deepseek-v4-pro', name: 'Pro' },
            ]),
          },
        },
        revision: 1,
      }],
      ['agent-default-model', { value: { provider: 'workdsh-deepseek', model: 'deepseek-flash' }, revision: 1 }],
    ]);
    const gate = {
      enabled: () => true,
      async decide() { return { allow: true, reason: 'gate/allowed-entitled', message: '已授权。' }; },
      snapshot: () => ({ revision: 'r1', assets: { model: [{ id: '900001' }] } }),
      refreshNow() {},
    };

    const service = new ModelMarketService(harness({}, { gate, sections }).ctx, { stateDir: accountA });
    await service.syncAccountConfig();
    await service.migrateAccountState();

    const providers = sections.get('llm-pi-ai').value.providers;
    assert.deepEqual(Object.keys(providers), ['workdsh-deepseek-2'], '重复的空 Provider 应被清理');
    assert.deepEqual(providers['workdsh-deepseek-2'].models.map(row => row.id), ['deepseek-flash', 'deepseek-v4-pro'], '重复模型只保留一份');
    assert.equal(sections.get('agent-default-model').value.provider, 'workdsh-deepseek-2', '默认模型改指保留路由');

    const installs = JSON.parse(await readFile(join(accountA, 'market-installs.json'), 'utf8')).installs;
    assert.deepEqual(Object.keys(installs), ['900001'], '优先保留仍在授权的资产编号');
    assert.equal(installs['900001'].route, 'workdsh-deepseek-2');

    const index = JSON.parse(await readFile(join(shared, 'market-routes.json'), 'utf8'));
    assert.equal(index.models['workdsh-deepseek\u0000deepseek-flash'], undefined, '被合并的模型键应移除');
    assert.deepEqual(index.models['workdsh-deepseek-2\u0000deepseek-flash'], { source: 'market' });
    assert.equal(index.groups.g2, 'workdsh-deepseek-2', '分组映射改指保留路由');

    const saved = JSON.parse(await readFile(join(accountA, 'model-config.json'), 'utf8'));
    assert.deepEqual(Object.keys(saved.providers), ['workdsh-deepseek-2']);
    assert.equal(saved.defaultModel.provider, 'workdsh-deepseek-2');

    // 幂等：再次启动不得继续改动任何内容。
    const restarted = new ModelMarketService(harness({}, { gate, sections }).ctx, { stateDir: accountA });
    await restarted.syncAccountConfig();
    await restarted.migrateAccountState();
    assert.deepEqual(Object.keys(sections.get('llm-pi-ai').value.providers), ['workdsh-deepseek-2']);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(join(accountA, 'market-installs.json'), 'utf8')).installs), ['900001']);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('调用期拦截：未授权抛错，未知/异常/中断一律放行', async () => {
  const live = new AbortController();
  const next = async () => ({ provider: 'workdsh-deepseek', model: 'deepseek-flash' });
  const expected = { provider: 'workdsh-deepseek', model: 'deepseek-flash' };

  const denied = modelRequestGuard({ async authorizationOf() { return 'unauthorized'; } });
  await assert.rejects(
    () => denied({ signal: live.signal }, next),
    error => error.message === '授权已失效，请重新申请。',
  );

  for (const state of ['authorized', 'unknown']) {
    const guard = modelRequestGuard({ async authorizationOf() { return state; } });
    assert.deepEqual(await guard({ signal: live.signal }, next), expected);
  }

  // 判定抛异常按「取不到授权状态」放行，只记一条日志。
  const warnings = [];
  const failed = modelRequestGuard({ async authorizationOf() { throw new Error('boom'); } }, message => warnings.push(message));
  assert.deepEqual(await failed({ signal: live.signal }, next), expected);
  assert.equal(warnings.length, 1);

  // 本轮已中断：不再判定。
  const aborted = new AbortController();
  aborted.abort();
  let called = 0;
  const idle = modelRequestGuard({ async authorizationOf() { called += 1; return 'unauthorized'; } });
  assert.deepEqual(await idle({ signal: aborted.signal }, next), expected);
  assert.equal(called, 0);
});

test('自定义模型安装、列出与卸载', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-service-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const { ctx, sections, secrets } = harness({});
    const service = new ModelMarketService(ctx, {});
    const entry = await service.customInstall({
      providerId: 'acme-gateway',
      displayName: 'Acme 网关',
      apiUrl: 'https://gateway.acme.example/v1',
      apiProtocol: 'openai-completions',
      apiKey: 'sk-custom',
      setDefault: true,
      defaultReasoning: 'high',
      models: [{
        id: 'acme-think', name: 'Acme Think', contextWindow: 262144, maxTokens: 32768, input: ['text', 'image'],
        reasoningEfforts: { off: null, low: 'low', high: 'high' },
      }],
    });
    assert.equal(entry.key, 'custom:acme-gateway');
    const provider = sections.get('llm-pi-ai').value.providers['acme-gateway'];
    assert.equal(provider.displayName, 'Acme 网关');
    assert.equal(provider.api, 'openai-completions');
    assert.equal(provider.baseURL, 'https://gateway.acme.example/v1');
    assert.equal(provider.apiKeyEnv, 'ACME_GATEWAY_API_KEY');
    assert.equal(provider.reasoning, 'high');
    assert.deepEqual(provider.models[0].input, ['text', 'image']);
    assert.equal(provider.models[0].maxTokens, 32768);
    assert.deepEqual(provider.models[0].reasoningEfforts, { off: null, low: 'low', high: 'high' });
    assert.equal(secrets.get('ACME_GATEWAY_API_KEY'), 'sk-custom');
    assert.deepEqual(sections.get('agent-default-model').value, { provider: 'acme-gateway', model: 'acme-think' });

    const listed = await service.customList();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].displayName, 'Acme 网关');
    assert.equal(listed[0].isDefault, true);
    assert.equal(listed[0].defaultReasoning, 'high');
    assert.deepEqual(listed[0].models.map(model => model.id), ['acme-think']);
    assert.deepEqual(listed[0].models[0].reasoningEfforts, { off: null, low: 'low', high: 'high' });

    // 清空默认档位时删除 provider 的 reasoning 字段，回到「跟随供应商默认」。
    await service.customUpdate('custom:acme-gateway', {
      providerId: 'acme-gateway',
      displayName: 'Acme 网关',
      apiUrl: 'https://gateway.acme.example/v1',
      apiProtocol: 'openai-completions',
      apiKey: '',
      models: [{ id: 'acme-think', name: 'Acme Think', input: ['text'], reasoningEfforts: { off: null, high: 'high' } }],
    });
    assert.equal(sections.get('llm-pi-ai').value.providers['acme-gateway'].reasoning, undefined);

    await service.customUninstall('custom:acme-gateway');
    assert.equal(sections.get('llm-pi-ai').value.providers['acme-gateway'], undefined);
    assert.equal(secrets.has('ACME_GATEWAY_API_KEY'), false);
    assert.deepEqual(await service.customList(), []);
    assert.deepEqual(sections.get('agent-default-model').value, {});
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('推理档位声明会被校验：空参数值与只有 Off 均被拒绝', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-reasoning-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const { ctx, sections } = harness({});
    const service = new ModelMarketService(ctx, {});
    const draft = (reasoningEfforts) => ({
      providerId: 'acme-reasoning',
      displayName: 'Acme Reasoning',
      apiUrl: 'https://gateway.acme.example/v1',
      apiProtocol: 'openai-completions',
      apiKey: 'sk-custom',
      models: [{ id: 'acme-think', name: 'Acme Think', input: ['text'], reasoningEfforts }],
    });
    await assert.rejects(service.customInstall(draft({ low: '' })), /需要填写 API 参数值/u);
    await assert.rejects(service.customInstall(draft({ off: null })), /至少添加一个 Off 以外的档位/u);
    await assert.rejects(
      service.customInstall({ ...draft({ low: 'low' }), defaultReasoning: 'high' }),
      /未在任何模型的推理档位中声明/u,
    );
    assert.equal(sections.get('llm-pi-ai').value.providers?.['acme-reasoning'], undefined);
    // 去掉推理档位仍然可以正常安装。
    await service.customInstall({
      ...draft(undefined),
      models: [{ id: 'acme-think', name: 'Acme Think', input: ['text'] }],
    });
    assert.equal(sections.get('llm-pi-ai').value.providers['acme-reasoning'].models[0].reasoningEfforts, undefined);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('默认模型首次安装、卸载后不再装回，只补齐新增默认模型', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-defaults-'));
  try {
    // 按账号注入的独立状态目录；不依赖 DSH_HOME。
    const stateDir = join(home, 'accounts', 'member-1');
    const defaults = [
      { ...base, id: '1', modelName: '默认一', modelCode: 'seed-a', isDefault: '1', apiKey: 'sk-1' },
      { ...base, id: '2', modelName: '默认二', modelCode: 'seed-b', isDefault: '1', apiKey: 'sk-1' },
    ];
    const models = Object.fromEntries(defaults.map(row => [row.id, row]));
    const { ctx, sections, calls } = harness(models, { defaults });
    const providers = () => sections.get('llm-pi-ai').value.providers;
    const seedModels = () => (providers()['workdsh-deepseek']?.models ?? []).map(row => row.id);

    // 打开模型市场页会触发默认模型种子。
    const service = new ModelMarketService(ctx, { stateDir, clientId: 'police-assistant' });
    await service.list({});
    await until(() => Promise.resolve(existsSync(join(stateDir, 'defaults-ready.json'))));

    assert.deepEqual(seedModels(), ['seed-a', 'seed-b']);
    assert.deepEqual(sections.get('agent-default-model').value, { provider: 'workdsh-deepseek', model: 'seed-a' });
    assert.deepEqual((await service.list({})).installedIds.sort(), ['1', '2']);

    // 用户移除第二个默认模型，后台随后新增第三个默认模型。
    await service.uninstall('2');
    const added = { ...base, id: '3', modelName: '默认三', modelCode: 'seed-c', isDefault: '1', apiKey: 'sk-1' };
    defaults.push(added);
    models['3'] = added;

    // 第二次启动：已安装的 1 跳过，卸载过的 2 不再装回，只安装新增的 3。
    const restarted = new ModelMarketService(ctx, { stateDir, clientId: 'police-assistant' });
    await restarted.list({});
    await until(() => Promise.resolve(seedModels().includes('seed-c') && calls.some(call => call.body.assetId === '3' && call.body.operationType === 'install')));

    assert.deepEqual(seedModels(), ['seed-a', 'seed-c']);
    const records = JSON.parse(await readFile(join(stateDir, 'market-installs.json'), 'utf8'));
    assert.deepEqual(records.handledDefaults.sort(), ['1', '2', '3']);
    assert.deepEqual(records.dismissedDefaults, ['2']);
    assert.deepEqual(
      calls.map(call => [call.body.assetId, call.body.operationType, call.body.operationResult]),
      [
        ['1', 'install', 'success'],
        ['2', 'install', 'success'],
        ['2', 'uninstall', 'success'],
        ['3', 'install', 'success'],
      ],
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('方案3：无快照时首账号接管旧共享配置，第二账号从空配置开始', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-adopt-'));
  try {
    const legacyProviders = {
      'workdsh-deepseek': {
        displayName: 'DeepSeek',
        api: 'openai-completions',
        baseURL: 'https://api.deepseek.com',
        apiKeyEnv: 'WORKDSH_DEEPSEEK_API_KEY',
        models: [{ id: 'deepseek-flash', name: 'Flash' }],
      },
    };
    const sections = new Map([
      ['llm-pi-ai', { value: { providers: structuredClone(legacyProviders) }, revision: 1 }],
      ['agent-default-model', { value: { provider: 'workdsh-deepseek', model: 'deepseek-flash' }, revision: 1 }],
    ]);
    const shared = join(home, '.workdsh-state', 'models');
    const accountA = join(shared, 'accounts', 'account-a');
    const accountB = join(shared, 'accounts', 'account-b');

    // 升级后的首个账号：原样接管隔离前的共享配置，并记录归属。
    const serviceA = new ModelMarketService(harness({}, { sections }).ctx, { stateDir: accountA });
    await serviceA.syncAccountConfig();
    assert.deepEqual(sections.get('llm-pi-ai').value.providers, legacyProviders, '首账号应原样接管旧配置');
    assert.deepEqual(sections.get('agent-default-model').value, { provider: 'workdsh-deepseek', model: 'deepseek-flash' });
    assert.equal(
      JSON.parse(await readFile(join(shared, 'model-config-owner.json'), 'utf8')).owner,
      'account-a',
      '归属账号必须是接管者',
    );
    const snapshotA = JSON.parse(await readFile(join(accountA, 'model-config.json'), 'utf8'));
    assert.deepEqual(snapshotA.providers, legacyProviders, '接管时必须落下账号快照');
    assert.deepEqual(snapshotA.defaultModel, { provider: 'workdsh-deepseek', model: 'deepseek-flash' });

    // 第二账号：共享配置被清空，绝不继承 A 的 Provider 与默认模型。
    const serviceB = new ModelMarketService(harness({}, { sections }).ctx, { stateDir: accountB });
    await serviceB.syncAccountConfig();
    assert.deepEqual(sections.get('llm-pi-ai').value.providers, {});
    assert.deepEqual(sections.get('agent-default-model').value, {});
    assert.deepEqual(
      JSON.parse(await readFile(join(accountB, 'model-config.json'), 'utf8')),
      { version: 1, providers: {}, defaultModel: null },
    );

    // 回到 A：配置与默认模型都按快照恢复。
    const serviceA2 = new ModelMarketService(harness({}, { sections }).ctx, { stateDir: accountA });
    await serviceA2.syncAccountConfig();
    assert.deepEqual(sections.get('llm-pi-ai').value.providers, legacyProviders);
    assert.deepEqual(sections.get('agent-default-model').value, { provider: 'workdsh-deepseek', model: 'deepseek-flash' });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('方案3：官方设置页直接改动会回写当前账号快照，换账号后不丢失', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-manual-'));
  try {
    const shared = join(home, '.workdsh-state', 'models');
    const accountA = join(shared, 'accounts', 'account-a');
    const accountB = join(shared, 'accounts', 'account-b');
    const { ctx, sections } = harness({});
    const serviceA = new ModelMarketService(ctx, { stateDir: accountA });
    await serviceA.syncAccountConfig();
    assert.deepEqual(sections.get('llm-pi-ai').value.providers, {});

    // 模拟用户在官方设置页手工新增 Provider：绕过市场插件直接改共享配置。
    const row = sections.get('llm-pi-ai');
    row.value = {
      providers: {
        'manual-provider': {
          displayName: '手工', api: 'openai-completions', baseURL: 'https://manual.example/v1',
          apiKeyEnv: 'MANUAL_API_KEY', models: [{ id: 'manual-model', name: 'Manual' }],
        },
      },
    };
    row.revision += 1;
    await serviceA.captureAccountConfig();
    const snapshot = JSON.parse(await readFile(join(accountA, 'model-config.json'), 'utf8'));
    assert.deepEqual(Object.keys(snapshot.providers), ['manual-provider'], '手工改动必须回写快照');

    // B 登录清空共享配置；A 重新登录时手工配置原样恢复。
    const serviceB = new ModelMarketService(harness({}, { sections }).ctx, { stateDir: accountB });
    await serviceB.syncAccountConfig();
    assert.deepEqual(sections.get('llm-pi-ai').value.providers, {});
    const serviceA2 = new ModelMarketService(harness({}, { sections }).ctx, { stateDir: accountA });
    await serviceA2.syncAccountConfig();
    assert.deepEqual(Object.keys(sections.get('llm-pi-ai').value.providers), ['manual-provider']);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('方案3：快照损坏时按空配置启动，不把共享配置当成自己的', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-broken-'));
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '0', apiKey: 'sk-1' },
    };
    const shared = join(home, '.workdsh-state', 'models');
    const accountA = join(shared, 'accounts', 'account-a');
    const { ctx, sections } = harness(models);
    const service = new ModelMarketService(ctx, { stateDir: accountA });
    await service.syncAccountConfig();
    await service.install('1');
    assert.deepEqual(Object.keys(sections.get('llm-pi-ai').value.providers), ['workdsh-deepseek']);

    // 快照文件被破坏：必须按空快照处理，不能将共享配置重新认领给该账号。
    await writeFile(join(accountA, 'model-config.json'), '{broken', 'utf8');
    const restarted = new ModelMarketService(harness(models, { sections }).ctx, { stateDir: accountA });
    await restarted.syncAccountConfig();
    assert.deepEqual(sections.get('llm-pi-ai').value.providers, {});
    assert.deepEqual(sections.get('agent-default-model').value, {});
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('方案2：跨账号复用同一路由，无安装记录的残留市场模型按未授权处理', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-route-reuse-'));
  try {
    const models = {
      1: { ...base, id: '1', modelName: 'DeepSeek-V4.1-Flash', modelCode: 'deepseek-flash', isDefault: '0', apiKey: 'sk-1' },
      2: { ...base, id: '2', modelName: 'DeepSeek-V4-Pro', modelCode: 'deepseek-v4-pro', isDefault: '0', apiKey: 'sk-1' },
    };
    const snapshot = { current: { revision: 'r1', assets: { model: [{ id: '1' }, { id: '2' }] } } };
    const gate = {
      enabled: () => true,
      async decide() { return { allow: true, reason: 'gate/allowed-entitled', message: '已授权。' }; },
      snapshot: () => snapshot.current,
      refreshNow() {},
    };
    const accountA = join(home, '.workdsh-state', 'models', 'accounts', 'account-a');
    const accountB = join(home, '.workdsh-state', 'models', 'accounts', 'account-b');

    const harnessA = harness(models, { gate });
    const serviceA = new ModelMarketService(harnessA.ctx, { stateDir: accountA });
    await serviceA.syncAccountConfig();
    await serviceA.install('1');
    await serviceA.install('2');
    assert.deepEqual(Object.keys(harnessA.sections.get('llm-pi-ai').value.providers), ['workdsh-deepseek']);

    // B 登录后配置为空，重新安装模型 1：共享索引复用同一路由，不生成 workdsh-deepseek-2。
    const harnessB = harness(models, { gate, sections: harnessA.sections });
    const serviceB = new ModelMarketService(harnessB.ctx, { stateDir: accountB });
    await serviceB.syncAccountConfig();
    await serviceB.install('1');
    const providersB = harnessB.sections.get('llm-pi-ai').value.providers;
    assert.deepEqual(Object.keys(providersB), ['workdsh-deepseek'], '跨账号重装不得新增路由');
    assert.deepEqual(providersB['workdsh-deepseek'].models.map(row => row.id), ['deepseek-flash']);

    // 模拟迁移前残留：共享配置里还有 A 安装、B 没有安装记录的市场模型。
    providersB['workdsh-deepseek'].models.push({ id: 'deepseek-v4-pro', name: 'Pro' });
    harnessB.sections.get('llm-pi-ai').revision += 1;
    assert.equal(await serviceB.authorizationOf('workdsh-deepseek', 'deepseek-v4-pro'), 'unauthorized', '无记录的市场残留不得按自建豁免');
    assert.equal(await serviceB.authorizationOf('workdsh-deepseek', 'deepseek-flash'), 'authorized');

    // 主闸门关闭时统一放行。
    const gateOff = { enabled: () => false, async decide() { return { allow: true, reason: 'gate/off', message: '' }; } };
    const off = new ModelMarketService(harness(models, { gate: gateOff, sections: harnessA.sections }).ctx, { stateDir: accountB });
    assert.equal(await off.authorizationOf('workdsh-deepseek', 'deepseek-v4-pro'), 'authorized');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('方案3：自定义模型密钥名带账号指纹，跨账号安装不互相覆盖', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-custom-key-'));
  try {
    const secrets = new Map();
    const accountA = join(home, '.workdsh-state', 'models', 'accounts', 'account-a');
    const accountB = join(home, '.workdsh-state', 'models', 'accounts', 'account-b');
    const draft = apiKey => ({
      providerId: 'acme-gateway', displayName: 'Acme', apiUrl: 'https://gw.example/v1',
      apiProtocol: 'openai-completions', apiKey,
      models: [{ id: 'acme-think', name: 'Acme Think', input: ['text'] }],
    });

    const harnessA = harness({}, { secrets });
    const serviceA = new ModelMarketService(harnessA.ctx, { stateDir: accountA });
    await serviceA.syncAccountConfig();
    await serviceA.customInstall(draft('sk-a'));
    const nameA = harnessA.sections.get('llm-pi-ai').value.providers['acme-gateway'].apiKeyEnv;
    assert.match(nameA, /^ACME_GATEWAY_API_KEY_[0-9A-F]{8}$/u);
    assert.equal(secrets.get(nameA), 'sk-a');

    const harnessB = harness({}, { secrets, sections: harnessA.sections });
    const serviceB = new ModelMarketService(harnessB.ctx, { stateDir: accountB });
    await serviceB.syncAccountConfig();
    await serviceB.customInstall(draft('sk-b'));
    const nameB = harnessB.sections.get('llm-pi-ai').value.providers['acme-gateway'].apiKeyEnv;
    assert.match(nameB, /^ACME_GATEWAY_API_KEY_[0-9A-F]{8}$/u);
    assert.notEqual(nameB, nameA, '两个账号的密钥名必须不同');
    assert.equal(secrets.get(nameA), 'sk-a', 'A 的密钥不得被 B 覆盖');
    assert.equal(secrets.get(nameB), 'sk-b');

    // A 再登录：Provider 指向 A 自己的密钥名。
    const serviceA2 = new ModelMarketService(harness({}, { secrets, sections: harnessA.sections }).ctx, { stateDir: accountA });
    await serviceA2.syncAccountConfig();
    assert.equal(harnessA.sections.get('llm-pi-ai').value.providers['acme-gateway'].apiKeyEnv, nameA);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('迁移清理：无授权快照时保留最新记录，自定义 Provider 不参与合并', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-migrate-custom-'));
  try {
    const accountA = join(home, '.workdsh-state', 'models', 'accounts', 'account-a');
    await mkdir(accountA, { recursive: true });
    const install = (assetId, installedAt) => ({
      kind: 'market', route: 'workdsh-deepseek', modelCode: 'deepseek-flash',
      groupHash: 'g1', credentialRef: 'WORKDSH_DEEPSEEK_API_KEY', installedAt,
      manifest: { assetType: 'model', assetId, source: 'market', installedAt },
    });
    await writeFile(join(accountA, 'market-installs.json'), JSON.stringify({
      version: 1,
      installs: {
        900002: install('900002', '2026-12-10T07:55:55.051Z'),
        900001: install('900001', '2026-12-11T01:04:13.809Z'),
        'custom:acme-gateway-1': {
          kind: 'custom', route: 'acme-gateway-1', modelCode: '', modelCodes: ['acme-think'],
          groupHash: 'custom:acme-gateway-1', credentialRef: 'ACME_GATEWAY_1_API_KEY',
          installedAt: '2026-12-09T01:00:00.000Z',
          manifest: { assetType: 'model', source: 'local', installedAt: '2026-12-09T01:00:00.000Z' },
        },
      },
      handledDefaults: [], dismissedDefaults: [],
    }), 'utf8');

    const provider = apiKeyEnv => ({
      displayName: 'Acme', api: 'openai-completions', baseURL: 'https://gw.example/v1', apiKeyEnv,
      models: [{ id: 'acme-think', name: 'Acme Think' }],
    });
    const sections = new Map([
      ['llm-pi-ai', {
        value: {
          providers: {
            'acme-gateway-1': provider('ACME_GATEWAY_1_API_KEY'),
            'acme-gateway-2': provider('ACME_GATEWAY_2_API_KEY'),
          },
        },
        revision: 1,
      }],
      ['agent-default-model', { value: {}, revision: 1 }],
    ]);

    // 没有闸门（拿不到授权快照）：保留最近安装的记录。
    const service = new ModelMarketService(harness({}, { sections }).ctx, { stateDir: accountA });
    await service.syncAccountConfig();
    await service.migrateAccountState();

    const installs = JSON.parse(await readFile(join(accountA, 'market-installs.json'), 'utf8')).installs;
    assert.deepEqual(Object.keys(installs).sort(), ['900001', 'custom:acme-gateway-1']);
    assert.deepEqual(installs['900001'].installedAt, '2026-12-11T01:04:13.809Z');
    // 自定义 Provider 由用户显式定义，即使同端点同模型也不得被合并。
    assert.deepEqual(Object.keys(sections.get('llm-pi-ai').value.providers).sort(), ['acme-gateway-1', 'acme-gateway-2']);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('方案3：设置文档变更事件防抖回写当前账号快照', async () => {
  const home = await mkdtemp(join(tmpdir(), 'workdsh-model-market-event-'));
  try {
    const accountA = join(home, '.workdsh-state', 'models', 'accounts', 'account-a');
    const harnessA = harness({});
    const service = new ModelMarketService(harnessA.ctx, { stateDir: accountA });
    try {
      // 走真实初始化路径：注册 settings/document-updated 监听并完成首次对齐。
      service[Service.init]();
      await until(() => Promise.resolve(existsSync(join(accountA, 'model-config.json'))));
      // 首次对齐完成后 configReady 才置位，等待一个微任务周期。
      await new Promise(resolve => setTimeout(resolve, 30));

      // 官方设置页写入 Provider 后发出事件：防抖结束后必须回写快照。
      const providersRow = harnessA.sections.get('llm-pi-ai');
      providersRow.value = {
        providers: {
          'event-provider': {
            displayName: '事件', api: 'openai-completions', baseURL: 'https://event.example/v1',
            apiKeyEnv: 'EVENT_API_KEY', models: [{ id: 'event-model', name: 'Event' }],
          },
        },
      };
      providersRow.revision += 1;
      harnessA.emit('settings/document-updated', 'llm-pi-ai', providersRow.revision);
      await until(async () => {
        const snapshot = JSON.parse(await readFile(join(accountA, 'model-config.json'), 'utf8'));
        return Object.keys(snapshot.providers).includes('event-provider');
      });

      // 默认模型命名空间的事件同样回写。
      const defaultRow = harnessA.sections.get('agent-default-model');
      defaultRow.value = { provider: 'event-provider', model: 'event-model' };
      defaultRow.revision += 1;
      harnessA.emit('settings/document-updated', 'agent-default-model', defaultRow.revision);
      await until(async () => {
        const snapshot = JSON.parse(await readFile(join(accountA, 'model-config.json'), 'utf8'));
        return snapshot.defaultModel?.provider === 'event-provider';
      });
    } finally {
      harnessA.dispose();
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
