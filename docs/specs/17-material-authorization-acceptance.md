# DailyPulse 0.1.0 — 工作成果、素材授权、AI 会话与复盘改造验收

日期：2026-12-29（北京时间）。沿用 0.1.0 版本号，未创建分支、提交、推送或部署。完整原始需求见 [需求与追加需求](17-material-authorization-user-plan.md)。

## 功能与边界

| 改造 | 本次实现 |
|---|---|
| 工作成果 | 支持独立新增、补录历史、修改、删除和可选目标/计划/任务关联；删除成果不删除原始来源 |
| 目标→计划→待办 | 依据有效关联待办完成情况汇总，普通待办默认不关联；删除计划保留待办；会议不计入完成率 |
| 多来源素材 | 工作成果、已完成待办、会议、Git、飞书、企业微信、随手记、目标进度、阅读、应用时长、AI 对话等，按来源及证据范围投影 |
| 素材授权 | 26 类来源可分别设置个人/工作「允许（默认勾选）/每次询问/禁止」；凭证始终排除；来源、项目与会话、原始记录限制先于单条授权 |
| AI 对话 | 按提供方/项目/会话授权，按实际日期判定，不把请求或自述当作已交付；安全短摘要、本地缓存、变化后重新处理 |
| 素材中心 | 搜索/筛选、编辑、勾选、确认、预览、查看来源、转为成果；零工作素材禁用生成；独立生成个人与工作版且支持对照 |
| 复盘周期 | 日周月个人/工作；季度/年度工作汇报及本地 Markdown 存储 |
| 模型调用与 Token | 用户确认后调用、预估输入实际用量区分；复用未变化的 AI 整理建议；授权撤回/素材变化在发送、备用调用与写入前再次核验 |
| 闪念随手记 | 清空当前输入框草稿、候选和待处理粘贴，不影响历史记录 |
| Prompt 与消息入口 | 用户可编辑可配置模板、看到 Token 影响；通用消息来源选择 |

## 验证

- 完整类型检查通过；127 个测试文件，923 项通过（最终权限版本）。
- 基于隔离合成数据的实际 Electron 安装包已验证 AI-only 日报、季度、年度、撤回授权阻断、单会话缓存复用、实际 mock usage 字段、无私密原文泄漏。该项使用更早的同轮 v8 构建，最终新增权限和清空另作真实界面测试。
- 模型使用环回 mock API，未调用真实付费模型或 Codex CLI。真实模型质量和实际 Windows 运行未验收。
- 原生 SQLite v8 迁移使用旧库备份；旧数据完整性及升级检查以安装核对记录为准。
- [性能测试](material-performance-qa.md)：合成 1 GB 数据库、10k 候选读取及投影；[素材中心性能](material-performance-ui-qa.md)：合成 100/1,000/10,000 条 UI 分页、搜索、选择，不能等同实际生产环境。
- 证据目录 [material-qa-20261229](material-qa-20261229/)，含合成数据界面截图、完整累积工作树文件清单。首次 UI 清空测试成功，权限检查因测试脚本仍按旧名称「个人反思」失败，修正名称后复测。

## 已知限制

- 旧采集快照无工作区标识不会自动进入报告，请在当前工作区重新采集。旧版全局日评分不具备工作区归属。尚未接入私人聊天摘要、附件摘要的来源显示为未接入；可预设授权但不会读取/发送原文或文件。
- 普通非敏感来源可自由选择三档，原始记录权限、明确私密标记和凭证检测仍有效。工作反思须明确标记“工作素材”。日程不证明实际参会，未核实 Git 作者不证明个人交付。
- 自动归集的安全短摘要为本地筛选片段；AI 整理单条建议需确认，不自动合并/写入；不循环调用模型。
- 工作汇报不开放无人值守自动外发。受保护素材报告独立于其他 AI 功能，不能保证所有独立聊天功能使用相同授权机制。未能安全限制工具/托管设置的 CLI 调用会阻断；未改变已有实际 AI 引擎配置。
- macOS 为 Apple Silicon；Windows 安装包为 x64，完成归档和内核二进制校验而非真实 Windows 操作验收。

## 安装和回退

以最终安装校验日志、安装备份实际路径和制品 SHA-256 为准。回退需正常停止应用，保留当前新数据独立备份，恢复旧应用 ZIP 与同一时间点的旧 SQLite/profile、知识库；不要直接让旧应用打开新版数据库。

### 最终结果（已安装）

安装位置：`/Applications/DailyPulse.app`，正式进程 PID 85684；schema v8，完整性检查通过，旧业务表逐表逐行保持。

备份：`~/DailyPulse-backups/pre-material-auth-20261229-011338`（应用 ZIP、完整 profile、知识库及 SQLite 校验通过）。

制品目录：`~/githubProjects/daily-pulse/release/0.1.0/`。Mac arm64 DMG/ZIP 与 Windows x64 安装/便携均解包校验，Windows 未真机运行。

最终清空/权限 UI 复测：{"clearDraft":true,"savedRecordsUnchanged":true,"allNormalRowsEditable":true,"ordinarySelects":34,"exceptions":[]}


制品 SHA256：

```text
58cb4462f40bd9930006213b9570a8b9468c3ed5e91e9e6652c82bcb8cd107c4  DailyPulse-0.1.0-arm64.dmg
0518a0ce131db9c3ce8c979bbd9acb705049720e532d82b3e0fc3924edc2b8b1  DailyPulse-0.1.0-arm64-mac.zip
e9bc0a7ae221196ddbd38472492f221558a562744ef2151237c523704ceec708  DailyPulse-0.1.0-x64-portable.exe
794b1104e8aebc1cda4eabcb8c0422ccf76a68f541cae0c3a2233db8735f5ddf  DailyPulse-0.1.0-x64-setup.exe
```

当前正式应用 app.asar SHA256：
4794acad745eb3850f5941115a78f65540f33bf7406b1f5b149a55f2cfe0ee8c  /Applications/DailyPulse.app/Contents/Resources/app.asar

详细日志：material-qa-20261229/final-package-validation.log、final-mac-install.log、final-clear-and-policy.log、final-regression.log。
