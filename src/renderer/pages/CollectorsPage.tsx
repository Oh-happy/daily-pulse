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
            <div className="cols">
              <Pick
                label="认证方式"
                options={{
                  app_credentials: '应用凭据',
                  user_token: '用户令牌',
                  webhook_only: '仅 Webhook'
                }}
                value={c.authMode}
                set={(authMode) => p({ authMode })}
              />
              <Field label="开放平台地址" value={c.baseUrl} set={(baseUrl) => p({ baseUrl })} />
            </div>
            {c.authMode === 'app_credentials' && (
              <>
                <Field label="App ID" value={c.appId} set={(appId) => p({ appId })} />
                <Secret name="App Secret" id={c.appSecretRef} />
              </>
            )}
            {c.authMode === 'user_token' && <Secret name="User Token" id={c.userTokenRef} />}
            {c.authMode !== 'webhook_only' && (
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
