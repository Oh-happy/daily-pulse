# Spec 10：主流 AI 产品全面适配（AI 引擎预设 + 本地会话采集 + AI 办公应用追踪）

> **目标分支**：`liujianghao_daily_pulse_v1`  
> **覆盖目标**：将市面上常见 AI 产品（重点包括 **WorkBuddy / CodeBuddy、豆包、千问办公 / 通义千问、DeepSeek、Kimi、智谱 GLM、腾讯元宝 / 混元、Trae、Windsurf、ChatGPT、Claude Desktop、Gemini CLI、Qwen Code、OpenCode、MiniMax、硅基流动** 等）统一纳入 DailyPulse 的「AI 引擎预设」「本地 AI 会话采集」与「AI 办公应用专注追踪」三大闭环。

---

## 1. 核心改造范围（3 大维度）

### 1.1 AI 总结引擎：OpenAI 兼容端点版本修复 + 主流国内/海外模型预设
1. **端点兼容修复（`src/main/ai/api.provider.ts`）**：
   - 修复 `buildOpenAiEndpoint(baseUrl, suffix)`：目前仅剥离末尾 `/v1`，导致火山方舟（`.../api/v3`）与智谱（`.../api/paas/v4`）会被错拼成 `.../api/v3/v1/chat/completions`。
   - 改为：若 `baseUrl` 已以 `/v\d+`（如 `/v1`、`/v3`、`/v4`）结尾，则直接拼接 `${baseUrl}${suffix}`；否则拼接 `${baseUrl}/v1${suffix}`。保持现有 `https://api.openai.com`、`https://api.openai.com/v1` 等 100% 向后兼容。
2. **主流服务商一键预设（`src/shared/constants/ai-presets.ts` + `src/renderer/pages/SettingsPage.tsx`）**：
   - 提供可一键填充 `vendor`、`baseUrl`、`model` 占位提示的预设清单（不改变底层 `vendor: 'openai' | 'anthropic' | 'gemini' | 'ollama'` 存储结构，100% 兼容既有配置与校验）：
     - **豆包 · 火山方舟（Ark）**：`vendor: 'openai'`，`baseUrl: 'https://ark.cn-beijing.volces.com/api/v3'`，示例模型 `doubao-1-5-pro-32k`（提示可填接入点 Endpoint ID）
     - **通义千问 / 千问办公 · 阿里云百炼（DashScope）**：`vendor: 'openai'`，`baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1'`，示例模型 `qwen-plus`
     - **DeepSeek**：`vendor: 'openai'`，`baseUrl: 'https://api.deepseek.com'`，示例模型 `deepseek-chat`
     - **Kimi · 月之暗面（Moonshot）**：`vendor: 'openai'`，`baseUrl: 'https://api.moonshot.cn/v1'`，示例模型 `moonshot-v1-auto`
     - **智谱清言 / GLM（BigModel）**：`vendor: 'openai'`，`baseUrl: 'https://open.bigmodel.cn/api/paas/v4'`，示例模型 `glm-4-plus`
     - **腾讯混元（Hunyuan）**：`vendor: 'openai'`，`baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1'`，示例模型 `hunyuan-turbos-latest`
     - **MiniMax**：`vendor: 'openai'`，`baseUrl: 'https://api.minimax.chat/v1'`，示例模型 `MiniMax-Text-01`
     - **硅基流动（SiliconFlow）**：`vendor: 'openai'`，`baseUrl: 'https://api.siliconflow.cn/v1'`，示例模型 `Qwen/Qwen2.5-72B-Instruct`
     - **OpenAI 官方**：`vendor: 'openai'`，`baseUrl: 'https://api.openai.com'`，`gpt-4o-mini`
     - **Anthropic Claude**：`vendor: 'anthropic'`，`baseUrl: 'https://api.anthropic.com'`，`claude-3-7-sonnet-20250219`
     - **Google Gemini**：`vendor: 'gemini'`，`baseUrl: 'https://generativelanguage.googleapis.com'`，`gemini-2.5-flash`
     - **本机 Ollama**：`vendor: 'ollama'`，`baseUrl: 'http://127.0.0.1:11434'`，`qwen2.5:14b`
   - 在 `SettingsPage.tsx` 的通用 API 配置区（含新建/编辑模型档案）增加「国内/主流服务商一键预设」选择器，选完自动填入协议、Base URL 与推荐模型（用户仍可自由修改）。

### 1.2 本地 AI 会话采集：扩展主流 AI 编程与桌面工具
1. **扩展 `AiSessionsCollectorConfig['localSources']`（`src/shared/types/collector.ts` + `src/shared/constants/defaults.ts` + `src/main/ipc/settings.ipc.ts`）**：
   - 保留既有 4 项：`orca`、`claudeCode`、`codex`、`cursor`（默认开启）。
   - 新增主流 AI 工具（向后兼容，老配置缺省时自动合并默认值；默认开启且目录不存在时静默跳过 `ENOENT`，不报错、不影响速度）：
     - `workbuddy`：腾讯 **WorkBuddy / CodeBuddy**（探测 `Application Support/WorkBuddy/User/workspaceStorage`、`Application Support/CodeBuddy/User/workspaceStorage`、`~/.workbuddy`、`~/.codebuddy`）
     - `trae`：字节 **Trae**（`Application Support/Trae/User/workspaceStorage`）
     - `windsurf`：**Windsurf**（`Application Support/Windsurf/User/workspaceStorage`）
     - `qwenCode`：阿里 **千问 Code / Qwen Code**（`~/.qwen/projects`、`~/.qwen/sessions`）
     - `geminiCli`：**Gemini CLI**（`~/.gemini/tmp`）
     - `opencode`：**OpenCode**（`~/.local/share/opencode`）
     - `doubao`：字节 **豆包桌面端**（探测 `Application Support/Doubao`、`Application Support/豆包`；支持自定义本地导出/日志目录）
     - `qianwen`：阿里 **千问办公 / 通义**（探测 `Application Support/Qianwen`、`Application Support/Tongyi`、`Application Support/通义`；支持自定义本地导出/日志目录）
     - `chatgpt`：**ChatGPT Desktop**（`Application Support/com.openai.chat`、`Application Support/ChatGPT`）
     - `claudeDesktop`：**Claude Desktop**（`Application Support/Claude`）
   - 在 `local-logs.source.ts` 中：
     - 支持每个 source 配置多个候选默认根目录（按顺序扫描存在的目录；若用户配置了 `customLogPaths[source]` 则优先扫自定义目录）；
     - Workspace 类 IDE（`cursor`、`workbuddy`、`trae`、`windsurf`）兼容扫描 `workspace.json` 与 `.jsonl` 会话文件；
     - 桌面办公类客户端（`doubao`、`qianwen`、`chatgpt`、`claudeDesktop`）只读取合法 UTF-8 JSON/JSONL 导出或明文日志，严格跳过二进制/加密 LevelDB/SQLite 文件且不刷告警；
     - 保持单文件 `maxFileBytes`、单行 `maxLineBytes` 与深度上限保护，防止扫大目录卡顿。
2. **采集器设置页 UI（`src/renderer/pages/CollectorsPage.tsx`）**：
   - 在「AI 助手会话」卡片中分组展示可勾选开关：
     - 编程与 Agent 工具（Orca、Claude Code、Codex、Cursor、WorkBuddy / CodeBuddy、Trae、Windsurf、Qwen Code、Gemini CLI、OpenCode）
     - 桌面 AI 办公助手（豆包、千问办公 / 通义、ChatGPT、Claude Desktop），并附一行清晰提示：「纯云端加密会话的桌面端（如豆包、千问办公）若本地无明文日志，会自动通过『App 活动追踪』统计使用时长与窗口任务。」

### 1.3 App 活动追踪与 AI 复盘上下文：自动识别市面上常见 AI 产品
1. **主流 AI 产品识别器（`src/shared/constants/ai-products.ts`）**：
   - 导出纯函数 `detectAiProduct(appName: string, windowTitle?: string): { id: string; label: string; category: 'coding' | 'office' | 'chat' } | null`；
   - 覆盖以下常见 AI 产品（中英文 App 名称 + 浏览器窗口标题关键词）：
     - **WorkBuddy / CodeBuddy**（`workbuddy`、`codebuddy`）
     - **豆包**（`doubao`、`豆包`）
     - **千问办公 / 通义千问**（`千问`、`通义`、`tongyi`、`qwen`）
     - **腾讯元宝**（`元宝`、`yuanbao`）
     - **Kimi**（`kimi`、`moonshot`）
     - **DeepSeek**（`deepseek`、`深度求索`）
     - **智谱清言**（`智谱`、`清言`、`chatglm`、`zhipu`）
     - **文心一言 / 文小言**（`文心`、`文小言`、`yiyan`）
     - **秘塔 AI**（`秘塔`、`metaso`）
     - **ChatGPT**（`chatgpt`）
     - **Claude / Claude Code**（`claude`）
     - **Cursor**（`cursor`）
     - **Trae**（`trae`）
     - **Windsurf**（`windsurf`）
     - **Orca / Magpie / Antigravity**（`orca`、`magpie`、`antigravity`）
     - **Perplexity / NotebookLM / Gemini / Copilot**（`perplexity`、`notebooklm`、`gemini`、`copilot`）
2. **接入日报/月报上下文（`src/main/pipeline/context-builder.ts`）**：
   - 在格式化 App 专注时长统计时，利用 `detectAiProduct` 自动汇总当日/当月使用到的「AI 工具协作时长分布」（例如 `- AI 工具协作：WorkBuddy 45分钟、豆包 20分钟、千问办公 15分钟`），让 AI 日报与月报能清晰反映用户使用各类 AI 办公与编程工具的产出和成长；
   - 所有窗口标题仍严格保持已有脱敏逻辑，不泄露隐私。

---

## 2. 工程红线与测试要求
1. 严禁修改任何 DB Schema 迁移（保持当前 v4）；严禁创建 `.yml`/`.yaml` 文件；严禁破坏存量 `localSources` 缺省字段反序列化兼容性。
2. 如更新了 `DEFAULT_APP_SETTINGS['collectors.config']`，允许同步更新 `tests/unit/storage/database.test.ts` 中对应的精确默认对象断言（保留所有原有字段断言）。
3. 新增/补充单元测试：
   - `tests/unit/ai/api.provider.test.ts`：覆盖 `/api/v3`（火山方舟豆包）、`/api/paas/v4`（智谱）、`/compatible-mode/v1`（通义千问）及常规 OpenAI URL 的端点拼接；
   - `tests/unit/collectors/ai-sessions.collector.test.ts`：覆盖 `workbuddy`、`trae`、`windsurf`、`qwenCode`、`doubao`、`qianwen` 等新增本地源扫描与不存在目录静默跳过；
   - `tests/unit/pipeline/context-builder.test.ts`：覆盖 `detectAiProduct` 识别 WorkBuddy、豆包、千问办公、DeepSeek、Kimi、元宝等并在日报上下文汇总「AI 工具协作」时长。
4. 完成后运行 `git diff --check`、`npm run typecheck`、`npm run test`、`npm run build`，严禁 `git commit` 或 `git push`。
