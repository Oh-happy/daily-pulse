import { useEffect, useRef, useState } from 'react';
import type { AppTrackerConfig, DiscoveredApp, TitleRedactionRule } from '@shared/types';
import { DEFAULT_APP_TRACKER_CONFIG } from '@shared/constants/defaults';
import {
  Action,
  api,
  Field,
  ipc,
  Num,
  Pick,
  Toggle,
  Usage,
  useRead,
  useSpace,
  useTick
} from '../components/ui';
import { validPattern } from '../lib/redaction-preview';
import { Source } from '../components/Source';
type Props = { c: AppTrackerConfig; patch: (p: Partial<AppTrackerConfig>) => void };
const DEFAULT_IGNORED_SET = new Set(
  DEFAULT_APP_TRACKER_CONFIG.ignoredApps.map((id) => id.toLowerCase())
);
function Privacy({ c, patch }: Props) {
  const [raw, input] = useState('浏览器 · user@example.com'),
    [result, set] = useState(''),
    [loading, setLoading] = useState(false);
  const reqSeq = useRef(0);
  useEffect(() => {
    let active = true;
    const currentSeq = ++reqSeq.current;
    if (c.windowTitleMode === 'app_only') {
      set('');
      setLoading(false);
      return () => {
        active = false;
      };
    }
    setLoading(true);
    const timer = setTimeout(() => {
      void ipc(
        api.appTracker.previewRedaction({
          title: raw,
          rules: c.redactionRules,
          privacyMode: c.windowTitleMode
        })
      )
        .then((next) => {
          if (active && currentSeq === reqSeq.current) {
            set(next);
            setLoading(false);
          }
        })
        .catch(() => {
          if (active && currentSeq === reqSeq.current) {
            set('预览失败，请检查规则');
            setLoading(false);
          }
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [raw, c.windowTitleMode, c.redactionRules]);
  const rules = c.redactionRules;
  function update(index: number, change: Partial<TitleRedactionRule>) {
    patch({ redactionRules: rules.map((r, i) => (i === index ? { ...r, ...change } : r)) });
  }
  return (
    <>
      <Pick
        label="窗口标题隐私"
        value={c.windowTitleMode}
        options={{
          app_only: '仅记录 App 名称 · 最高隐私',
          redacted: '脱敏后记录窗口标题 · 推荐',
          full: '记录完整窗口标题'
        }}
        set={(windowTitleMode) => patch({ windowTitleMode })}
      />
      {rules.map((r, i) => {
        const isValid = validPattern(r.pattern);
        return (
          <div className="row end" key={r.id}>
            <Field label="规则名" value={r.name} set={(name) => update(i, { name })} />
            <div className={isValid ? 'grow' : 'grow warn'} style={{ borderRadius: 9 }}>
              <Field
                label={isValid ? '正则表达式' : '正则表达式（无效或有回溯风险）'}
                value={r.pattern}
                set={(pattern) => update(i, { pattern })}
              />
            </div>
            <Field
              label="替换文本"
              value={r.replacement}
              set={(replacement) => update(i, { replacement })}
            />
            <Toggle label="启用" value={r.enabled} set={(enabled) => update(i, { enabled })} />
            <button onClick={() => patch({ redactionRules: rules.filter((_, j) => i !== j) })}>
              删除
            </button>
          </div>
        );
      })}
      <button
        onClick={() =>
          patch({
            redactionRules: [
              ...rules,
              {
                id: crypto.randomUUID(),
                name: '自定义',
                pattern: '',
                replacement: '[REDACTED]',
                enabled: true
              }
            ]
          })
        }
      >
        ＋ 添加规则
      </button>
      <Field label="实时脱敏试测 · 仅在本机预览" value={raw} set={input} />
      <div className="notice">
        {c.windowTitleMode === 'app_only'
          ? '仅记录 App 名称（不记录窗口标题）'
          : loading
            ? '脱敏预览中…'
            : result || '（脱敏结果为空）'}
      </div>
    </>
  );
}
function Scanner({ c, patch }: Props) {
  const [apps, set] = useState<DiscoveredApp[]>(),
    [query, search] = useState(''),
    [source, filter] = useState('all'),
    [custom, input] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const trackedSet = new Set(c.trackedApps.map((item) => item.toLowerCase()));
  const ignoredSet = new Set(c.ignoredApps.map((item) => item.toLowerCase()));
  function move(raw: string, to?: 'trackedApps' | 'ignoredApps') {
    const id = raw.trim().toLowerCase();
    if (!id) return;
    const without = (items: string[]) => items.filter((item) => item.toLowerCase() !== id);
    const next = { trackedApps: without(c.trackedApps), ignoredApps: without(c.ignoredApps) };
    if (to) next[to].push(id);
    patch(next);
  }
  return (
    <>
      <Pick
        label="追踪范围"
        value={c.trackingMode}
        options={{
          all_except_blacklist: '追踪全部 App（排除黑名单）',
          whitelist_only: '仅追踪关注白名单'
        }}
        set={(trackingMode) => patch({ trackingMode })}
      />
      {(['trackedApps', 'ignoredApps'] as const).map((k) => (
        <div key={k}>
          <h3>{k === 'trackedApps' ? '关注白名单' : '隐私黑名单 · 优先排除'}</h3>
          <div className="row">
            {!c[k].length && <small>暂未添加</small>}
            {c[k].map((id) => (
              <button key={id} onClick={() => move(id)}>
                {k === 'ignoredApps' && DEFAULT_IGNORED_SET.has(id.toLowerCase()) ? '内置 · ' : ''}
                {id} ×
              </button>
            ))}
          </div>
        </div>
      ))}
      <div className="row">
        <input
          className="grow"
          placeholder="手动补充 App ID"
          value={custom}
          onChange={(e) => input(e.target.value)}
        />
        <button
          onClick={() => {
            move(custom, 'trackedApps');
            input('');
          }}
        >
          加入白名单
        </button>
        <button
          onClick={() => {
            move(custom, 'ignoredApps');
            input('');
          }}
        >
          加入黑名单
        </button>
      </div>
      <div className="row">
        <Action
          run={async () => {
            const scanned = await ipc(api.appTracker.scanApps());
            if (mounted.current) set(scanned);
          }}
        >
          扫描已安装与运行中 App
        </Action>
        <input
          className="grow"
          placeholder="搜索名称或 App ID"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <select value={source} onChange={(e) => filter(e.target.value)}>
          <option value="all">全部来源</option>
          <option value="running">运行中</option>
          <option value="installed">已安装</option>
        </select>
      </div>
      {apps && (
        <div className="preview">
          <small>发现 {apps.length} 个应用</small>
          {apps
            .filter(
              (a) =>
                (a.source === 'both' || source === 'all' || source === a.source) &&
                (a.appName + a.appId).toLowerCase().includes(query.toLowerCase())
            )
            .map((a) => {
              const normId = a.appId.toLowerCase();
              const isTracked = trackedSet.has(normId);
              const isIgnored = ignoredSet.has(normId);
              return (
                <div className="row entry" key={a.appId}>
                  <div className="grow">
                    {a.appName}
                    <small>{a.appId}</small>
                  </div>
                  <em>
                    {{ running: '运行中', installed: '已安装', both: '已安装 · 运行中' }[a.source]}
                  </em>
                  {isTracked && <em>已关注</em>}
                  {isIgnored && <em>已忽略</em>}
                  <button aria-pressed={isTracked} onClick={() => move(a.appId, 'trackedApps')}>
                    白名单
                  </button>
                  <button aria-pressed={isIgnored} onClick={() => move(a.appId, 'ignoredApps')}>
                    黑名单
                  </button>
                  <button disabled={!isTracked && !isIgnored} onClick={() => move(a.appId)}>
                    移除
                  </button>
                </div>
              );
            })}
        </div>
      )}
    </>
  );
}
export default function Tracker() {
  const { day, version } = useSpace(),
    time = useTick(15000);
  const [n, recheck] = useState(0);
  const permission = useRead(api.appTracker.checkPermission, [n, version]);
  const stats = useRead(() => api.appTracker.getDailyStats(day), [time, day, version]);
  return (
    <>
      <Source name="appTracker" title="电脑 App 活动追踪" id="app_tracker">
        {(c, patch) => (
          <>
            <div className={permission?.needsAccessibility ? 'notice warn row' : 'notice row'}>
              <span className="grow">
                {permission?.granted
                  ? '已取得追踪权限'
                  : permission?.needsAccessibility
                    ? permission.guide ||
                      '打开「系统设置 → 隐私与安全性 → 辅助功能」，启用 DailyPulse（开发时为 Electron），再返回检测。'
                    : permission?.guide || '正在检查平台权限…'}
              </span>
              <Action run={() => recheck((v) => v + 1)}>重新检测权限</Action>
            </div>
            <div className="cols">
              <Num
                label="采样间隔（5–300 秒）"
                min={5}
                max={300}
                value={c.samplingIntervalSec}
                set={(samplingIntervalSec) => patch({ samplingIntervalSec })}
              />
              <Num
                label="空闲忽略阈值（秒）"
                value={c.idleThresholdSec}
                set={(idleThresholdSec) => patch({ idleThresholdSec })}
              />
            </div>
            <Scanner c={c} patch={patch} />
            <Privacy c={c} patch={patch} />
          </>
        )}
      </Source>
      <Usage title="今日专注排行" data={stats} />
    </>
  );
}
