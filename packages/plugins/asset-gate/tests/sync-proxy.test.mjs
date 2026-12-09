/**
 * Cordis Proxy 递归爆栈的回归防线。
 *
 * 现场（2026-12-08 崩溃快照）：AssetGateService 的周期同步回调沿用上一轮捕获的 `this`，
 * 而 `this` 是 cordis traceable/shadow Proxy；每轮方法访问都会再包一层，最终在
 * `this.remote = policy` 处触发 `Reflect.set` 无限转发，RangeError 爆栈后宿主进程
 * 以 fatal load failure 退出，被外层 Electron 载体自动重启。
 *
 * 这里用「真实的 @deepseek-ai/cordis + 真实的 AssetGateService」守住四件事：
 * 1. 校准：旧写法确实会在有限轮内累积并爆栈（证明本文件的探针能抓到这类退化）；
 * 2. 主线：周期同步跑 200 轮，setter 峰值深度恒定、不爆栈，且每轮真的拉到策略；
 * 3. 竞态：服务停用后已入队的回调静默退出，不产生未捕获异常；
 * 4. 兜底：sync 同步抛错 / Promise reject 都被回调就地接住，不升级为宿主崩溃。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context, Service } from '@deepseek-ai/cordis';
import { AssetGateService } from '../dist/index.js';

const ALL_OFF = {
  skill: false, mcp: false, expert: false, expert_group: false,
  model: false, knowledge: false, prompt: false,
};

/** 在单个测试内替换全局定时器，拿到 schedule() 排入的回调并手动驱动。 */
function withFakeTimers() {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let pending;
  globalThis.setTimeout = fn => { pending = fn; return { unref() {} }; };
  globalThis.clearTimeout = () => { pending = undefined; };
  return {
    get pending() { return pending; },
    clear() { pending = undefined; },
    /** 让回调里 async runSync 的微任务链排空（用真实定时器，不受 stub 影响）。 */
    flush: () => new Promise(resolve => realSetTimeout(resolve, 0)),
    restore() { globalThis.setTimeout = realSetTimeout; globalThis.clearTimeout = realClearTimeout; },
  };
}

/** 计数 Reflect.set 的嵌套深度：cordis 的 setter 转发递归会让它逐轮增长。 */
function withSetProbe() {
  const original = Reflect.set;
  let depth = 0;
  let peak = 0;
  Reflect.set = (...args) => {
    depth += 1;
    if (depth > peak) peak = depth;
    try { return original.apply(Reflect, args); }
    finally { depth -= 1; }
  };
  return {
    reset() { peak = 0; },
    get peak() { return peak; },
    restore() { Reflect.set = original; },
  };
}

/** 只让后台策略接口可用，且主闸门保持关闭，避免快照/身份/落盘等无关路径。 */
function providePolicyBackend(ctx) {
  const policy = { masterEnabled: false, assetGates: { ...ALL_OFF }, revision: 'r1' };
  let policyCalls = 0;
  ctx.provide('workdshBackend', {
    async available() { return true; },
    async get(path) {
      if (path.endsWith('queryGatePolicy')) { policyCalls += 1; return policy; }
      throw new Error(`unexpected request: ${path}`);
    },
    async post() { return {}; },
  });
  return () => policyCalls;
}

test('校准：跨轮沿用捕获的 Proxy this，setter 递归逐轮增长直至爆栈', () => {
  const probe = withSetProbe();
  let captured;
  class Mini extends Service {
    constructor(ctx) { super(ctx, 'mini'); this.remote = undefined; this.n = 0; }
    sync() { return this.runSync(); }
    runSync() { this.refreshPolicy(); this.schedule(); }
    // 现场 host-raw-stack.log 里探针抓到的正是 property=remote 的赋值。
    refreshPolicy() { this.remote = { n: this.n++ }; }
    schedule() { captured = this; }
  }
  try {
    const ctx = new Context();
    new Mini(ctx);
    ctx.mini.sync(); // 建立第一轮捕获
    const peaks = [];
    let error;
    for (let i = 0; i < 400; i++) {
      probe.reset();
      try { captured.sync(); } catch (caught) { error = caught; break; }
      peaks.push(probe.peak);
    }
    assert.ok(error instanceof RangeError, `旧写法应在有限轮内爆栈，实际：${error?.name ?? '未抛错'}`);
    assert.ok(peaks.length > 10, '爆栈前应已累积若干轮');
    assert.ok(peaks.at(-1) > peaks[0] + 20,
      `setter 深度应逐轮增长：${peaks[0]} -> ${peaks.at(-1)}`);
  } finally {
    probe.restore();
  }
});

test('周期同步 200 轮：真实服务的 setter 峰值恒定、不爆栈、每轮都拉到策略', async () => {
  const timers = withFakeTimers();
  const probe = withSetProbe();
  try {
    const ctx = new Context();
    const policyCalls = providePolicyBackend(ctx);
    await ctx.plugin(AssetGateService, { autoSync: false, policyPollIntervalMs: 5 });
    timers.clear(); // 清掉插件初始化期间可能排入的无关回调
    await ctx.workdshAssetGate.sync(); // 手动启动第一轮

    const peaks = [];
    for (let i = 0; i < 200; i++) {
      const callback = timers.pending;
      assert.ok(callback, `第 ${i + 1} 轮：应已安排下一轮同步`);
      timers.clear();
      probe.reset();
      callback();
      await timers.flush();
      peaks.push(probe.peak);
    }
    await ctx.fiber.dispose();

    assert.equal(policyCalls(), 201, '每轮都应真正拉取一次策略（含手动启动的首轮）');
    const low = Math.min(...peaks);
    const high = Math.max(...peaks);
    assert.ok(high - low <= 2, `Reflect.set 峰值不应随轮次累积：${low}..${high}`);
    assert.ok(high < 60, `峰值应保持在浅层，实际 ${high}`);
  } finally {
    probe.restore();
    timers.restore();
  }
});

test('服务停用后已入队的定时器回调静默退出，不抛未捕获异常', async () => {
  const timers = withFakeTimers();
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const ctx = new Context();
    await ctx.plugin(AssetGateService, { autoSync: true, autoSyncDelayMs: 1 });
    const callback = timers.pending;
    assert.ok(callback, '初始化应安排首轮同步');
    await ctx.fiber.dispose();
    // 回调已入队、服务刚被停用：这是 dispose 与定时器触发之间的竞态窗口。
    assert.doesNotThrow(() => callback());
    await timers.flush();
    assert.deepEqual(unhandled, [], '不得产生 unhandledRejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    timers.restore();
  }
});

test('周期同步抛错或 Promise reject 都被回调就地兜住', async () => {
  const timers = withFakeTimers();
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  class ThrowingGate extends AssetGateService {
    sync() { throw new Error('sync boom'); }
  }
  class RejectingGate extends AssetGateService {
    sync() { return Promise.reject(new Error('sync boom')); }
  }

  try {
    for (const Gate of [ThrowingGate, RejectingGate]) {
      const ctx = new Context();
      await ctx.plugin(Gate, { autoSync: true, autoSyncDelayMs: 1 });
      const callback = timers.pending;
      assert.ok(callback, `${Gate.name}：初始化应安排首轮同步`);
      assert.doesNotThrow(() => callback(), `${Gate.name}：同步失败不得冒泡出定时器回调`);
      await timers.flush();
      assert.deepEqual(unhandled, [], `${Gate.name}：不得产生 unhandledRejection`);
      await ctx.fiber.dispose();
      timers.clear();
    }
  } finally {
    process.off('unhandledRejection', onUnhandled);
    timers.restore();
  }
});
