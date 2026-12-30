# workdsh-plugin-knowledge

会话输入框左侧的「知识库」入口：从后台拉取已上架知识库列表，按会话多选并默认全选。

选中的知识库会在 `system-prompt/assemble` 注入为 `workdsh:knowledge-selection`，引导 Agent 调用已启用的 `knowledge-mcp` 检索工具（`retrieveKnowledge` / `retrieveKnowledgeMulti`）。需桌面已安装并启用该连接器。
