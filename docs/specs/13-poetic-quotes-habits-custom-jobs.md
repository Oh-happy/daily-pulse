# Spec 13：诗意名人名言 + 每日固定打卡卡片 + 自定义 AI 定时任务

> **目标分支**：`liujianghao_daily_pulse_v1`  
> **核心约束**：**绝不增加左侧导航栏条目**，保持左侧栏精简干净；不修改 DB Schema v1-v4；不创建 `.yml`/`.yaml` 文件。

---

## 1. 扩充「每日一句」诗意与励志名言（`src/renderer/App.tsx`）
- 在 `DAILY_MOTTOS` 现有 30 条经典励志名言基础上，追加 20 条优美有诗意、有哲思的名句（总计 50 条，均附真实出处署名），例如：
  - 苏轼「人间有味是清欢。」、「竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。」
  - 王维「行到水穷处，坐看云起时。」
  - 李白「长风破浪会有时，直挂云帆济沧海。」
  - 辛弃疾「众里寻他千百度，蓦然回首，那人却在，灯火阑珊处。」
  - 陶渊明「采菊东篱下，悠然见南山。」
  - 汪曾祺「一定要爱着点什么，恰似草木对光阴的钟情。」
  - 泰戈尔「你今天受的苦，吃的亏，担的责，到最后都会变成光，照亮你前行的路。」/「生如夏花之绚烂，死如秋叶之静美。」
  - 海子「从明天起，做一个幸福的人。」
  - 朱光潜「慢慢走，欣赏啊！」
  - 梁启超「少年辛苦终身事，莫向光阴惰寸功。」
  - 杜甫「会当凌绝顶，一览众山小。」
  - 刘禹锡「沉舟侧畔千帆过，病树前头万木春。」
  - 陆游「山重水复疑无路，柳暗花明又一村。」
  - 白居易「试玉要烧三日满，辨材须待七年期。」
  - 郑板桥「千磨万击还坚劲，任尔东西南北风。」
  - 孟浩然「春眠不觉晓，处处闻啼鸟。」→ 改用更契合每日晨间/复盘的诗句，如范仲淹「不以物喜，不以己悲。」、王勃「海内存知己，天涯若比邻。」、林清玄「以清净心看世界，以欢喜心过生活。」、余光中「月色与雪色之间，你是第三种绝色。」等真实无误的经典诗句。

---

## 2. 每日固定打卡任务（不占左侧栏，嵌入「今日概览」页）
### 2.1 数据存储（零 Schema 变更，复用 `Plans/habits.md` 或 `app_settings`）
- 新增 `src/shared/habits.ts`（纯函数可单测）：
  - 数据结构 `DailyHabitItem`: `{ id: string; title: string; createdAt: string; completedDates: string[] }`；
  - 纯函数：`computeHabitStreak(completedDates: string[], today: string): number`（计算截至今日或昨日的连续打卡天数）、`toggleHabitDate(habit, date)`、`formatHabitsContext(habits, today)`；
  - 持久化：存入 `app_settings` 的 `habits.config`（`{ items: DailyHabitItem[] }`，同时在 `settings.ipc.ts` 严格校验，不依赖本地 Vault 存在，纯飞书模式和本地模式均 100% 可用！）。
### 2.2 前端 UI（`src/renderer/components/DailyHabitsCard.tsx` + `src/renderer/pages/DashboardPage.tsx`）
- 作为一张轻量、可折叠的卡片嵌入 **「今日概览」**（放在「随手记」与「日报预览 / 日程与待办」之间，不新增左侧导航项）：
  - 标题栏显示：`每日打卡 · 已完成 X / Y`，右上角提供 `+ 添加` 快捷输入框（回车即可添加，如「阅读 30 分钟」「运动 20 分钟」）与收起/展开按钮；
  - 每条习惯展示：勾选框（点击即时保存今日打卡）、标题、连续天数徽标（`连续 N 天`）、删除按钮；
  - 当列表为空时展示极简一行引导（不占大面积空间）。
### 2.3 联动每日总结 AI 上下文（`src/main/pipeline/daily.pipeline.ts` + `context-builder.ts`）
- 生成每日总结时读取 `habits.config`，若存在每日习惯，则将当日完成情况与连续坚持天数（经 `scrubContextText` 脱敏）注入日报上下文，让 AI 点评每日习惯的坚持与成长。

---

## 3. 自定义 AI 定时任务（不占左侧栏，集成在「自动化与采集 → 定时任务」）
### 3.1 类型与校验（`src/shared/types/scheduler.ts`、`src/main/storage/migrations.ts` 注意不改旧迁移！检查 `scheduled_jobs` 表约束）
- **重要检查**：先检查 `src/main/storage/migrations.ts` 中 `scheduled_jobs.job_type` 是否有 `CHECK(job_type IN (...))` 约束！
  - 如果有 `CHECK` 约束，可通过新增 `job_config_json` 里的字段或安全扩展方式处理（**严禁破坏已有 v1-v4 迁移表数据**；如果 `scheduled_jobs.job_type` 有 `CHECK` 约束，优先在 `job_type = 'daily_summary'` 或 `'collect_only'` 不冲突的前提下——不，最好检查实际 DDL：如果 `job_type` 有 CHECK 约束，则可采用 `job_type = 'daily_summary'` + `payload_json.customPrompt` 区分，或者如果无 CHECK 约束则直接支持 `'custom_prompt'`，确保零破坏性迁移！）。
### 3.2 执行器与前端（`src/main/index.ts` + `src/renderer/pages/AutomationsPage.tsx`）
- 在 `AutomationsPage.tsx`「新建定时任务 / 编辑任务」弹窗中：
  - 新增「自定义 AI 任务」选项（可填写自定义提示词 `customPrompt`，最大 4000 字符；可选输出方式：`保存到随手记` 或 `写入知识库 Custom/ 目录`）；
  - 调度器执行时：收集当日随手记、未完成待办、长期目标 `Plans/goals.md` 及今日已采集快照摘要（全部脱敏），结合用户的 `customPrompt` 调用统一 `AiRouter.generate(...)` 生成结果，按配置保存至当日随手记（`category: 'memo'`, `tags: ['定时任务', job.name]`）或知识库 `Custom/<安全文件名>-YYYY-MM-DD.md`，并在运行历史记录脱敏摘要。

---

## 4. 验收与测试要求
- 新增单元测试：
  - `tests/unit/shared/habits.test.ts`：覆盖打卡切换、跨天连续天数计算（含今日未打但昨日已打的延续、断签归零）与上下文格式化；
  - `tests/unit/scheduler/custom-prompt-job.test.ts`：覆盖自定义 AI 定时任务参数校验、脱敏上下文构建与执行落盘；
- 运行 `git diff --check`、`npm run typecheck`、`npm run test`、`npm run build`，全部通过且零 `.yml`/`.yaml` 文件。
