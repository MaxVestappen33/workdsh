/**
 * 页面分析模式需要的多模态判定表。
 *
 * 数据来源与悬浮面板完全一致：本插件自己的同源端点（list / custom-list）；
 * 判定口径也沿用后台 inputTypes 是否包含 image（MLLM 视为支持图片输入）。
 * 只在页面分析模式下按需拉取一次并做内存缓存；拉取失败按「不限制可选」降级，
 * 绝不因为取不到元数据让选择器点不动。
 */
import { inputTypes } from '../../shared.js';

const PATH = '/api/workdsh-model-market';
const TIMEOUT_MS = 20_000;

export interface MultimodalIndex {
  /** 模型是否支持图片输入；目录里查不到或结论冲突时返回 undefined（按不限制处理）。 */
  readonly supports: (provider: string, model: string) => boolean | undefined;
}

interface Envelope {
  readonly ok?: boolean;
  readonly value?: unknown;
}

interface MarketRow {
  readonly id: string;
  readonly modelCode: string;
  readonly modelType: string;
  readonly inputTypes: string;
  /** 是否已安装到本机：用于优先采用「本机正在用」的那条记录的能力。 */
  readonly installed: boolean;
}

interface CustomRow {
  readonly providerId: string;
  readonly modelId: string;
  readonly input: readonly string[];
}

/** 同一 modelCode 在本机可能装过多条记录（换过路由或资产编号）：结论冲突就按未知处理。 */
interface CodeVerdict {
  readonly image: boolean;
  readonly mixed: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** 后台字段可能是数字或字符串：统一成字符串，否则记录 id 会被当成空值滤掉。 */
const text = (value: unknown): string => (typeof value === 'string'
  ? value
  : (typeof value === 'number' && Number.isFinite(value) ? String(value) : ''));

async function call(endpoint: string, payload: unknown): Promise<unknown> {
  const response = await fetch(PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint, payload }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await response.json().catch(() => null) as Envelope | null;
  if (body === null || body.ok !== true) throw new Error('模型列表读取失败。');
  return body.value;
}

/** 多模态口径：后台声明 MLLM 或输入模态里含图片。 */
function supportsImage(modelType: string, input: string): boolean {
  return modelType === 'MLLM' || inputTypes(input).some(item => item.key.toLowerCase() === 'image');
}

/**
 * 市场模型按后台 modelCode 建表。
 * 内置路由（如 workdsh-deepseek）不会出现在「本机安装清单」里，只看安装清单会漏掉
 * 这些模型的结论，因此全量记录都要收进来：已安装的优先，未安装的只做兜底。
 */
function parseMarket(value: unknown): MarketRow[] {
  if (!isRecord(value) || !Array.isArray(value.records)) return [];
  const installed = new Set(Array.isArray(value.installedIds) ? value.installedIds.map(text) : []);
  const rows: MarketRow[] = [];
  for (const item of value.records) {
    if (!isRecord(item)) continue;
    const id = text(item.id);
    if (id.length === 0) continue;
    const modelType = text(item.modelType);
    if (modelType !== 'LLM' && modelType !== 'MLLM') continue;
    rows.push({
      id,
      modelCode: text(item.modelCode),
      modelType,
      inputTypes: text(item.inputTypes),
      installed: installed.has(id),
    });
  }
  return rows;
}

function parseCustom(value: unknown): CustomRow[] {
  if (!Array.isArray(value)) return [];
  const rows: CustomRow[] = [];
  for (const provider of value) {
    if (!isRecord(provider)) continue;
    const providerId = text(provider.providerId);
    if (providerId.length === 0 || !Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      if (!isRecord(model)) continue;
      const modelId = text(model.id);
      if (modelId.length === 0) continue;
      const input = Array.isArray(model.input) ? model.input.map(text) : [];
      rows.push({ providerId, modelId, input });
    }
  }
  return rows;
}

/** 按 modelCode 汇总结论；同一 code 有多条记录且结论冲突时按未知处理。 */
function codeIndex(rows: readonly MarketRow[]): Map<string, CodeVerdict> {
  const byCode = new Map<string, CodeVerdict>();
  for (const row of rows) {
    if (row.modelCode.length === 0) continue;
    const image = supportsImage(row.modelType, row.inputTypes);
    const previous = byCode.get(row.modelCode);
    if (previous === undefined) {
      byCode.set(row.modelCode, { image, mixed: false });
      continue;
    }
    if (previous.image !== image) {
      byCode.set(row.modelCode, { image: previous.image, mixed: true });
    }
  }
  return byCode;
}

function buildIndex(
  market: readonly MarketRow[],
  custom: readonly CustomRow[],
  routes: ReadonlyMap<string, CodeVerdict>,
): MultimodalIndex {
  // 自定义模型能按 provider + 模型 id 精确对上。
  const exact = new Map<string, boolean>();
  for (const row of custom) {
    exact.set(`${row.providerId}\u0000${row.modelId}`, row.input.includes('image'));
  }
  // 市场模型按「本机路由 + modelCode」精确对上；只剩 modelCode 时再做兜底。
  const installedByCode = codeIndex(market.filter(row => row.installed));
  const allByCode = codeIndex(market);
  const verdictOf = (verdict: CodeVerdict | undefined): boolean | undefined =>
    verdict === undefined || verdict.mixed ? undefined : verdict.image;
  return {
    supports: (provider, model) => {
      const exactValue = exact.get(`${provider}\u0000${model}`);
      if (exactValue !== undefined) return exactValue;
      const routed = verdictOf(routes.get(`${provider}\u0000${model}`));
      if (routed !== undefined) return routed;
      const fallback = verdictOf(installedByCode.get(model)) ?? verdictOf(allByCode.get(model));
      return fallback;
    },
  };
}

/**
 * 市场模型的本机路由：`detail` 端点给出「后台记录 → 本机 provider 路由」。
 * 同一个 modelCode 可能对应多条记录（例如直连与转发两种接法），
 * 只有按路由对上才不会把两条记录的能力混在一起。
 */
async function routeOf(id: string): Promise<{ readonly route: string; readonly modelCode: string } | undefined> {
  try {
    const value = await call('detail', { id });
    if (!isRecord(value) || value.installed !== true) return undefined;
    const route = text(value.route);
    const model = isRecord(value.model) ? value.model : undefined;
    const modelCode = model === undefined ? '' : text(model.modelCode);
    if (route.length === 0 || modelCode.length === 0) return undefined;
    return { route, modelCode };
  } catch {
    return undefined;
  }
}

/** 已安装记录按路由建表；解析不出来的记录留给 modelCode 兜底。 */
async function routeIndex(rows: readonly MarketRow[]): Promise<Map<string, CodeVerdict>> {
  const installed = rows.filter(row => row.installed);
  const resolved = await Promise.all(installed.map(row => routeOf(row.id)));
  const byRoute = new Map<string, CodeVerdict>();
  installed.forEach((row, index) => {
    const target = resolved[index];
    if (target === undefined) return;
    const image = supportsImage(row.modelType, row.inputTypes);
    const key = `${target.route}\u0000${target.modelCode}`;
    const previous = byRoute.get(key);
    if (previous === undefined) {
      byRoute.set(key, { image, mixed: false });
      return;
    }
    if (previous.image !== image) byRoute.set(key, { image: previous.image, mixed: true });
  });
  return byRoute;
}

/** 已解析的判定表：进程内只算一次，模型安装/卸载后由下一次打开面板重新拉取。 */
let cached: MultimodalIndex | undefined;
let inflight: Promise<MultimodalIndex | undefined> | undefined;

async function load(): Promise<MultimodalIndex | undefined> {
  const [market, custom] = await Promise.allSettled([
    call('list', { pageNo: 1, pageSize: 200 }),
    call('custom-list', {}),
  ]);
  if (market.status === 'rejected' && custom.status === 'rejected') return undefined;
  const rows = market.status === 'fulfilled' ? parseMarket(market.value) : [];
  const customRows = custom.status === 'fulfilled' ? parseCustom(custom.value) : [];
  const routes = await routeIndex(rows);
  return buildIndex(rows, customRows, routes);
}

/** 取多模态判定表；失败返回 undefined（调用方按不限制可选处理），不阻塞界面。 */
export function ensureMultimodalIndex(): Promise<MultimodalIndex | undefined> {
  if (cached !== undefined) return Promise.resolve(cached);
  if (inflight !== undefined) return inflight;
  inflight = load()
    .then((index) => {
      if (index !== undefined) cached = index;
      return index;
    })
    .catch(() => undefined)
    .finally(() => { inflight = undefined; });
  return inflight;
}
