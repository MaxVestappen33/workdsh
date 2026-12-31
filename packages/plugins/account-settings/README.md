# 账号设置入口

侧栏底部的个人账号入口。它占用官方 `settings.launcher` 单槽位，取代官方回退的「设置」行：账号可用时显示头像与姓名，菜单里包含账号信息、设置入口、检查更新、下载运行日志、插件广场入口与退出登录。

## 公开入口

| 入口 | 职责 |
| --- | --- |
| 根入口 | 注册同源路由 `/api/workdsh-account`（资料读写、改密、历史 SSO）与 `/api/workdsh-points` |
| `./client` | 注册 `settings.launcher` 与设置左侧栏 `settings.section`「账户管理」 |

## 槽位与数据

官方 `ui-settings-general` 占据侧栏底部的 `sidebar.settings` 座位，并在其中渲染 `[settings.launcher, 连接状态, 更新状态]`；`settings.launcher` 没有占用者时回退成官方的「设置」按钮。本插件注册该槽位，因此底部不再出现独立的「设置」行，设置功能从账号菜单进入，打开的仍是同一个官方设置弹窗。

账号信息与退出使用 Desktop 已提供的同源路由：`GET /api/auth/me` 返回 `displayName`、`organizationName`、`avatar` 等字段，`POST /api/auth/logout` 返回 `{ "local": true }` 后由 Desktop Main 清理会话并切回登录页。后端 token 只存在于 Electron Main，页面只读取展示字段。

## 降级与边界

- 官方 `ui-settings-account` 的账号菜单只在注入 `dshDesktop` 的官方桌面壳里注册；WorkDSH 载体不注入该标记，本插件使用同一条判定，两者互斥，不争抢单槽位。
- `/api/auth/me` 不存在或读取失败时（例如浏览器形态），入口退化为「设置」（图标 + 文字），菜单只保留设置项、检查更新项与插件广场项，不显示账号信息与退出登录。
- 「插件广场」由第三方 SkillHub 插件可选提供：打开菜单时若其入口按钮不存在，则不显示该项；点击该项触发的是 SkillHub 自己的广场浮层，WorkDSH 只隐藏它在侧栏的重复展示。
- 「检查更新」只在桌面载体里出现：`/api/auth/me` 带 `desktop: true` 时菜单才显示该项，点击后用一次 `workdsh://check-update` 导航通知载体（沿用 `workdsh://entry` 同一条窄通道，不往官方工作台页面注入任何 preload/全局桥），与托盘菜单的「检查更新」是同一条路径——有更新时弹左下角提醒条，无更新或失败时弹结果窗口；浏览器形态不显示该项。
- 「下载运行日志」同样只在桌面载体里出现：点击后经 `workdsh://runtime-logs` 通知载体，由主进程收集 `userData/logs`、启动打点、Profile 证据和崩溃转储并保存为 ZIP。它与会话右上角的诊断包分工不同：诊断包围绕单个会话，运行日志覆盖整个软件，主界面没起来时也能从顶部菜单或托盘导出。
- 「账户管理」与「刷新缓存」「退出登录」一样只在账号可用时显示：点击后打开官方设置并切到「账户管理」页（桌面内改密与个人信息；系统授权预留）。不再跳转后台 Web SSO。后台接口路径由载体注入 `accountProfilePath` / `accountChangePasswordPath`。
- 头像优先使用后端返回的图片地址，加载失败或未提供时回退姓名首字；不因远端图片失败而阻塞界面。
- 退出登录先经二次确认，失败时留在原地并显示错误，不做乐观跳转。
- 本插件不判定权限：`roles` / 权限点就绪前只展示账号信息。扩展契约见 [官方 Harness 扩展规范](../../../apps/web/docs/HARNESS-OFFICIAL-DEVELOPMENT.md)，模块登记见 [modules.json](../../../apps/web/docs/modules.json)。
