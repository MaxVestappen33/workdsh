# 云端资料库 · 对话页（一期第一批）

更新：2026-12-01

## 范围

只实现对话页的两处入口，后台接口按约定契约调用，后台未实现时界面必须显示失败/未连接，不得用假数据伪装成功。

1. 结果物卡片右侧动作区：`deliverables.file.actions` 新增「上传到云端资料库」。
2. 本次产物工具条：`conversation.chat.turnTail` 新增文件数量、选择文件、全部上传。

## 模式与配额

- 只对**个人账号登录模式**开放。所有入口用 `/api/auth/me` 的 `desktop === true` 且存在账号档案作为可用信号；Host 侧再用身份提供方 `resolvedBy === workdsh-account-member` 二次校验。企业、未登录本地模式、Web 均不渲染入口。
- 配额先硬编码，集中在 `packages/plugins/library/src/cloud/limits.ts`，后期改成接口读取：
  - 单文件 200 MiB
  - 单用户 1 GiB

## Host 路由

渲染层不直连 MinIO、不接触 JWT：

- 路由：`POST /api/workdsh-cloud-library`（Connection 已认证围栏内）。
- 入参 `actionUrl` 的 `sessionId` / `seq` / `index`，Host 用 `sessionQuery.readEvent` 解析 `deliverables/presented` 事件，再用 `workspaceFiles.stat/readBytes` 读取真实文件。
- 上传经 `workdshBackend`（每次请求由身份提供方下发后台地址与裸 JWT）。
- 任务制：`upload` 返回 `jobId`，`status` 轮询进度，`cancel` 取消；进度在 Host 侧维护。
- 已上传记录按账号（organizationId + principalId）隔离，经 `storageDomain` 持久化，重启后恢复。
- 后台不可达 / 无绑定：返回 `cloud/backend-unavailable`，界面显示「未连接云端资料库」。

## 状态

卡片按钮：可上传 / 上传中（进度、可取消）/ 已上传 / 云端已有 / 失败可重试 / 超限禁用。

工具条：文件数量、「选择文件…」（默认全选、全选/取消、上传选中 N）、「全部上传到云端」；部分失败可单条重试并汇总。

## 后台契约占位

路径放在 `workdsh-app.json` 的 `server`（内置缺省在 `APP_CONFIG_DEFAULTS.server`），具体字段见
[backend-todos.md](./backend-todos.md)：

- 单文件上传 `/client/upload`（multipart；后台没有分片接口）
- 列表 `/client/page`、配额 `/client/quota`、重命名、删除、签名下载地址
- sha256 去重（上传带 `clientSha256`）
- 统一信封 `{ code, message, result }`

## 资料库页 · 云端资料库（二期）

左侧导航「本地产物」下方新增「云端资料库」，右侧列出云端文件并提供管理能力。

- 列表列：文件名、大小、类型、上传时间；支持按文件名搜索与分页（每页 20 条）。
- 操作：下载（Host 取签名地址后用系统浏览器打开）、重命名、删除。
- 配额：显示「已用 / 1 GiB」，后台下发配额优先，缺省回退内置 1 GiB。
- 来源复用 `source` 概念：列表默认 `source=library`，对话页上传写 `source=chat`（列表用「对话上传」标记与筛选区分）；筛选「全部来源」时不传 source。
- 未登录账号或后台不可达时整块置灰：账号模式返回「当前登录模式不支持云端资料库」，后台不可达返回「未连接云端资料库」，绝不使用假数据。
- Host 路由 `POST /api/workdsh-cloud-library` 新增动作：`resource-list`、`resource-rename`、`resource-delete`、`resource-download`、`resource-quota`；后台地址与 JWT 仍留在 Host。
- 后台接口：`/resourceLibrary/aiClientResourceLibrary/client/{upload,page,rename,delete,presignedUrl,quota}`（`baseUrl` 已含 `/ytsj-ai`），字段见 [backend-todos.md](./backend-todos.md)。
