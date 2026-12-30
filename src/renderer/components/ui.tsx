import { createPortal } from 'react-dom';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useRef,
  type ReactNode,
  type DependencyList
} from 'react';
import type {
  AppSettingsMap,
  AppUsageReport,
  IpcResult,
  ScheduledJob,
  TrackerStatus,
  VaultStatus
} from '@shared/types';
import { Eye, EyeOff, LoaderCircle } from 'lucide-react';
import { ipc, IpcClientError } from '../lib/ipc-client';
export { ipc };
export const api = window.dailyPulse;
export const mod = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
export const today = () => new Date().toLocaleDateString('sv-SE');
export const stamp = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
    : '—';
export const notify = (message: string) =>
  window.dispatchEvent(new CustomEvent('notice', { detail: message }));
export function failure(e: unknown) {
  const messages: Record<string, string> = {
    FEISHU_WORKSPACE_NOT_CONFIGURED: '请在知识库与桌面中配置飞书基底',
    FEISHU_AUTH_FAILED: '飞书认证失败，请检查凭据',
    FEISHU_PERMISSION_DENIED: '请检查飞书应用权限与协作者设置',
    FEISHU_DOC_CONFLICT: '飞书文档已更新，请刷新后合并修改',
    FEISHU_API_ERROR: '飞书请求失败，请检查网络或稍后重试',
    VAULT_SYNC_UNAVAILABLE: 'Git 同步尚未就绪',
    VAULT_SYNC_IN_PROGRESS: '正在同步，请稍候',
    VAULT_SYNC_CONFLICT: '同步冲突，请查看知识库设置',
    VAULT_SYNC_FAILED: '同步失败，请查看知识库设置',
    VAULT_NOT_CONFIGURED: '请先选择知识库目录',
    SAFE_STORAGE_UNAVAILABLE: '无法加密，请先解锁系统钥匙串',
    DUAL_ZONE_INTEGRITY_ERROR: '文档区域标记损坏，请检查原文与 .dailypulse-backups 备份',
    AI_PROVIDER_UNAVAILABLE: '请在系统设置中检查 AI 引擎连接',
    DATA_LOCATION_INVALID: '所选应用数据目录无效或不可写',
    DATA_LOCATION_TARGET_EXISTS: '目标目录已存在数据库文件',
    DATA_LOCATION_BUSY: '正在迁移或切换数据目录，请稍候',
    DATA_LOCATION_VERIFY_FAILED: '数据库完整性校验未通过',
    INVALID_CRON_EXPRESSION: 'Cron 表达式无效',
    JOB_ALREADY_RUNNING: '任务正在执行'
  };
  if (e instanceof IpcClientError && e.code === 'DUAL_ZONE_INTEGRITY_ERROR' && e.message.includes('飞书')) return e.message;
  return (
    (e instanceof IpcClientError && messages[e.code]) ||
    '操作失败 · ' + (e instanceof Error ? e.message : String(e))
  );
}
export const report = (e: unknown) => {
  notify(failure(e));
};
export function useRead<T>(load: () => Promise<IpcResult<T>>, deps: DependencyList) {
  const [data, set] = useState<T>();
  useEffect(() => {
    let active = true;
    ipc(load())
      .then((d) => {
        if (active) set(d);
      })
      .catch((e) => {
        if (active) report(e);
      });
    return () => {
      active = false;
    };
  }, deps);
  return data;
}
export function useTick(ms: number) {
  const [time, set] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => set(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return time;
}
export interface WorkspaceValue {
  settings: AppSettingsMap;
  vault: VaultStatus;
  storageMode: import('@shared/types').StorageBackendMode;
  storageReady: boolean;
  tracker?: TrackerStatus;
  jobs: ScheduledJob[];
  version: number;
  refresh: () => void;
  go: (page: number) => void;
  openTodo?: (date?: string, index?: number) => void;
  openWorkdeskTodo?: (target: import('../lib/workdesk-tasks').WorkdeskTodoTarget) => void;
  openWeekly?: (week: string) => void;
  openDaily?: (date: string, query?: string) => void;
  openMonthly?: (month?: string, query?: string, section?: string) => void;
  openGoals?: (goalId?: string) => void;
  openMemo?: () => void;
  openChat: (target: import('./ReviewChatDrawer').ChatTarget) => void;
  openBrowser: (url: string) => void;
  choose: () => Promise<void>;
  day: string;
}
export const Workspace = createContext<WorkspaceValue>(null!);
export const useSpace = () => useContext(Workspace);
export function Action({
  run,
  children,
  disabled,
  className,
  title
}: {
  run: () => unknown;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
  title?: string;
}) {
  const [busy, set] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <button
      type="button"
      title={title}
      className={className}
      disabled={disabled || busy}
      aria-busy={busy}
      onClick={async () => {
        if (lock.current) return;
        lock.current = true;
        set(true);
        try {
          await run();
        } catch (e) {
          report(e);
        } finally {
          lock.current = false;
          if (mounted.current) set(false);
        }
      }}
    >
      {busy && <LoaderCircle className="animate-spin" />}
      {children}
    </button>
  );
}
export function Tabs({
  items,
  index,
  set
}: {
  items: string[];
  index: number;
  set: (n: number) => void;
}) {
  return (
    <div className="tabs">
      {items.map((s, i) => (
        <button key={s} aria-pressed={i === index} onClick={() => set(i)}>
          {s}
        </button>
      ))}
    </div>
  );
}
export function Toggle({
  label,
  value,
  set,
  disabled
}: {
  label: string;
  value: boolean;
  set: (b: boolean) => unknown;
  disabled?: boolean;
}) {
  return (
    <Action className="switch" disabled={disabled} run={() => set(!value)}>
      <i data-on={value} />
      {label}
    </Action>
  );
}
export function Field({
  label,
  value,
  set,
  hint,
  masked
}: {
  label: string;
  value?: string;
  set: (s: string) => void;
  hint?: string;
  masked?: boolean;
}) {
  const [revealed, setRevealed] = useState(false);
  if (!masked) {
    return (
      <label>
        {label}
        <input
          type="text"
          autoComplete="off"
          value={value ?? ''}
          placeholder={hint}
          onChange={(e) => set(e.target.value)}
        />
      </label>
    );
  }
  return (
    <label>
      {label}
      <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
        <input
          className="grow"
          type={revealed ? 'text' : 'password'}
          autoComplete="off"
          value={value ?? ''}
          placeholder={hint}
          onChange={(e) => set(e.target.value)}
        />
        <button
          type="button"
          title={revealed ? '隐藏内容' : '显示内容'}
          aria-label={revealed ? '隐藏内容' : '显示内容'}
          onClick={() => setRevealed((v) => !v)}
        >
          {revealed ? <EyeOff /> : <Eye />}
        </button>
      </div>
    </label>
  );
}
export function Num({
  label,
  value,
  min = 1,
  max = 86400,
  set
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  set: (n: number) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => set(e.target.valueAsNumber)}
        onBlur={() =>
          set(Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : min)
        }
      />
    </label>
  );
}
export function Pick<T extends string>({
  label,
  value,
  options,
  set
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  set: (v: T) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value as T)}>
        {Object.keys(options).map((k) => (
          <option key={k} value={k}>
            {options[k as T]}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Secret({ name, id }: { name: string; id: string }) {
  const [n, update] = useState(0);
  const [draft, setDraft] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const has = useRead(() => api.settings.hasSecret(id), [id, n]);
  const pending = draft.trim().length > 0;
  return (
    <div className="stack" style={{ gap: 6 }} data-dirty={pending}>
      <div className="row end">
        <label>
          <span className="row" style={{ gap: 6 }}>
            <span>{name}</span>
            <em>{has ? '已加密存储' : '未设置'}</em>
          </span>
          <input
            type="password"
            autoComplete="new-password"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={has ? '••••••••（已加密存储，留空保持不变）' : '输入密钥后点击保存密钥'}
          />
        </label>
        <Action
          className={pending ? 'primary' : undefined}
          disabled={!pending}
          run={async () => {
            if (!draft.trim()) return;
            await ipc(api.settings.setSecret(id, draft));
            if (mounted.current) {
              setDraft('');
              update((v) => v + 1);
            }
            notify('密钥已加密保存');
          }}
        >
          保存密钥
        </Action>
        {has && (
          <Action
            run={async () => {
              if (confirm('清除 ' + name + '？')) {
                await ipc(api.settings.deleteSecret(id));
                if (mounted.current) {
                  setDraft('');
                  update((v) => v + 1);
                }
                notify('密钥已清除');
              }
            }}
          >
            清除密钥
          </Action>
        )}
      </div>
      {pending && <small style={{ color: 'var(--accent)' }}>已输入，请点击保存密钥</small>}
    </div>
  );
}
function ActivityHours({ data }: { data: AppUsageReport }) {
  const hours = Array.from({ length: 24 }, (_, i) =>
    data.apps.reduce((sum, a) => sum + (a.hourlyDistribution[i] ?? 0), 0)
  );
  const peak = Math.max(1, ...hours);
  return (
    <div>
      <small>活跃时段 · 按本地时间累计</small>
      <svg
        role="img"
        aria-label="每小时活跃时长分布"
        viewBox="0 0 720 84"
        style={{ width: '100%', height: 'auto', color: 'var(--accent)' }}
      >
        {hours.map((sec, h) => {
          const height = Math.max(2, Math.round((sec * 58) / peak));
          return (
            <g key={h}>
              <rect
                x={h * 30 + 2}
                width={24}
                y={62 - height}
                height={height}
                rx={2}
                fill={sec ? 'currentColor' : 'var(--line)'}
              >
                <title>
                  {h} 时 · {Math.round(sec / 60)} 分钟
                </title>
              </rect>
              {h % 3 === 0 && (
                <text x={h * 30 + 2} y={80} fontSize={11} fill="var(--muted)">
                  {h}:00
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
export function Usage({ data, title }: { data?: AppUsageReport; title: string }) {
  return (
    <section>
      <div className="row">
        <h2>{title}</h2>
        <b>{((data?.totalActiveSec ?? 0) / 3600).toFixed(1)} 小时</b>
      </div>
      {!data?.apps.length && <small>暂无活动记录</small>}
      {data && data.totalActiveSec > 0 && <ActivityHours data={data} />}
      {data?.apps.slice(0, data.periodKey.length === 7 ? 10 : undefined).map((a) => (
        <div className="bar" key={a.appId}>
          <span className="truncate">{a.appName}</span>
          <progress max="100" value={a.percentage} />
          <small>
            {Math.round(a.totalDurationSec / 60)} 分 · {a.percentage.toFixed(1)}%
          </small>
        </div>
      ))}
    </section>
  );
}
export function canLeave() {
  return (
    !document.querySelector('[data-dirty=true]') || confirm('存在未保存的修改，确定放弃并离开？')
  );
}

export const syncLabels = {
  disabled: '未启用',
  unconfigured: '尚未关联',
  idle: '点击同步',
  syncing: '同步中…',
  synced: '知识库已同步',
  conflict: '同步冲突',
  error: '同步失败'
};
export function HeaderSlot({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' ? document.getElementById('dp-header-slot') : null
  );
  useEffect(() => {
    const el = document.getElementById('dp-header-slot');
    if (el !== host) setHost(el);
  }, [host]);
  if (!host) return <>{children}</>;
  return createPortal(children, host);
}

export function useSyncStatus(version: number, enabled = true) {
  const [status, set] = useState<import('@shared/types').VaultSyncStatus>();
  useEffect(() => {
    if (!enabled) return;
    let fresh = true;
    const off = api.vaultSync.onStatusChanged((s) => {
      fresh = false;
      set(s);
    });
    ipc(api.vaultSync.getStatus())
      .then((s) => {
        if (fresh) set(s);
      })
      .catch(report);
    return () => {
      fresh = false;
      off();
    };
  }, [version, enabled]);
  return status;
}
