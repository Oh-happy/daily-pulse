# Spec 05：桌面端完整 UI（6 大页面、双区编辑器、定时任务可视化与 App 追踪设置）

> **对应阶段**：阶段 5 / 6  
> **前置依赖**：阶段 1–4 全部后端能力与 IPC 接口已就绪并通过单测  
> **总基线参考**：[PRD.md](./PRD.md)

---

## 1. 阶段目标

构建简洁、现代、响应迅速、面向高频个人复盘体验的 DailyPulse 桌面前端，完整打通全部 IPC 能力：
1. 实现主应用布局（左侧导航栏 + 顶部状态条 + 全局操作反馈 Toast）与 **6 大核心页面**：
   - **今日概览（Dashboard）**
   - **每日总结（Daily Review，含双区阅读与手写区实时编辑）**
   - **月度成长与计划（Monthly Growth & Roadmap）**
   - **定时任务器（Automations，仿 Codex Automation）**
   - **数据采集与电脑 App 追踪（Collectors & App Tracker）**
   - **设置（Settings）**
2. 实现独立的 **随手记快速悬浮窗视图**（响应全局快捷键 `CommandOrControl+Shift+N`，按 `Cmd/Ctrl+Enter` 保存并收起，按 `Esc` 隐藏）。
3. 实现与 Obsidian 协同的 **外部文件变更提示与冲突保护 UI**（监听 `markdown:fileChanged` 事件，安全刷新或提醒用户合并）。
4. 完整支持深色/浅色主题切换与跨平台快捷键提示（macOS 显示 `⌘`，Windows 显示 `Ctrl`）。

---

## 2. 允许修改的文件与目录范围

本阶段允许创建/修改：
- `package.json`、`package-lock.json`（如需新增纯前端轻量依赖，如 `react-markdown`、`remark-gfm`、`lucide-react`；禁止新增原生模块）
- `src/renderer/**`（页面、组件、Hooks、样式、IPC 客户端封装）
- `src/main/windows.ts`（如需微调主窗口尺寸、QuickNote 窗口路由参数 `#/quick-note`）
- `tests/unit/renderer/**`（前端核心逻辑与组件单测）

**本阶段禁止**：
- 严禁创建任何 `.yml`/`.yaml` 文件。
- 严禁在渲染进程中直接引入 Node `fs`/`child_process`/`electron`（一切通信必须经 `window.dailyPulse` Preload Bridge）。
- 严禁破坏既有主进程后端单测。

---

## 3. UI 架构与 6 大页面详细规格

### 3.1 全局框架与导航（`src/renderer/components/Layout.tsx`）

- 左侧固定导航栏（宽度约 220px，可折叠），6 个主入口：
  1. `今日概览`（Dashboard）
  2. `每日总结`（Daily Review）
  3. `月度成长`（Monthly Growth）
  4. `定时任务`（Automations）
  5. `采集与追踪`（Collectors & App Tracker）
  6. `系统设置`（Settings）
- 侧边栏底部常驻实时状态卡片：
  - App 追踪运行中/已暂停指示灯（可一键切换）
  - 当前 AI 引擎状态（如 `Magpie · 127.0.0.1:3425` / `OpenAI API` / `Claude CLI`）
  - 下一次定时任务倒计时提示
- 首次启动引导横幅（Onboarding）：若 `vaultPath` 未配置，顶部展示醒目引导卡片，一键打开目录选择框设置本地 Markdown Vault（支持直接选择现有 Obsidian Vault）。

---

### 3.2 页面 1：今日概览（`DashboardPage.tsx`）

- **顶部操作栏**：显示今日日期、星期、Vault 状态、「立即采集今日数据」「一键生成今日日报（实时进度条，监听 `pipeline:progress`）」「在文件夹中打开 Vault」按钮。
- **今日数据指标卡（4 张）**：
  - Git 提交数（+新增/-删除行数）
  - AI 助手会话数（模型数与预估成本）
  - 电脑专注时长（今日总活跃分钟 + Top 1 App）
  - 今日随手记条数
- **随手记快速录入区（内联版）**：
  - 输入框 + 分类标签选择（`备忘 memo` / `踩坑 pitfall` / `灵感 idea` / `计划 plan`）+ 自定义标签输入 + 回车/按钮保存。
  - 下方展示今日随手记时间线列表，支持编辑、置顶、删除。
- **今日采集源健康状态列表**：展示全部 8 个采集器的启用状态、最后采集时间、采集条数、失败原因，支持单个点击「立即采集」。

---

### 3.3 页面 2：每日总结（`DailyReviewPage.tsx`）

- **左侧日期列表 / 日历切换器**：列出 Vault `Daily/` 已有日报日期（带小红点/高亮标识），支持任意日期切换，顶部支持「重新生成 AI 总结（保护手写区）」与「用系统默认应用/Obsidian 打开」。
- **核心双区视图（`MarkdownDualEditor.tsx`）**：
  - 顶部显眼保护提示徽章：`🔒 双区保护已启用：重新生成仅更新 AI 总结区，您的手写区 100% 不会被覆盖`。
  - **上半区 / 左栏：AI 自动总结区（只读富文本 Markdown 渲染，支持切换查看原始 Markdown 与一键复制）**，展示生成模型与生成时间。
  - **下半区 / 右栏：个人手写区（可编辑区，含今日反思 / 未来计划增补 / 个人成长感悟）**：
    - 支持 Markdown 实时编辑 + 快捷插入模板按钮（如插入 `- [ ] ` 待办项）+ 编辑/预览切换。
    - 自动防抖保存或显式 `Cmd/Ctrl+S` 保存（调用 `markdown:saveUserZone` 并传入 `expectedSha256`）。
  - **Obsidian 外部编辑同步处理**：
    - 收到 `markdown:fileChanged` 且当前编辑区无未保存改动 -> 自动静默刷新最新内容并轻提示「已同步外部修改」。
    - 若当前编辑区存在未保存改动或保存返回 `MARKDOWN_CONFLICT` -> 弹出非破坏性冲突解决栏：「文件已在外部（如 Obsidian）修改」，提供「重新加载外部版本」「覆盖保存我的修改」「复制我的修改」三选一。

---

### 3.4 页面 3：月度成长与计划（`MonthlyGrowthPage.tsx`）

采用顶部 Tab 切换（3 个子视图）：
1. **月度大总结**：
   - 月份选择器（如 `2026-12`）+ 「一键生成本月成长大总结」按钮（带进度提示）。
   - 顶部可视化统计区：本月日报覆盖天数、月度 App 专注时长 Top 10 横向柱状图（纯 Tailwind/SVG 实现，零重型图表库依赖）、总专注小时数。
   - 下方复用 `MarkdownDualEditor` 展示月报 AI 成长总结区 + 用户月度复盘手写区。
   - **候选成长里程碑审核区**：列出本月 AI 提炼的 `pending` 状态成长里程碑卡片（标题、类别徽章、描述、证据），每张卡片提供「✅ 采纳写入成长档案」和「忽略」按钮。
2. **成长里程碑档案（`Growth/milestones.md`）**：
   - 展示已采纳里程碑列表 + 支持直接编辑/保存 `Growth/milestones.md` 原文。
3. **未来计划路线图（`Plans/roadmap.md`）**：
   - 面向个人长期/月度/周计划的专属编辑与阅读器，支持快捷勾选 Markdown Checkbox（`- [ ]` <-> `- [x]`）并实时原子回写 `Plans/roadmap.md`。

---

### 3.5 页面 4：内置定时任务器（`AutomationsPage.tsx`，仿 Codex Automation）

- **顶部操作栏**：标题「定时任务自动化」、说明文字、「+ 新建定时任务」按钮。
- **任务卡片列表**：
  - 清晰区分「系统内置（不可删除）」与「自定义任务」。
  - 每张卡片展示：任务名称、任务类型标签（`每日总结` / `月度成长大总结` / `仅数据采集`）、可读调度说明 + Cron 表达式、下一次计划执行时间、上次运行状态徽章与时间、休眠补跑策略徽章（如 `错过自动补跑 · 36h 窗口`）。
  - 操作按钮：启停开关（Toggle）、「▶ 立即执行」、编辑、删除（仅自定义任务）。
- **新建 / 编辑任务弹窗**：
  - 名称、描述、任务类型选择。
  - **双模式时间配置**：
    - 可视化模式：每天几点几分 / 每周几几点 / 每月最后一天几点几分（自动生成标准 Cron，如 `0 21 * * *`、`30 21 L * *`）。
    - 高级 Cron 模式：直接输入 Cron，实时校验并预览未来 3 次触发时间！
  - Catch-up 补跑开关（`错过自动补跑最近一次` vs `跳过`）及补跑窗口小时数配置。
- **运行历史抽屉 / 底部面板**：
  - 实时监听 `scheduler:runUpdated`，展示按时间倒序的运行记录（触发方式：`定时` / `休眠补跑` / `手动` / `重试`、周期键如 `2026-12-27`、状态、耗时、摘要）。
  - 点击任意记录展开**单次执行详情**（各采集器条数、使用模型、目标文件链接、失败报错信息与堆栈）。
  - 失败记录显眼提供「🔄 重试本次执行」按钮（调用 `scheduler:retryRun`）。

---

### 3.6 页面 5：数据采集与电脑 App 追踪（`CollectorsPage.tsx`）

采用清晰分组（顶部子 Tab 或左侧二级分组）：

#### 分组 A：电脑 App 活动追踪（用户特别强调，必须作为一级核心体验！）
- **状态与权限卡片**：
  - 总开关（启用/暂停后台采集）、当前状态、平台权限检查（macOS 若缺辅助功能权限，展示清晰分步开启指引卡片与「重新检测权限」按钮）。
- **追踪策略配置**：
  - 采样间隔滑块/输入（5–300 秒，默认 15 秒）、空闲挂机忽略阈值（默认 180 秒）。
  - 追踪模式单选：
    - `追踪全部 App（排除黑名单）`
    - `仅追踪勾选的白名单 App`
- **可视化 App 扫描与白/黑名单选择器**：
  - 「🔍 扫描已安装与运行中 App」按钮（调用 `appTracker:scanApps`），支持搜索过滤与来源筛选（运行中 / 已安装）。
  - 列表每项展示 App 名称、标识（`appId`）、当前状态标签，提供一键操作：「加入关注白名单」「加入隐私黑名单」「移除」。
  - 独立展示当前已配置的「关注白名单标签区」与「隐私黑名单标签区」（带内置默认隐私黑名单标识，支持手动补充 App ID）。
- **窗口标题脱敏设置**：
  - 标题记录模式：`仅记录 App 名称（最高隐私）` / `脱敏后记录窗口标题（推荐）` / `记录完整窗口标题`。
  - 脱敏正则规则表：列表展示默认规则与自定义规则（名称、正则、替换文本、启停开关、删除），提供**实时脱敏试测框**（输入示例窗口标题即时预览脱敏结果！）。
- **今日 App 专注时长实时预览**：条形图展示当日各 App 专注分钟数与占比。

#### 分组 B：本地数据采集（Git & AI 会话）
- **Git 仓库配置**：总开关、多目录添加/删除（支持调用 `system:selectDirectory` 系统文件夹选择器）、自动扫描父目录配置、作者姓名/邮箱过滤列表、是否包含 Merge Commit、「测试连接/预览仓库」按钮。
- **AI 助手会话配置**：总开关、Magpie 优先开关、拉取对话片段开关与条数/字数上限、本地日志源独立复选框（Orca / Claude Code / Codex / Cursor）、「测试连接」按钮。

#### 分组 C：外部工具连接器（飞书 / Notion / ICS / 待办）
- 每张连接器独立卡片，包含：启用开关、配置表单、密码框类型密钥输入（已保存时显示 `••••••••（已加密存储）` 占位，支持单独清空密钥，绝不回传明文 Secret 到前端！）、「测试连接」按钮与即时结果反馈：
  - **飞书**：认证模式切换、App ID、App Secret、User Token、日历/任务/文档开关、群机器人 Webhook URL & 加签 Secret、日报自动推送摘要开关。
  - **Notion**：Integration Token、Database IDs 列表、可选日报同步目标 Database ID 与开关。
  - **ICS 日历**：多订阅源增删（名称 + `.ics` URL + 启停）。
  - **待办（Todo）**：本地 Markdown TODO 文件多选（`system:selectFile`）、Todoist API Token、通用 JSON Webhook URL 与可选认证头。

---

### 3.7 页面 6：设置（`SettingsPage.tsx`）

1. **Markdown 知识库（Vault）设置**：当前 Vault 目录、目录选择按钮、Vault 目录结构健康状态检测（`Daily/` `Monthly/` `Plans/` `Growth/` 是否就绪）、在文件管理器中打开按钮。
2. **AI 总结引擎设置**：
   - Provider 切换选项卡：`Magpie 本机直连（推荐默认）` / `通用 LLM API` / `本机 CLI`
   - **Magpie 面板**：「自动探测本机 Magpie」按钮 -> 展示网关地址、版本、运行状态、自动拉取的模型下拉列表（展示 `magpie_label` / `id`）、可选网关地址覆盖、「测试生成」按钮。
   - **通用 LLM API 面板**：厂商选择（OpenAI 兼容 / Anthropic / Gemini / Ollama）、Base URL、Model 名称、加密 API Key 输入框、「拉取模型列表」「测试连接」按钮。
   - **本机 CLI 面板**：工具选择（`claude` / `codex`）、可选自定义可执行路径、超时时间、「测试 CLI 可用性」按钮。
3. **自定义 Prompt 模板**：
   - Tab 切换「每日总结模板」「月度成长大总结模板」。
   - 显示可用模板变量说明、多行等宽文本编辑器、「保存模板」「恢复默认模板」按钮。
4. **桌面与系统偏好**：
   - 关闭主窗口最小化到系统托盘（开关）
   - 开机自启动（开关，联动 `system:setAutoStart`）
   - 随手记全局快捷键录制/修改（默认 `CommandOrControl+Shift+N`）
   - 外观主题切换（浅色 / 深色 / 跟随系统）

---

### 3.8 独立随手记悬浮窗（`QuickNoteModal.tsx`）

- 当渲染路由为 `#/quick-note` 时，仅渲染精简无侧边栏的卡片界面：
  - 自动聚焦多行输入框
  - 4 个分类快捷芯片（备忘 / 踩坑 / 灵感 / 计划）+ 标签输入
  - `Cmd/Ctrl + Enter` 提交写入 SQLite，自动通知主窗口刷新随手记列表并隐藏悬浮窗
  - `Esc` 立即隐藏悬浮窗

---

## 4. 边界条件与交互体验要求

1. **密钥永不回显明文**：设置页/连接器页仅通过 `settings:hasSecret(key)` 判断是否已设置，输入框留空保存代表「保持原有加密密钥不变」，显式点击「清除密钥」才调用 `settings:deleteSecret`。
2. **IPC 错误统一友好展示**：所有接口调用通过 `src/renderer/lib/ipc-client.ts` 解包 `IpcResult<T>`，失败时展示清晰中文错误提示（如 Vault 未配置、Magpie 未运行、Cron 非法），绝不白屏崩溃（配置 React `ErrorBoundary`）。
3. **长耗时操作反馈**：采集与 AI 生成可能耗时 10–60 秒，按钮必须置为 loading 态防止重复双击，并展示来自 `pipeline:progress` 的当前阶段文案。

---

## 5. 必须通过的构建与单测验证标准

```bash
npm run typecheck
npm run test
npm run build
```

### 5.1 必测与验证清单
1. `tests/unit/renderer/`：
   - `ipc-client.test.ts`：验证 `IpcResult` 解包与错误处理。
   - `cron-builder.test.ts`：验证可视化定时配置 <-> Cron 表达式转换与校验（含每月最后一天 `30 21 L * *`）。
   - `redaction-preview.test.ts`：验证前端脱敏试测预览与后端脱敏规则一致性及非法正则容错。
2. 全部阶段 1–4 的后端单测持续 100% 通过。
3. `npm run build` 成功产出 `out/main`、`out/preload`、`out/renderer`，且无 TypeScript / Vite / Tailwind 警告性破坏错误。
