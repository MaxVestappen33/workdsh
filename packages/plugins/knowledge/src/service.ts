/** 授权知识库的宿主侧服务：只读列表 + 会话级选择态，路径由宿主注入、缺失时回退到内置默认值。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Service, type Context } from '@deepseek-ai/cordis';
import { KnowledgeClient, type KnowledgeBackend } from './market.js';
import {
  DEFAULT_KNOWLEDGE_PATHS, KNOWLEDGE_ALL_IDS_PAGE_SIZE, KnowledgeRequestError,
  type KnowledgeItem, type KnowledgePage, type KnowledgePaths, type KnowledgeQuery,
} from './shared.js';

export interface KnowledgeApi {
  /** 通用后台通道缺失或没有绑定时为 false，界面据此提示「未接入」。 */
  available(): Promise<boolean>;
  list(input?: KnowledgeQuery, signal?: AbortSignal): Promise<KnowledgePage>;
  /**
   * 会话的有效选择：有显式记录就按记录（含空数组），从未选择过则默认全部可用知识库 id。
   * 默认全选不会写死成显式记录，因此用户显式清空后不会被再次覆盖。
   */
  selection(sessionId: string, signal?: AbortSignal): Promise<readonly string[]>;
  /** 显式保存会话选择（含空数组）。 */
  setSelection(sessionId: string, knowledgeIds: readonly string[]): Promise<readonly string[]>;
  /**
   * 有效选择对应的条目（含名称），顺序与 selection 一致。
   * 列表里找不到的 id 仍保留，名称用占位「未命名知识库」。
   */
  selectionItems(sessionId: string, signal?: AbortSignal): Promise<readonly KnowledgeItem[]>;
}

declare module '@deepseek-ai/cordis' { interface Context { workdshKnowledge: KnowledgeApi } }

export interface KnowledgeOptions {
  /**
   * 知识库接口路径。由宿主（Desktop）从 ServerConfig 注入；未配置时回退到内置默认值。
   * 本包是 Desktop/Web 共用的 Profile 包，因此不直接读取 Desktop 专有模块。
   */
  readonly paths?: Partial<KnowledgePaths>;
  /** 选择态持久化目录；缺省时仅内存，进程重启后丢失。 */
  readonly stateDir?: string;
}

type SelectionStore = Record<string, readonly string[]>;

export class KnowledgeService extends Service implements KnowledgeApi {
  private client?: KnowledgeClient;
  private readonly selections = new Map<string, readonly string[]>();
  private readonly stateFile?: string;
  private loaded = false;

  constructor(ctx: Context, private readonly options: KnowledgeOptions = {}) {
    super(ctx, 'workdshKnowledge');
    const dir = options.stateDir?.trim();
    this.stateFile = dir ? join(dir, 'knowledge-selections.json') : undefined;
  }

  async available(): Promise<boolean> {
    const channel = this.channel();
    if (!channel) return false;
    try {
      return await channel.available();
    } catch {
      return false;
    }
  }

  async list(input: KnowledgeQuery = {}, signal?: AbortSignal): Promise<KnowledgePage> {
    return (await this.client_()).list(input, signal);
  }

  async selection(sessionId: string, signal?: AbortSignal): Promise<readonly string[]> {
    const id = sessionId.trim();
    if (!id) throw new KnowledgeRequestError('knowledge/invalid-request', '会话标识无效。');
    this.ensureLoaded();
    const explicit = this.selections.get(id);
    if (explicit) return [...explicit];
    return this.availableIds(signal);
  }

  async setSelection(sessionId: string, knowledgeIds: readonly string[]): Promise<readonly string[]> {
    const id = sessionId.trim();
    if (!id) throw new KnowledgeRequestError('knowledge/invalid-request', '会话标识无效。');
    this.ensureLoaded();
    const unique = [...new Set(knowledgeIds.map(value => value.trim()).filter(Boolean))];
    this.selections.set(id, unique);
    this.persist();
    return unique;
  }

  async selectionItems(sessionId: string, signal?: AbortSignal): Promise<readonly KnowledgeItem[]> {
    const ids = await this.selection(sessionId, signal);
    if (!ids.length) return [];
    const catalog = await this.availableCatalog(signal);
    return ids.map(id => catalog.get(id) ?? { id, knowledgeName: '未命名知识库', description: '', tag: '' });
  }

  private async availableIds(signal?: AbortSignal): Promise<readonly string[]> {
    return [...(await this.availableCatalog(signal)).keys()];
  }

  /** 分页扫完全部已上架知识库，供默认全选与 selectionItems 映射名称。 */
  private async availableCatalog(signal?: AbortSignal): Promise<Map<string, KnowledgeItem>> {
    const catalog = new Map<string, KnowledgeItem>();
    let page = 1;
    for (;;) {
      const result = await this.list({ page, pageSize: KNOWLEDGE_ALL_IDS_PAGE_SIZE }, signal);
      for (const item of result.items) catalog.set(item.id, item);
      if (!result.hasMore) break;
      page = result.page + 1;
    }
    return catalog;
  }

  private async client_(): Promise<KnowledgeClient> {
    if (this.client) return this.client;
    const channel = this.channel();
    if (!channel) throw new KnowledgeRequestError('knowledge/unavailable', '当前环境未接入知识库服务。');
    const list = this.options.paths?.list?.trim() || DEFAULT_KNOWLEDGE_PATHS.list;
    if (!list.startsWith('/')) throw new KnowledgeRequestError('knowledge/unavailable', '知识库列表路径无效。');
    this.client = new KnowledgeClient({ paths: { list }, backend: channel });
    return this.client;
  }

  /** 通用后台通道是可选注入的宿主能力：缺失时知识库整体不可用，插件本身照常加载。 */
  private channel(): KnowledgeBackend | undefined {
    return this.ctx.reflect.get('workdshBackend') as KnowledgeBackend | undefined;
  }

  private ensureLoaded(): void {
    if (this.loaded || !this.stateFile) { this.loaded = true; return; }
    this.loaded = true;
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      for (const [sessionId, value] of Object.entries(raw as SelectionStore)) {
        if (typeof sessionId !== 'string' || !sessionId.trim()) continue;
        if (!Array.isArray(value) || !value.every(entry => typeof entry === 'string')) continue;
        this.selections.set(sessionId, value.map(entry => entry.trim()).filter(Boolean));
      }
    } catch {
      // 文件缺失或损坏：当作没有显式选择，新会话继续走默认全选。
    }
  }

  private persist(): void {
    if (!this.stateFile) return;
    const payload: SelectionStore = {};
    for (const [sessionId, ids] of this.selections) payload[sessionId] = ids;
    mkdirSync(dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  }
}
