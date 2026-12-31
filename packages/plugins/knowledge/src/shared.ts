/**
 * 授权知识库的公开契约：接口路径、列表条目、分页结果与会话选择。
 * 路径由宿主（Desktop）从载体配置注入；Web 与未注入场景回退到与随包配置一致的内置默认值。
 */
export interface KnowledgePaths {
  /** 授权知识库列表（GET，query：keyword / pageNo / pageSize）。 */
  readonly list: string;
}

export interface KnowledgeItem {
  readonly id: string;
  /** 知识库显示名称。 */
  readonly knowledgeName: string;
  /** 说明描述。 */
  readonly description: string;
  /** 标签。 */
  readonly tag: string;
}

export interface KnowledgePage {
  readonly items: readonly KnowledgeItem[];
  /** 已取到的页码（后台 current）。 */
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  /** 是否还有下一页：只由后台 pages 判定，避免按 total 猜测。 */
  readonly hasMore: boolean;
}

export interface KnowledgeQuery {
  readonly page?: number;
  readonly pageSize?: number;
  readonly keyword?: string;
}

export const DEFAULT_KNOWLEDGE_PATHS: KnowledgePaths = {
  list: '/desktop-client/knowledge/queryAuthorizedKnowledgeList',
};

/** 弹层每页条数：首屏尽量一次拉够，减少滚动。 */
export const KNOWLEDGE_PAGE_SIZE = 50;

/** 默认全选时一次性取全量 id 的页大小上限。 */
export const KNOWLEDGE_ALL_IDS_PAGE_SIZE = 100;

/**
 * 多库检索工具一次最多接受的知识库 id 数（与后台 knowledge-mcp 一致）。
 * 注入上下文时优先给出前 N 个，其余可再用单库工具补召。
 */
export const KNOWLEDGE_RETRIEVAL_MULTI_LIMIT = 5;

/** 知识库请求错误：网络、授权与后台拒绝各自有独立错误码，界面据此给出可读文案。 */
export class KnowledgeRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'KnowledgeRequestError';
  }
}
