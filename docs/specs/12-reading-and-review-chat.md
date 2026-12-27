# Spec 12：好文收藏 & AI 精读库 + AI 复盘对话（支持 `dsh` 与全引擎 `AiRouter`）

> **目标分支**：`liujianghao_daily_pulse_v1`  
> **前置依赖**：任务 11（内置安全浏览器 `docs/specs/11-inapp-browser.md`）验收完成后实施  
> **核心目标**：
> 1. **好文收藏 & AI 精读库（`Growth/reading.md`）**：在内置浏览器中一键收藏好文章并调用 AI 即时提炼 3～5 条核心要点，沉淀到可搜索、可回看、Obsidian 兼容的本地知识库，并联动每日/月度复盘；
> 2. **AI 复盘对话（基于 `AiRouter`，原生支持 `dsh` + 全引擎）**：在「每日总结」「月度成长」页内提供可折叠的 AI 复盘对话侧栏，自动携带当前报告、长期目标与随手记上下文，支持多轮追问微调，并可一键将满意的回复「应用到 AI 总结区」或「追加到个人手写区 / 随手记」。

---

## 1. 模块 A：好文收藏 & AI 精读库（`Growth/reading.md`）

### 1.1 存储格式与双向解析（`src/renderer/lib/reading.ts` 或 `src/shared/reading.ts`）
- 复用本地 Markdown 知识库，保存至 `Growth/reading.md`（纯 Markdown，100% 兼容 Obsidian，零新增 DB 表）：
  ```markdown
  # 好文收藏与精读笔记

  <!-- reading-id:read-xxxxxxxx -->
  ### 文章标题
  - 链接：https://...
  - 收藏日期：2026-12-28
  - 标签：#AI #架构
  - 核心要点：
    - 要点一
    - 要点二
    - 要点三
  - 个人笔记：可选批注
  ```
- 提供纯函数：`parseReadingMarkdown(raw)`、`appendReadingItem(raw, item)`、`removeReadingItem(raw, id)`、`updateReadingNote(raw, id, note)`，按区间最小改写保留用户手写段落与代码块；保存走 `VaultManager.writeRawFile`（带 `expectedSha256` 冲突保护与首次 `exclusiveCreate: true`）。

### 1.2 主进程 AI 精读总结 IPC（`src/main/ipc/reading.ipc.ts`）
- `reading:summarizeArticle({ url, title, excerpt, tags? })`：
  - 校验 `url` 为合法 `http:`/`https:`，对 `title` 和 `excerpt`（上限 12000 字符）执行 `sanitizeSensitiveText`；
  - 通过现有 `AiRouter.generate(...)`（自动使用当前主引擎，如 `dsh` / Magpie / Claude / 豆包 / 千问等，并复用主备兜底）生成简洁结构化中文摘要（3～5 条核心要点 + 建议标签）；
  - 返回 `{ summaryPoints: string[], suggestedTags: string[], providerUsed, modelUsed }`。

### 1.3 前端入口与全链路联动
1. **内置浏览器工具栏（`BrowserPage.tsx`）**：新增 **「收藏并 AI 总结」** 按钮：
   - 调用 `browser:capturePage(tabId)` 提取当前网页标题、URL 与脱敏正文；
   - 调用 `reading:summarizeArticle(...)` 生成要点摘要；
   - 自动追加写入 `Growth/reading.md` 并提示「已收藏并生成 AI 摘要」。
2. **阅读与管理入口**：
   - 在「月度成长」页新增 **「好文精读」** 标签页（或在独立轻量视图展示），按时间倒序展示所有收藏卡片（标题点击直接在内置浏览器打开原文、标签筛选、个人笔记编辑、删除、支持手工粘贴链接收藏）。
3. **全局分类搜索联动（`global-search.ts` / `GlobalSearch.tsx`）**：
   - 在现有 7 类基础上追加 `'reading'`（好文精读）分类，检索 `Growth/reading.md`，点击命中项直达对应好文或直接打开原文。
4. **月度成长上下文联动（`context-builder.ts`）**：
   - 月度总结构建上下文时，按预算可选纳入当月收藏的「好文精读」标题与核心要点（仅当 `Growth/reading.md` 非空时注入，遵守现有预算裁剪规则）。

---

## 2. 模块 B：多场景上下文感知 AI 对话助手（支持 `dsh` + 统一 `AiRouter`）

### 2.1 设计原则（不止是单独聊天框，而是随处可用的上下文复盘教练）
- **复用统一 `AiRouter`**（不硬编码单一 CLI）：当用户主引擎选择 `dsh` CLI 时自动走 `dsh`，同时无缝兼容 Magpie / Claude CLI / Codex CLI / 豆包 / 千问 / DeepSeek / 智谱等所有已配置引擎及主备兜底；
- **场景化上下文自动注入**：不是孤立聊天窗口，而是统一由一个可复用的 `AiChatDrawer` 抽屉承接，**按触发场景自动注入对应上下文**，并支持不同场景专属的闭环回写动作：
  1. **每日总结 / 月度成长页（`Reviews.tsx`）**：自动带入当前日报/月报 AI 总结、个人手写区与长期目标 `Plans/goals.md`；支持「精简突出核心成果」「对照长期目标查偏差」「展开某项重点」；闭环按钮：**「应用到 AI 总结区」**（100% 保留手写区）、「写入随手记」。
  2. **目标与计划页（`GoalsPage.tsx`）**：每张目标卡片新增 **「AI 拆解/诊断」** 按钮，自动带入该目标的标题、周期、动机、当前步骤与进度，帮用户拆解可执行关键步骤或诊断卡点；闭环按钮：**「追加为关键步骤」** / 「写入随手记」。
  3. **内置浏览器（`BrowserPage.tsx`）**：工具栏新增 **「问 AI（伴读）」** 按钮，调用 `browser:capturePage` 自动带入当前飞书文档/微信文章/网页的标题、URL 与脱敏正文进行多轮伴读问答（例如「提炼核心论点」「结合我的长期目标，这篇有哪些可落地的行动？」）；闭环按钮：**「收藏到好文精读」** / 「写入随手记」。
  4. **全局快捷入口（`App.tsx` 顶栏按钮 + `⌘/Ctrl + J`）**：在任意页面（包括今日概览、待办事项）随时呼出，自动带入今日概览指标、今日随手记、未完成待办与长期目标摘要，支持「梳理今日重点」「规划明日待办优先级」等；闭环按钮：「写入随手记」。

### 2.2 后端 IPC（`src/main/ipc/review-chat.ipc.ts`）
- `reviewChat:send({ scene: 'daily' | 'monthly' | 'goal' | 'browser' | 'global', contextKey, contextTitle, contextBody, messages: { role: 'user' | 'assistant'; content: string }[] })`：
  - 校验 `scene`、`contextKey`、`contextBody`（上限 24000 字符）、`messages`（最多保留最近 12 轮、单条上限 8000 字符），全部输入经 `sanitizeSensitiveText` 脱敏；
  - 按 `scene` 拼装对应 System Prompt（日报/月报场景明确指示用户要求改写时直接输出可替换 AI 总结区的干净 Markdown；目标场景侧重可落地步骤拆解；浏览器伴读场景基于网页正文回答并防提示词注入）；
  - 调用 `AiRouter.generate(...)` 返回 `{ reply: string, providerUsed, modelUsed, fallbackUsed }`；
  - 支持取消正在生成的对话请求。

### 2.3 前端交互（`src/renderer/components/ReviewChatDrawer.tsx`）
- 按 `scene:contextKey` 隔离暂存当前会话历史，切换场景/日期自动切换上下文与对应快捷追问胶囊；
- 打开抽屉时若当前在「内置浏览器」页，自动通知 `api.browser.setBounds` 隐藏原生 `WebContentsView` 避免遮挡（与全局搜索 `⌘+K` 保持一致）。

---

## 3. 工程红线与测试要求
1. 严禁修改既有 DB Schema v1-v4（无需新增 SQLite 表）；严禁创建 `.yml`/`.yaml` 文件；严禁执行 `git commit` / `git push` / 切分支。
2. 所有写入 AI 总结区与 `Growth/reading.md` 的操作必须 100% 遵守双区保护与 `expectedSha256` 乐观锁，严禁覆盖用户手写内容。
3. 新增单元测试：
   - `tests/unit/renderer/reading.test.ts`：`Growth/reading.md` 双向解析、最小区间增删改、保留手写内容与代码块；
   - `tests/unit/ipc/review-chat.ipc.test.ts`：参数校验、消息轮数与长度上限、`AiRouter` 路由调用（含 `dsh` / 兜底场景）与敏感信息脱敏；
   - `tests/unit/ipc/reading.ipc.test.ts`：文章 URL 校验、正文截断脱敏与 AI 摘要调用。
4. 完成后运行 `git diff --check`、`npm run typecheck`、`npm run test`、`npm run build` 并如实汇报改动清单与验证结果。
