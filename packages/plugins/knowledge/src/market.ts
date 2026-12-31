/** 授权知识库的宿主侧客户端：只做请求、分页归一化与错误归类，地址与凭据由后台通道负责。 */
import {
  KNOWLEDGE_PAGE_SIZE, KnowledgeRequestError,
  type KnowledgeItem, type KnowledgePage, type KnowledgePaths, type KnowledgeQuery,
} from './shared.js';

/** 通用业务后台通道（由 workdsh-provider-backend-channel 提供）的最小结构。 */
export interface KnowledgeBackend {
  available(): Promise<boolean>;
  get<T = unknown>(path: string, query?: Readonly<Record<string, string | number | undefined>>, signal?: AbortSignal, options?: { readonly quietUnauthorized?: boolean }): Promise<T>;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

const text = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

const positive = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;

const nonNegative = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;

/**
 * 后台一行的归一化。缺少主键或名称为空的行无法稳定展示，直接丢弃。
 */
export function normalizeKnowledge(value: unknown): KnowledgeItem | undefined {
  const row = record(value);
  if (!row) return undefined;
  const id = text(row.id).trim();
  const knowledgeName = text(row.knowledgeName).trim();
  const description = text(row.description).trim();
  const tag = text(row.tag).trim();
  if (!id || !knowledgeName) return undefined;
  return { id, knowledgeName, description, tag };
}

/** 分页结果：records 不是数组说明回包不可识别，由调用方转成可展示的错误。 */
export function normalizeKnowledgePage(value: unknown, requested: { readonly page: number; readonly pageSize: number }): KnowledgePage {
  const page = record(value);
  if (!page || !Array.isArray(page.records))
    throw new KnowledgeRequestError('knowledge/response-invalid', '知识库列表返回的数据无法识别，请稍后重试。');
  const pageSize = positive(page.size, requested.pageSize);
  const total = nonNegative(page.total, page.records.length);
  const current = positive(page.current, requested.page);
  const pages = positive(page.pages, Math.ceil(total / Math.max(pageSize, 1)));
  return {
    items: page.records.flatMap(entry => { const item = normalizeKnowledge(entry); return item ? [item] : []; }),
    page: current,
    pageSize,
    total,
    hasMore: current < pages,
  };
}

/**
 * 通用通道错误按 name + code 判定，而不是 instanceof：通道与插件可能在 Host 中
 * 解析到不同的模块实例，跨包 instanceof 不可靠。
 */
const backendCode = (error: unknown): string | undefined => {
  if (!(error instanceof Error) || error.name !== 'BackendRequestError') return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
};

/** 通用通道错误码 → 知识库错误码与界面文案。 */
export function knowledgeError(error: unknown): Error {
  const code = backendCode(error);
  const message = error instanceof Error && error.message ? error.message : '';
  if (code === 'backend/rejected') return new KnowledgeRequestError('knowledge/rejected', message || '知识库接口拒绝了本次请求。');
  if (code === 'backend/unauthorized') return new KnowledgeRequestError('knowledge/unauthorized', message || '登录已过期，请重新登录。');
  if (code === 'backend/authority-invalid') return new KnowledgeRequestError('knowledge/unauthorized', '当前登录状态已变化，请重新登录后再试。');
  if (code === 'backend/response-invalid') return new KnowledgeRequestError('knowledge/response-invalid', '知识库列表返回的数据无法识别，请稍后重试。');
  if (code === 'backend/address-invalid' || code === 'backend/path-invalid' || code === 'backend/unavailable')
    return new KnowledgeRequestError('knowledge/unavailable', '当前环境未接入知识库服务。');
  if (error instanceof KnowledgeRequestError) return error;
  return new KnowledgeRequestError('knowledge/unavailable', '无法连接知识库服务，请检查网络后重试。');
}

/** 宿主侧客户端：路径来自宿主配置，关键词与分页都交给服务端筛选。 */
export class KnowledgeClient {
  private readonly listPath: string;

  constructor(private readonly config: { readonly paths: KnowledgePaths; readonly backend: KnowledgeBackend }) {
    this.listPath = config.paths.list;
  }

  async available(): Promise<boolean> {
    try {
      return await this.config.backend.available();
    } catch {
      return false;
    }
  }

  async list(input: KnowledgeQuery = {}, signal?: AbortSignal): Promise<KnowledgePage> {
    const page = positive(input.page, 1);
    const pageSize = positive(input.pageSize, KNOWLEDGE_PAGE_SIZE);
    const query: Record<string, string | number | undefined> = { pageNo: page, pageSize, _t: Date.now() };
    const keyword = input.keyword?.trim();
    // 关键词为空时不下发，避免与后台「未筛选」判定混淆。
    if (keyword) query.keyword = keyword;
    let raw: unknown;
    try {
      // 知识库是可选功能：即使后台暂未放行该接口返回 401，也只由本功能提示失败，
      // 不能把整个登录态判成失效而把用户踢回登录页。
      raw = await this.config.backend.get(this.listPath, query, signal, { quietUnauthorized: true });
    } catch (cause) {
      throw knowledgeError(cause);
    }
    return normalizeKnowledgePage(raw, { page, pageSize });
  }
}
