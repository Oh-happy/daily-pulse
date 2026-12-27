import { useEffect, useState } from 'react';
import {
  Action,
  api,
  canLeave,
  Field,
  ipc,
  Num,
  Pick,
  Secret,
  Tabs,
  Toggle,
  useSpace
} from '../components/ui';
import { Source } from '../components/Source';
import { WeChatImportPanel } from '../components/WeChatImportPanel';
import Tracker from './Tracker';
function Paths({
  label,
  paths,
  set,
  file = false
}: {
  label: string;
  paths: string[];
  set: (s: string[]) => void;
  file?: boolean;
}) {
  return (
    <div>
      <Action
        run={async () => {
          const path = await ipc(
            file
              ? api.system.selectFile({
                  filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }]
                })
              : api.system.selectDirectory()
          );
          if (path && !paths.includes(path)) set([...paths, path]);
        }}
      >
        ＋ {label}
      </Action>
      {paths.map((p) => (
        <div key={p} className="row">
          <small className="grow">{p}</small>
          <button onClick={() => set(paths.filter((v) => v !== p))}>移除</button>
        </div>
      ))}
    </div>
  );
}
function parseList(raw: string): string[] {
  return raw
    .split(/[\n,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
function List({
  label,
  items,
  set
}: {
  label: string;
  items: string[];
  set: (a: string[]) => void;
}) {
  const [text, edit] = useState(items.join('\n'));
  useEffect(() => {
    if (JSON.stringify(parseList(text)) !== JSON.stringify(items)) {
      edit(items.join('\n'));
    }
  }, [items]);
  return (
    <label>
      {label} · 每行一个
      <textarea
        rows={2}
        value={text}
        onChange={(e) => {
          edit(e.target.value);
          set(parseList(e.target.value));
        }}
      />
    </label>
  );
}
const logs = { orca: 'Orca', claudeCode: 'Claude Code', codex: 'Codex', cursor: 'Cursor' };
function Local() {
  const { day, refresh } = useSpace();
  return (
    <>
      <Source title="Git 仓库" name="git" id="git">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · 仓库发现与作者过滤</summary>
              <ul>
                <li>
                  <strong>两种添加方式</strong>：① 点「添加仓库」单独添加某仓库目录；② 点「添加自动扫描父目录」选择统一存放代码的目录（如 <code>~/githubProjects</code>），配合「扫描深度（1–3 层）」自动发现其下全部 Git 仓库。
                </li>
                <li>
                  <strong>作者过滤</strong>：留空时优先按该仓库 <code>git config user.email</code> 匹配（若未配置邮箱则采集该仓库全部提交）；填写你的 Git 邮箱或用户名（每行一个）则只统计指定作者的提交。
                </li>
                <li>
                  <strong>合并提交</strong>：默认跳过 Merge Commit，按需开启「包含合并提交」。
                </li>
              </ul>
            </details>
            <Paths label="添加仓库" paths={c.repoPaths} set={(repoPaths) => p({ repoPaths })} />
            <Paths
              label="添加自动扫描父目录"
              paths={c.scanRootPaths}
              set={(scanRootPaths) => p({ scanRootPaths })}
            />
            <Num
              label="扫描深度（1–3 层）"
              max={3}
              value={c.maxScanDepth}
              set={(maxScanDepth) => p({ maxScanDepth })}
            />
            <List
              label="作者姓名或邮箱 · 留空使用 Git 邮箱"
              items={c.authorFilters}
              set={(authorFilters) => p({ authorFilters })}
            />
            <Toggle
              label="包含合并提交"
              value={c.includeMergeCommits}
              set={(includeMergeCommits) => p({ includeMergeCommits })}
            />
          </>
        )}
      </Source>
      <Source title="AI 助手会话" name="aiSessions" id="ai_sessions">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · Magpie、CC-Switch 与本地日志说明</summary>
              <ul>
                <li>
                  <strong>优先使用 Magpie</strong>：开启后会优先通过本机 Magpie 统计各模型的对话会话、Token 与花费；可执行路径留空将自动从系统 PATH 查找。
                </li>
                <li>
                  <strong>拉取对话片段</strong>：按「会话上限」与「每条字数上限」提取摘要上下文供 AI 生成日报。
                </li>
                <li>
                  <strong>CC-Switch 每日用量统计</strong>：仅以只读方式查询 <code>~/.cc-switch/cc-switch.db</code>（或自定义目录），绝不修改原数据库。
                </li>
                <li>
                  <strong>补充本地日志</strong>：下方各工具的「日志路径」留空即可自动扫描 Orca、Claude Code、Codex、Cursor 默认目录，仅在自定义日志位置时需填写。
                </li>
              </ul>
            </details>
            <Toggle
              label="优先使用 Magpie"
              value={c.useMagpie}
              set={(useMagpie) => p({ useMagpie })}
            />
            <Field
              label="Magpie 可执行路径（可选）"
              value={c.magpieBinaryPath}
              set={(magpieBinaryPath) => p({ magpieBinaryPath })}
            />
            <Toggle
              label="拉取对话片段"
              value={c.fetchTranscriptSnippets}
              set={(fetchTranscriptSnippets) => p({ fetchTranscriptSnippets })}
            />
            <div className="cols">
              <Num
                label="会话上限"
                value={c.maxSnippetSessions}
                min={0}
                max={100}
                set={(maxSnippetSessions) => p({ maxSnippetSessions })}
              />
              <Num
                label="每条字数上限"
                value={c.maxSnippetChars}
                max={100000}
                set={(maxSnippetChars) => p({ maxSnippetChars })}
              />
            </div>
            <Toggle
              label="读取 CC-Switch 每日用量统计（只读）"
              value={Boolean(c.ccSwitchUsageEnabled)}
              set={(ccSwitchUsageEnabled) => p({ ccSwitchUsageEnabled })}
            />
            {Boolean(c.ccSwitchUsageEnabled) && (
              <div className="row end">
                <Field
                  label="CC-Switch 数据库或目录路径（可选）"
                  hint="留空自动读取 ~/.cc-switch/cc-switch.db"
                  value={c.ccSwitchDbPath}
                  set={(ccSwitchDbPath) => p({ ccSwitchDbPath })}
                />
                <Action
                  run={async () => {
                    const selected = await ipc(
                      api.system.selectDirectory({ title: '选择 .cc-switch 目录' })
                    );
                    if (selected) p({ ccSwitchDbPath: selected });
                  }}
                >
                  选择目录
                </Action>
              </div>
            )}
            <Toggle
              label="补充本地日志"
              value={c.enableLocalLogFallback}
              set={(enableLocalLogFallback) => p({ enableLocalLogFallback })}
            />
            {(Object.keys(logs) as (keyof typeof logs)[]).map((k) => (
              <div className="row end" key={k}>
                <Toggle
                  label={logs[k]}
                  value={c.localSources[k]}
                  set={(b) => p({ localSources: { ...c.localSources, [k]: b } })}
                />
                <Field
                  label="日志路径"
                  hint="留空自动发现"
                  value={c.customLogPaths?.[k]}
                  set={(s) => p({ customLogPaths: { ...c.customLogPaths, [k]: s } })}
                />
              </div>
            ))}
          </>
        )}
      </Source>
      <Source title="本地随手记" name="quickNotes" id="quick_notes">
        {() => <small>将当日随手记纳入采集。</small>}
      </Source>
      <Source title="微信记录" name="wechat" id="wechat">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · 合规导出与隐私脱敏说明</summary>
              <ul>
                <li>
                  <strong>合规采集方式</strong>：仅读取你主动导出的本地目录，或在下方「微信记录快捷粘贴 / 拖拽导入」区手动导入文本，<strong>绝不读取微信加密数据库</strong>，也不进行自动化操作。
                </li>
                <li>
                  <strong>会话过滤</strong>：会话白名单留空表示不过滤；需要排除敏感聊天请填入「隐私忽略黑名单」（黑名单优先于白名单）。
                </li>
                <li>
                  <strong>隐私脱敏</strong>：默认开启内置 PII 脱敏，自动隐藏手机号、身份证号、银行卡号及常见 Token，也可补充自定义正则表达式。
                </li>
              </ul>
            </details>
            <small>
              仅合规读取你指定的本地微信导出目录或软件内粘贴/拖入记录；绝不触碰微信加密数据库或执行自动化控制。符号链接会自动跳过。
            </small>
            <Paths
              label="添加微信导出目录"
              paths={c.exportDirs}
              set={(exportDirs) => p({ exportDirs })}
            />
            <div className="cols">
              <List
                label="会话白名单（留空表示不过滤）"
                items={c.allowedChats}
                set={(allowedChats) => p({ allowedChats })}
              />
              <List
                label="隐私忽略黑名单（优先级高于白名单）"
                items={c.ignoredChats}
                set={(ignoredChats) => p({ ignoredChats })}
              />
            </div>
            <Toggle
              label="启用内置 PII 脱敏（手机号 / 身份证 / 银行卡 / Token）"
              value={c.redactBuiltInPii}
              set={(redactBuiltInPii) => p({ redactBuiltInPii })}
            />
            <List
              label="自定义脱敏正则表达式（最多 30 条，经防 ReDoS 校验）"
              items={c.redactPatterns}
              set={(redactPatterns) => p({ redactPatterns })}
            />
            <div className="cols">
              <Num
                label="每日汇总条目上限"
                min={10}
                max={1000}
                value={c.maxItemsPerDay}
                set={(maxItemsPerDay) => p({ maxItemsPerDay })}
              />
              <Num
                label="单文件大小上限（MiB）"
                min={1}
                max={50}
                value={Math.max(1, Math.round(c.maxFileSizeBytes / (1024 * 1024)))}
                set={(mib) => p({ maxFileSizeBytes: mib * 1024 * 1024 })}
              />
              <Num
                label="目录扫描深度（1–5 层）"
                min={1}
                max={5}
                value={c.maxScanDepth}
                set={(maxScanDepth) => p({ maxScanDepth })}
              />
            </div>
          </>
        )}
      </Source>
      <section>
        <h2>微信记录快捷粘贴 / 拖拽导入</h2>
        <WeChatImportPanel defaultDate={day} onImported={refresh} />
      </section>
    </>
  );
}
function External() {
  return (
    <>
      <small>密钥请单独保存。地址按普通配置存储，请勿在地址中附加账号密码或认证参数。</small>
      <Source title="企业微信（WeCom）" name="wecom" id="wecom">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · 群机器人 Webhook 与摘要拉取</summary>
              <ol>
                <li>
                  <strong>获取群机器人 Webhook</strong>：在企业微信群右上角点击「群设置 → 群机器人 → 添加机器人 → 复制 Webhook 地址」，粘贴完整地址（含 <code>?key=...</code>）或机器人 Key 到密钥框并点「保存密钥」。
                </li>
                <li>
                  <strong>推送日报 / 月报</strong>：按需开启每日或月度摘要推送开关；点击「保存并测试连接」会向该群发送一条真实测试消息以确认连通。
                </li>
                <li>
                  <strong>只读拉取（可选）</strong>：如需采集外部系统整理好的企微待办或日程摘要，可开启拉取开关并填写只读 <code>https://</code> 接口地址与可选认证头。
                </li>
              </ol>
            </details>
            <small>
              群机器人完整 Webhook URL（含 ?key=...）或机器人 Key 仅加密存于系统密钥库，绝不明文落盘。点击「保存并测试连接」会向群发送真实测试消息。
            </small>
            <div className="row">
              <Toggle
                label="推送每日总结摘要至企业微信群"
                value={c.webhookPushEnabled}
                set={(webhookPushEnabled) => p({ webhookPushEnabled })}
              />
              <Toggle
                label="推送月度成长大总结摘要至企业微信群（可选）"
                value={c.pushMonthlyDigest}
                set={(pushMonthlyDigest) => p({ pushMonthlyDigest })}
              />
            </div>
            <Secret
              name="群机器人 Webhook URL 或 Key"
              id={c.webhookSecretRef || 'wecom.webhookUrl'}
            />
            <Pick
              label="推送消息格式"
              options={{
                markdown: 'Markdown（推荐，上限 4096 字节）',
                text: '纯文本（上限 2048 字节）'
              }}
              value={c.pushFormat}
              set={(pushFormat) => p({ pushFormat })}
            />
            <Toggle
              label="拉取企业微信待办 / 日程摘要 Webhook（可选）"
              value={c.feedEnabled}
              set={(feedEnabled) => p({ feedEnabled })}
            />
            {c.feedEnabled && (
              <>
                <Field
                  masked
                  label="摘要拉取 Webhook URL（仅 https://，不含凭据）"
                  value={c.feedWebhookUrl}
                  set={(feedWebhookUrl) => p({ feedWebhookUrl })}
                />
                <Secret
                  name="拉取认证头（可选）"
                  id={c.feedAuthSecretRef || 'wecom.feedAuth'}
                />
              </>
            )}
            <Num
              label="请求超时（毫秒）"
              min={1000}
              max={60000}
              value={c.timeoutMs}
              set={(timeoutMs) => p({ timeoutMs })}
            />
          </>
        )}
      </Source>
      <Source title="飞书" name="feishu" id="feishu">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · 免建应用（推荐）与企业自建应用</summary>
              <p>
                <strong>1. 免建应用（推荐，企业员工无管理员权限首选）</strong>
              </p>
              <ul>
                <li>
                  <strong>CalDAV 同步整本飞书日历</strong>：请先在下方将认证方式切换为「免建应用」并开启「同步飞书日历」，再在飞书客户端打开「设置 → 日历 → CalDAV 同步 → 选择设备点生成」，将服务器地址（默认 <code>https://caldav.feishu.cn</code>）、用户名和生成的专用密码填入下方（密码走系统钥匙串加密）。
                </li>
                <li>
                  <strong>群自定义机器人推日报</strong>：新建一个仅自己的飞书群 →「群设置 → 群机器人 → 添加自定义机器人」→ 复制 Webhook URL 填入（若开启签名校验，请单独保存加签 Secret；免建应用模式下可按需添加多个额外群）。
                </li>
                <li>
                  <strong>本地导出目录</strong>：将飞书云文档或会议纪要导出为 <code>.md</code> / <code>.txt</code> 放入指定目录即可按日期采集。
                </li>
              </ul>
              <p>
                <strong>2. 企业自建应用</strong>
              </p>
              <p>
                仅当拥有飞书开放平台权限时使用：切换认证方式为「企业自建应用」，填写 <code>App ID</code> 并加密保存 <code>App Secret</code>，即可按需采集飞书日历、任务与云文档。
              </p>
            </details>
            <div className="cols">
              <Pick
                label="认证方式"
                options={{
                  no_app: '免建应用（CalDAV 日历 / 群机器人 / 本地导出）',
                  webhook_only: '仅群机器人推送（免建应用）',
                  app_credentials: '企业自建应用（需管理员权限）',
                  user_token: '开放平台用户令牌'
                }}
                value={c.authMode}
                set={(authMode) => p({ authMode })}
              />
              {c.authMode !== 'no_app' && (
                <Field label="开放平台地址" value={c.baseUrl} set={(baseUrl) => p({ baseUrl })} />
              )}
            </div>
            {c.authMode === 'no_app' && (
              <>
                <h3>CalDAV 日历（推荐）</h3>
                <Toggle label="同步飞书日历" value={c.caldavEnabled ?? false}
                  set={(caldavEnabled) => p({ caldavEnabled })} />
                {c.caldavEnabled && (
                  <>
                    <small>在飞书客户端：设置 → 日历 → CalDAV 同步 → 选择设备生成密码</small>
                    <Field label="CalDAV 服务器" value={c.caldavServerUrl ?? 'https://caldav.feishu.cn'}
                      set={(caldavServerUrl) => p({ caldavServerUrl })} />
                    <Field label="CalDAV 用户名" value={c.caldavUsername ?? ''}
                      set={(caldavUsername) => p({ caldavUsername })} />
                    <Secret name="CalDAV 专用密码" id={c.caldavPasswordRef || 'feishu.caldavPassword'} />
                  </>
                )}
                <h3>飞书文档 / 纪要</h3>
                <small>读取修改日期或文件名匹配当天的 .md 和 .txt 文件，最多 20 个目录。</small>
                <Paths label="添加本地导出目录" paths={c.localExportDirs ?? []}
                  set={(localExportDirs) => p({ localExportDirs })} />
                <h3>群机器人</h3>
              </>
            )}
            {c.authMode === 'app_credentials' && (
              <>
                <Field label="App ID" value={c.appId} set={(appId) => p({ appId })} />
                <Secret name="App Secret" id={c.appSecretRef} />
              </>
            )}
            {c.authMode === 'user_token' && <Secret name="User Token" id={c.userTokenRef} />}
            {c.authMode !== 'no_app' && c.authMode !== 'webhook_only' && (
              <>
                <Field
                  label="日历 ID"
                  value={c.calendarId}
                  set={(calendarId) => p({ calendarId })}
                />
                <div className="row">
                  <Toggle
                    label="日历"
                    value={c.collectCalendar}
                    set={(collectCalendar) => p({ collectCalendar })}
                  />
                  <Toggle
                    label="任务"
                    value={c.collectTasks}
                    set={(collectTasks) => p({ collectTasks })}
                  />
                  <Toggle
                    label="文档"
                    value={c.collectDocs}
                    set={(collectDocs) => p({ collectDocs })}
                  />
                </div>
              </>
            )}
            <Field
              masked
              label="群机器人 Webhook URL"
              value={c.webhookUrl}
              set={(webhookUrl) => p({ webhookUrl })}
            />
            <Secret name="Webhook 加签 Secret" id={c.webhookSecretRef || 'feishu.webhookSecret'} />
            {c.authMode === 'no_app' && (
              <>
                <small>仅主群使用加签密钥，额外群请使用无需签名的机器人。</small>
                {(c.extraWebhookUrls ?? []).map((url, index, urls) => (
                  <div key={index} className="row end">
                    <Field masked label={`额外 Webhook URL ${index + 1}`} value={url}
                      set={(next) => p({ extraWebhookUrls: urls.map((v, i) => i === index ? next : v) })} />
                    <button onClick={() => p({ extraWebhookUrls: urls.filter((_, i) => i !== index) })}>
                      删除
                    </button>
                  </div>
                ))}
                <button disabled={(c.extraWebhookUrls?.length ?? 0) >= 10}
                  onClick={() => p({ extraWebhookUrls: [...(c.extraWebhookUrls ?? []), ''] })}>
                  ＋ 添加额外群机器人
                </button>
              </>
            )}
            <Toggle
              label="推送日报摘要至群聊"
              value={c.pushDailyDigest}
              set={(pushDailyDigest) => p({ pushDailyDigest })}
            />
          </>
        )}
      </Source>
      <Source title="Notion" name="notion" id="notion">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · 3 步完成 Notion 集成配置</summary>
              <ol>
                <li>
                  访问 <code>https://www.notion.so/my-integrations</code> 新建 Internal Integration，复制 <code>ntn_...</code> / <code>secret_...</code> Token 填入下方「Integration Token」密钥框并点击「保存密钥」；
                </li>
                <li>
                  打开要采集或同步的 Notion 数据库页面，点击右上角 <code>···</code> → <code>Connections / Connect to</code> → 选择你刚创建的集成完成授权（未授权将无法读写该库）；
                </li>
                <li>
                  从浏览器地址栏复制 32 位 Database ID（如 <code>notion.so/xxx/&lt;32位ID&gt;?v=...</code> 中的 32 位字符），填入「读取 Database IDs」（每行一个）或「写入目标 Database ID」。
                </li>
              </ol>
            </details>
            <Secret name="Integration Token" id={c.tokenRef} />
            <List
              label="读取 Database IDs"
              items={c.databaseIds}
              set={(databaseIds) => p({ databaseIds })}
            />
            <Toggle
              label="同步日报到 Notion"
              value={c.syncDailySummary}
              set={(syncDailySummary) => p({ syncDailySummary })}
            />
            <Field
              label="写入目标 Database ID"
              value={c.syncDailyToDatabaseId}
              set={(syncDailyToDatabaseId) => p({ syncDailyToDatabaseId })}
            />
          </>
        )}
      </Source>
      <Source title="ICS 日历" name="ics" id="ics">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · 获取 Apple / Google / Outlook / 本地 .ics 链接</summary>
              <ul>
                <li>
                  <strong>Apple iCloud 日历</strong>：登录网页版 <code>icloud.com</code> 日历 → 点击目标日历旁的共享图标 → 勾选「公共日历」→ 复制 <code>webcal://</code> 链接（DailyPulse 已自动兼容 <code>webcal://</code>）。
                </li>
                <li>
                  <strong>Google 日历</strong>：打开「日历设置 → 集成日历」→ 复制「iCal 格式的私密地址」。
                </li>
                <li>
                  <strong>Outlook / 飞书 / 本地文件</strong>：粘贴远程 <code>.ics</code> 订阅 URL，或填写 <code>file:///绝对路径/calendar.ics</code> 读取本地导出的 <code>.ics</code> 文件。
                </li>
              </ul>
            </details>
            {c.feeds.map((f, i) => {
              const update = (part: Partial<typeof f>) =>
                p({ feeds: c.feeds.map((v, j) => (i === j ? { ...v, ...part } : v)) });
              return (
                <div key={f.id} className="row end">
                  <Field label="名称" value={f.name} set={(name) => update({ name })} />
                  <Field masked label=".ics URL" value={f.url} set={(url) => update({ url })} />
                  <Toggle label="订阅" value={f.enabled} set={(enabled) => update({ enabled })} />
                  <button onClick={() => p({ feeds: c.feeds.filter((v) => v.id !== f.id) })}>
                    删除
                  </button>
                </div>
              );
            })}
            <button
              onClick={() =>
                p({
                  feeds: [
                    ...c.feeds,
                    { id: crypto.randomUUID(), name: '新日历', url: '', enabled: true }
                  ]
                })
              }
            >
              ＋ 添加订阅
            </button>
            <Num
              label="超时（毫秒）"
              min={1000}
              max={120000}
              value={c.timeoutMs}
              set={(timeoutMs) => p({ timeoutMs })}
            />
          </>
        )}
      </Source>
      <Source title="待办" name="todo" id="todo">
        {(c, p) => (
          <>
            <details className="guide">
              <summary>📖 配置指南 · Markdown / Todoist / Webhook 3 种来源</summary>
              <ul>
                <li>
                  <strong>本地 Markdown 待办</strong>：点击「添加本地 Markdown 待办文件」，可直接选择本地 Vault 的 <code>Plans/roadmap.md</code> 或任意包含 <code>- [ ]</code> 的 <code>.md</code> 文件。
                </li>
                <li>
                  <strong>Todoist</strong>：登录 Todoist 网页端 →「设置 → 集成 → 开发者」复制 API Token，填入下方并点击「保存密钥」，同时开启 Todoist 开关。
                </li>
                <li>
                  <strong>自定义 Webhook</strong>：开启 JSON Webhook 后，填写返回待办 JSON 列表的只读接口地址与可选认证头。
                </li>
              </ul>
            </details>
            <Paths
              file
              label="添加本地 Markdown 待办文件"
              paths={c.markdownFiles}
              set={(markdownFiles) => p({ markdownFiles })}
            />
            <Toggle
              label="Todoist"
              value={c.todoistEnabled}
              set={(todoistEnabled) => p({ todoistEnabled })}
            />
            <Secret name="Todoist API Token" id={c.todoistTokenRef} />
            <Toggle
              label="JSON Webhook"
              value={c.webhookEnabled}
              set={(webhookEnabled) => p({ webhookEnabled })}
            />
            <Field
              masked
              label="Webhook URL"
              value={c.webhookUrl}
              set={(webhookUrl) => p({ webhookUrl })}
            />
            <Secret name="认证头（可选）" id={c.webhookAuthHeaderRef || 'todo.webhookAuthHeader'} />
          </>
        )}
      </Source>
    </>
  );
}
export default function Collectors() {
  const [tab, set] = useState(0);
  return (
    <>
      <h1>采集与追踪</h1>
      <Tabs
        items={['App 活动追踪', '本地采集', '外部连接器']}
        index={tab}
        set={(i) => {
          if (i !== tab && canLeave()) set(i);
        }}
      />
      {[<Tracker />, <Local />, <External />][tab]}
    </>
  );
}
