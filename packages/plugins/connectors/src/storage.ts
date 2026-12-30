import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';

export const connectorDefinitionSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(80),
  description: z.string().max(240),
  /** 官方 MCP 客户端要求 `[A-Za-z0-9_-]{1,32}`（见 dsh-mcp-client 的 Config schema），这里保持同一约束。 */
  serverName: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  transport: z.enum(['stdio', 'streamable-http']),
  command: z.string().max(1024).optional(),
  args: z.array(z.string().max(4096)).max(64).optional(),
  url: z.string().url().max(2048).optional(),
  authorizationCredentialRef: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).max(128).optional(),
  /** 市场分类名称（安装时取市场 bizSceneList 文案，多值全部保留），落盘供「我的本地 MCP」展示与按分类筛选。自建实例为 undefined。 */
  categories: z.array(z.string().min(1).max(64)).max(8).optional(),
  /** 来源市场条目 id。保留用于「已安装」判定与卸载上报，但**不再作为闸门判定依据**。 */
  originId: z.string().max(128).optional(),
  /**
   * 安装清单（连接器没有资产目录，清单写在记录值里）。
   * `assetId` 是后台资产编号，显式写在记录值中，不再只依赖 `originId` 或表的键。
   */
  installManifest: z.object({
    assetType: z.literal('mcp'),
    assetId: z.string().max(128).optional(),
    source: z.enum(['market', 'builtin', 'local']),
    installedAt: z.string().min(1),
    version: z.string().max(64).optional(),
    owner: z.object({
      organizationId: z.string().min(1),
      ownerPrincipalId: z.string().min(1),
      scope: z.literal('personal'),
    }).optional(),
    // 定义摘要（serverName/transport/command/args/url/title 的稳定 sha256）。
    // 连接器没有文件清单；旧记录没有该字段时视为「无法校验」，不假装校验过。
    digest: z.string().max(128).optional(),
  }).optional(),
  /**
   * 市场原始 serviceId。仅当市场值超出本地 serverName 约束（[A-Za-z0-9_-]{1,32}）时落盘，
   * 卸载上报仍回传原始值；两者一致时不写。
   */
  marketServiceId: z.string().max(128).optional(),
  enabled: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type ConnectorDefinition = z.infer<typeof connectorDefinitionSchema>;

export const connectorSelectionSchema = z.object({
  sessionId: z.string().min(1),
  connectorIds: z.array(z.string().min(1).max(64)).max(32),
  updatedAt: z.string().min(1),
});

export type ConnectorSelection = z.infer<typeof connectorSelectionSchema>;

export const connectorsDomainSpec = defineDomain({
  name: 'workdsh_connectors', version: 1, layout: 'per-record',
  global: { schema: z.object({ seededExample: z.boolean() }), initial: { seededExample: false } },
  tables: { definitions: domainTable<string, ConnectorDefinition>(connectorDefinitionSchema) },
});

/** Session choices have an independent lifecycle from installed MCP definitions. */
export const connectorSelectionsDomainSpec = defineDomain({
  name: 'workdsh_connector_selections', version: 1, layout: 'per-record',
  global: { schema: z.object({}), initial: {} },
  tables: { selections: domainTable<string, ConnectorSelection>(connectorSelectionSchema) },
});
