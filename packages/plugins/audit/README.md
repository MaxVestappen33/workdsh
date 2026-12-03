# 审计

状态：**0.1 实现中**。`0.1.0-alpha.2` 提供 Host 侧持久审计追加与排空服务；查询授权和企业导出尚未实现。

- 实现阶段：P1
- 主任务：P1-09，详见 [需求与范围](../../../apps/web/docs/REQUIREMENTS.md)
- 职责：身份化管理与执行审计、受限查询契约。
- 边界：不记录明文凭据和默认完整提示词；拒绝敏感引用键、重复事件 ID 和不符合 schema 的记录。

## 开发前阅读

[规则](../../../apps/web/AGENTS.md)、[验收要求](../../../apps/web/docs/ACCEPTANCE.md)、[契约](../../../apps/web/docs/CONTRACTS.md)、[团队设计](../../../apps/web/docs/CONTRACTS.md)。

所有业务操作遵守服务端主体和组织上下文；页面与 Agent 工具调用相同领域服务。可选功能接入通过公开契约与生命周期注入。

## 验收与下一步

`AuditJournal` 注入官方 `storageDomain`。**写入默认关闭**：`enabled` 未显式设为 `true` 时，`[Service.init]` 不打开任何存储域、`append()` 直接返回，既不产生审计文件也不消耗句柄。原因是本地审计事件当前没有读取方（无上报、无查询、无导出），而官方 `per-record` 域打开时 `Promise.all` 并发读取整表（一条事件一个文件），记录数直接等于同时打开的文件数，现场曾涨到十几万条并在 Windows 上耗尽句柄（EMFILE）。

需要写入时通过插件配置显式开启，例如 `ctx.plugin(AuditJournal, { enabled: true })`（集成测试即如此）；产品 Profile 的 `cordis.patch.yml` 不带 `config`，因此打包后的 exe/deb 保持关闭。

重新开启写入时容量有界：
- 事件按 `workdsh_audit_<YYYYMM>_<NNN>` 分片（三位序号，字典序即时间序），索引写在 `workdsh_audit_shards`；
- 单片上限 `MAX_SHARD_RECORDS = 500`，写满自动开下一片，任何一次打开最多并发读 500 个文件；
- 全部累计上限 `MAX_TOTAL_RECORDS = 800`，超出时整片滚动淘汰最旧分片；
- 过期月份按索引中的 `month` 在启动后台裁剪，覆盖所有分片域，不再逐条删除十几万条记录。

追加操作在插件内串行，持久成功后才完成；事件保存组织、主体、requestId、动作、目标、结果与非敏感引用。`flush()` 供 Session durability checkpoint 和插件卸载等待此前追加结算。Desktop 启动前会删除旧版审计域（`workdsh_audit`、`workdsh_audit_<YYYYMM>`、`workdsh_audit_months`）释放磁盘，新分片域不受影响。

下一步补受 Access 保护的组织审计查询、分页和导出。完成对应 PLAN 任务及 [验收矩阵](../../../apps/web/docs/ACCEPTANCE.md) 场景后才结束 P1-09。
