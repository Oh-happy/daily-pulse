# DailyPulse LLM Wiki 实施计划（方案 A：原生集成）

> 基于 Karpathy LLM Wiki 范式，直接复用 DailyPulse 现有本地 Obsidian 知识库（`VaultManager`）、AI 引擎路由（`AiRouter`）、「知识笔记 (`Knowledge/`)」与「阅读空间 (`READING_PATH`)」，构建由 AI 编译维护、支持 `[[双链]]`、问答沉淀与健康体检的个人维基系统。

---

## 一、核心架构与目录规范（100% 兼容 Obsidian）

在当前本地知识库（`vaultPath`）下新增 `Wiki/` 目录，形成清晰的三层结构：

```text
<Vault>/
├── Knowledge/              # 原始层 1：用户手写/粘贴/导入的知识笔记（不改动原始文件）
├── Growth/reading.md       # 原始层 2：阅读空间收藏的文章与 AI 摘要（不改动原始文件）
└── Wiki/                   # AI 编译维护层（Obsidian 原生双链兼容）
    ├── index.md            # 全库目录索引（按分类汇总所有词条链接与一句话摘要）
    ├── log.md              # 变更日志（按时间倒序记录 ingest / query / lint 操作）
    └── pages/              # 具体 Wiki 词条页（每页一个独立 .md）
        ├── <slug>.md       # YAML frontmatter + 结构化正文 + [[双链]] + 来源引用
        └── ...
```

### 词条 Frontmatter 规范（`Wiki/pages/<slug>.md`）
```yaml
---
title: "RAG 幻觉检测"
slug: "rag-hallucination-detection"
kind: "concept"          # concept(概念) | entity(实体/工具) | comparison(对比) | synthesis(专题综述)
category: "ai"           # 复用 KnowledgeCategory: dev | design | ai | tool | business | general
tags: ["RAG", "幻觉检测"]
sources: ["Knowledge/2026-12-30-xxx.md", "reading:read-xxx"]
summary: "一句话核心定义，用于 index.md 索引与 AI 检索定位"
updatedAt: "2026-12-30T08:00:00.000Z"
---
```

---

## 二、模块拆解与文件清单

### 1. 共享数据模型与纯函数（`src/shared/wiki.ts`）
- **类型定义**：
  - `WikiPageKind = 'concept' | 'entity' | 'comparison' | 'synthesis'`
  - `WikiPageMeta`（`slug`, `title`, `kind`, `category`, `tags`, `summary`, `sources`, `updatedAt`, `linksOut: string[]`, `backlinksCount: number`）
  - `WikiPageDocument`（继承 `WikiPageMeta` + `body: string` + `backlinks: Array<{ slug: string; title: string; snippet: string }>`）
  - `WikiGraphData`（`nodes: Array<{ id: string; title: string; kind: WikiPageKind; category: KnowledgeCategory; degree: number }>`, `edges: Array<{ source: string; target: string }>`）
  - `WikiIngestSource`（`{ type: 'knowledge'; fileName: string } | { type: 'reading'; id: string } | { type: 'raw'; title: string; content: string }`)
  - `WikiIngestPlan`（AI 返回的拟变更预览：`createPages`, `updatePages`, `indexSummary`, `logEntry`）
  - `WikiQueryResult`（`answerMarkdown`, `citedSlugs`, `suggestedSaveTitle?`）
  - `WikiLintReport`（`orphanPages`, `brokenLinks`, `contradictions`, `missingTopics`, `stalePages`）
- **纯解析/生成工具**：
  - `parseWikiPage(raw, fileName, fallbackIso)` / `serializeWikiPage(doc)`
  - `extractWikiLinks(markdown)`：解析 `[[标题]]` 与 `[[slug|显示文本]]`
  - `rebuildWikiIndexMarkdown(pages)`：根据所有词条确定性重建 `Wiki/index.md`（避免 AI 写坏索引格式）
  - `appendWikiLog(existingLog, entry)`：追加 `## [YYYY-MM-DD HH:mm] ingest|query|lint | 标题` 到 `Wiki/log.md`

### 2. 主进程 Wiki 存储与 AI 编译引擎（`src/main/wiki/`）
- **`src/main/wiki/wiki-store.ts`**：
  - 安全路径校验（强制限定在 `<vaultPath>/Wiki/` 内，防止路径穿越，使用 `ERROR_CODES.VAULT_NOT_CONFIGURED` / `INVALID_INPUT`）。
  - `listPages()`、`readPage(slug)`（实时计算反向链接 `backlinks`）、`savePage(doc)`、`deletePage(slug)`、`readIndex()`、`readLog()`、`getGraph()`。
  - 每次写入/删除词条后自动调用 `rebuildWikiIndexMarkdown()` 同步 `Wiki/index.md`。
- **`src/main/wiki/wiki-compiler.ts`**（调用 `AiRouter`）：
  - **严格两阶段编译（Preview → Apply）**，避免 AI 直接覆写出错：
    1. `planIngest(aiRouter, store, sources)`：
       - 读取 `Wiki/index.md`（只给 AI 索引和最多 6 篇最相关已有词条全文，严格控 Token）+ 选中的原始素材（`Knowledge/*.md` 或 `reading` 条目）。
       - 要求 AI 返回严格 JSON（复用/借鉴 `parseJsonPayload` 容错解析）：拟新建词条列表、拟更新词条列表（含 `[[双链]]` 交叉引用）、变更摘要。
    2. `applyIngestPlan(store, plan)`：用户确认后批量落盘 `Wiki/pages/*.md`，重建 `Wiki/index.md`，追加 `Wiki/log.md`。
  - `queryWiki(aiRouter, store, question)`：
    - 第一步：根据 `index.md` + 本地关键词匹配筛选 Top-K（最多 8 篇）相关词条；
    - 第二步：携带词条内容调用 `aiRouter` 生成带 `[[双链]]` 引用的综合回答；
    - 支持 `saveQueryAnswerToWiki` 将高价值问答一键沉淀为新词条（`kind: 'synthesis'`）并写日志。
  - `lintWiki(aiRouter, store)`：
    - **本地静态检查（零 Token）**：孤立页面（无入链且无出链）、断链（`[[目标]]` 不存在）、缺来源页面；
    - **可选 AI 语义检查**：抽样检查词条间潜在矛盾、可合并重复概念、值得补建的缺失主题。

### 3. IPC 与 Preload 接线
- `src/shared/ipc/channels.ts`：新增 `WIKI_LIST`, `WIKI_READ`, `WIKI_SAVE`, `WIKI_DELETE`, `WIKI_GET_GRAPH`, `WIKI_READ_LOG`, `WIKI_PLAN_INGEST`, `WIKI_APPLY_INGEST`, `WIKI_QUERY`, `WIKI_LINT`。
- `src/shared/ipc/contract.ts` & `src/preload/index.ts`：暴露 `window.dailyPulse.wiki.*`。
- `src/main/ipc/wiki.ipc.ts` & `src/main/ipc/index.ts`：注册 handler（依赖 `deps.vaultManager` 与 `deps.aiRouter`）。

---

## 三、前端 UI 与交互设计（延续「暖纸书卷风 + 莫兰迪 + 墨绿」）

### 入口与布局
- **入口位置**：放在「知识笔记」页面顶部切换为双视图 Tab（`我的笔记` | `LLM Wiki`），使用现有**弹线落点 Tab（`.tabs`）**，避免左侧栏继续拉长，同时让「原始笔记 → 一键编译入 Wiki」在同一个工作区闭环完成！
  - 并在「知识笔记」单篇阅读头栏增加 **`✦ 编译到 Wiki`** 快捷按钮。
  - 在「阅读空间」右侧详情抽屉底部也增加 **`✦ 编译到 Wiki`** 快捷按钮。

### LLM Wiki 视图的 4 个核心区域（暖纸书卷风）
1. **顶部工作栏**：
   - 左侧子模式切换（磨砂胶囊 `.editorial-seg`）：`词条库` | `关系图谱` | `Wiki 问答` | `健康体检` | `变更日志`
   - 右侧主操作：`[✦ 批量编译入库]`（墨绿实心主按钮，打开素材选择弹窗，可勾选多篇知识笔记 / 精读文章 → AI 生成编译预览 → 确认写入）+ `[＋ 手动新建词条]`
2. **词条库（主从阅读视图）**：
   - 左侧：按 `kind`（概念 / 实体 / 对比 / 综述）与分类筛选 + 搜索框 + 词条卡片列表（展示出链数/反链数）。
   - 右侧（暖纸 `#FCFBF7`）：
     - 完整渲染 Markdown、GFM 表格、代码块、本地图片，并将 **`[[双链]]` 渲染为可点击的莫兰迪胶囊链接**（存在词条为鼠尾草绿，点击直接跳转；未建词条为虚线暖沙棕，点击可一键创建该词条）。
     - 底部自动展示 **「反向链接（引用了本页的词条）」** 与 **「原始来源（可点击回跳对应知识笔记/阅读文章）」**。
     - 支持人工手动编辑与 `在 Obsidian 打开`。
3. **关系图谱（轻量 SVG 力导向/环形布局，零重型第三方依赖）**：
   - 节点按分类着莫兰迪色，节点大小反映被引用次数（`degree`）；
   - 支持悬停高亮邻居连线、点击节点直接打开对应词条、按分类过滤显示。
4. **Wiki 问答 & 健康体检**：
   - **Wiki 问答**：简洁输入框 + 回答区（内嵌可点击的 `[[双链]]` 引用来源）+ **`保存此回答为 Wiki 专题页`** 按钮。
   - **健康体检**：优先展示零 Token 静态检查结果（孤立页、断链一键建页），并提供「深度 AI 语义体检（查矛盾与缺口）」按钮（调用前弹出 `ConfirmDialog` 确认）。

---

## 四、分阶段实施与验收标准（建议 Codex 按序推进）

### Phase 1：存储层 + 词条浏览 + 双链 + 编译入库闭环（核心 MVP）
- [ ] `src/shared/wiki.ts` + 单元测试（frontmatter 解析/序列化、`[[双链]]` 提取、`index.md` 重建、`log.md` 追加）
- [ ] `src/main/wiki/wiki-store.ts` + `wiki-compiler.ts` + `src/main/ipc/wiki.ipc.ts`（含路径安全单测与编译 JSON 容错单测）
- [ ] `src/renderer/components/WikiWorkspace.tsx`：词条库双链阅读/编辑 + 反链展示 + 「编译入库（选素材 → 预览变更 → 确认写入）」弹窗 + 变更日志
- [ ] 在 `KnowledgePage.tsx` 接入 `我的笔记 | LLM Wiki` Tab，并在单篇笔记与 `BrowserPage.tsx` 阅读详情抽屉加上 `✦ 编译到 Wiki` 快捷入口

### Phase 2：Wiki 问答 + 关系图谱 + 健康体检
- [ ] `Wiki 问答` 面板（基于 `index.md` + Top-K 词条回答，支持一键沉淀回 Wiki）
- [ ] 轻量 SVG `关系图谱`（节点交互、按分类着色与点击跳转）
- [ ] `健康体检` 面板（本地静态断链/孤立页检测 + 可选 AI 矛盾与缺口分析）

---

## 五、给 Codex 的约束与注意事项
1. **严格保护原始数据**：编译入库绝不修改或删除 `Knowledge/*.md` 和 `Growth/reading.md` 原文，只在 `Wiki/` 目录内读写。
2. **复用现有基础设施**：
   - AI 调用统一走 `deps.aiRouter`，不新增任何配置文件到项目 `.yml`；
   - 弹窗统一使用 `src/renderer/components/ConfirmDialog.tsx`（原生 `<dialog>.showModal()` 避免顶层遮挡），禁用 `window.confirm`；
   - Markdown 渲染沿用 `src/renderer/lib/markdown-safe.ts` 的无 XSS 安全渲染思路，仅扩展 `[[wikilink]]` 点击跳转。
3. **验证要求**：
   - `npm run typecheck` 通过；
   - 新增 `tests/unit/wiki/wiki-store.test.ts` 与 `tests/unit/wiki/wiki-compiler.test.ts` 全部通过；
   - 改动完成后在当前特性分支（`liujianghao_daily_pulse_v1`）保持干净，不修改公共分支。
