# Windows 悬浮面板测试清单 —— 自动化执行结果（Linux 无头环境）

- 对应清单：`specs/page-analysis/windows-test-checklist.md`
- 被测代码：`my-dev` 分支最新提交 `ad1301e571`（`feat(mini-assistant): page analysis flow, skill seeding and multimodal gating`）
- 执行环境：Linux x64、Node v22.23.4、无图形显示、无 Windows 安装包、无后端与模型服务
- 执行时间：2026-12-16
- 重点范围：设置 → 桌面悬浮球（第 2 节）、悬浮面板三种模式与页面分析主流程（第 1、3、5 节）、页面截图判定逻辑（第 4 节可自动化部分）

> 结论口径：本文只写**实际执行到的自动化证据**。需要 Windows 真机（GUI / DPI / HWND / 模型 / 后端）的条目一律标注为「未验证」，不做推断。

---

## 0. 先看问题（阻塞与待确认）

### P0-1 `apps/web/package.json` 在 `my-dev` 上是**非法 JSON**，Web 与打包链路全部中断 —— **已修复并复测**

- 现象：`"typecheck"` 脚本行末尾缺少逗号，`JSON.parse` 直接抛错。
- 复现（修复前）：
  - `cd apps/web && corepack pnpm install --frozen-lockfile` → `Invalid package.json in package.json`
  - `node /tmp/…/yarn.js check:web-dsh-alignment` → `JSON.parse` 抛 `Expected ',' or '}' after property value`
- 引入提交：`aa198b4ad1 feat: 新增用户画像云端同步`（`338be044cc` 时仍合法，`origin/main` 合法）。
- 修复：仅在该行末尾补一个逗号，未改动其它脚本内容。
- 复测：`JSON.parse` 通过；`check:web-dsh-alignment` → `Web dependency declarations match the DSH target 0.2.1-rc.5; checked 544`。
- 环境说明：本沙箱的 corepack 无法直连 registry 下载 `pnpm@10.34.5`（`fetch failed`，与 JSON 无关）。改用同版本 pnpm 直接执行后，安装**仍失败**，但原因已不是 JSON 而是 lockfile 漂移（见 P0-3），`check:web-dsh-alignment` 已实际解析该清单并与其他 manifest 交叉校验通过。

### P0-3（P0-1 修复后暴露）`apps/web/pnpm-lock.yaml` 与 `packages/plugins/page-capture/package.json` 不一致 —— **已修复并复测**

- 现象：`corepack pnpm install --frozen-lockfile`（本地同版本 pnpm 10.34.5）报 `ERR_PNPM_OUTDATED_LOCKFILE … pnpm-lock.yaml is not up to date with ../packages/plugins/page-capture/package.json`，差异为 `1 dependencies were added: @types/node@22.19.0`。
- 归因：`git cat-file -e aa198b4:packages/plugins/page-capture/package.json` → 文件不存在；`git log -- packages/plugins/page-capture/package.json` 只有 `ad1301e571`，即 `@types/node` 由 `ad1301e571` 随插件一起引入，**不是 `aa198b4` 引入**。按约定因此选择补 lockfile，而不是删除该 devDependency。
- 修复：在 `apps/web/pnpm-lock.yaml` 的 `packages/plugins/page-capture` importer 下补 `@types/node`（`specifier: 22.19.0` / `version: 22.19.0`），其余内容未动（生成过程中被顺带改写的 `glob@7.2.3` deprecated 文案已还原）。
- 复测：`pnpm install --frozen-lockfile` → `Done in 27.9s using pnpm v10.34.5`（exit 0）。

### P0-2 桌面端测试门禁在 `my-dev` 上为红：`tests/connection-lifecycle.spec.ts` 失败 —— **已修复并复测**

- 现象：`[vitest] No "execFile" export is defined on the "node:child_process" mock`，来源 `src/page-capture-service.ts:19`（`promisify(execFile)`）经 `workdsh-main.ts` 引入。
- 原因：该用例的 `vi.mock('node:child_process', () => ({ spawn: vi.fn() }))` 只 mock 了 `spawn`，新增的页面截图服务需要 `execFile`。
- 修复：mock 增加 `execFile`，回调直接返回错误（测试中不允许真的执行外部命令），并补注释说明页面截图服务在模块加载时 `promisify(execFile)`。
- 复测：`vitest run` → **52 个文件 / 344 条通过 / 2 条跳过 / 0 失败**；`tsc -p tsconfig.tests.json --noEmit` 通过。

### P1-1 `check:web-plan` 为红（main 为绿）

```
Missing: ../../packages/asset-manifest/README.md
Missing: ../../packages/plugins/approval/README.md
Missing: ../../packages/plugins/tongyun-mini-assistant-setting/README.md
Unregistered module: ../../packages/plugins/brand
Unregistered module: ../../packages/plugins/diagnostics
Unregistered module: ../../packages/plugins/page-capture
Unregistered module: ../../packages/plugins/profile-sync
```

对照：`origin/main` 同脚本输出 `PASS: 36 modules …`。

### 文档与实现不一致 / 需产品确认（不自行下结论）

| 编号 | 文档描述 | 当前实现 | 需要确认 |
| --- | --- | --- | --- |
| D1 | 3.1「蓝色说明卡片（**两行**，可点 × 关闭）」 | `WEB_MODE_INTRO.lines` 只有 **1 段**长文本（靠容器宽度折行） | 「两行」指两段文案还是折行后视觉两行？ |
| D2 | 3.1「输入框**为空**（无预填提示词）」；3.8「点新建会话 → 输入框**清空**」 | 设置了「分析技能」时，初始化/新建会话会预填 `/技能名 `（`seedWebSkillDraft`，代码注释明确是设计行为）；未选技能时为空 | 预填技能命令是否与「输入框为空」的验收口径冲突？ |
| D3 | 3.7「**回答完之后**看说明卡片：已自动收起」 | 实际在**发送时**（`input.submit()` 之后立即 `dismissWebIntro()`）就收起 | 时机描述是否需要改为「发送后」？ |
| D4 | 5.4「不应出现（SkillHub **已全局禁用**）」 | 两层：打包层 `catalog-defaults.patch.yml` 把 `@cocofhu/skillhub` 出厂 `disabled: true`；面板内再用 CSS 隐藏 `.sh-cards/.sh-card/...`。CSS 只作用于悬浮面板，主窗口不受影响；用户手动启用插件后主窗口仍会出现推荐卡片 | 「全局禁用」的表述是否要限定为「出厂默认禁用 + 面板内隐藏」？ |
| D5 | 1.4「助理 / 任务 / 页面分析」 | 面板模式按钮：`助理模式 / 任务模式 / 页面分析`；面板菜单：`助理面板 / 任务面板 / 页面分析面板`；设置页 web 模式：`页面分析助手` | 三处命名是否需要统一？ |

### 环境导致的未验证项（本机无法覆盖）

第 0 节前置（Windows 10/11 x64、交付安装包、登录后台）、4.1 全部（DPI 清晰度）、4.2/4.3/4.4 的真机截图与模型行为、5.5 滚动观感、第 6 节全部性能项。

---

## 1. 执行了什么

| 命令 | 结果 |
| --- | --- |
| `node --test packages/plugins/tongyun-mini-assistant-chat/tests/*.test.mjs` | **54 / 54 通过**（原有 28 + 新增 26） |
| `node --test packages/plugins/tongyun-mini-assistant-setting/tests/*.test.mjs` | **24 / 24 通过**（原有 11 + 新增 13） |
| `apps/desktop: vitest run` | **344 通过 / 0 失败 / 2 跳过**（52 个文件，含本次新增 14 条） |
| `apps/desktop: tsc -p tsconfig.json --noEmit` | 通过（源码类型检查） |
| `apps/desktop: tsc -p tsconfig.tests.json --noEmit` | 通过（含新增用例） |
| `apps/desktop: yarn build` | 通过（载体产物生成正常） |
| `yarn check:desktop-dsh-alignment` | 通过（`0.2.1-rc.5`，mac-x64 仍锁 `rc.4`） |
| `yarn check:layout` | 通过（双语 31 记录 / 62 文档一致） |
| `yarn check:web-dsh-alignment` | 通过（修复 P0-1 后；`checked 544`） |
| `yarn check:web-plan` | **失败**（P1-1，按要求未修） |
| `apps/web: pnpm install --frozen-lockfile` | 通过（修复 P0-3 后；`Done in 27.9s`，exit 0） |
| `apps/web: pnpm --filter <插件> build` | 通过（`workdsh-ui` → chat / setting 依次产出 client bundle） |

新增用例文件（未提交，供评审）：

- `packages/plugins/tongyun-mini-assistant-chat/tests/page-analysis.checklist.test.mjs`（26 条，按清单编号命名）
- `packages/plugins/tongyun-mini-assistant-setting/tests/settings-page.checklist.test.mjs`（13 条）
- `apps/desktop/tests/page-capture.spec.ts`（14 条，mock `desktopCapturer` / `BrowserWindow` / PowerShell 枚举）

说明：插件用例依赖 `dist/`。因 P0-1 导致 `pnpm build` 不可用，本次用 `tsc` 单独编译纯模块（`panel-mode / session / web-task / page-analysis-skill / settings-contract`）后执行；`dist/` 已被 `.gitignore` 忽略。

---

## 2. 逐条结果

图例：`自动通过` = 有自动化断言且通过（逻辑/结构层）；`部分自动` = 逻辑已自动验证，结论仍需 Windows 真机确认；`未验证` = 本环境无法验证；`待确认` = 文档与实现不一致。

### 0. 前置准备

| 项 | 结果 | 说明 |
| --- | --- | --- |
| Windows 10/11 x64 | 未验证 | Linux 无头环境 |
| 交付安装包 | 未验证 | 当前 my-dev 无法产出安装包（P0-1） |
| 登录 | 未验证 | 无后端 |
| 日志目录 `%APPDATA%\PoliceAssistant\logs\` | 自动通过（路径存在性） | `app.setName('PoliceAssistant')` + `userData/logs/carrier-YYYY-MM-DD.log`，与文档一致 |
| 100% / 150% 缩放复测 | 未验证 | 无显示器 |

### 1. 冒烟（5 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 1.1 | 部分自动 | 悬浮球缺省开启（`isMiniAssistantBallEnabled` → `ballEnabled !== false`；`showMiniAssistantBallIfEnabled` 只在明确关闭时跳过）；`apps/desktop/tests/mini-assistant-state.spec.ts` 覆盖缺省/显式关闭。真机出现与否未验证 |
| 1.2 | 部分自动 | `readDefaultPanelMode` 行为测试：三种模式均可作为默认值，非法值回落 `task`；面板 `onShown` 重新读取默认模式。真机单击行为未验证 |
| 1.3 | 部分自动 | 拖动 = 按屏幕坐标移动并收敛到显示器边界（`clampToBounds`），松手写回状态文件；state 测试覆盖屏内/越界/副屏收敛。真实拖动、右下角任务栏遮挡未验证 |
| 1.4 | 部分自动 | 三种模式齐全、各自独立会话键、`selectMode` 只对 web 做可用性拦截、切换顺序为「先发布模式+写 html 属性，再异步备会话」；真机切换是否白屏/卡死未验证 |
| 1.5 | 部分自动 | `PANEL_MIN_SIZE = {400, 480}` 且窗口设置 `minWidth/minHeight`；面板未设 `resizable:false`。缩放后输入框可用性未验证 |

### 2. 设置页（设置 → 桌面悬浮球，6 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 2.1 | 自动通过 | `SETTINGS_LABEL = '桌面悬浮球'`；`section.tsx` 无 `默认方式 / 专家 / approach / expertId`；默认模式选项即 `PANEL_MODES`（3 项） |
| 2.2 | 自动通过 | `.tset-select { width: 148px }` + `.tset-select-root { flex: none }` + 值容器 `overflow:hidden / text-overflow:ellipsis / white-space:nowrap`；页面恰好 3 个 `<SettingsSelect`（默认模式 / 分析技能 / 多模态模型）。像素级等宽建议真机目测 |
| 2.3 | 部分自动 | `.tset-select-menu { position:absolute; right:0; z-index:80; min-width:max(100%,200px) }`；「不被面板边缘裁切」需 GUI 确认 |
| 2.4 | 自动通过 | `多模态模型` 标题前 `<span class="tset-required">*</span>`，样式 `color:#e5484d` |
| 2.5 | 自动通过 | `evaluateWebModeAvailability({skillName:''})` → `available:true, reasons:[]`；选项文案含 `不使用技能`。模型不支持多模态时才 `不可用` |
| 2.6 | 自动通过 | 目录读取中 `pending:true` 且 `available:true`，横幅整块不渲染（`availability.pending ? null : …`）；读取完成后才按真实状态渲染 |

### 3. 页面分析主流程（8 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 3.1 | 待确认 | 说明卡片：挂在 `conversation.input.dock`（输入框上方）、蓝色（`#f2f7ff` / 边框 `#d7e3fb`）、可关闭（`aria-label="关闭说明"`）、与输入框/提示卡同列（`margin: 2px 15px 8px`）。**与文档冲突**：文案只有 1 段（D1）；配置技能时会预填技能命令（D2） |
| 3.2 | 部分自动 | 文案 `正在截取当前页面，马上开始分析…`、`role="status" aria-live="polite"`、圆点 `animation: tongyun-mini-pulse 1s infinite`；`submitWebTask` 第一步 `publish({ preparing })` 再截图。「立即」的主观时延未验证（6.1） |
| 3.3 | 部分自动 | 空输入组装的用户消息 == `分析当前页面`，且不含 `workdsh_capture_window / workdsh_list_windows /【页面概要】/置信度`；首轮走 `bridge.capturePage()` → `input.addAttachments(ids)`，文件名 `页面截图-<窗口标题>.png`。消息气泡与提示条消失的实机表现未验证 |
| 3.4 | 部分自动 | 截图来源是「窗口栈顶的外部窗口」：`captureLikelyTarget` 排除悬浮球/面板/胶囊后取栈顶；`excludeNativeIds: miniAssistantSurfaceNativeIds` 只排除悬浮界面。真实截到哪一个窗口需 Windows 验证 |
| 3.5 | 部分自动 | 内置技能明确「不要套用固定模板或固定段落标题」，且不含 `页面概要 / 关键信息 / 建议动作`；要求末尾单独一行 `置信度：高／中／低` + 原因。模型实际输出未验证 |
| 3.6 | 部分自动 | `composeWebTaskPrompt` 原样返回用户输入（`这个弹窗让我填什么` 不变，前后空白裁剪）；配置技能时仅前置技能命令。回答是否只针对该问题未验证 |
| 3.7 | 自动通过 | `submitWebTask` 在 `input.submit()` 后调用 `dismissWebIntro()`；`WebModeIntro` 读到会话级标记后返回 `null`。注：时机为发送时，非「回答完」（D3） |
| 3.8 | 待确认 | 关闭标记按会话 id 记录（`webIntroDismissed.<sessionId>`），新建会话换 id → 卡片必然重新出现；`createModeSession` 新建并打开新会话。**输入框「清空」在配置技能时不成立**（D2） |

### 4. Windows 专项

#### 4.1 截图清晰度（DPI，3 条）

| # | 结果 | 说明 |
| --- | --- | --- |
| 4.1.1 | 未验证 | 需 150% 缩放 Windows + 真实模型判断可辨认性 |
| 4.1.2 | 未验证 | 同上 |
| 4.1.3 | 未验证 | 同上 |

已确认的实现事实（与文档备注一致）：缩略图请求为 `types:['window']`、`thumbnailSize = 2560×2560`（`MAX_THUMBNAIL_EDGE = 2560`），即文档所说「当前最长边 2560px」上限；是否有缩略图糊化只能在 Windows 上判定。

#### 4.2 目标窗口判定（HWND 映射，5 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 4.2.1 | 部分自动 | mock 窗口栈「Chrome 在上、Edge 在后、悬浮球被排除」→ 自动截图落在 `Chrome`（含 `app: chrome`）。真实 HWND ↔ 捕获源匹配需真机 |
| 4.2.2 | 部分自动 | 把 Edge 放到栈顶 → 落在 `Edge` |
| 4.2.3 | 部分自动 | 只排除悬浮界面时，工作台窗口（`DeepSeek Harness`）是合法目标并被选中 |
| 4.2.4 | 部分自动 | `explorer / 下载` 窗口被选中且带应用名 |
| 4.2.5 | 部分自动 | 无可截窗口时报 `没有可截图的窗口，请确认目标页面没有被最小化`，不崩溃、不返回空图 |

#### 4.3 多窗口与二次确认（3 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 4.3.1 | 部分自动 | 多候选且无推荐窗口时抛 `AmbiguousWindowError`，由界面交出候选（`error` 含「需要用户确认」+ `candidates` 标题列表）；工具描述要求用 `ask_user_question` 并按「应用 + 标题」列出，禁止按标题猜。模型是否照做未验证 |
| 4.3.2 | 部分自动 | 传入选定 `window_id` 时按该窗口截图（选 Edge 得 Edge） |
| 4.3.3 | 部分自动 | 多候选初始不静默截图；指定 id 已消失时报 `指定的窗口已不可用，请重新列出窗口后再试` |

#### 4.4 弹窗与内容不完整（3 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 4.4.1 | 未验证 | 依赖模型判断遮挡并说明；技能仅规定「被弹窗遮挡时明确告诉用户还缺哪一部分」 |
| 4.4.2 | 部分自动 | 技能「内容没显示全…明确告诉用户还缺哪一部分、请他滚动」「不要凭猜测补全」；工具描述同步要求。模型行为未验证 |
| 4.4.3 | 部分自动 | 技能「再说一句『继续』」+ 工具「ask the user to scroll, then capture again」；实现上追问不重复截图（`firstTurn` 标记）。真实滚动后截图未验证 |

#### 4.5 环境依赖（2 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 4.5.1 | 部分自动 | mock PowerShell 成功返回 → 窗口带 `app`、`focused`，并把栈顶外部窗口作为 `likelyTarget` 推荐 |
| 4.5.2 | 部分自动 | mock PowerShell 抛错 → 列表退化为「只有标题」，仍能截图，不崩溃 |

### 5. 交互与边界（5 条）

| # | 结果 | 自动化依据 |
| --- | --- | --- |
| 5.1 | 部分自动 | 技能含「本面板只做页面分析，请切换到助理模式或任务模式」「只做页面内容的识别与解读」；工具描述含 `This panel only analyses pages`。模型是否真的拒绝执行未验证 |
| 5.2 | 部分自动 | 捕获阶段拦截 `Enter` + `busy` 标记 + 1500ms 去抖；单击发送按钮同样拦截（含 `pointerdown` 坐标命中）。真实连按两次的回车事件序列未验证 |
| 5.3 | 部分自动 | 能按窗口直接取到图像时**不隐藏**面板（`hideSurfaces()` 只在兜底分支调用），因此拖动面板不影响取图；真实拖动中的截图未验证 |
| 5.4 | 自动通过 | 面板内 CSS 隐藏 `.sh-cards/.sh-card/.sh-mkt-card/.sh-ip-card`；打包层 `catalog-defaults.patch.yml` 将 `@cocofhu/skillhub` 置 `disabled: true`。表述与范围见 D4 |
| 5.5 | 未验证 | 滚动顺畅/无横向溢出属视觉验证，需真机 |

### 6. 性能观察（4 项，只记录）

6.1–6.4 全部 **未验证**：需要真实客户端与模型，本环境无 GUI、无模型服务。

---

## 3. 汇总

| 章节 | 自动通过 | 部分自动（需真机确认） | 未验证 | 待确认 | 总数 |
| --- | --- | --- | --- | --- | --- |
| 0 前置 | 1 | 0 | 4 | 0 | 5 |
| 1 冒烟 | 0 | 5 | 0 | 0 | 5 |
| 2 设置页 | 5 | 1 | 0 | 0 | 6 |
| 3 主流程 | 1 | 5 | 0 | 2 | 8 |
| 4.1 清晰度 | 0 | 0 | 3 | 0 | 3 |
| 4.2 目标窗口 | 0 | 5 | 0 | 0 | 5 |
| 4.3 多窗口 | 0 | 3 | 0 | 0 | 3 |
| 4.4 弹窗/不完整 | 0 | 2 | 1 | 0 | 3 |
| 4.5 环境依赖 | 0 | 2 | 0 | 0 | 2 |
| 5 交互与边界 | 1 | 3 | 1 | 0 | 5 |
| 6 性能 | 0 | 0 | 4 | 0 | 4 |
| 合计 | 8 | 26 | 13 | 2 | 49 |

- **全自动通过（8 条）**：0-日志目录、2.1、2.2、2.4、2.5、2.6、3.7、5.4
- **部分自动（26 条）**：逻辑层已自动化，结论仍待 Windows 真机/模型确认
- **未验证（13 条）**：4.1.1–4.1.3、4.4.1、5.5、6.1–6.4、第 0 节四项（系统/安装包/登录/缩放）
- **待确认（2 条）**：3.1、3.8（叠加 D1–D5 文档差异）

### 是否可用作验收依据

| 项目 | 结论 |
| --- | --- |
| 能否用当前 my-dev 产出 Windows 安装包 | 依赖项层面已具备（P0-1、P0-3 已修，`pnpm install --frozen-lockfile` 通过）；安装包本身未在本环境构建 |
| 自动化门禁是否全绿 | **否**（仅剩 P1-1 `check:web-plan`；P0-1、P0-2、P0-3 已修复复测） |
| 本次新增的清单自动化用例 | 53 条全部通过（chat 26 + setting 13 + desktop 14） |
| 4.x Windows 专项是否已有结论 | **没有**，全部依赖真机与真实模型 |

---

## 4. 复现方式

```bash
# 1) 依赖（corepack 在本沙箱无法直连 registry，需指定代理/registry）
node /tmp/yarn4/package/bin/yarn.js install --immutable

# 2) 插件纯模块编译（P0-1 修复前无法用 pnpm build）
apps/desktop/node_modules/.bin/tsc -p <只包含纯模块的 tsconfig>

# 3) 清单自动化用例
node --test packages/plugins/tongyun-mini-assistant-chat/tests/*.test.mjs
node --test packages/plugins/tongyun-mini-assistant-setting/tests/*.test.mjs
cd apps/desktop && ./node_modules/.bin/vitest run

# 4) 门禁
node /tmp/yarn4/package/bin/yarn.js check:desktop-dsh-alignment   # 通过
node /tmp/yarn4/package/bin/yarn.js check:layout                  # 通过
node /tmp/yarn4/package/bin/yarn.js check:web-dsh-alignment       # 失败（P0-1）
node /tmp/yarn4/package/bin/yarn.js check:web-plan                # 失败（P1-1）
```

---

## 5. 建议的下一步（按优先级）

1. ~~修复 `apps/web/package.json` 缺失逗号~~（已完成，`check:web-dsh-alignment` 转绿）；~~补 `pnpm-lock.yaml` 的 `@types/node`~~（已完成，`pnpm install --frozen-lockfile` 通过）。
2. ~~补 `apps/desktop/tests/connection-lifecycle.spec.ts` 的 `node:child_process` mock~~（已完成，桌面套件 344/344 通过）。
3. 补 `check:web-plan` 要求的 README 与模块注册（brand / diagnostics / page-capture / profile-sync / tongyun-mini-assistant-setting）。
4. 产品确认 D1（说明卡片「两行」）、D2（技能预填 vs 输入框为空）、D4（SkillHub 禁用范围）、D5（模式命名）。
5. 在 Windows 机器上按本报告「部分自动/未验证」条目做真机验收；失败时按清单第 7 节回传日志与截图。
