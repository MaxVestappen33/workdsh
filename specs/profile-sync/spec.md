# 用户画像云端同步契约（一期）

把官方运行时生成的 `USER.md`（用户画像/长期用户记忆）在每次变更后同步一份到 MinIO，
并在每次账号登录时按登录名拉取云端副本覆盖本地。桌面端与 Web 端共用同一份契约与实现。

## 边界与原则

- 官方 `dsh-mnemon` 运行时不改动、不复制、不 fork。`USER.md` 仍是官方运行时唯一的
  用户画像投影文件，本功能只在它写出之后做「读取 + 上传」和「下载 + 回写」。
- 渲染层（业务界面）不接触 MinIO、后台地址、JWT 或裸凭据。所有后台请求经 Host 侧
  `workdshBackend` 统一发起，与云端资料库 `specs/cloud-library/spec.md` 同一条通道。
- **MinIO 对象键由登录名决定**：`profiles/{username}/USER.md`。`username` 由后台从
  JWT 解析，客户端不传用户标识；后台必须校验 JWT 登录态，禁止用请求参数里的用户名
  访问他人对象。个人模式（未登录账号）不启用同步。
- 同步只针对用户画像（`USER.md`），不上传/下载 `MEMORY.md`、会话日志或工作区文件。
- 后台不可达、未登录、无云端副本时不得伪造成功，也不得清空本地画像。

## 本地文件与一致性

- 官方运行时数据目录：`~/.mnemon/runtime/`，其中
  - `USER.md` = 所有 `target=user` 条目按 `\n§\n` 连接后补一个换行（投影文件）；
  - `memories.json` = `{ "version": 1, "entries": [...] }`，是真正的数据源。
- `USER.md` 会被官方运行时用 `memories.json` 重新投影覆盖。因此下载覆盖本地时，
  必须**同时**更新 `memories.json` 里的 `user` 条目，否则下一次画像写入会把覆盖结果冲掉。
- 上传上传的是 `USER.md` 的 UTF-8 字节；下载回写时按分隔符还原为 `user` 条目，
  与保留的 `memory` 条目合并后再写回 `memories.json`，最后重新生成 `USER.md`。
- 每条条目 `content` 去除首尾空白、压缩连续空白、不得含保留分隔符 `§`、UTF-8 不超过 8192 字节。

## 后台接口

路径由 `workdsh-app.json` 的 `server` 段配置（内置缺省见实现 `constants.ts`），`baseUrl`
已包含网关前缀（例如 `/ytsj-ai`），客户端只配相对路径。统一信封 `{ code, message, result }`，
`code === 200` 为成功；请求头沿用 `workdshBackend`（`Authorization` / `X-Access-Token` 裸 JWT、
`X-TIMESTAMP`、`X-Tenant-Id`、`X-Version`）。

### 1. 上传用户画像

- `POST /profileMemory/aiClientProfileMemory/client/upload`
  - multipart：`file`（即 `USER.md` 字节）、`displayName`（固定 `USER.md`）、
    `clientSha256`（文件字节的 sha256 十六进制）
  - 后台：从 JWT 取登录名；校验文件 UTF-8、大小上限（默认 1 MiB）、分隔符合法性；
    写入 `profiles/{username}/USER.md`；以 sha256 去重（相同则跳过写入并返回 `already: true`）。
  - 出参 `result`：`{ sha256: string, updatedAt: string, already: boolean }`
  - 失败：未登录 `code 401`；文件非法/超限 `code 400`；后台异常 `code 500`，`message` 原样展示。

### 2. 下载用户画像

- `GET /profileMemory/aiClientProfileMemory/client/download`
  - 无业务查询参数；后台从 JWT 取登录名，读取 `profiles/{username}/USER.md`。
  - 出参 `result`：`{ content: string, sha256: string, updatedAt: string }`
    （`content` 为 `USER.md` 全文 UTF-8；`sha256` 为其字节校验值）
  - **云端没有该用户对象**：仍返回 `code 200`，但 `result: null`。客户端通道只对 `code 200`
    解封并下发 `result`，非 200 一律归为通用失败；因此「暂无画像」必须用 `result: null`
    表达，客户端据此保留本地文件且不算失败。（不要用 `code 404`。）
  - 未登录 `code 401`；后台异常 `code 500`。

### 3. 约定

- 去重以 sha256 为准：客户端本地保存「上次同步成功的画像 sha256」，内容未变不重复上传。
- 后台是对象归属与配额的唯一权威；客户端硬编码上限只用于快速失败提示。
- 返回的中文 `message` 原样展示；网络不可达、未登录、`result: null`（云端暂无画像）都不得清空本地画像。
- 客户端 `workdshBackend` 会解开信封：业务侧只拿到 `result`，`code !== 200` 已由通道抛错。
- 后续如需删除云端画像，可扩展 `DELETE`，本期不实现。
