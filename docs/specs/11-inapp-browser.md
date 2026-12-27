# Spec 11：DailyPulse 内置浏览器（支持飞书 / 微信 / 各类网页链接直接打开）

> **目标分支**：`liujianghao_daily_pulse_v1`  
> **核心目标**：在 DailyPulse 桌面端内置安全的多标签 Chromium 浏览器，让日报/月报、飞书云文档、随手记里的飞书/微信文章/各类 `https://` 链接都能在软件内直接打开、保持登录态并一键收入随手记，避免频繁切出软件，同时 100% 保持 Electron 沙箱与安全隔离。

---

## 1. 技术方案与安全红线

1. **使用 Electron `WebContentsView`（严禁使用 `<iframe>` 或削弱主窗口安全）**：
   - 飞书（`feishu.cn` / `larksuite.com`）与微信公众号文章（`mp.weixin.qq.com`）均设置 `X-Frame-Options` / `CSP frame-ancestors`，`<iframe>` 无法加载；
   - 主进程使用 Electron 33 原生 `WebContentsView` 承载网页内容，配置独立持久化分区 `partition: 'persist:inapp-browser'`（自动保留飞书/微信/GitHub 等登录 Cookie），且强制：
     - `sandbox: true`
     - `nodeIntegration: false`
     - `contextIsolation: true`
     - **不挂载任何 `preload` 脚本**（网页完全无法访问 `window.dailyPulse` 或任何 IPC）。
2. **严格 URL 协议白名单（纯函数可单测）**：
   - 导出纯函数 `validateBrowserUrl(raw: string): string`（放在 `src/main/browser/url-safety.ts`）：
     - 仅允许 `http:` 和 `https:`（用户输入裸域名如 `feishu.cn` 时前端可先补全 `https://` 再传入主进程校验）；
     - 严格拒绝 `javascript:`、`file:`、`data:`、`blob:`、`vbscript:`、`chrome:`、`devtools:`、`obsidian:` 等非 HTTP(S) 协议，超长 URL（> 4096 字符）或控制字符直接拒绝。
   - 在每个 `WebContentsView` 的 `webContents` 上绑定：
     - `will-navigate`：拦截任何非 `http:`/`https:` 跳转；
     - `setWindowOpenHandler`：对飞书/微信常见的 `target="_blank"` / `window.open` 弹窗，若为合法 `http:`/`https:` 则直接在内置浏览器内**新建标签页打开**（受最大标签数上限保护，如最多 8 个标签），绝不放任创建不受控新窗口。
3. **视图生命周期与遮挡保护**：
   - 仅当渲染端处于「内置浏览器」页面且**没有弹出模态层（如全局搜索 `⌘+K`）**时显示当前激活标签的 `WebContentsView` 并对齐视口坐标；
   - 切离「内置浏览器」页面、打开全局搜索弹窗或窗口隐藏时，立即将 `WebContentsView` 隐藏（`setVisible(false)` / 从视图树摘除或移出），避免原生视图遮挡任何 DOM 弹窗；
   - `mainWindow` 关闭或应用退出时销毁全部 `WebContentsView`，无内存/进程泄漏。

---

## 2. 功能与交互设计

### 2.1 主进程 `InAppBrowserManager`（`src/main/browser/`）
- `src/main/browser/url-safety.ts`：`validateBrowserUrl(raw)`、`normalizeUserUrl(raw)`（自动为无协议的合理域名补全 `https://` 并再校验）。
- `src/main/browser/manager.ts`：`InAppBrowserManager`
  - 管理多标签状态（最多 8 个标签，每个标签含 `{ id, url, title, loading, canGoBack, canGoForward, error }`）；
  - 方法：`openUrl(url, { newTab? })`、`activateTab(tabId)`、`closeTab(tabId)`、`navigate(tabId, url)`、`goBack(tabId)`、`goForward(tabId)`、`reload(tabId)`、`stop(tabId)`、`setBounds(bounds | null)`（传 `null` 或 `visible: false` 即隐藏）、`getState()`、`destroyAll()`；
  - 状态变化时通过 `IPC_CHANNELS.BROWSER_STATE_CHANGED` 推送给 `mainWindow`。

### 2.2 IPC 通道与 Preload（`src/shared/ipc/`、`src/main/ipc/browser.ipc.ts`、`src/preload/index.ts`）
- 新增通道（均经 `trackRegisteredChannel` + `wrapIpc` + 参数校验）：
  - `browser:getState`
  - `browser:openUrl`（`url: string, options?: { newTab?: boolean }`）
  - `browser:activateTab`（`tabId: string`）
  - `browser:closeTab`（`tabId: string`）
  - `browser:navigate`（`tabId: string, url: string`）
  - `browser:goBack` / `browser:goForward` / `browser:reload` / `browser:stop`（`tabId: string`）
  - `browser:capturePage`（`tabId: string, maxChars?: number` -> 返回 `{ url, title, excerpt, truncated }`：仅对合法 `http:`/`https:` 页面提取可读正文 `document.body?.innerText`，严格禁止读取 `cookie`/`localStorage`/`input[type=password]`，默认上限 6000 字符（最大 12000）并经 `sanitizeSensitiveText` 脱敏，供直接写入当日随手记参与每日/月度 AI 总结）
  - `browser:setBounds`（`bounds: { x: number; y: number; width: number; height: number; visible: boolean }`）
  - 推送事件：`browser:stateChanged`

### 2.3 桌面端 UI（`src/renderer/`）
1. **左侧导航新增「内置浏览器」页（`src/renderer/pages/BrowserPage.tsx` + `src/renderer/App.tsx`）**：
   - `Workspace` 上下文透出 `openBrowser(url: string)`：切到「内置浏览器」页并打开该 URL；
   - 顶部标签栏（显示标题、加载状态、关闭按钮、`+` 新建空白页）；
   - 工具栏：后退、前进、刷新/停止、可编辑地址栏（回车打开）、**「读正文入总结」**（调用 `browser:capturePage` 提取当前网页标题、链接与脱敏正文摘录并一键写入当日随手记，带 `#网页摘录` 标签，晚上生成每日总结与月报时 AI 会自动读取该正文内容参与总结）、**「仅存链接」**（只将 `[标题](URL)` 记入随手记）、**「系统浏览器打开」**（调用 `api.system.openExternal`）；
   - 无标签/空白页时展示常用快捷入口（飞书、飞书文档、微信公众平台、GitHub 等可一键点击打开）及「粘贴飞书/微信链接即可直接打开」提示；
   - 使用 `ResizeObserver` 测量下方容器矩形并通过 `api.browser.setBounds(...)` 同步 `WebContentsView` 位置；页面卸载或 `searchOpen` 为 `true` 时立即隐藏。
2. **全应用 HTTP(S) 链接直达内置浏览器**：
   - `src/renderer/components/Markdown.tsx`：点击 `http://` / `https://` 链接时优先调用 `space.openBrowser(token.href)`（非 HTTP(S) 如 `obsidian://` 仍走 `openExternal`）；
   - `src/renderer/components/FeishuDocEditor.tsx`：`CloudLink`（「在飞书中打开」/「在飞书多维表格中打开」）改为调用 `space.openBrowser(url)`（同时在内置浏览器工具栏里随时可点「系统浏览器打开」）；
   - `src/renderer/components/Notes.tsx`：随手记正文中的 `https?://...` 链接自动渲染为可点击链接（安全纯文本分段，零 `dangerouslySetInnerHTML`），点击直接在内置浏览器打开！

---

## 3. 工程红线与测试要求
1. 严禁修改既有 DB Schema v1-v4；严禁创建任何 `.yml`/`.yaml` 文件；严禁执行 `git commit` / `git push` / 切分支。
2. 新增单元测试：
   - `tests/unit/browser/url-safety.test.ts`：覆盖合法 `http`/`https`、裸域名补全、拦截 `javascript:`/`file:`/`data:`/`obsidian:`/控制字符/超长 URL、以及随手记正文 URL 安全分段解析；
   - `tests/unit/ipc/browser.ipc.test.ts`：覆盖 `browser:*` IPC 通道参数校验、非法协议拒绝、标签上限保护与销毁清理。
3. 完成后运行 `git diff --check`、`npm run typecheck`、`npm run test`、`npm run build` 并如实汇报改动清单与测试结果。
