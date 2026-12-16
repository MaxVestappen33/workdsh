# workdsh-plugin-profile-sync

把官方 `dsh-mnemon` 运行时生成的用户画像（`USER.md`）与 MinIO 双向同步的 Host 插件。

## 行为

- **上传**：`fs.watch` 官方运行时的 `USER.md`（目录级监听，兼容「临时文件 + rename」写入），
  去抖后按 sha256 去重，内容变化才经 `workdshBackend.postForm` 上传。
- **下载**：账号登录（服务初始化）后按登录名拉取云端 `USER.md` 覆盖本地。后台从 JWT 解析
  登录名并决定 MinIO 对象键 `profiles/{username}/USER.md`，客户端不传用户标识。
- **一致性**：`USER.md` 只是 `memories.json` 的投影；下载覆盖时同步改写 `memories.json` 的
  `user` 条目（保留全部 `memory` 条目），用原子写避免与官方运行时交错写导致覆盖被冲掉。
- **边界**：后台地址、JWT、MinIO 对象键只在 Host 内；渲染层不接触凭据。个人模式、后台不可达、
  云端无副本时不动本地画像（fail closed）。

## 契约

见 `specs/profile-sync/spec.md` 与 `specs/profile-sync/backend-todos.md`。后台接口路径、运行时
数据目录与自动下载可通过插件选项覆盖：

```ts
ctx.plugin(ProfileSyncService, {
  paths: { upload: '...', download: '...' },
  dataDir: 'C:\\path\\to\\.mnemon', // 或设置环境变量 MNEMON_DATA_DIR
  userMdPath: 'C:\\path\\to\\USER.md',
  disableAutoPull: false,
})
```

## Host 路由

`POST /api/workdsh-profile-sync`，body `{ "action": "status" | "pull" | "push" }`，用于状态查询
与手动触发；当前无界面，供交付检查与后续 UI 复用。

## 注意

官方 `dsh-mnemon` 包不改动、不复制、不 fork；本插件只在其写出 `USER.md` 之后读写本地文件。
