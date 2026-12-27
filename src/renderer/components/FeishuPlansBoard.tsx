import { useState, useEffect } from 'react';
import type { FeishuPlanRecord, UpsertFeishuPlanInput } from '@shared/types';
import { tasks } from '../lib/roadmap';
import { Action, api, Field, ipc, notify, Pick, useRead, useSpace } from './ui';
import { CloudLink } from './FeishuDocEditor';

const states = { 待开始: '待开始', 进行中: '进行中', 已完成: '已完成' } as const;
function blank(): UpsertFeishuPlanInput {
  return {
    sourceId: crypto.randomUUID(),
    title: '',
    group: '本周待办',
    status: '待开始',
    priority: '中'
  };
}
function Plan({ item, refresh }: { item?: FeishuPlanRecord; refresh: () => void }) {
  const [draft, set] = useState<UpsertFeishuPlanInput>(() =>
    item ? { ...item, sourceId: item.sourceId || item.recordId } : blank()
  );
  const [editing, edit] = useState(!item);
  async function save(p: UpsertFeishuPlanInput) {
    const saved = await ipc(api.feishuWorkspace.upsertPlan(p));
    set(item ? saved : blank());
    edit(!item);
    refresh();
  }
  return editing ? (
    <section className="stack">
      <h2>{item ? '编辑计划' : '新增计划'}</h2>
      <div className="cols">
        <Field label="标题" value={draft.title} set={(title) => set({ ...draft, title })} />
        <Field label="分组" value={draft.group} set={(group) => set({ ...draft, group })} />
        <Pick
          label="状态"
          options={states}
          value={draft.status}
          set={(status) => set({ ...draft, status })}
        />
        <Pick
          label="优先级"
          options={{ 高: '高', 中: '中', 低: '低' }}
          value={draft.priority ?? '中'}
          set={(priority) => set({ ...draft, priority })}
        />
        <Field label="计划周期" value={draft.period} set={(period) => set({ ...draft, period })} />
        <Field label="备注" value={draft.notes} set={(notes) => set({ ...draft, notes })} />
      </div>
      <div className="row">
        <Action disabled={!draft.title.trim()} className="primary" run={() => save(draft)}>
          保存计划
        </Action>
        {item && (
          <button
            onClick={() => {
              set({ ...item, sourceId: item.sourceId || item.recordId });
              edit(false);
            }}
          >
            取消
          </button>
        )}
      </div>
    </section>
  ) : (
    <div className="entry">
      <div className="row">
        <b className="grow">{item?.title}</b>
        <em>{item?.priority}优先级</em>
        <small>{item?.period}</small>
        <Action
          title="切换状态"
          run={() =>
            save({
              ...draft,
              status:
                draft.status === '待开始'
                  ? '进行中'
                  : draft.status === '进行中'
                    ? '已完成'
                    : '待开始'
            })
          }
        >
          {draft.status} ↻
        </Action>
        <button onClick={() => edit(true)}>编辑</button>
        <Action
          run={async () => {
            if (item && confirm('确定从飞书删除这条计划？')) {
              await ipc(api.feishuWorkspace.deletePlan(item.recordId));
              refresh();
            }
          }}
        >
          删除
        </Action>
      </div>
      <small>{item?.notes}</small>
    </div>
  );
}

export function FeishuPlansBoard() {
  const { version, refresh } = useSpace();
  const plans = useRead(() => api.feishuWorkspace.listPlans(), [version]) ?? [];
  return (
    <>
      <Plan refresh={refresh} />
      {[...new Set(plans.map((p) => p.group))].map((g) => (
        <section key={g}>
          <h2>{g || '其他计划'}</h2>
          {plans
            .filter((p) => p.group === g)
            .map((p) => (
              <Plan item={p} refresh={refresh} key={JSON.stringify(p)} />
            ))}
        </section>
      ))}
    </>
  );
}
export function FeishuArchive() {
  const { version } = useSpace();
  const rows = useRead(() => api.feishuWorkspace.listMilestones(), [version]);
  return (
    <section>
      <h2>飞书成长里程碑 · {rows?.length ?? 0}</h2>
      {rows?.map((m) => (
        <div className="entry" key={m.recordId}>
          <small>
            {m.periodKey} · {m.category} · {m.status} {m.adoptedDate}
          </small>
          <h3>{m.title}</h3>
          <p>{m.description}</p>
        </div>
      ))}
    </section>
  );
}

// Keep identity across line shifts and inline renames without adding metadata to Markdown.
async function syncPlans(vault: string, content: string, previous?: string) {
  const before = tasks(previous ?? ''),
    after = tasks(content);
  const used = new Set<number>();
  const fingerprint = async (s: string) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))),
      (b) => b.toString(16).padStart(2, '0')
    ).join('');
  const identities = async (list: typeof before) => {
    const counts = new Map<string, number>();
    return Promise.all(
      list.map((t) => {
        const key = JSON.stringify([vault, t.group, t.name]);
        const n = counts.get(key) ?? 0;
        counts.set(key, n + 1);
        return fingerprint(key + n);
      })
    );
  };
  const old = await identities(before),
    keys = await identities(after);
  const oldIndices = new Map(old.map((key, i) => [key, i]));
  const matches = keys.map((k) => {
    const j = oldIndices.get(k) ?? -1;
    if (j >= 0) used.add(j);
    return j;
  });
  let failed = 0;
  for (const [i, t] of after.entries()) {
    let j = matches[i];
    if (j < 0 && before.length === after.length && !used.has(i)) j = i;
    const sourceId = j < 0 ? keys[i] : (localStorage.getItem('feishu.plan.' + old[j]) ?? old[j]);
    const stable = j < 0 ? (localStorage.getItem('feishu.plan.' + keys[i]) ?? sourceId) : sourceId;
    if (j >= 0 && old[j] !== keys[i]) {
      // A new task may later reuse the old title and must receive a different ID.
      localStorage.setItem('feishu.plan.' + old[j], crypto.randomUUID());
    }
    localStorage.setItem('feishu.plan.' + keys[i], stable);
    if (j >= 0 && old[j] === keys[i] && before[j].done === t.done) continue;
    try {
      await ipc(
        api.feishuWorkspace.upsertPlan({
          sourceId: stable,
          title: t.displayName,
          group: t.group,
          status: t.done ? '已完成' : '待开始',
          period: t.dueDate
        })
      );
    } catch {
      failed++;
    }
  }
  if (failed) notify('本地计划已保留，' + failed + ' 条飞书同步失败，请检查多维表格配置');
  else if (previous === undefined) notify('全部计划已同步');
}
let pending = Promise.resolve();
function enqueue(vault: string, content: string, previous?: string) {
  pending = pending
    .then(() => syncPlans(vault, content, previous))
    .catch(() => {
      notify('本地计划已保留，飞书同步失败');
    });
  return pending;
}
export function HybridPlanSync() {
  const { vault } = useSpace();
  useEffect(() => {
    if (!vault.vaultPath) return;
    return api.markdown.onRoadmapSaved((before, after) => {
      void enqueue(vault.vaultPath!, after, before);
    });
  }, [vault.vaultPath]);
  return null;
}
export function TableToolbar({ archive }: { archive: boolean }) {
  const { version, storageMode, refresh, vault, settings } = useSpace();
  const status = useRead(api.feishuWorkspace.getStatus, [version]);
  const c = settings['vault.config'].feishuBase;
  const table = archive ? c?.milestonesTableId : c?.plansTableId;
  const url = status?.feishuBitableUrl;
  return (
    <div className="row">
      {storageMode === 'hybrid' ? (
        <>
          <small>本地优先，{archive ? '采纳时' : '看板保存后'}同步飞书</small>
          {!archive && (
            <Action
              run={async () => {
                const file = await ipc(api.markdown.readRawFile('Plans/roadmap.md'));
                if (file) await enqueue(vault.vaultPath!, file.content);
              }}
            >
              同步全部计划至飞书
            </Action>
          )}
        </>
      ) : (
        <button onClick={refresh}>刷新飞书数据</button>
      )}
      <CloudLink
        table
        url={
          url && table && /^[\w-]{1,128}$/.test(table)
            ? url + '?table=' + encodeURIComponent(table)
            : url
        }
      />
    </div>
  );
}
