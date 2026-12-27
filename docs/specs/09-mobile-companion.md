# Spec 09：DailyPulse 移动端伴侣（PWA + 电脑端实时交互）

> **对应阶段**：v1.3（任务 9，位于任务 8C 飞书基底之后）  
> **目标分支**：`liujianghao_daily_pulse_v1`  
> **设计参考**：[docs/移动端伴侣架构设计方案.md](../移动端伴侣架构设计方案.md)

---

## 1. 阶段目标与红线

### 1.1 核心目标
让用户在手机（iOS Safari / Android Chrome）上无需上架应用商店、零云服务器年费，通过局域网 / Tailscale / Cloudflare Tunnel 安全连接电脑端 DailyPulse，实时查看今日工作统计与日报月报、随时记随手记/补手写反思/勾选未来计划/采纳成长里程碑，并远程触发电脑采集、日报/月报生成与 Vault Git 同步。

### 1.2 工程与安全红线（不可妥协）
1. **零新增原生依赖 / 零新增第三方 runtime 依赖**：
   - 不引入 `ws` 或第三方二维码服务外链；
   - 基于 Node 内置 `node:http` + `node:crypto` 实现轻量 RFC 6455 WebSocket 服务端（支持握手、掩码解码、文本帧、Ping/Pong、Close 帧与 30s 心跳）；
   - 桌面端配对二维码在本地纯 TS 生成 SVG（或 canvas/SVG 矩阵），严禁请求外部二维码 API。
2. **默认关闭（Opt-in）与最小监听面**：
   - `mobileBridge.config` 默认 `enabled: false`、`port: 38420`、`bindMode: 'loopback'`；
   - 支持三种绑定模式：`loopback`（`127.0.0.1`）、`tailscale`（自动探测本机 `100.64.0.0/10` 网卡 IP，未找到时报错提示不回退 `0.0.0.0`）、`lan`（`0.0.0.0`，UI 显式提示局域网防火墙风险）。
3. **两阶段设备配对与吊销（Schema v4）**：
   - 一次性 `pairCode`（32 字节随机 hex，有效期 5 分钟，使用一次或超时即失效），同时提供 6 位人工确认码辅助核对；
   - 配对接口 `POST /api/mobile/v1/pair` 按客户端 IP 做限流（每分钟最多 5 次失败尝试，超限返回 `429`）；
   - 配对成功签发 32 字节随机 `deviceToken`，数据库表 `mobile_devices` **仅保存 `SHA-256(deviceToken)` 哈希**，绝不明文落库；
   - 桌面端支持随时吊销单个设备或全部设备；未携带、无效或已吊销 Token 一律返回 `401`。
4. **严格最小权限白名单**：
   - 严禁注册任何密钥读写、Vault 路径/数据目录/Git/采集器/AI Provider 配置修改、`openPath`、`openExternal`、`relaunchApp` 或 Shell/CLI 执行路由；
   - 所有手写区与路线图写回必须携带 `expectedSha256` 乐观锁，冲突返回 `409 MARKDOWN_CONFLICT`（附最新内容与 SHA-256），绝不静默覆盖；
   - 所有 HTTP 响应强制设置 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、严格 CSP，禁止 `Access-Control-Allow-Origin: *`；请求体限制 `512 KiB`；错误与日志全部经 `sanitizeSensitiveText` / `sanitizeJsonValue` 脱敏。
5. **WS 鉴权禁止 Query String 传 Token**：
   - WebSocket `/ws/mobile/v1` 通过 `Authorization: Bearer <token>` 或 `Sec-WebSocket-Protocol` 子协议（`dailypulse.v1, dp-token.<base64url/hex>`）传递 Token，禁止在 URL query 中携带明文 Token；
   - 配对链接使用 URL fragment（`#pair=<pairCode>`）而非 query 参数，避免配对码泄露到代理/服务端访问日志。
6. **Schema v4 隔离与向后兼容**：
   - 在 `src/main/storage/migrations.ts` 追加 `version: 4`（`v4_mobile_devices`），严禁修改 v1/v2/v3 DDL；
   - 严禁创建任何 `.yml` / `.yaml` 配置文件；
   - `package.json` `"build.files"` 纳入 `out/mobile/**/*` 且满足既有 `app.asar` 8 MiB 上限与打包测试。

---

## 2. 数据表与配置设计

### 2.1 SQLite Schema v4（`src/main/storage/migrations.ts`）
```sql
CREATE TABLE IF NOT EXISTS mobile_devices (
  id             TEXT PRIMARY KEY,
  device_name    TEXT NOT NULL,
  token_hash     TEXT NOT NULL UNIQUE,
  created_at     TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  last_ip        TEXT,
  revoked_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_mobile_devices_token_hash ON mobile_devices(token_hash);
CREATE INDEX IF NOT EXISTS idx_mobile_devices_revoked ON mobile_devices(revoked_at);
```

### 2.2 配置类型（`src/shared/types/mobile.ts` 与 `settings.ts`）
- `MobileBindMode = 'loopback' | 'tailscale' | 'lan'`
- `MobileBridgeConfig`: `{ enabled: boolean; port: number; bindMode: MobileBindMode }`
- 默认值（`DEFAULT_APP_SETTINGS['mobileBridge.config']`）：`{ enabled: false, port: 38420, bindMode: 'loopback' }`
- `MobileDeviceRecord`, `MobileBridgeStatus`, `MobilePairingPayload`, `MobileWsEvent`

---

## 3. HTTP REST + WebSocket API 契约

基础前缀：`/api/mobile/v1`（除 `GET /health` 与 `POST /pair` 外均强制 `Authorization: Bearer <deviceToken>`）。

| 路由 | 说明 |
|---|---|
| `GET /api/mobile/v1/health` | 返回 `{ ok: true, app: 'DailyPulse', version }`（不泄露路径/用户名） |
| `POST /api/mobile/v1/pair` | 校验 `{ pairCode, deviceName }`，通过即作废 `pairCode` 并签发 `{ deviceId, deviceToken, deviceName }` |
| `POST /api/mobile/v1/logout` | 吊销当前请求的 `deviceToken` |
| `GET /api/mobile/v1/dashboard?date=YYYY-MM-DD` | 当日核心指标（随手记数、App 专注总时长与 Top 10、今日日报状态、定时任务下次执行时间） |
| `GET /api/mobile/v1/app-usage/daily?date=YYYY-MM-DD` | 当日 App 专注时长排行（脱敏，不含敏感窗口标题） |
| `GET /api/mobile/v1/notes?date=YYYY-MM-DD` | 获取当日随手记 |
| `POST /api/mobile/v1/notes` | 新增随手记，同时广播 `notes:changed` 到桌面端窗口与所有已连接手机 |
| `PATCH /api/mobile/v1/notes/:id` / `DELETE /api/mobile/v1/notes/:id` | 编辑或删除随手记并广播 `notes:changed` |
| `GET /api/mobile/v1/docs?kind=daily\|monthly` | 列出已有日报或月报日期列表 |
| `GET /api/mobile/v1/docs/:kind/:period` | 读取日报/月报双区内容与 `sha256` |
| `PUT /api/mobile/v1/docs/:kind/:period/user-zone` | 必须传 `expectedSha256`（除非显式 `force: true`）；冲突返回 `409` 及最新快照 |
| `GET /api/mobile/v1/roadmap` | 读取 `Plans/roadmap.md` 原文、结构化任务与 `sha256` |
| `PUT /api/mobile/v1/roadmap` | 保存 `Plans/roadmap.md`（必须带 `expectedSha256`，冲突返回 `409`） |
| `GET /api/mobile/v1/milestones?month=YYYY-MM` | 获取月度候选/已采纳里程碑 |
| `POST /api/mobile/v1/milestones/:id/adopt` / `dismiss` | 采纳或忽略里程碑 |
| `GET /api/mobile/v1/scheduler/jobs` / `runs?limit=20` | 查看定时任务与脱敏运行历史 |
| `POST /api/mobile/v1/collect/run` | 远程触发一次采集 |
| `POST /api/mobile/v1/pipeline/daily` / `monthly` | 异步触发生成日报/月报（返回 `202`，受并发锁保护，WS 推送 `pipeline:progress`） |
| `POST /api/mobile/v1/scheduler/jobs/:id/run` | 远程触发指定定时任务 |
| `POST /api/mobile/v1/vault-sync/sync-now` | 远程触发 Vault Git 同步 |
| `WS /ws/mobile/v1` | 实时推送 `pipeline:progress`、`scheduler:runUpdated`、`notes:changed`、`markdown:fileChanged`、`vaultSync:statusChanged` |

---

## 4. 模块清单

### 4.1 主进程与共享层
- `src/shared/types/mobile.ts`（新增）、`src/shared/types/settings.ts`、`src/shared/types/index.ts`
- `src/shared/constants/defaults.ts`
- `src/shared/ipc/channels.ts`、`src/shared/ipc/contract.ts`
- `src/main/storage/migrations.ts`（追加 v4）、`src/main/storage/repositories/mobile-devices.repo.ts`（新增）、`src/main/storage/index.ts`
- `src/main/mobile-bridge/auth.ts`（一次性配对码、IP 限流、Token 签发与校验）
- `src/main/mobile-bridge/ws.ts`（零依赖 RFC 6455 WebSocket 帧编解码与广播管理器）
- `src/main/mobile-bridge/routes.ts`（最小权限 REST API 路由与参数校验）
- `src/main/mobile-bridge/server.ts`（`MobileBridgeServer`：`node:http` + 静态 PWA 托管 + `/api/mobile/v1` + `/ws/mobile/v1` + 网卡 IP 探测 + 优雅关闭）
- `src/main/mobile-bridge/index.ts`
- `src/main/ipc/mobile-bridge.ipc.ts`、`src/main/ipc/settings.ipc.ts`、`src/main/ipc/index.ts`、`src/main/index.ts`
- `src/preload/index.ts`

### 4.2 移动端 PWA（`src/mobile/`）与桌面端配置 UI
- `src/mobile/index.html`、`src/mobile/manifest.webmanifest`、`src/mobile/sw.js`、`src/mobile/main.tsx`、`src/mobile/App.tsx`、`src/mobile/api.ts`、`src/mobile/styles.css`
- 4 个移动端 Tab：今日（Home + 悬浮速记 + 今日指标 + 远程触发日报进度条）、复盘（日报/月报安全 Markdown 渲染 + 手写区编辑与 409 冲突处理）、计划与成长（roadmap 勾选/新增 + 里程碑采纳/忽略）、遥控电脑（定时任务/历史/采集/同步/设备退出）+ 配对页（支持 `#pair=` 自动填充与手动输入）
- 打包构建配置：`vite.mobile.config.ts`（或集成进 `package.json` `build` 脚本产出 `out/mobile/`）与 `package.json` `"build.files"` 纳入 `out/mobile/**/*`
- `src/renderer/lib/qr-svg.ts`（纯 TS 本地 SVG 二维码生成，零外链）
- `src/renderer/components/MobileBridgeSettings.tsx`（新增）并集成至 `src/renderer/pages/SettingsPage.tsx`

### 4.3 单元测试与授权范围
- 新增：
  - `tests/unit/storage/mobile-devices.repo.test.ts`
  - `tests/unit/mobile-bridge/auth.test.ts`
  - `tests/unit/mobile-bridge/server.test.ts`
  - `tests/unit/ipc/mobile-bridge.ipc.test.ts`
- 授权同步更新存量断言：
  - `tests/unit/storage/wechat-imports.repo.test.ts`（保留 v1/v2/v3 断言，追加 v4 断言并将迁移总数改为 4）
  - `tests/unit/storage/database.test.ts`（如涉及默认配置全量断言）
  - `tests/unit/packaging/after-all-artifact-build.test.ts`（如涉及构建清单断言，仅允许合法适配 `out/mobile/`）
