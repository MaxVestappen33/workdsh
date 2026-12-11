/** 模型安装记录：只记录路由、模型标识与分组哈希，不保存任何密钥。 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export interface InstallRecord {
  /** market：后台授权模型；custom：本机自定义模型。旧记录缺省视为 market。 */
  readonly kind?: 'market' | 'custom';
  /** llm-pi-ai 的 provider 路由名。 */
  readonly route: string;
  /** pi-ai 路由里的模型 id（后台 modelCode）；自定义模型为空字符串。 */
  readonly modelCode: string;
  /** 自定义模型一次写入多个模型时记录全部 id，卸载时整条路由移除。 */
  readonly modelCodes?: readonly string[];
  /** provider + 协议 + 地址 + 密钥的哈希，用于判断哪些模型应聚合到同一路由。 */
  readonly groupHash: string;
  /** 该路由使用的凭据引用名。 */
  readonly credentialRef: string;
  readonly installedAt: string;
  /**
   * 安装清单（模型没有资产目录，清单写进安装记录值里）。
   * `assetId` 是后台资产编号，显式写在记录值中，不再只依赖 `installs` 的键。
   */
  readonly manifest?: {
    readonly assetType: 'model';
    readonly assetId?: string;
    readonly source: 'market' | 'local';
    readonly installedAt: string;
    readonly version?: string;
  };
}

export interface MarketRecordFile {
  readonly version: 1;
  /** 后台模型主键 → 本机安装记录。 */
  readonly installs: Record<string, InstallRecord>;
  /** 已成功处理过的默认模型（或明确不支持安装的默认模型），避免重复自动安装。 */
  readonly handledDefaults: readonly string[];
  /** 用户主动卸载过的默认模型：之后启动不再自动装回。 */
  readonly dismissedDefaults: readonly string[];
}

const empty = (): MarketRecordFile => ({ version: 1, installs: {}, handledDefaults: [], dismissedDefaults: [] });

/**
 * 模型市场状态目录。Desktop 按账号注入独立目录，让“已处理的默认模型”跟随账号；
 * 未注入时回退到 DSH_HOME 下的共享目录（Web 与单机环境保持原行为）。
 */
export function marketStateDir(stateDir?: string): string {
  if (stateDir) return stateDir;
  const dshHome = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'));
  return join(dshHome, '.workdsh-state', 'models');
}

export function marketRecordFile(stateDir?: string): string {
  return join(marketStateDir(stateDir), 'market-installs.json');
}

/** 默认模型首次处理完成标记；Desktop 首次登录时只等待这一标记，失败或超时都会放行。 */
export function marketDefaultsMarker(stateDir?: string): string {
  return join(marketStateDir(stateDir), 'defaults-ready.json');
}

const text = (value: unknown): string => typeof value === 'string' ? value : '';
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.flatMap(item => typeof item === 'string' && item ? [item] : []))] : [];

/** 解析安装清单；结构不认识就当作没有清单（按用户自建处理），不影响其他记录。 */
function parseManifest(value: unknown): InstallRecord['manifest'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.assetType !== 'model') return undefined;
  if (row.source !== 'market' && row.source !== 'local') return undefined;
  if (typeof row.installedAt !== 'string' || !row.installedAt) return undefined;
  if (row.assetId !== undefined && typeof row.assetId !== 'string') return undefined;
  return {
    assetType: 'model',
    source: row.source,
    installedAt: row.installedAt,
    ...(row.assetId ? { assetId: row.assetId } : {}),
    ...(typeof row.version === 'string' && row.version ? { version: row.version } : {}),
  };
}

/** 读取安装记录；文件缺失或损坏时回退为空记录，不让市场页整体不可用。 */
export async function readMarketRecords(file = marketRecordFile()): Promise<MarketRecordFile> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return empty();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty();
  const row = parsed as Record<string, unknown>;
  const installs: Record<string, InstallRecord> = {};
  const rawInstalls = row.installs;
  if (rawInstalls && typeof rawInstalls === 'object' && !Array.isArray(rawInstalls)) {
    for (const [id, value] of Object.entries(rawInstalls as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      const route = text(item.route);
      const modelCode = text(item.modelCode);
      const modelCodes = strings(item.modelCodes);
      const groupHash = text(item.groupHash);
      const credentialRef = text(item.credentialRef);
      const installedAt = text(item.installedAt);
      const kind = item.kind === 'custom' ? 'custom' : 'market';
      const manifest = parseManifest(item.manifest);
      if (!id || !route || !groupHash || !credentialRef) continue;
      if (kind === 'market' && !modelCode) continue;
      if (kind === 'custom' && modelCodes.length === 0) continue;
      installs[id] = {
        kind, route, modelCode, groupHash, credentialRef, installedAt,
        ...(kind === 'custom' ? { modelCodes } : {}),
        ...(manifest ? { manifest } : {}),
      };
    }
  }
  return {
    version: 1,
    installs,
    handledDefaults: strings(row.handledDefaults),
    dismissedDefaults: strings(row.dismissedDefaults),
  };
}

/** 原子写入：先写同目录临时文件再 rename，避免进程中断留下半截 JSON。 */
export async function writeMarketRecords(value: MarketRecordFile, file = marketRecordFile()): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({
    version: 1,
    installs: value.installs,
    handledDefaults: [...new Set(value.handledDefaults)],
    dismissedDefaults: [...new Set(value.dismissedDefaults)],
  }, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}

/** 路由与模型的复合键分隔符；与后端字段不会冲突的控制字符。 */
const ROUTE_MODEL_SEPARATOR = '\u0000';

/**
 * 设备级共享的路由索引：安装记录按账号隔离，但 llm-pi-ai 配置是整机共享的。
 * - `groups`：分组哈希 → 已分配路由，跨账号复用同一路由，避免重装生成 `-2` 副本；
 * - `models`：route + modelCode → 来源，用于识别「配置里残留、当前账号并无安装记录」的市场模型。
 */
export interface MarketRouteIndex {
  readonly version: 1;
  readonly groups: Record<string, string>;
  readonly models: Record<string, { readonly source: 'market' | 'custom' }>;
}

/**
 * 共享索引目录：Desktop 注入的 stateDir 形如 `.../models/accounts/<id>`，
 * 索引回到其上一级 `.../models`；其他布局（Web、测试）沿用 stateDir 本身。
 */
export function sharedMarketStateDir(stateDir?: string): string {
  if (!stateDir) return marketStateDir();
  const parent = dirname(stateDir);
  return basename(parent) === 'accounts' ? dirname(parent) : stateDir;
}

export function marketRouteIndexFile(stateDir?: string): string {
  return join(sharedMarketStateDir(stateDir), 'market-routes.json');
}

/** route + modelCode 的索引键。 */
export function routeModelKey(route: string, modelCode: string): string {
  return `${route}${ROUTE_MODEL_SEPARATOR}${modelCode}`;
}

const emptyRouteIndex = (): MarketRouteIndex => ({ version: 1, groups: {}, models: {} });

/** 读取共享路由索引；文件缺失或损坏时回退为空索引，不影响安装与授权判定。 */
export async function readMarketRouteIndex(file = marketRouteIndexFile()): Promise<MarketRouteIndex> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return emptyRouteIndex();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyRouteIndex();
  const row = parsed as Record<string, unknown>;
  const groups: Record<string, string> = {};
  const models: Record<string, { readonly source: 'market' | 'custom' }> = {};
  if (row.groups && typeof row.groups === 'object' && !Array.isArray(row.groups)) {
    for (const [hash, route] of Object.entries(row.groups as Record<string, unknown>)) {
      if (hash && typeof route === 'string' && route) groups[hash] = route;
    }
  }
  if (row.models && typeof row.models === 'object' && !Array.isArray(row.models)) {
    for (const [key, value] of Object.entries(row.models as Record<string, unknown>)) {
      if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const source = (value as Record<string, unknown>).source;
      if (source === 'market' || source === 'custom') models[key] = { source };
    }
  }
  return { version: 1, groups, models };
}

/** 原子写入共享路由索引，权限与安装记录一致（0o600）。 */
export async function writeMarketRouteIndex(value: MarketRouteIndex, file = marketRouteIndexFile()): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({
    version: 1,
    groups: value.groups,
    models: value.models,
  }, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}

/**
 * 账号级模型配置快照：llm-pi-ai.providers 与 agent-default-model 的用户层取值。
 * 官方设置是整机共享的，快照让「登录账号各自的模型配置」在切换账号时能完整还原。
 */
export interface ModelConfigSnapshot {
  readonly version: 1;
  /** 用户层的 provider 路由表；不含任何密钥（provider 只记 apiKeyEnv 名称）。 */
  readonly providers: Record<string, unknown>;
  /** agent-default-model 的用户层取值；没有设置时为 null。 */
  readonly defaultModel: Record<string, unknown> | null;
}

export function marketConfigFile(stateDir?: string): string {
  return join(marketStateDir(stateDir), 'model-config.json');
}

/**
 * 升级迁移归属文件：记录哪个账号接管了「隔离前的共享模型配置」。
 * 缺失时由第一个启动的账号接管；已有归属且不是当前账号时，当前账号从空配置开始。
 */
export function marketConfigOwnerFile(stateDir?: string): string {
  return join(sharedMarketStateDir(stateDir), 'model-config-owner.json');
}

/** 快照归属键：Desktop 注入的 stateDir 以账号目录名为准，未注入时统一记为 shared。 */
export function marketAccountKey(stateDir?: string): string {
  return stateDir ? basename(stateDir) : 'shared';
}

const textOf = (value: unknown): string => typeof value === 'string' ? value : '';

/**
 * 读取账号快照。文件缺失返回 undefined（交给归属判定）；文件存在但内容不可用时
 * 返回空快照，宁可让当前账号从空配置开始，也不能把损坏内容当成别人的配置继续使用。
 */
export async function readModelConfig(file = marketConfigFile()): Promise<ModelConfigSnapshot | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
  const empty: ModelConfigSnapshot = { version: 1, providers: {}, defaultModel: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  const row = parsed as Record<string, unknown>;
  const providers = row.providers && typeof row.providers === 'object' && !Array.isArray(row.providers)
    ? row.providers as Record<string, unknown>
    : {};
  const defaultModel = row.defaultModel && typeof row.defaultModel === 'object' && !Array.isArray(row.defaultModel)
    ? row.defaultModel as Record<string, unknown>
    : null;
  return { version: 1, providers, defaultModel };
}

/** 原子写入账号快照，权限与安装记录一致（0o600）。 */
export async function writeModelConfig(value: ModelConfigSnapshot, file = marketConfigFile()): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({
    version: 1,
    providers: value.providers,
    defaultModel: value.defaultModel,
  }, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}

/**
 * 读取迁移归属账号。文件缺失返回 undefined；内容不可用时返回占位值，
 * 让后续账号按「已有归属」处理，避免把不确定的共享配置继承给新账号。
 */
export async function readModelConfigOwner(file = marketConfigOwnerFile()): Promise<string | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const owner = textOf(parsed?.owner);
    return owner || 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** 写入迁移归属账号；只会由接管遗留配置的第一个账号写一次。 */
export async function writeModelConfigOwner(owner: string, file = marketConfigOwnerFile()): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, owner, adoptedAt: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}

/** 记录默认模型首次处理已结束；内容仅供排查，Desktop 只判断文件是否存在。 */
export async function writeMarketDefaultsMarker(stateDir?: string): Promise<void> {
  const file = marketDefaultsMarker(stateDir);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, completedAt: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}
