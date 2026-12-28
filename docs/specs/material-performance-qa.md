# DailyPulse 素材权限与缓存性能实测（2026-12-29）

## 方法与边界

- 本机 macOS arm64、Node 26.13.1，实际项目 `DailyPulseDatabase` 原生模式（libsql，DELETE journal / synchronous=FULL），使用 v8 现有迁移和真实 `MaterialPolicyRepository`、`createMaterialPermissionResolver`、`projectReportMaterialEvidence`、`AiWorkSummaryCache`。未启动桌面应用、模型、用户采集器或外部接口。
- 两份独立临时数据库，分别填充 100 MiB / 1024 MiB 的无用户内容 `zeroblob`，并各写入 10,000 个合成候选、10,000 条会话权限、10,000 条缓存。另插入异工作区候选以验证范围隔离。填充用独立表模拟与当前查询无关的历史增长，不代表活跃候选本身拥有数 GB 内容。
- 历史样本三个日期范围恰好覆盖 100 / 1,000 / 10,000 条候选，范围语句使用真实 v6 的 `(workspace_id,date,state)` 索引。每个规模进行 3 次范围查询、授权判断、构造 Map、真实素材筛选与缓存读取；下表给出三次中位数（原始值见同目录 JSON）。写事务/回滚各测一次。
- 两种大小分别独立 Node 进程执行；每个进程建库后关闭再重开。RSS 为进程真实常驻内存读数，包括测试分配；peak RSS 包含建库、全部多轮测量、GC 前对象和完整性扫描。重开不是操作系统冷启动。未加载 1GiB WASM 数据库。
- 实际文件大小包括填充、真实数据及索引；所有临时库和编译临时文件已清理，未触及用户数据库、原始会话、安装包或网络。

## 结果（最后一次独立复测）

| 规模（实际文件） | 打开 ms | 打开后 RSS MiB | 读取 10k 权限配置中位 ms | 完整性检查 ms | 进程峰值 RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| 113.1 MiB | 60.8 | 124.5 | 14.40 | 49.1 | 556.9 |
| 1038.3 MiB | 72.4 | 124.8 | 14.53 | 163.2 | 559.8 |

下表单位：耗时 ms；RSS MiB。ACL 判断不含构造 Map；真实筛选函数内已含构造 Map、哈希、日期校验、敏感检查及去重排序。缓存按条读取，包含 JSON 解析和敏感检查。

| 填充规模 | 条数 | 日区间 SQL | ACL 查询 | 建 Map（全部10k） | 素材筛选 | 缓存命中读取 | 写事务 | 更新后强制回滚 | 批量后 RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 MiB | 100 | 0.12 | 0.09 | 1.44 | 2.40 | 0.73 | 0.88 | 0.65 | 161.6 |
| 100 MiB | 1,000 | 1.14 | 0.79 | 1.36 | 8.09 | 6.68 | 3.81 | 3.39 | 184.4 |
| 100 MiB | 10,000 | 11.51 | 10.54 | 1.49 | 70.25 | 70.08 | 33.70 | 32.94 | 366.8 |
| 1024 MiB | 100 | 0.12 | 0.09 | 1.57 | 2.72 | 0.71 | 0.90 | 0.68 | 159.8 |
| 1024 MiB | 1,000 | 1.16 | 0.80 | 1.45 | 9.08 | 6.78 | 3.96 | 3.75 | 181.5 |
| 1024 MiB | 10,000 | 11.87 | 11.42 | 1.56 | 72.48 | 70.50 | 34.95 | 33.41 | 367.3 |

## 正确性检查

- 两份数据库均实际命中索引 `idx_workdesk_candidates_date`，`ORDER BY` 的右侧部分仍使用临时 B-tree。精确返回 100 / 1000 / 10000 项，不包含异工作区记录。
- 每组 20% 拒绝素材全部被排除；其余 40% 需确认、40% 默认勾选。缓存旧 digest 失效；每组当前 digest 命中率 100%。
- 每组真实提交 100 / 1,000 / 10,000 条独立 app_settings 测试记录，随后更新并故意抛错：回滚后全部保持旧值。清除测试记录，再关闭重开后，候选、权限、缓存各恰好保留 10,000 条。`PRAGMA integrity_check` 均为 `ok`。

## 结论与后续

- 此合成负载下，将无关历史填充从 100 MiB 扩展到 1 GiB，没有对应数量级的查询时间或 RSS 增长。真实素材函数在 10k 行约 70–73 ms，实际使用的索引日期查询、已建立 Map 的 ACL 判断、缓存读取均能完成，支持本地按需读取方案。
- 不能把这项结果理解为 App 只用约 125 MiB 内存：本次进程多轮批量后的 RSS 已约 367 MiB，峰值约 560 MiB；若实际长期处理更大数量，应避免无界预览数组，采用分页/虚拟列表、粒度更小的缓存读取与增量生成。
- **尚未验证** Electron 渲染进程/IPC 序列化、整页真实交互耗时、冷启动/睡眠唤醒、Windows 原生二进制、真实持续运行、多年真实快照解析（尤其候选本身达到数 GB）、并发写、多次长时间压力、SQL 迁移与备份所需空间，以及实际 AI 请求延时和 Token。性能数值为当前机器合成负载观测，不是发布 SLA。

## 复现

项目根目录执行（仅合成临时库，无数据库路径参数）：

```bash
./node_modules/.bin/esbuild scripts/material-performance-bench.ts --bundle --packages=external --platform=node --format=cjs --tsconfig=tsconfig.node.json --outfile=node_modules/.tmp/material-performance-bench.cjs
node node_modules/.tmp/material-performance-bench.cjs 100
node node_modules/.tmp/material-performance-bench.cjs 1024
rm -f node_modules/.tmp/material-performance-bench.cjs
```

原始测量：`material-performance-results.json`。
