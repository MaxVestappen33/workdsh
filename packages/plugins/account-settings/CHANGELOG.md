# Changelog

## 未发布

- 设置左侧栏新增「账户管理」：桌面内修改密码与个人信息（姓名、部门、身份证号、联系电话）；系统授权（警信、邮箱）仅预留占位。
- 「账户管理」版式对齐通用设置行布局；部门只读（组织架构）；资料/改密经 `accountProfilePath` / `accountChangePasswordPath` 转发后台。
- 账号菜单「密码修改」改为「账户管理」，打开设置并切到本页，不再跳转后台 Web SSO。
- 宿主 `/api/workdsh-account` 扩展 `profile-get` / `profile-save` / `change-password`，经 `workdshBackend` 转发 `accountProfilePath` / `accountChangePasswordPath`。
- 账号菜单新增「下载运行日志」：`/api/auth/me` 返回 `desktop: true` 时显示，点击经 `workdsh://runtime-logs` 窄通道由桌面主进程导出整个软件的运行日志；浏览器形态不显示该项。

## 0.1.0-alpha.2

- 账号菜单在「设置」与「退出登录」之间新增「检查更新」：`/api/auth/me` 返回 `desktop: true` 时显示，点击经 `workdsh://check-update` 窄通道通知桌面载体（与托盘「检查更新」同一路径）；浏览器形态不显示该项。

## 0.1.0-alpha.1

- 新增侧栏底部个人账号入口：注册官方 `settings.launcher` 槽位，显示登录账号头像与姓名。
- 账号菜单提供「设置」（打开官方设置弹窗）与「退出登录」（二次确认后调用同源 `/api/auth/logout`）。
- 账号菜单在账号与退出登录之间新增「插件广场」，触发第三方 SkillHub 的广场浮层；该插件未安装时不显示此项。
- `/api/auth/me` 不可用时入口退化为「设置」，菜单只保留设置项与插件广场项。
