# 页面分析助手 CUA 阶段 0 测试报告与 Windows 测试清单

本文记录页面分析助手接入 CUA Driver 的阶段 0 实测结果、关键结论与遗留限制，并给出后续在 Windows 机器上复测的完整清单。

---

## 0. 测试环境

| 项 | 值 |
| --- | --- |
| 日期 | 2026-12-17 |
| 系统 | macOS 27.0.1（arm64） |
| 浏览器 | Google Chrome 159.0.8154.59（中文界面，已有登录会话） |
| CUA Driver | `@trycua/cua-driver` 0.28.0（从 runtime profile 加载） |
| 测试入口 | 独立 Node 脚本直接调用 CUA SDK；未修改用户业务数据，临时窗口/进程测试后已清理 |
| 测试页面 | 本地临时 HTTP 页面：侧边栏「技能管理」→ 12 条技能、每页 5 条、共 3 页、搜索框 |

### 权限状态

| 权限 | 授权前 | 授权后 |
| --- | --- | --- |
| Screen Recording | true | true |
| Accessibility | false | true |
| `health_report` | degraded（无辅助功能权限、无 bundle id） | 正常（Node 进程继承宿主 Trae CN 的辅助功能授权） |

> 说明：macOS 的 TCC 权限按宿主应用归属。打包后的 Desktop 需要由 Electron 主进程负责请求/引导用户授予「辅助功能」与「屏幕录制」；否则 Host 进程里的 CUA 只有截图能力，没有元素树和动作能力。

---

## 1. 桌面窗口观察与动作实测（macOS）

### 1.1 窗口枚举 `list_windows`

| 项 | 结果 |
| --- | --- |
| 耗时 | 约 69ms |
| 返回字段 | `window_id / pid / app_name / title / bounds / z_index / is_on_screen / on_space` |
| 结论 | 可用于窗口定位与 `likelyTarget` 辅助计算；与载体 `desktopCapturer` 的 `nativeId`（macOS CGWindowID）可对应 |

### 1.2 窗口状态 `get_window_state`

| 场景 | 耗时 | 结果 |
| --- | --- | --- |
| 仅截图（Chrome 窗口） | 约 74ms | 返回窗口自身截图，**不包含悬浮球/悬浮面板**；默认长边约 1568px，可调 `max_dimension` |
| AX 元素树（TextEdit） | 约 187–273ms | 86–87 个元素，树完整，无 `degraded` |
| AX 元素树（Chrome 业务页面） | 约 400ms | 322 个元素，含浏览器 UI 与 `AXWebArea` 页面内容（侧边栏「技能」「MCP工具」「模型」等） |
| Chrome 页面 AX 懒激活 | 第一次 169 个元素无页面内容；第二次 322 个元素含页面内容 | 需要在实现中对 Chromium 首次无 `AXWebArea` 的结果做短延迟重试 |

注意：
- Chrome 页面 AX 懒激活：首次请求可能只有浏览器 UI；实现里 `workdsh_snapshot_window` / `workdsh_extract_page` 对 Chromium 做一次约 450ms 重试。
- 页面侧边栏菜单项在 AX 中是 `AXStaticText`，没有 `AXPress` action；这类元素需要按 `frame` 换算窗口局部坐标做像素点击，或走浏览器 CDP 通道。
- 元素树可能 `elements_complete: false`（受预算限制），大页面需要提高 `max_elements` / `max_depth` 或分页提取。

### 1.3 动作能力（授权后）

| 动作 | 目标 | 路线/模式 | 耗时 | 结果 |
| --- | --- | --- | --- | --- |
| `type_text` | TextEdit 文本区 | background / accessibility | 约 1.03s | `effect: confirmed`，AX 回读确认文本写入 |
| `press_key` | TextEdit | background / accessibility | 约 1.17s | `effect: confirmed`，回读确认生效 |
| `scroll` | TextEdit | background | 约 214ms | `effect: unverifiable`，动作被接受但无直接回读 |
| `click` AXPress | 计算器按钮 | background / accessibility | 约 1.15s/次 | 依次点击 `5`、`+`、`3`、`=`，显示 `8`，真实生效且不抢焦点 |
| `click` 像素坐标 | 计算器按钮 `7` | background / accessibility(PX hit-test) | 约 96ms | 显示变为 `7`，真实生效 |
| `click` AXPress | TextEdit `AXTextArea` | background | — | 返回 `-25206`（文本区不支持 AXPress），属正常限制，需改用像素点击或 `type_text` |

结论：macOS 下 CUA 的后台 AX 点击、像素点击、输入、按键均可用；AX 点击单次约 1 秒，像素点击约 100ms。

---

## 2. 浏览器 typed 工具实测

### 2.1 隔离 Chrome（CUA 启动 + CDP）

| 步骤 | 耗时 | 结果 |
| --- | --- | --- |
| `browser_prepare`（isolated_new） | 约 600ms | 成功启动隔离 Chrome，无用户登录态 |
| 绑定 `get_browser_state` | 约 70ms | 返回 `target_id / tab_id` |
| `semantic_v2` 快照 | 5–13ms | 返回 `refs`（按钮、输入框、静态文本等） |
| `browser_navigate` | 60–74ms | 成功打开本地测试页 |
| `browser_click`（默认 trusted） | — | macOS 下被拒绝：`browser_input_trust_unavailable`，会激活独立浏览器窗口 |
| `browser_click`（`input_route: "dom_event"`） | 50–68ms | 成功后台点击「技能管理」，打开技能列表 |
| 翻页 | 每页约 250ms（含等待与快照） | 3 页翻页成功，第 3 页正确识别没有下一页 |
| `browser_type` | 186ms | 搜索框输入「技能1」后列表正确过滤 |
| 标签页截图 | 322ms | 返回当前标签页 PNG |

限制：
- `dom_event` 是合成 `el.click()`，对强依赖可信事件（`isTrusted`）的控件可能无效；真实业务系统必须复测。
- 默认 trusted 点击在 macOS 独立浏览器窗口上会被拒绝；桌面端可能需要前台窗口或其它输入路线。
- 隔离浏览器无法复用用户已登录会话；已有登录态需要 existing_profile 或通用桌面操作。

### 2.2 已有 Chrome 接管（existing_profile）

#### 中文 Chrome（用户当前环境）

- `get_browser_state` 返回 `browser_consent_required`（标准模式需要授权）。
- 使用带授权回调的配置调用 `browser_prepare(existing_profile)`：
  - 结果：`browser_wrong_target_refused: the approved Google Chrome window has no exact New Tab button`
  - 即使已授予 Accessibility 仍然失败。
- 根因：CUA 0.28 内部硬编码英文 UI 标签（二进制字符串含 `New Tab`、`Address and search bar` 等），中文 Chrome 的 AX 标签是「新标签页」「地址和搜索栏」，匹配不到。

#### 英文界面 Chrome 对照（临时 Profile，无调试端口）

用 `-AppleLanguages (en-US)` 启动独立临时 Profile 的正常 Chrome（不传 `--remote-debugging-port`）：
- `browser_prepare(existing_profile)` 成功，耗时约 6.47s；
- 返回 `attached_existing_profile`；
- `side_effects`：`enabled_remote_debugging: true`、`changed_preferences: true`、`opened_setup_page: true`、`closed_setup_page: true`、`foregrounded_window: true`、`injected_global_input: true`、`restarted_browser: false`、`copied_profile_data: false`；
- 证明 CUA 可以通过 `chrome://inspect/#remote-debugging` 切换调试开关并接管已有 Profile，无需重启浏览器；但依赖英文 UI 且会短暂抢占前台。

结论：中文 Chrome 不能直接依赖 CUA 内置 `existing_profile` 流程，需要自研本地化开关流程。

### 2.3 自研中文 Chrome 远程调试开关（已验证）

在临时中文 Chrome Profile 上使用通用 CUA 动作完整验证：

1. `bring_to_front` 把目标窗口置前；
2. 快捷键 `cmd+t` 打开新标签页；
3. `cmd+l` 聚焦地址栏，`cmd+a` 全选，输入 `chrome://inspect/#remote-debugging`，`return` 打开；
4. 等待页面加载后，在 AX 树找到 `AXCheckBox`「Allow remote debugging for this browser instance」（页面本身是英文，中文 Chrome UI 不影响）；
5. 点击复选框，值由 `0` 变为 `1`；
6. 检测到 Profile 下生成 `DevToolsActivePort`（如端口 `9222` 与 websocket 路径）；
7. `cmd+w` 关闭临时标签页，原标签页保留。

该逻辑已实现为 `workdsh_prepare_chrome_debug` 工具（见 `packages/plugins/page-capture/src/chrome-debug.ts`），支持中英文复选框标签、页面只有一个复选框时兜底匹配、读取自定义/默认 Profile 的 `DevToolsActivePort`，并在异常时尽力关闭临时标签页。

---

## 3. 阶段 0 结论

1. **CUA 作为动作后端可行（macOS 已验证）**：需要 Accessibility + Screen Recording；动作可后台执行；AX 懒激活与无 AX action 元素需要重试/像素点击回退。
2. **浏览器双通道成立**：
   - 通用桌面通道：AX + 像素点击，适用于任意应用与浏览器；
   - 浏览器 CDP 通道：`semantic_v2` + `browser_click/type/pointer`，适合翻页/统计，但 `dom_event` 合成点击需真实业务系统验证。
3. **中文 Chrome 已有 Profile 接管**：CUA 内置 `existing_profile` 因英文标签硬编码不可直接用；自研本地化开关流程已实测可行，并已封装为 `workdsh_prepare_chrome_debug`。
4. **待复测**：
   - Windows 平台（UIA、权限、DPI、后台输入、Chrome 开关）；
   - 真实业务页面像素点击侧边栏静态文本；
   - 真实业务页面 `dom_event` 点击是否被控件接受。

---

## 4. 阶段 1 已实现的统一工具包装

代码位置：`packages/plugins/page-capture/`

| 文件 | 作用 |
| --- | --- |
| `src/cua.ts` | 通过 Host `ctx.tools.execute` 调用 `cua_driver_native__*`；窗口解析（载体 id ↔ CUA `window_id`/`pid`）；Chrome AX 懒激活重试；元素精简与文本提取 |
| `src/chrome-debug.ts` | 中文 Chrome 远程调试开关、复选框匹配、DevToolsActivePort 解析与轮询 |
| `src/unified.ts` | 注册统一 `workdsh_*` 工具 |
| `src/index.ts` | 保留原有 `workdsh_list_windows` / `workdsh_capture_window`，并注册统一工具；旧工具描述改为禁止直接调用裸 CUA 工具，引导使用 `workdsh_*` |

新增工具：

| 工具 | 说明 |
| --- | --- |
| `workdsh_snapshot_window` | 干净窗口截图 + AX 元素 + `snapshot_id`；Chromium 自动重试一次 |
| `workdsh_click` | 支持 `element_token` / `element_index` / 窗口局部 `x,y` 像素点击 |
| `workdsh_type` | 向指定元素或当前焦点输入文本 |
| `workdsh_press_key` | 按键/快捷键，支持 `modifiers` |
| `workdsh_scroll` | 滚动窗口或元素 |
| `workdsh_wait` | 等待 0–10 秒 |
| `workdsh_extract_page` | 从 AX 树提取可见文本，用于翻页统计 |
| `workdsh_prepare_chrome_debug` | 开启中文/英文 Chrome 远程调试并返回端口 |

阶段 1 尚未修改页面分析技能提示词与客户端发送流程（仍为单次截图流程）；只读/写操作确认、审计和步数限制属于阶段 2，尚未加入。

---

## 5. Windows 测试清单（待执行）

适用：Windows 10/11 x64，WorkDSH Desktop（警务助手）安装包，CUA Driver 0.28.0 或当前随包版本。

### 5.1 环境与权限

- [ ] 记录 Windows 版本、屏幕缩放（先 100%，再 150%）、Chrome/Edge 版本、客户端版本。
- [ ] 安装并登录客户端，确认悬浮球、主窗口、页面分析模式正常。
- [ ] 检查 CUA 权限：确认 Windows 辅助功能/UIA 可用；若使用 PowerShell 枚举窗口，确认执行策略/权限未被拦截。
- [ ] 查看 Host 日志中的 `health_report` / `check_permissions` 输出并保存。

### 5.2 窗口与截图

- [ ] 调用 `workdsh_list_windows`：返回窗口 id、标题、应用、前台标记、`likelyTarget`。
- [ ] 对已打开 Chrome、Edge、记事本/Word 调用 `workdsh_snapshot_window`：截图只包含目标窗口，不含悬浮球/面板；AX 元素树非空。
- [ ] 100% 与 150% 缩放下分别验证截图尺寸、元素 `frame` 与像素坐标映射；确认点击命中正确控件。
- [ ] 多窗口场景确认 `likelyTarget` 是面板下方窗口；不确定时工具返回候选而不是猜。

### 5.3 桌面动作

- [ ] 记事本/文本编辑器：`workdsh_type`（background）输入文本并回读确认；`workdsh_press_key` 输入回车/组合键确认。
- [ ] 计算器或类似应用：`workdsh_click` 通过 `element_token` AXPress 点击按钮，确认结果变化。
- [ ] `workdsh_click` 通过窗口局部 `x,y` 像素点击按钮，确认结果变化。
- [ ] `workdsh_scroll` 滚动长文档/列表，确认画面变化。
- [ ] 检查后台动作是否抢占焦点；前台动作是否正常恢复。

### 5.4 中文 Chrome 远程调试开关

- [ ] 打开中文界面 Chrome 并登录业务系统，不手动传调试端口参数。
- [ ] 调用 `workdsh_prepare_chrome_debug`（目标为该 Chrome 窗口）：
  - [ ] 临时标签页打开 `chrome://inspect/#remote-debugging`；
  - [ ] 找到并勾选「Allow remote debugging for this browser instance」；
  - [ ] 临时标签页关闭，原业务标签页保留；
  - [ ] 返回 `enabled: true`、`alreadyEnabled` 正确、`debugPort`/`endpoint` 有值；
  - [ ] `%LOCALAPPDATA%\Google\Chrome\User Data\DevToolsActivePort` 存在且端口与返回一致。
- [ ] 重复调用一次：应返回 `alreadyEnabled: true`，不重复改变开关。
- [ ] 对 Edge/Chromium（中文界面）重复测试，确认路径 `%LOCALAPPDATA%\Microsoft\Edge\User Data\DevToolsActivePort` 等。
- [ ] 测试 Chrome 企业策略禁止远程调试时的报错信息是否清晰。
- [ ] 确认快捷键使用 `ctrl+t / ctrl+l / ctrl+a / ctrl+w`，未被输入法或企业安全软件拦截。

### 5.5 浏览器 CDP 通道（如后续接入）

- [ ] 开关开启后确认可连接 `http://127.0.0.1:<port>`，读取目标页 DOM/标签页。
- [ ] `dom_event` 点击在真实业务系统（菜单、翻页、搜索、弹窗）中是否生效。
- [ ] 若控件忽略合成点击，确认前台/trusted 输入路线在 Windows 上可用。

### 5.6 多步页面任务验收

- [ ] 场景：Chrome 打开「技能管理」，提问「帮我查一下系统中共有多少个技能，把所有技能的清单列给我。」
- [ ] 期望：Agent 能规划步骤 → 点击菜单 → 识别列表 → 逐页翻页 → 汇总去重 → 给出总数与清单；动作后能通过 `workdsh_snapshot_window` / `workdsh_extract_page` 校验。
- [ ] 场景：非 Chrome 桌面应用（Word/记事本/Electron 客户端）完成多步读取/操作。
- [ ] 记录步数、耗时、截图数量与 token 消耗，评估是否需要调整最大步数/上下文策略。

### 5.7 异常与清理

- [ ] 目标窗口在任务中途关闭：工具返回明确错误，不操作其它窗口。
- [ ] 悬浮面板遮挡目标区域：动作仍能命中，或工具能临时隐藏并恢复面板。
- [ ] 任务取消/停止后：临时标签页关闭、面板恢复、无残留进程。
- [ ] 权限缺失（关闭辅助功能）：给出清晰引导，不出现静默失败。
- [ ] 测试完成后确认未修改用户业务数据，并记录日志与截图作为验收证据。

## 6. 阶段 1 实现与验证记录（2026-12-17）

### 6.1 已实现

- **统一工具包装**：`packages/plugins/page-capture/src/unified.ts` 注册 `workdsh_snapshot_window`、`workdsh_click`、`workdsh_type`、`workdsh_press_key`、`workdsh_scroll`、`workdsh_wait`、`workdsh_extract_page`、`workdsh_prepare_chrome_debug`；点击/输入/按键新增 `intent` 参数。
- **写操作确认与策略**：`packages/plugins/page-capture/src/policy.ts` 对动作分级，写操作调用载体 `/confirm`；用户拒绝时抛错阻止执行；单会话动作预算 30 步、空闲 60s 重置；`apps/desktop/src/page-capture-service.ts` 新增 `/confirm` 路由，`workdsh-main.ts` 优先向悬浮面板推送确认卡片，面板不可见时退回原生 dialog。
- **页面分析会话作用域**：`packages/plugins/page-capture/src/session-scope.ts` 通过 `WORKDSH_PAGE_ANALYSIS_SESSIONS_FILE` 登记文件判断页面分析会话；其它会话自动 `tools.restrict` 隐藏新工具，执行时再次兜底拒绝；现有 `workdsh_list_windows`/`workdsh_capture_window` 保持原行为。
- **客户端与技能**：页面分析技能改为多步 Agent 工作流，正文维护在随包资源 `resources/skills/workdsh-page-analysis/SKILL.md` 并生成内置技能清单（`source: builtin`），满足 asset-gate 资产校验；面板新增执行中提示与停止按钮、写操作确认卡片、页面分析会话登记；Host 通过 `agent/pre-step` 为页面分析会话自动注入该技能（不依赖模型主动调用 `skill` 工具、不污染用户消息）；助理/任务模式与主窗口逻辑不变。

### 6.2 自动化验证结果

- `workdsh-plugin-page-capture` typecheck/build 通过；15 项单测全部通过（含确认拒绝、非页面分析会话拒绝、CUA 会话结束自动重试、无 AXPress 元素像素点击回退）。
- `workdsh-plugin-tongyun-mini-assistant-chat` typecheck/build 通过；54 项单测全部通过。
- `apps/desktop` typecheck 通过。
- 重建重启后真实 Host 加载新插件成功，16 个默认产品插件齐全，主界面就绪。

### 6.3 真机验收记录

- [x] 页面分析面板实际切换后确认 `page-analysis-sessions.json` 写入当前会话 id（已实测写入 `session-93963bde-d597-4778-a401-a7a7b6ee23e6`）。
- [x] 写操作确认卡片已实测：面板可见时展示动作/窗口/说明/原因及「拒绝」「允许本次」按钮；点「拒绝」载体 `/confirm` 返回 `{"ok":true,"approved":false}`，点「允许本次」返回 `{"ok":true,"approved":true}`，卡片随后关闭。
- [x] 真实模型多步调用已验证：
  - 第 1 轮（10 步，qwen3-vl-plus）：`workdsh_list_windows` → `cua_driver_native__list_apps` → `cua_driver_native__list_windows` → `workdsh_snapshot_window` → 输出窗口标题与页面菜单/列表总结；面板显示「页面分析执行中…」与「停止」按钮，结束后显示「已完成，用时 1分1秒」「1 轮 10 步」。
  - 第 2 轮（29 步）：`workdsh_snapshot_window` → `workdsh_extract_page` → `workdsh_click`（像素坐标点击左侧「游戏」成功）→ `workdsh_wait` → 再次快照/提取，确认页面从 99 个元素变为 141 个元素。
  - 第 3 轮（修复后）：模型调用 `workdsh_click`（intent「安装该应用」）触发写操作确认卡片；等待超过 30 秒后点击「拒绝」，工具返回「用户拒绝了本次写操作，已取消执行」，模型如实汇报操作被取消且未重复尝试。
- [x] 真实 Chrome 业务系统完整多步任务已验收（2026-12-17，会话 `session-b38713b2-9cb6-468a-a1e0-74a13ddf3cbe`）：
  - 场景：Chrome 打开警务 AI 管理平台「技能管理」页（右上角显示「共 23 条」），页面分析面板新建任务并发送「帮我查一下系统中共有多少个技能，把所有技能的清单列给我。」。
  - 实际过程：自动注入 `workdsh-page-analysis` 技能 → `workdsh_list_windows` 选 Chrome 窗口 → `workdsh_snapshot_window` 返回 737 个元素（含底部分页控件）→ `workdsh_click` 点击下一页 `AXButton "right"` → 逐页快照采集 → 汇总去重。整轮 9 步，面板显示「本回合技能 workdsh-page-analysis」与「1 轮 9 步」，约 1 分钟完成。
  - 结果核对：模型给出总数 **23** 与完整 23 个技能名（网页视觉分析、docx、doc-coauthoring、天气查询、测试一下校验、create-author、bilibili-summary、背诵诗词、office-docx、查询天气、workdsh-skill-creator、workdsh-ppt-design、workdsh-excel-design、office-render、office-xlsx、office-recalculate、office-pptx、office-export-pdf、office、workdsh-expert-manager、workdsh-workbench-dev、workdsh-word-design、workdsh-web-design），与页面实际三页内容逐项一致且无重复。页面实际分页：第 1 页 10 条、第 2 页 10 条（office-render…workdsh-web-design）、第 3 页 3 条（workdsh-skill-creator、workdsh-ppt-design、workdsh-excel-design）；模型回答中把第 2/3 页的页码标签写反，但技能名称与总数完整正确，后续可继续优化提示词中的页码归属表述。
- 真机验证中发现并修复的问题：
  - **确认请求 20s 超时过短**：`endpoint.ts` 的 `requestSignal` 统一 20s，用户在面板确认期间工具调用会先超时中断；已将 `/confirm` 超时改为 180s（长于载体面板 120s 等待窗口），实测等待 30 秒以上仍可正常返回用户选择。
  - **快照元素未返回给模型**：`workdsh_snapshot_window` 之前只把摘要写入 `text`，元素数组仅在未渲染的 `snapshot_json` 中，模型拿不到 `element_index`/`element_token`；现已在 `text` 中输出精简元素列表（含 `element_index`、`element_token`、role、label/value、标准 AX 动作、frame），并清理 CUA 动作里的多行调试信息、过滤窗口外的系统菜单项（缺少 `window_bounds` 时回退使用 `AXWindow` 元素 frame）。实测修复后 App Store 快照文本从 8.5KB 降为 1.1KB，仅保留 9 个窗口内元素，不再出现系统菜单栏。
  - **内置页面分析技能被 asset-gate 拦截**：技能已注册但无内置资产清单，模型调用 `skill` 工具时报「该资产未上架或未登记」；已将技能正文迁到 `resources/skills/workdsh-page-analysis/SKILL.md` 并生成 `source: builtin` 的 `.workdsh-install.json`，同时通过 Host `agent/pre-step` 为页面分析会话自动注入技能内容，用户消息不出现内部提示词。
  - **快照截断导致看不到底部分页控件**：CUA `max_elements` 是 AX 节点遍历上限而非返回元素数，默认 600 会截断 Element Plus 表格底部分页；已将默认值提高到 2000、格式化上限提高到 120000 字符，并跳过无文本且无 AXPress 的结构容器减少噪声。实测同一页面元素数从 390（截断）变为 737（完整，包含「共 23 条」和分页按钮）。
  - **滚动未指定位置时键盘翻页对嵌套滚动容器无效**：`workdsh_scroll` 现在在未指定元素/坐标时，按最近快照截图中心发送真实鼠标滚轮事件；实测可滚动到页面底部并露出分页控件。
  - **静态文本/分页数字没有 AXPress**：`workdsh_click` 对快照中无 `AXPress` 的静态文本/容器（如页码「2」）自动回退为元素中心像素点击；新增 `query` 参数可按关键词过滤元素（供大页面定位控件使用）。
  - **页面分析技能目录泄漏到其它模式**：内置技能默认进入所有会话的 `available_skills`；已为 `workdsh-page-analysis` 设置 `invocation: { modelInvocable: false, userInvocable: false }`，页面分析会话仍由 Host `agent/pre-step` 直接注入完整技能内容，其它模式目录不再出现该技能。
  - **写操作关键词覆盖不全**：`policy.ts` 原先只拦截提交/保存/删除等关键词，「新建技能」「下架」「编辑」等真实写操作会直接执行；已扩展 `DANGEROUS_WORDS` 覆盖新建/创建/新增/编辑/修改/更新/下架/上架/启用/禁用/停用/发布/撤回/导入/上传/重命名及对应英文，并补充单测（`page-capture` 共 16 项通过）。
- [x] 真实页面写操作确认与停止按钮已验收（2026-12-17，会话 `session-0384aa1a-b055-4998-958d-f546c4c05ce8`）：
  - **真实写操作确认**：在 Chrome 技能管理页让模型点击「新建技能」表单底部的「保存并上架」，面板弹出「页面操作确认」卡片（动作 click、窗口 Google Chrome / 技能管理、说明与原因完整）；点击「拒绝」后载体日志记录 `confirm click: denied`，工具返回「用户拒绝了本次写操作，已取消执行」，模型停止操作并如实说明未执行。
  - **执行中停止**：发送「请帮我列出系统中所有技能的完整清单。」，执行到 `workdsh_extract_page` 后点击面板「停止」，载体任务计数由 1 变为 0，面板显示「已停止」并保留已生成的部分内容，输入区恢复空闲；会话日志 `turn/end` 后无任何后续工具调用。
- [x] 非页面分析模式隔离回归已验收（2026-12-17）：
  - **助理面板**（会话 `session-8fe08bc3-948d-43cb-848a-e48a7ed92017`）：请求头 164 个工具中不含 `workdsh_snapshot_window`/`workdsh_click`/`workdsh_type`/`workdsh_press_key`/`workdsh_scroll`/`workdsh_wait`/`workdsh_extract_page`/`workdsh_prepare_chrome_debug`；无 `skill-invocation` 注入；`available_skills` 不含 `workdsh-page-analysis`；普通问答正常返回。
  - **任务面板**（会话 `session-6ba675ed-9e16-457f-97da-98ad51c27e1c`）：同样不含上述 8 个页面分析专用工具、无技能注入、目录不含页面分析技能；普通问答正常（`1+1` 返回 `2`）。
  - **主窗口普通对话**（同一主工作区会话追加一轮）：普通问答正常（`3+3` 返回 `6`），工具列表与技能目录同样隔离。
  - **页面分析面板回归**（会话 `session-0384aa1a-b055-4998-958d-f546c4c05ce8`）：8 个页面分析专用工具全部存在；`available_skills` 不再列出该技能，但 Host 自动注入 `skill-invocation: workdsh-page-analysis` 且包含完整 `<skill_instructions>`，确认改为不可目录调用后功能不受影响。
- [x] 翻页回答一致性优化与真实 Chrome 复测已验收（2026-12-17，会话 `session-9fba28fa-fcf0-41a6-ab55-601dfbac40d5`）：
  - 优化内容：在 `workdsh-page-analysis/SKILL.md` 增加按实际页码标注与禁止推断页码、各页条数之和核对总数、无法确认页码时不编造等约束；补充「共 N 条而当前只看到 M < N 时禁止声称已显示全部/无需翻页」的硬性约束、每页需完整读取（翻页后先回到列表顶部再逐段读取，避免沿用上一页滚动位置漏掉页首行）、优先用分页控件 `element_token` 点击（无 frame 也可点）且点击后需核对内容是否变化；同时将 `page-capture` 点击结果中容易误导模型的「Element does not advertise AXPress … may have been a no-op」提示改为中性提示，要求以新快照核对结果。
  - 复测过程：Chrome 打开「技能管理」页（共 23 条）并刷新到第 1 页顶部，页面分析面板新建任务发送同一问题；模型 1 轮 7 步，依次 `workdsh_list_windows` → 3 次 `workdsh_snapshot_window` → 2 次 `workdsh_click`（均命中分页控件 `AXButton "right"` 的 token）逐页采集。
  - 结果核对：最终回答总数 **23**，分页标注为第 1 页 10 个、第 2 页 10 个、第 3 页 3 个，与三页快照实际内容逐项一致：第 1 页（网页视觉分析、docx、doc-coauthoring、天气查询、测试一下校验、create-author、bilibili-summary、背诵诗词、office-docx、查询天气）、第 2 页（office-render、office-xlsx、office-recalculate、office-pptx、office-export-pdf、office、workdsh-expert-manager、workdsh-workbench-dev、workdsh-word-design、workdsh-web-design）、第 3 页（workdsh-skill-creator、workdsh-ppt-design、workdsh-excel-design）；23 个技能无遗漏无重复，10+10+3=23 与页面显示总数一致，页码标签不再写反。
  - 优化前复测暴露的问题：模型曾直接以首屏可见 8 行作答并声称「已显示全部」；另一次虽翻页但未重置表格滚动位置导致漏掉页首行，且因点击提示误以为 token 点击无效而猜测像素坐标。上述提示词约束与点击反馈调整后复测通过。
- [ ] Windows 机器按第 5 节清单复测。
