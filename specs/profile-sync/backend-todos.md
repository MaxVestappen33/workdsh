# 用户画像云端同步后台待办

按 `spec.md` 落地；信封、鉴权头、网关前缀与云端资料库一致。

## 必须实现

1. 复用现有 JWT 解析中间件；`/profileMemory/aiClientProfileMemory/client/*` 全部要求登录态。
2. 登录名只从 JWT 取（`username` 字段），**忽略并拒绝**客户端请求参数中携带的用户名，
   禁止跨用户读取/覆盖 `profiles/{username}/USER.md`。
3. MinIO 桶与前缀通过服务端配置下发；对象键固定 `profiles/{username}/USER.md`，
   `username` 写入对象键前做白名单校验（`[\w-]{1,160}`），防止路径穿越。
4. 上传接口：接收 multipart `file`/`displayName`/`clientSha256`；校验 UTF-8 可解码、
   字节数 ≤ 1 MiB、不含未转义的非法分隔符；以 `clientSha256` 与当前对象 sha256 比对去重，
   相同返回 `already: true` 且不改写对象；否则原子写入并更新 `updatedAt`。
5. 下载接口：对象不存在返回 `{ code: 200, message: '', result: null }`（客户端通道只对
   200 解封下发 result，非 200 一律归为通用失败，因此「暂无画像」不可用 404）；存在则返回
   `{ code: 200, message: '', result: { content, sha256, updatedAt } }`，sha256 由服务端按
   字节重新计算作为权威值，不得返回截断内容。
6. 统一信封 `{ code, message, result }`；成功 `code 200`，`message` 可为空；
   失败 `message` 为中文且可直接展示。

## 客户端已负责（后台无需重复）

- 从 `USER.md` 计算 sha256 并做本地去重；内容未变不请求上传。
- 下载后用云端 `content` 还原 `memories.json` 的 `user` 条目，并重新投影 `USER.md`。
- 后台不可达、401、404 时保留本地画像，不清空、不报错中断启动。
