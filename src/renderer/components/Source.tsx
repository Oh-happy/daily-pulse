import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { CollectorId, CollectorsConfig } from '@shared/types';
import { Action, api, failure, ipc, notify, Toggle, useSpace } from './ui';
import { RadarScan } from './LoadingIndicators';
// The collector handler merges partial sections. Sending unrelated tracker.enabled can resume a paused tracker.
let queue = Promise.resolve();
export function Source<K extends keyof CollectorsConfig>({
  name,
  id,
  title,
  children
}: {
  name: K;
  id: CollectorId;
  title: string;
  children: (
    data: CollectorsConfig[K],
    patch: (part: Partial<CollectorsConfig[K]>) => void
  ) => ReactNode;
}) {
  const { settings, refresh, tracker } = useSpace();
  const saved = settings['collectors.config'][name];
  const [committed, setCommitted] = useState<CollectorsConfig[K] | null>(null);
  const [changes, set] = useState<Partial<CollectorsConfig[K]>>({});
  const [result, feedback] = useState(''),
    [saving, busy] = useState(false);
  const [expanded, setExpanded] = useState(() => Boolean(saved?.enabled) || name === 'appTracker');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setCommitted(null);
  }, [saved]);
  const base = committed ?? saved;
  const data = { ...base, ...changes };
  function patch(part: Partial<CollectorsConfig[K]>) {
    feedback('');
    set((c) => ({ ...c, ...part }));
  }
  async function save() {
    if (mounted.current) busy(true);
    const pending = changes;
    const op = queue.then(async () => {
      if (Object.keys(pending).length) {
        const partial: { [P in keyof CollectorsConfig]?: Partial<CollectorsConfig[P]> } = {
          [name]: pending
        };
        const updated = await ipc(
          api.settings.updateSection('collectors.config', partial as CollectorsConfig)
        );
        if (mounted.current) {
          setCommitted(updated[name]);
          set({});
        }
      }
      refresh();
    });
    queue = op.catch(() => {});
    try {
      await op;
    } finally {
      if (mounted.current) busy(false);
    }
  }
  const dirty = Object.keys(changes).length > 0;
  return (
    <section className="source-card" data-dirty={dirty} data-enabled={data.enabled} data-expanded={expanded}>
      <div className="row source-card-head">
        <span className="source-dot" data-enabled={data.enabled} aria-hidden="true" />
        <h2 className="source-card-title">{title}</h2>
        {tracker && name === 'appTracker' && (
          <small className="source-status-inline">
            {tracker.running && <RadarScan size={14} active />}
            {tracker.running ? '追踪运行中' : tracker.paused ? '已暂停' : '未运行'} · 失败{' '}
            {tracker.failures} 次
          </small>
        )}
        <span className="grow" />
        {dirty && <em>未保存</em>}
        <button
          type="button"
          className="source-expand-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <>收起 <ChevronUp /></> : <>配置 <ChevronDown /></>}
        </button>
        <Toggle
          value={data.enabled}
          label={data.enabled ? '已启用' : '已关闭'}
          set={async (enabled) => {
            if (enabled) setExpanded(true);
            if (name === 'appTracker') {
              await ipc(api.appTracker.setEnabled(enabled));
              if (mounted.current) {
                setCommitted((prev) => (prev ? { ...prev, enabled } : null));
              }
              refresh();
            } else {
              feedback('');
              set((c) => ({ ...c, enabled }));
            }
          }}
        />
      </div>
      {expanded && (
        <div className="source-card-body stack">
          <fieldset disabled={saving}>{children(data, patch)}</fieldset>
          <div className="row">
            <Action
              className="primary"
              disabled={saving}
              run={async () => {
                await save();
                notify(title + ' 已保存');
              }}
            >
              保存配置
            </Action>
            <Action
              disabled={saving}
              run={async () => {
                if (mounted.current) feedback('正在测试…');
                try {
                  await save();
                  const r = await ipc(api.collectors.testConnection(id));
                  if (mounted.current) {
                    feedback(
                      (r.ok ? '连接成功 · ' : '未连接 · ') +
                        r.message +
                        (r.details && id === 'git' ? ' ' + JSON.stringify(r.details) : '')
                    );
                  }
                } catch (e) {
                  if (mounted.current) feedback(failure(e));
                }
              }}
            >
              保存并测试连接
            </Action>
            <small className="grow source-status-inline">
              {result === '正在测试…' && <RadarScan size={16} active />}
              {result}
            </small>
          </div>
        </div>
      )}
    </section>
  );
}
