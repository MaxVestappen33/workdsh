# 云端资料库后台契约（一期）

路径均由 `workdsh-app.json` 的 `server` 段配置，内置缺省在 `APP_CONFIG_DEFAULTS.server`。
后台真实前缀是 `/ytsj-ai/resourceLibrary/aiClientResourceLibrary/client/*`；`baseUrl` 已包含
`/ytsj-ai`，因此客户端只配置相对路径 `/resourceLibrary/aiClientResourceLibrary/client/*`。
统一信封 `{ code, message, result }`，`code === 200` 为成功；请求头沿用现有后台通道
（`Authorization` / `X-Access-Token`、`X-TIMESTAMP`、`X-Tenant-Id`、`X-Version`）。
所有接口靠 JWT 识别当前用户，客户端不传用户标识。

## 1. 单文件上传

- `POST /client/upload`（`server.cloudLibraryUploadPath`）
  - multipart：`file`、`source`（对话页固定 `chat`）、`bizId`（会话 id）、`displayName`、`clientSha256`
  - 出参：至少包含 `fileId`；后台只返回元数据（fileId、文件名、大小、sha256、类型、来源、状态、创建时间），
    没有 objectKey/桶名/直链。
  - 后台当前没有分片接口，客户端整份读取后一次提交；单文件上限仍为 200 MiB，超限直接提示。

## 2. 列表与配额

- `GET /client/page`（`server.resourceLibraryListPath`）
  - 查询：`pageNo`、`pageSize`、`keyword`（可选）、`fileType`（可选）、`source`（默认 `library`；筛选「全部来源」时客户端不传）
  - 出参：数组，或 `{ items | records | list | rows, total }`
  - 单条含：`fileId`、`fileName`、`size`、`sha256`、类型、`source`、`status`、`createTime`
- `GET /client/quota`（`server.resourceLibraryQuotaPath`）
  - 出参：总配额、已用、剩余、文件数；客户端兼容 `limitBytes/totalBytes/totalQuota` 与
    `usedBytes/usedQuota/used`（或由 `剩余` 反推），缺总配额时按 1 GiB 展示。

## 3. 文件管理

- `POST /client/rename`（`server.resourceLibraryRenamePath`）
  - JSON：`fileId`、`fileName`
- `POST /client/delete`（`server.resourceLibraryDeletePath`）
  - JSON：`fileId`（软删除）
- `GET /client/presignedUrl`（`server.resourceLibraryPresignedUrlPath`）
  - 查询：`fileId`、`expireSeconds`（默认 300，范围 60-3600）
  - 出参：`url`（或直接字符串），必须是 http/https 短期签名地址；Host 取到后交给系统浏览器打开。

## 4. 约定

- 去重以 sha256 为准（上传带 `clientSha256`）。
- 服务端按账号做配额校验（客户端硬编码 200 MiB / 1 GiB 只是禁用提示，最终以服务端为准）。
- 返回的中文 `message` 会原样展示给用户；未连接/超限/权限失败请给明确文案。
- 后台不可达或未登录账号时客户端不伪造数据，资料库页整块显示「未连接」或账号模式不支持。
