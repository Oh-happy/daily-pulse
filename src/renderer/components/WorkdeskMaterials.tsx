import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Clipboard, Download, FileText, LockKeyhole, Pencil, Settings2, Search, Sparkles } from 'lucide-react';
import {
  MAX_WORKDESK_EDIT_DESCRIPTION, MAX_WORKDESK_EDIT_TITLE, MAX_WORKDESK_FACTS, MAX_WORKDESK_SUPPLEMENT,
  workdeskFactLine, workdeskSelectionSnapshot, workdeskSupplementFact, type WorkdeskGenerationConsent
} from '@shared/workdesk-consent';
import { MATERIAL_POLICY_SOURCES, MATERIAL_POLICY_DEFINITIONS, isAiMaterialPolicySource, isAiMaterialProjectId, isAiMaterialSessionId, type MaterialAudience, type MaterialPermission, type MaterialPolicySource } from '@shared/material-policy';
import type { WorkdeskMaterialItem, WorkdeskMaterialsInput, WorkdeskMaterialsPreview, WorkdeskMaterialWorkStatus } from '@shared/types/workdesk';
import type { ReportMaterialOrganization } from '@shared/types/pipeline';
import { weekDates, type ReviewScope } from '../lib/review-periods';
import { CollectedEvidenceButton, captureLabels } from './CollectedEvidence';
import { DetailDialog } from './DetailDialog';
import { MaterialPermissions } from './MaterialPermissions';
import { WorkdeskOutcomeDraftButton } from './OutcomeManager';
import { Action, api, failure, ipc, notify, useSpace } from './ui';
import '../styles/workdesk-materials.css';

const labels = { outcome: '成果', completed: '已完成任务', follow_up: '待跟进' } as const;
type Audience = WorkdeskMaterialsInput['audience'];
type MaterialEdit = NonNullable<WorkdeskGenerationConsent['edits']>[number];
type DateBounds = { fromDate: string; toDate: string };
const groups = [
  ['outcome', '已记录的工作成果'],
  ['completed', '已完成的工作待办'],
  ['meeting', '会议与日程'],
  ['git', 'Git 代码提交'],
  ['feishu', '飞书工作记录'],
  ['note', '随手记']
] as const;
type MaterialSource = MaterialPolicySource | (typeof groups)[number][0];
const groupLabels = {
  ...Object.fromEntries(MATERIAL_POLICY_SOURCES.map(source => [source, MATERIAL_POLICY_DEFINITIONS[source].label])),
  ...Object.fromEntries(groups)
} as Record<MaterialSource, string>;
const aiStatusLabels: Record<WorkdeskMaterialWorkStatus, string> = {
  discussion: '需求讨论', requested: '已提出需求', implemented_unverified: '会话称已实现 · 待核验',
  user_confirmed: '用户已确认', future: '后续计划', learning: '学习记录'
};
const sourceOrder = [...new Set<MaterialSource>([...groups.map(([source]) => source), ...MATERIAL_POLICY_SOURCES])];
type MaterialFilter = 'all' | 'selected' | 'confirm' | 'excluded';
const filterLabels: Record<MaterialFilter, string> = {
  all: '全部', selected: '已选择', confirm: '待确认', excluded: '已排除'
};
const oldCandidatePrefixes = [
  ['已完成待办 · ', 'completed'], ['会议日程 · ', 'meeting'], ['Git 提交 · ', 'git'],
  ['飞书记录 · ', 'feishu'], ['随手记 · ', 'note']
] as const;

export function materialSource(item: WorkdeskMaterialItem, approved: boolean): MaterialSource {
  if (item.policySource && Object.hasOwn(groupLabels, item.policySource)) return item.policySource;
  if (item.source && Object.hasOwn(groupLabels, item.source)) return item.source;
  if (item.kind === 'completed') return 'completed';
  if (!approved) {
    return oldCandidatePrefixes.find(([prefix]) => item.title.startsWith(prefix))?.[1] ?? 'outcome';
  }
  return 'outcome';
}

export function generationMaterialRows(data: WorkdeskMaterialsPreview) {
  const seen = new Set((data.blocked ?? []).map(item => item.id));
  return [data.items, data.candidates ?? []].flatMap((items, index) => items.flatMap(item => {
    if (seen.has(item.id) || item.permission === 'deny') return [];
    seen.add(item.id);
    const approved = index === 0;
    const permission = item.permission ?? (approved ? 'auto_select' : 'confirm_each_time');
    return [{ item, approved, permission, source: materialSource(item, approved) }];
  }));
}

export function generationMaterialSelection(
  data: WorkdeskMaterialsPreview, selectedIds: ReadonlySet<string>, drafts: ReadonlyMap<string, MaterialEdit>,
  bounds: DateBounds, supplementText: string, audience: MaterialAudience = 'work'
) {
  const originals = generationMaterialRows(data).map(row => row.item).filter(item => selectedIds.has(item.id));
  const edits: MaterialEdit[] = [];
  const facts = originals.map(item => {
    const draft = drafts.get(item.id);
    if (!draft) return item;
    const title = draft.title.trim();
    const description = draft.description?.trim() || undefined;
    if (title === item.title && description === (item.description || undefined)) return item;
    edits.push({ id: item.id, title, description });
    return { ...item, title, description };
  });
  const supplement = supplementText.trim();
  if (supplement) facts.push(workdeskSupplementFact(bounds.fromDate, bounds.toDate, supplement));
  const snapshot = workdeskSelectionSnapshot(originals);
  const lines = facts.map(workdeskFactLine);
  const budget = lines.reduce((n, line) => n + line.length + 1, 0);
  const oversized = budget > MAX_WORKDESK_FACTS || originals.length > 500 || snapshot.length > 300_000;
  return {
    count: facts.length,
    preview: lines.join('\n'),
    oversized,
    consent: !data.workspaceId || !facts.length || oversized || edits.some(edit => !edit.title)
      ? undefined
      : {
          workspaceId: data.workspaceId, ...bounds, audience, ids: originals.map(item => item.id),
          snapshot, ...(data.policyRevision === undefined ? {} : { policyRevision: data.policyRevision }),
          ...(data.contentRevision ? { contentRevision: data.contentRevision } : {}),
          ...(edits.length ? { edits } : {}), ...(supplement ? { supplement } : {})
        } satisfies WorkdeskGenerationConsent
  };
}

type MaterialRows = ReturnType<typeof generationMaterialRows>;
export function initialMaterialSelection(rows: MaterialRows): Set<string> {
  return new Set(rows.filter(row => row.permission === 'auto_select').map(row => row.item.id));
}

export function reconcileMaterialSelection(selected: ReadonlySet<string>, previous: MaterialRows, next: MaterialRows) {
  const oldById = new Map(previous.map(row => [row.item.id, row]));
  const nextById = new Map(next.map(row => [row.item.id, row]));
  const ids = new Set<string>();
  let removed = 0;
  for (const id of selected) {
    const old = oldById.get(id);
    const current = nextById.get(id);
    if (!old || !current || workdeskSelectionSnapshot([old.item]) !== workdeskSelectionSnapshot([current.item]) ||
      (old.permission === 'auto_select' && current.permission === 'confirm_each_time')) {
      removed++;
    } else ids.add(id);
  }
  return { ids, removed };
}

export function filterMaterialRows(rows: MaterialRows, filter: MaterialFilter, query: string,
  source: MaterialSource | '', selected: ReadonlySet<string>, excluded: ReadonlySet<string>,
  drafts: ReadonlyMap<string, MaterialEdit>) {
  const tokens = query.normalize('NFKC').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return rows.filter(({ item, permission, source: rowSource }) => {
    if (source && source !== rowSource) return false;
    if (filter === 'excluded' ? !excluded.has(item.id) : excluded.has(item.id)) return false;
    if (filter === 'selected' && !selected.has(item.id)) return false;
    if (filter === 'confirm' && (permission !== 'confirm_each_time' || selected.has(item.id))) return false;
    if (!tokens.length) return true;
    const draft = drafts.get(item.id);
    const searchable = [draft?.title ?? item.title, draft ? draft.description : item.description,
      groupLabels[rowSource], item.date, item.projectLabel, item.categoryLabel,
      item.workStatus && aiStatusLabels[item.workStatus]].filter(Boolean).join(' ').normalize('NFKC').toLocaleLowerCase();
    return tokens.every(token => searchable.includes(token));
  });
}

// Character-class heuristic, intentionally separate from the true provider usage.
export function estimateMaterialTokens(text: string) {
  if (!text.trim()) return 0;
  const chars = Array.from(text);
  const nonAscii = chars.filter(c => c.charCodeAt(0) > 127).length;
  return Math.ceil((chars.length - nonAscii) / 4 + nonAscii * 1.3);
}

export function materialsBounds(day: string, scope: ReviewScope, quarter = '') {
  if (scope === 'day') return { fromDate: day, toDate: day };
  if (scope === 'week') {
    const dates = weekDates(day);
    return { fromDate: dates[0], toDate: dates[6] };
  }
  const year = Number(day.slice(0, 4));
  if (scope === 'year' && !quarter) return { fromDate: `${year}-01-01`, toDate: `${year}-12-31` };
  const endMonth = scope === 'year' ? Number(quarter) * 3 : Number(day.slice(5, 7));
  const startMonth = scope === 'year' ? endMonth - 2 : endMonth;
  const month = (value: number) => String(value).padStart(2, '0');
  const endDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
  return { fromDate: `${year}-${month(startMonth)}-01`, toDate: `${year}-${month(endMonth)}-${endDay}` };
}

function saveDownload(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try { link.click(); }
  finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000); }
}

export function WorkdeskMaterialsButton({ day, scope, mode }: {
  day: string; scope: ReviewScope; mode?: 'personal_review' | 'work_report';
}) {
  const [open, setOpen] = useState(false);
  if (!api.workdesk) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)}><FileText />查看素材</button>
    {open && <WorkdeskMaterialsDialog key={day + scope + mode} day={day} scope={scope}
      initialAudience={mode === 'work_report' || scope === 'year' ? 'work' : 'local'}
      close={() => setOpen(false)} />}
  </>;
}

type DialogProps = {
  day: string; scope: ReviewScope; initialAudience: Audience; close: () => void;
  generationLabel?: string;
  fixedQuarter?: string;
  onChangePeriod?: (date: string) => void;
  onOrganize?: (consent: WorkdeskGenerationConsent) => Promise<ReportMaterialOrganization>;
  onGenerate?: (consent: WorkdeskGenerationConsent) => Promise<void> | void;
};
function CaptureOverview({ data }: { data: WorkdeskMaterialsPreview }) {
  const captures = data.captures ?? [];
  const total = captures.reduce((n, row) => n + row.count, 0);
  const internal = captures.reduce((n, row) => n + row.internal, 0);
  const sources = [...new Set(captures.map(row => row.source))];
  if (!total) return null;
  return <section>
    <h3>本地采集 · {total} 条</h3>
    <p>展开来源查看当天记录。切换到个人复盘或工作汇报可查看筛选后的候选。</p>
    {internal > 0 && <small>其中 {internal} 条为智能拆分调用，已从复盘候选中过滤。</small>}
    {sources.map(source => {
      const days = captures.filter(row => row.source === source);
      return <details className="workdesk-material" key={source}>
        <summary>{captureLabels[source] ?? source} · {days.reduce((n, row) => n + row.count, 0)} 条</summary>
        <div className="row">{days.map(row => <CollectedEvidenceButton key={row.day} day={row.day}
          workspaceId={data.workspaceId} collector={source} label={row.day + ' · ' + row.count + ' 条'} />)}</div>
      </details>;
    })}
  </section>;
}

function ReportOverview({ data }: { data: WorkdeskMaterialsPreview }) {
  const rows = generationMaterialRows(data);
  const auto = rows.filter(row => row.permission === 'auto_select').length;
  return <section>
    <h3>生成候选 · {rows.length} 项</h3>
    <p>默认勾选 {auto} 项 · 待确认 {rows.length - auto} 项 · 授权排除 {data.excludedByPolicy ?? 0} 项</p>
    <small>应用时长按天合并。待确认项需要在生成时手动勾选。</small>
    {sourceOrder.map(source => {
      const group = rows.filter(row => row.source === source);
      if (!group.length) return null;
      return <details className="workdesk-material" key={source}>
        <summary>{groupLabels[source]} · {group.length} 项</summary>
        {group.map(({ item, permission }) => <div className="workdesk-material" key={item.id}>
          <small>{item.date} · {permission === 'auto_select' ? '默认勾选' : '待确认'}</small>
          <div>{item.title}</div>
          {item.description && <p>{item.description}</p>}
        </div>)}
      </details>;
    })}
  </section>;
}

export function WorkdeskMaterialsDialog(props: DialogProps) {
  const { day, scope, initialAudience, close, onGenerate, generationLabel, onOrganize, onChangePeriod, fixedQuarter } = props;
  const { openWorkdeskTodo, version, vault, storageMode } = useSpace();
  const defaultAudience = onGenerate && initialAudience === 'local' ? 'work' : initialAudience;
  const [audience, setAudience] = useState<Audience>(defaultAudience);
  useEffect(() => { setAudience(defaultAudience); }, [defaultAudience]);
  const [quarter, setQuarter] = useState('');
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick(n => n + 1), []);
  const [showPolicies, setShowPolicies] = useState(false);
  const [generationBusy, setGenerationBusy] = useState(false);
  const supportsPolicy = typeof api.workdesk?.getMaterialPolicy === 'function' && typeof api.workdesk?.updateMaterialPolicy === 'function';
  useEffect(() => api.workdesk?.onChanged?.(event => {
    if (event.kind === 'material-policies') reload();
  }), [reload]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [result, setResult] = useState<{ key: string; session: string; data?: WorkdeskMaterialsPreview; error?: string }>();
  const [working, setWorking] = useState(false);
  const lock = useRef(false);
  const workspace = JSON.stringify([storageMode, vault.vaultPath]);
  const bounds = materialsBounds(day, scope, onGenerate ? (fixedQuarter ?? '') : quarter);
  const { fromDate, toDate } = bounds;
  const generating = Boolean(onGenerate);
  const session = JSON.stringify([workspace, fromDate, toDate, audience, generating]);
  const requestKey = JSON.stringify([session, version, tick]);
  const currentKey = useRef(requestKey);
  currentKey.current = requestKey;
  const { data, error } = result?.key === requestKey ? result : {};
  // Keep mounted drafts for the same period/space while refreshed rows are hidden.
  // Never retain across workspace or audience changes.
  const generationData = result?.session === session ? result.data : undefined;
  const loading = result?.key !== requestKey;
  useEffect(() => {
    let active = true;
    setExcluded([]);
    ipc(api.workdesk.previewMaterials({ fromDate, toDate, audience, ...(audience !== 'local' ? { suggestions: true } : {}) }))
      .then(data => { if (active) setResult({ key: requestKey, session, data }); })
      .catch(reason => { if (active) setResult(previous => ({ key: requestKey, session,
        data: previous?.session === session ? previous.data : undefined, error: failure(reason) })); });
    return () => { active = false; };
  }, [requestKey, session, fromDate, toDate, audience, generating]);
  const unblocked = (data?.blocked ?? []).filter(item => !excluded.includes(item.id));
  const exportable = (data?.items ?? []).filter(item => !item.permission || item.permission === 'auto_select');
  const selected = exportable.filter(item => !excluded.includes(item.id));
  const toggle = (id: string) => setExcluded(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  async function output(format: 'copy' | 'md' | 'txt') {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    try {
      // Reapply permission and explicit exclusions; newly discovered records never inherit approval.
      const latest = await ipc(api.workdesk.previewMaterials({ fromDate, toDate, audience }));
      const allowedIds = new Set(selected.map(item => item.id));
      const omissions = [...new Set([...excluded, ...latest.items.filter(item => !allowedIds.has(item.id)).map(item => item.id)])];
      const final = await ipc(api.workdesk.previewMaterials({ fromDate, toDate, audience, excludeIds: omissions }));
      if (currentKey.current !== requestKey) throw new Error('素材范围已改变，请刷新后重试。');
      if (final.workspaceId !== data?.workspaceId || latest.workspaceId !== data?.workspaceId) throw new Error('素材工作区已改变，请刷新后重试。');
      if (final.blocked?.length) throw new Error('新素材命中隐私检查，请刷新后处理提示。');
      const snapshots = new Map(selected.map(item => [item.id, JSON.stringify(item)]));
      if (!final.items.length || final.items.length !== snapshots.size || final.items.some(item => snapshots.get(item.id) !== JSON.stringify(item)))
        throw new Error('素材列表已改变，请刷新并重新选择。');
      if (format === 'copy') await navigator.clipboard.writeText(final.text);
      else saveDownload(`DailyPulse-工作素材-${fromDate}-${toDate}.${format}`,
        format === 'md' ? final.markdown : final.text, format === 'md' ? 'text/markdown' : 'text/plain');
      notify(format === 'copy' ? '已复制所选素材' : '正在保存所选素材');
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  function focusPlan(planId: string) {
    close();
    openWorkdeskTodo?.({ view: 'tasks', planId });
  }

  const generationAudience: MaterialAudience = audience === 'personal' ? 'personal' : 'work';
  const title = showPolicies ? '素材授权' : generating
    ? generationAudience === 'work' ? '工作汇报素材中心' : '个人复盘素材中心'
    : scope === 'year' ? '年度与季度工作素材' : '复盘素材';
  return <DetailDialog title={title} close={() => { if (!generationBusy) close(); }}
    headingActions={!showPolicies && supportsPolicy && <button type="button" disabled={working || generationBusy}
      onClick={() => setShowPolicies(true)}><Settings2 size={15} />素材授权管理</button>}>
    <div className={generating ? 'workdesk-materials workdesk-materials-generating' : 'workdesk-materials stack'}>
      {showPolicies && <div className="workdesk-materials-policy"><MaterialPermissions onChanged={reload}
        onBack={() => { setShowPolicies(false); reload(); }} /></div>}
      <div className={generating ? 'workdesk-materials-content' : 'stack'} hidden={showPolicies}>
      {generating && <>
        {error && <div className="notice warn" role="alert">{error} <button type="button" onClick={reload}>重试</button></div>}
        {!error && (loading || !generationData) && <p role="status">正在读取 {periodLabel(bounds)} 的本地素材…</p>}
        {generationData && onGenerate && <div className="workdesk-materials-generation" hidden={loading || Boolean(error)}>
          <WorkdeskGenerationMaterials key={session} {...bounds} data={generationData} close={close}
            onGenerate={onGenerate} generationLabel={generationLabel} audience={generationAudience}
            onReload={reload}
            masked={showPolicies || loading || Boolean(error)} onBusy={setGenerationBusy}
            onChangePeriod={scope === 'year' ? undefined : onChangePeriod} onOrganize={generationAudience === 'work'
              ? onOrganize ?? (typeof api.pipeline?.organizeMaterials === 'function'
                ? consent => ipc(api.pipeline.organizeMaterials(consent)) : undefined)
              : undefined}
            navigateToMaterialSource={openWorkdeskTodo ? target => openWorkdeskTodo({
              view: 'tasks', ...(target.eventId ? { kind: 'event', eventId: target.eventId } : { planId: target.planId })
            }) : undefined} />
        </div>}
      </>}
      {!generating && <>
        <div className="row workdesk-materials-controls">
          <label>可见范围<select value={audience} disabled={working} onChange={e => setAudience(e.target.value as Audience)}>
            <option value="local">全部本地素材</option>
            <option value="personal">可用于个人复盘</option>
            <option value="work">可用于工作汇报</option>
          </select></label>
          {scope === 'year' && <label>时间范围<select value={quarter} disabled={working} onChange={e => setQuarter(e.target.value)}>
            <option value="">全年</option>
            {[1, 2, 3, 4].map(q => <option key={q} value={q}>第 {q} 季度</option>)}
          </select></label>}
        </div>
        <small>{periodLabel(bounds)} · 本地预览，不调用 AI</small>
        <small>此处只做预览。生成时会重新核对工作区、素材内容和授权。</small>
      {error ? <div className="notice warn" role="alert">{error} <button type="button" onClick={reload}>重试</button></div> :
        !data ? <p role="status">正在读取 {periodLabel(bounds)} 的本地素材…</p> : <>
          {unblocked.length > 0 && <div className="notice warn" role="alert">
            {unblocked.length} 项命中隐私检查（{[...new Set(unblocked.flatMap(item => item.fields))].join('、')}），未加入素材。
            {openWorkdeskTodo && vault.exists && unblocked.slice(0, 10).map((item, index) => item.planId &&
              <button type="button" key={item.id} disabled={working} onClick={() => focusPlan(item.planId!)}>
                回到任务 {index + 1}（{item.fields.join('、')}）
              </button>)}
            <button type="button" disabled={working} onClick={() => setExcluded(prev => [...prev, ...unblocked.map(x => x.id)])}>
              排除这些条目
            </button>
          </div>}
          {audience === 'local' ? <CaptureOverview data={data} /> : <ReportOverview data={data} />}
          {!!data.warnings?.length && <details><summary>来源与筛选说明</summary>
            {data.warnings.map(message => <p key={message}>{message}</p>)}</details>}
          {!data.items.length && !data.candidates?.length && !data.captures?.length &&
            <p>本期暂无符合条件的素材。请检查采集日期、工作区和素材授权。</p>}
          {audience === 'work' && exportable.length > 0 && <h3>可复制或导出的已授权成果</h3>}
          {(['outcome', 'completed', 'follow_up'] as const).map(kind => {
            const rows = (audience === 'local' ? data.items : audience === 'work' ? exportable : []).filter(item => item.kind === kind);
            if (!rows.length) return null;
            return <div key={kind}>
              <h3>{labels[kind]} · {rows.length} 项</h3>
              {rows.map(item => <div key={item.id} className="workdesk-material">
                <label style={audience === 'local' ? { display: 'block' } : undefined}>
                  {audience === 'work' && <input type="checkbox" disabled={working} checked={!excluded.includes(item.id)} onChange={() => toggle(item.id)} />}
                  <span><b>{item.title}</b>{item.date && <small> · {item.date}</small>}
                  {item.highlight && <small> · 亮点</small>}</span>
                </label>
                {item.description && <p>{item.description}</p>}
                {item.planId && openWorkdeskTodo && vault.exists && <Action run={() => focusPlan(item.planId!)}>查看来源任务</Action>}
              </div>)}
            </div>;
          })}
          {audience === 'work' && <div className="row">
            <Action className="primary" disabled={!selected.length || Boolean(unblocked.length) || working} run={() => output('copy')}>
              <Clipboard />复制所选 ({selected.length})
            </Action>
            <Action disabled={!selected.length || Boolean(unblocked.length) || working} run={() => output('md')}><Download />导出 Markdown</Action>
            <Action disabled={!selected.length || Boolean(unblocked.length) || working} run={() => output('txt')}>导出文本</Action>
          </div>}
        </>}
      </>}
      </div>
    </div>
  </DetailDialog>;
}

const periodLabel = ({ fromDate, toDate }: DateBounds) => fromDate === toDate ? fromDate : `${fromDate} 至 ${toDate}`;

type ItemActions = {
  onForm: (id: string, draft?: MaterialEdit) => void;
  onEdit: (id: string, draft?: MaterialEdit) => void;
  onExclude: (id: string, exclude: boolean) => void;
  onPermission?: (item: WorkdeskMaterialItem, permission: MaterialPermission, scope?: 'session' | 'project') => Promise<void>;
  onSource: (target: { planId?: string; eventId?: string }) => void;
  onSaved?: () => void;
};

function MaterialGroup({ source, rows, selectedIds, drafts, forms, excluded, onSelect, working, expandedByFilter, ...actions }: ItemActions & {
  source: MaterialSource; rows: MaterialRows;
  selectedIds: ReadonlySet<string>; drafts: ReadonlyMap<string, MaterialEdit>; forms: ReadonlyMap<string, MaterialEdit>;
  excluded: ReadonlySet<string>; onSelect: (ids: string[], selected: boolean) => void;
  working: boolean; expandedByFilter: boolean;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? (expandedByFilter || rows.some(row => row.permission === 'auto_select'));
  const [limit, setLimit] = useState(30);
  const toggleAll = useRef<HTMLInputElement>(null);
  const eligible = rows.filter(row => !excluded.has(row.item.id));
  const count = eligible.filter(row => selectedIds.has(row.item.id)).length;
  const mixed = count > 0 && count < eligible.length;
  useEffect(() => { if (toggleAll.current) toggleAll.current.indeterminate = mixed; }, [mixed]);
  return <div className="report-source" data-source={source}>
    <div className="report-source-heading">
      <input ref={toggleAll} type="checkbox" checked={eligible.length > 0 && count === eligible.length}
        disabled={!eligible.length || working} aria-label={`全选${groupLabels[source]}`} aria-checked={mixed ? 'mixed' : undefined}
        onChange={e => onSelect(eligible.map(row => row.item.id), e.target.checked)} />
      <button className="report-source-toggle" type="button" aria-expanded={open && !!rows.length} aria-controls={id}
        disabled={!rows.length} onClick={() => setExpanded(!open)}>
        <b>{groupLabels[source]}</b><small>{count ? `已选 ${count}/${rows.length}` : `${rows.length} 项`}</small>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
    </div>
    <div id={id} hidden={!open || !rows.length}>
      {open && rows.slice(0, limit).map(({ item, permission }) =>
        <MaterialRow key={item.id} item={item} permission={permission} edit={drafts.get(item.id)}
          form={forms.get(item.id)} selected={selectedIds.has(item.id)} excluded={excluded.has(item.id)}
          onSelect={value => onSelect([item.id], value)} working={working} {...actions} />)}
      {open && rows.length > limit && <button type="button" className="report-load-more" onClick={() => setLimit(n => n + 30)}>查看更多（还剩 {rows.length - limit} 项）</button>}
    </div>
  </div>;
}

function MaterialRow({ item, permission, selected, excluded, edit, form, onSelect, working, ...actions }: ItemActions & {
  item: WorkdeskMaterialItem; permission: MaterialPermission; selected: boolean; excluded: boolean;
  edit?: MaterialEdit; form?: MaterialEdit; onSelect: (value: boolean) => void; working: boolean;
}) {
  const visible = edit ?? item;
  const sources = [...new Set(item.sources ?? [])]
    .filter(source => Object.hasOwn(groupLabels, source) && source !== materialSource(item, false));
  const provenance = (item.relatedSources ?? []).filter(source => Object.hasOwn(groupLabels, source.source));
  const [showSource, setShowSource] = useState(false);
  const ai = isAiMaterialPolicySource(item.policySource);
  const aiEvidenceDate = ai && provenance.find(ref => ref.collectorId === 'ai_sessions')?.date;
  const canChangePermission = Boolean(actions.onPermission && item.policySource && item.sourceId && (!ai || isAiMaterialSessionId(item.sourceId)));
  const canChangeProject = canChangePermission && ai && isAiMaterialProjectId(item.projectSourceId);
  return <div className="report-material-row" data-excluded={excluded || undefined}>
    <label className="report-material-select">
      <input type="checkbox" checked={selected && !excluded} disabled={working || excluded} onChange={e => onSelect(e.target.checked)} />
      <span><b>{visible.title}</b><small className="report-material-meta">
        {[item.date, excluded ? '本次排除' : selected ? '本次已选' : permission === 'auto_select' ? '默认勾选' : '待确认',
          item.highlight ? '亮点' : '', edit ? '本次已改写' : ''].filter(Boolean).join(' · ')}
      </small>{ai && <span className="report-ai-meta">
        {item.projectLabel && <small>{item.projectLabel}</small>}{item.workStatus && <small>{aiStatusLabels[item.workStatus]}</small>}
        {Number.isSafeInteger(item.turnCount) && Number(item.turnCount) > 0 && <small>{item.turnCount} 轮</small>}
        {item.categoryLabel && <small>{item.categoryLabel}</small>}
      </span>}</span>
    </label>
    {visible.description && <p className="report-material-description">{visible.description}</p>}
    {sources.length > 0 && <small className="report-material-description">另见：{sources.map(source => groupLabels[source]).join('、')}</small>}
    {showSource && <div className="report-material-origins">
      <small>{ai ? '汇报仅使用审核后的摘要。采集记录只在本机查看，不计入发送素材。' : '仅展示已通过筛选的来源信息，不打开聊天原文或附件。'}</small>
      {!provenance.length && <small>{groupLabels[materialSource(item, false)]}{item.date && ` · ${item.date}`}</small>}
      {provenance.map((source, index) => <div className="row" key={source.source + ':' + source.sourceId + ':' + index}>
        <small>{groupLabels[source.source]}{source.date && ` · ${source.date}`}</small>
        {(source.planId || source.eventId) && <button type="button" disabled={working}
          onClick={() => actions.onSource(source)}>{source.eventId ? '打开会议' : '打开待办'}</button>}
      </div>)}
      {aiEvidenceDate && typeof api.collectors?.getSnapshots === 'function' && <CollectedEvidenceButton day={aiEvidenceDate}
        collector="ai_sessions" label="查看当天 AI 采集记录" disabled={working} />}
      {!provenance.some(source => source.planId) && item.planId && <button type="button" disabled={working}
        onClick={() => actions.onSource(item)}>打开来源待办</button>}
    </div>}
    {form ? <div className="report-material-edit">
      <label>素材标题<input autoFocus value={form.title} maxLength={MAX_WORKDESK_EDIT_TITLE} disabled={working}
        onChange={e => actions.onForm(item.id, { ...form, title: e.target.value })} /></label>
      <label>成果描述<textarea rows={3} value={form.description ?? ''} maxLength={MAX_WORKDESK_EDIT_DESCRIPTION} disabled={working}
        onChange={e => actions.onForm(item.id, { ...form, description: e.target.value })} /></label>
      <small>改写只用于本次发送，不修改原记录，也不会自动勾选素材。</small>
      <div className="row">
        <button type="button" disabled={working || !form.title.trim() || form.title.trim().length > MAX_WORKDESK_EDIT_TITLE ||
          (form.description?.trim().length ?? 0) > MAX_WORKDESK_EDIT_DESCRIPTION} onClick={() => {
          actions.onEdit(item.id, { id: item.id, title: form.title.trim(), description: form.description?.trim() || undefined });
          actions.onForm(item.id, undefined);
        }}>保存改写</button>
        <button type="button" onClick={() => actions.onForm(item.id, undefined)}>取消改写</button>
      </div>
    </div> : <div className="report-material-actions">
      {!excluded && <>
        <button type="button" disabled={working} aria-label={`改写素材：${visible.title}`}
          onClick={() => actions.onForm(item.id, { id: item.id, title: visible.title, description: visible.description })}><Pencil size={13} />改写</button>
        {edit && <button type="button" disabled={working} onClick={() => actions.onEdit(item.id, undefined)}>还原原文</button>}
      </>}
      <button type="button" disabled={working} aria-expanded={showSource}
        onClick={() => setShowSource(v => !v)}>查看来源</button>
      <button type="button" disabled={working} onClick={() => actions.onExclude(item.id, !excluded)}>
        {excluded ? '取消排除' : '本次排除'}
      </button>
      {!excluded && canChangePermission && <details className="report-item-more">
        <summary>更多操作</summary>
        <div className="report-item-more-body">
          {permission !== 'auto_select' && <Action disabled={working} run={() => actions.onPermission?.(item, 'auto_select')}>{ai ? '默认选中此会话' : '始终允许'}</Action>}
          <Action disabled={working} run={() => actions.onPermission?.(item, 'deny')}>{ai ? '禁止使用此会话' : '禁止使用'}</Action>
          {canChangeProject && <>
            <Action disabled={working} run={() => actions.onPermission?.(item, 'auto_select', 'project')}>默认选中此项目</Action>
            <Action disabled={working} run={() => actions.onPermission?.(item, 'deny', 'project')}>禁止使用此项目</Action>
          </>}
          {item.policySource !== 'outcome' && item.source !== 'outcome' &&
            <WorkdeskOutcomeDraftButton label="转为工作成果" title={visible.title} contribution={visible.description ?? visible.title}
              date={item.date} disabled={working} onSaved={actions.onSaved} />}
        </div>
      </details>}
    </div>}
  </div>;
}

export function WorkdeskGenerationMaterials({
  data, fromDate, toDate, close, onGenerate, generationLabel, audience = 'work',
  onReload, onBusy, onChangePeriod, onOrganize, navigateToMaterialSource, masked = false
}: DateBounds & {
  data: WorkdeskMaterialsPreview; close: () => void; generationLabel?: string; audience?: MaterialAudience;
  onGenerate: NonNullable<DialogProps['onGenerate']>;
  onReload?: () => void; onBusy?: (value: boolean) => void;
  onChangePeriod?: DialogProps['onChangePeriod']; onOrganize?: DialogProps['onOrganize'];
  navigateToMaterialSource?: (target: { planId?: string; eventId?: string }) => void;
  masked?: boolean;
}) {
  const rows = useMemo(() => generationMaterialRows(data), [data]);
  const [selected, setSelected] = useState(() => initialMaterialSelection(rows));
  const [excluded, setExcluded] = useState(() => new Set<string>());
  const [drafts, setDrafts] = useState(new Map<string, MaterialEdit>());
  const [forms, setForms] = useState(new Map<string, MaterialEdit>());
  const [filter, setFilter] = useState<MaterialFilter>('all');
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<MaterialSource | ''>('');
  const [supplement, setSupplement] = useState('');
  const [evidenceDay, setEvidenceDay] = useState(fromDate);
  const [periodChoice, setPeriodChoice] = useState(fromDate);
  const [working, setWorking] = useState(false);
  const [warning, setWarning] = useState('');
  const [organization, setOrganization] = useState<ReportMaterialOrganization>();
  const supplementRef = useRef<HTMLTextAreaElement>(null);
  const lock = useRef(false);
  const previousRows = useRef(rows);
  const selectedReconciliation = useMemo(() => rows === previousRows.current ? undefined
    : reconcileMaterialSelection(selected, previousRows.current, rows), [rows, selected]);
  const effectiveSelection = selectedReconciliation?.ids ?? selected;
  useEffect(() => {
    if (!selectedReconciliation) return;
    const oldRows = new Map(previousRows.current.map(row => [row.item.id, row.item]));
    previousRows.current = rows;
    setSelected(selectedReconciliation.ids);
    if (selectedReconciliation.removed) setWarning(`有 ${selectedReconciliation.removed} 条先前已选素材已撤销、发生变化或需重新确认，已取消勾选。`);
    const available = new Map(rows.map(row => [row.item.id, row.item]));
    const keepDraft = (id: string) => {
      const before = oldRows.get(id);
      const after = available.get(id);
      return before && after && workdeskSelectionSnapshot([before]) === workdeskSelectionSnapshot([after]);
    };
    setForms(previous => new Map([...previous].filter(([id]) => keepDraft(id))));
    setDrafts(previous => new Map([...previous].filter(([id]) => keepDraft(id))));
    setExcluded(previous => new Set([...previous].filter(id => available.has(id))));
    setOrganization(undefined);
  }, [rows, selectedReconciliation]);

  const { count, consent, preview, oversized } = useMemo(() =>
    generationMaterialSelection(data, effectiveSelection, drafts, { fromDate, toDate }, supplement, audience),
  [data, effectiveSelection, drafts, fromDate, toDate, supplement, audience]);
  const organizationPreview = useMemo(() => onOrganize && consent?.ids.length
    ? generationMaterialSelection(data, effectiveSelection, drafts, { fromDate, toDate }, '', audience).preview : '',
  [onOrganize, consent?.ids.length, data, effectiveSelection, drafts, fromDate, toDate, audience]);
  const previewKey = useMemo(() => JSON.stringify(consent), [consent]);
  const latestPreview = useRef({ key: previewKey, masked });
  latestPreview.current = { key: previewKey, masked };
  const visible = useMemo(() => filterMaterialRows(rows, filter, query, source, effectiveSelection, excluded, drafts),
    [rows, filter, query, source, effectiveSelection, excluded, drafts]);
  const waiting = rows.filter(row => row.permission === 'confirm_each_time' &&
    !effectiveSelection.has(row.item.id) && !excluded.has(row.item.id)).length;
  const availableSources = new Set(rows.map(row => row.source));
  const headingSources = sourceOrder.filter(value => availableSources.has(value) ||
    (filter === 'all' && !source && !query.trim() && groups.some(([legacy]) => legacy === value)));
  const deniedCount = data.excludedByPolicy ?? 0;
  const generateLabel = generationLabel ?? (audience === 'work' ? '生成工作汇报' : '生成个人复盘');

  function select(ids: string[], value: boolean) {
    setSelected(prev => {
      const next = new Set(prev);
      for (const id of ids) value ? next.add(id) : next.delete(id);
      return next;
    });
    setOrganization(undefined);
  }
  function edit(id: string, value?: MaterialEdit) {
    setDrafts(prev => {
      const next = new Map(prev);
      if (value) next.set(id, value); else next.delete(id);
      return next;
    });
    setOrganization(undefined);
  }
  function setForm(id: string, value?: MaterialEdit) {
    setForms(prev => {
      const next = new Map(prev);
      if (value) next.set(id, value); else next.delete(id);
      return next;
    });
  }
  function exclude(id: string, value: boolean) {
    setExcluded(prev => {
      const next = new Set(prev);
      if (value) next.add(id); else next.delete(id);
      return next;
    });
    if (value) select([id], false);
  }

  async function exclusive(operation: () => Promise<void>) {
    if (lock.current || masked) return;
    lock.current = true;
    setWorking(true);
    onBusy?.(true);
    try { await operation(); }
    finally {
      lock.current = false;
      setWorking(false);
      onBusy?.(false);
    }
  }

  async function setItemPermission(item: WorkdeskMaterialItem, permission: MaterialPermission, scope: 'session' | 'project' = 'session') {
    const sourceId = scope === 'project' ? item.projectSourceId : item.sourceId;
    if (!item.policySource || !sourceId || (scope === 'project' && (!isAiMaterialPolicySource(item.policySource) || !isAiMaterialProjectId(sourceId))) ||
      !data.workspaceId || !api.workdesk?.getMaterialPolicy || !api.workdesk?.updateMaterialPolicy) return;
    const label = audience === 'work' ? '工作汇报' : '个人复盘';
    const ai = isAiMaterialPolicySource(item.policySource);
    const subject = scope === 'project' ? '当前 AI 来源下的此项目会话' : ai ? '此 AI 会话' : '这条素材';
    const message = permission === 'deny'
      ? `禁止${subject}${scope === 'session' && !ai ? '及其当前匹配的来源记录' : ''}参与之后的${label}？不会删除原始记录。`
      : `之后在${label}中默认勾选${subject}？手动生成仍需要你确认，且不能绕过来源及隐私限制。${audience === 'personal' ? '启用的定时个人复盘也可能使用。' : ''}`;
    if (!window.confirm(message)) return;
    await exclusive(async () => {
      const current = await ipc(api.workdesk.getMaterialPolicy());
      if (current.workspaceId !== data.workspaceId || (data.policyRevision !== undefined && current.revision !== data.policyRevision)) {
        onReload?.();
        throw new Error('素材授权或工作区已变更，请刷新后重新操作。');
      }
      const targets = [{ source: item.policySource!, sourceId },
        ...(permission === 'deny' && scope === 'session' && !ai ? item.relatedSources ?? [] : [])];
      const changes = [...new Map(targets.map(target => [JSON.stringify([target.source, target.sourceId]), target])).values()]
        .map(({source,sourceId}) => ({ source, sourceId, audience, permission }));
      await ipc(api.workdesk.updateMaterialPolicy({
        workspaceId: current.workspaceId, expectedRevision: current.revision, changes
      }));
      if (permission === 'deny') select(scope === 'project'
        ? rows.map(row => row.item).filter(other => other.policySource === item.policySource && other.projectSourceId === sourceId).map(other => other.id)
        : [item.id], false);
      setWarning(permission === 'deny' ? '已禁止后续使用，原始记录没有删除。' : '已保存单条授权，下次打开时会按最新规则预选。');
      onReload?.();
    });
  }

  async function collectNow() {
    if (!api.collectors?.runAll || !window.confirm(`重新采集 ${evidenceDay} 吗？将运行已启用的采集来源，可能访问其已配置服务，不会生成 AI 汇报。`)) return;
    await exclusive(async () => {
      await ipc(api.collectors.runAll(evidenceDay));
      onReload?.();
    });
  }
  async function organizeNow() {
    if (!onOrganize || !consent || !consent.ids.length || forms.size ||
      !window.confirm(`仅把已选的 ${consent.ids.length} 条素材草稿发送给当前 AI 引擎整理？会产生 Token 用量，不会修改原始记录。补充成果不发送到整理请求。`)) return;
    await exclusive(async () => {
      const result = await onOrganize({ ...consent, supplement: undefined });
      if (latestPreview.current.masked || previewKey !== latestPreview.current.key) {
        setWarning('素材已经变化，本次整理结果未采用。');
        return;
      }
      const selectedIds = new Set(consent.ids);
      setOrganization({
        ...result,
        suggestions: result.suggestions.filter(suggestion => suggestion.ids.length > 0 &&
          suggestion.ids.every(id => selectedIds.has(id)))
      });
    });
  }

  if (masked) return null;
  return <div className="report-material-center">
    <div className="report-material-overview">
      <b>{periodLabel({ fromDate, toDate })}</b>
      <small aria-live="polite">发现 {rows.length} 项 · 已选 {count} 项 · 待确认 {waiting} 项{supplement.trim() ? '（含补充成果）' : ''}</small>
      {onChangePeriod && <div className="row report-material-period-choice">
        <input type="date" aria-label="切换汇报日期" value={periodChoice} disabled={working}
          onChange={e => setPeriodChoice(e.target.value)} />
        <button type="button" disabled={working || !periodChoice || (periodChoice >= fromDate && periodChoice <= toDate)} onClick={() => {
          if ((drafts.size || forms.size || supplement.trim()) && !window.confirm('切换日期会清空当前周期的草稿。继续？')) return;
          onChangePeriod(periodChoice);
        }}>切换日期</button>
      </div>}
      {!!rows.length && <div className="report-material-filters">
        <div className="row" role="group" aria-label="按选择状态筛选">
          {(Object.keys(filterLabels) as MaterialFilter[]).map(key => <button key={key} type="button" aria-pressed={filter === key}
            onClick={() => setFilter(key)}>{filterLabels[key]}{key === 'excluded' && excluded.size ? `（${excluded.size}）` : ''}</button>)}
        </div>
        <div className="row report-material-search">
          <label><Search size={15} aria-hidden="true" /><input type="search" aria-label="搜索素材" placeholder="搜索素材…"
            value={query} onChange={e => setQuery(e.target.value)} /></label>
          <select aria-label="按来源筛选" value={source} onChange={e => setSource(e.target.value as MaterialSource | '')}>
            <option value="">全部来源</option>
            {sourceOrder.filter(key => availableSources.has(key)).map(key => <option value={key} key={key}>{groupLabels[key]}</option>)}
          </select>
        </div>
      </div>}
    </div>
    <div className="report-material-scroll">
      <p className="report-material-privacy"><LockKeyhole size={16} aria-hidden="true" />
        <span>本次只会发送你确认的素材和补充内容，系统禁止的原始记录不会进入候选。{audience === 'personal' &&
          '启用的定时个人复盘可能使用默认勾选的素材。'}</span>
      </p>
      {(!!data.blocked?.length || deniedCount > 0) && <div className="notice warn" role="status">
        {!!data.blocked?.length && `${data.blocked.length} 项命中隐私检查。`}
        {deniedCount > 0 && `${deniedCount} 项受授权限制。`}内容未展示，不会发送。
      </div>}
      {warning && <p className="notice" role="status">{warning}</p>}
      {!!data.warnings?.length && <details className="report-material-source-warnings">
        <summary>来源状态和归集说明</summary><ul>{data.warnings.map((message, index) => <li key={index}>{message}</li>)}</ul>
      </details>}
      {!rows.length && <div className="report-material-empty">
        <b>{audience === 'work' ? '这段时间没有可选的工作素材' : '这段时间没有可选的个人复盘素材'}</b>
        <p>{deniedCount > 0 ? '有记录被授权规则排除。可查看授权设置，或补充一条成果。'
          : '未找到可用的本地记录。可以补充成果、查看采集记录，或尝试指定日期的采集。'}</p>
        <div className="row report-material-empty-actions">
          <button type="button" className="primary" disabled={working} onClick={() => supplementRef.current?.focus()}>补充工作成果</button>
          {api.collectors && <>
            {fromDate !== toDate && <input type="date" aria-label="采集记录日期" min={fromDate} max={toDate} value={evidenceDay}
              disabled={working} onChange={e => { if (e.target.value >= fromDate && e.target.value <= toDate) setEvidenceDay(e.target.value); }} />}
            <CollectedEvidenceButton day={evidenceDay} />
            {typeof api.collectors.runAll === 'function' && <Action disabled={working} run={collectNow}>立即采集</Action>}
          </>}
          <button type="button" disabled={working} onClick={close}>返回更改日期</button>
        </div>
      </div>}
      {!!rows.length && !visible.length && <p className="notice">当前条件下没有素材。更换筛选、关键词或来源后重试。</p>}
      {!!visible.length && <div className="report-source-list" aria-label="素材来源">
        {headingSources.map((key, index) => {
          const group = visible.filter(row => row.source === key);
          if (!group.length && (filter !== 'all' || source || query.trim())) return null;
          return <div key={key} className="report-source-section">
            {isAiMaterialPolicySource(key) && !headingSources.slice(0, index).some(value =>
              isAiMaterialPolicySource(value) && visible.some(row => row.source === value)) &&
              <div className="report-ai-heading"><b>AI 对话</b><small>仅使用确认的脱敏短摘要（可能保留原措辞） · 不发送完整对话</small></div>}
            <MaterialGroup source={key} rows={group} selectedIds={effectiveSelection} drafts={drafts} forms={forms}
            excluded={excluded} onSelect={select} onEdit={edit} onForm={setForm} onExclude={exclude} working={working}
            expandedByFilter={filter !== 'all' || Boolean(query.trim() || source)}
            onPermission={onReload ? setItemPermission : undefined} onSaved={onReload}
            onSource={target => {
              if (!navigateToMaterialSource) return;
              if ((forms.size || drafts.size || supplement.trim()) && !window.confirm('打开来源会关闭素材中心，未发送草稿将清空。继续？')) return;
              close();
              navigateToMaterialSource(target);
            }} />
          </div>;
        })}
      </div>}
      {rows.some(row => row.source === 'meeting') && <small>会议仅证明有日程记录，不代表实际参会。</small>}
      <label className="report-material-supplement">手动补充工作成果 <small>仅用于本次生成</small>
        <textarea ref={supplementRef} rows={3} maxLength={MAX_WORKDESK_SUPPLEMENT} value={supplement} disabled={working}
          onChange={e => { setSupplement(e.target.value); setOrganization(undefined); }}
          placeholder="例如，完成上线验证，确认 5 个地区运行正常" />
      </label>
      {audience === 'work' && supplement.trim() && onReload && <WorkdeskOutcomeDraftButton label="保存为工作成果"
        title={supplement.trim().split(/\r?\n/, 1)[0].slice(0, MAX_WORKDESK_EDIT_TITLE)} contribution={supplement.trim()}
        date={fromDate === toDate ? fromDate : undefined} disabled={working} onSaved={onReload} />}
      {onOrganize && !!consent?.ids.length && <div className="report-organize">
        <Action disabled={!consent?.ids.length || working || !!forms.size} run={organizeNow}><Sparkles size={15} />AI 整理已选素材</Action>
        <small>可选操作，只发送已选素材草稿，会消耗 Token。</small>
        {!!consent?.ids.length && <details className="report-material-preview">
          <summary>查看发给整理模型的内容（不含补充成果）</summary>
          <pre>{organizationPreview}</pre>
        </details>}
        {organization && <div className="report-organize-proposal">
          <b>{organization.suggestions.length ? '整理建议 · 采用后仍可改写' : '未返回可采用的改写建议'}</b>
          {organization.suggestions.map((suggestion, index) => <p key={suggestion.ids.join(':') + index}>
            <b>{suggestion.title}</b>{suggestion.description ? '：' + suggestion.description : ''}
            {suggestion.category && <small> · {suggestion.category}</small>}
            {suggestion.fromCache && <small> · 已缓存的 AI 摘要</small>}
            {suggestion.ids.length > 1 && <small> · 涉及 {suggestion.ids.length} 条，仅供人工核对，不自动合并来源</small>}
          </p>)}
          {!!organization.cachedCount && <small>复用 {organization.cachedCount} 条内容未变化的 AI 摘要，只对新增或修改的素材再次整理。</small>}
          <small>{organization.modelUsed || organization.providerUsed} · 本次新调用用量：输入 {organization.tokenUsage?.inputTokens ?? '未知'} / 输出 {organization.tokenUsage?.outputTokens ?? '未知'} Token</small>
          <div className="row">
            {organization.suggestions.some(suggestion => suggestion.ids.length === 1) && <button type="button" onClick={() => {
              const edits = organization.suggestions.filter(suggestion => suggestion.ids.length === 1)
                .map(({ids, title, description}) => ({ id: ids[0], title, description }));
              setDrafts(prev => new Map([...prev, ...edits.map(edit => [edit.id, edit] as const)]));
              setOrganization(undefined);
            }}>采用单条改写</button>}
            <button type="button" onClick={() => setOrganization(undefined)}>不采用</button>
          </div>
        </div>}
      </div>}
    </div>
    <div className="report-material-bottom">
      <details className="report-material-preview">
        <summary>预览发送内容 · {count} 项{count > 0 ? ` · 仅素材约 ${estimateMaterialTokens(preview)} Token` : ''}</summary>
        {preview ? <>
          <pre>{preview}</pre>
          <small>Token 按字符粗估，不含模板、系统指令和输出，实际以模型返回为准。</small>
        </> : <p>还没选任何素材。勾选已有记录，或手动补充一项成果。</p>}
      </details>
      {oversized && <small role="alert">所选素材过多或过长，请减少勾选或精简文字。</small>}
      <div className="report-material-footer">
        <small>{forms.size ? '请先保存或取消正在改写的素材' : count ? '下一步确认 AI 引擎' : '请至少选择或补充一项工作成果'}</small>
        <Action className="primary" disabled={!consent || working || !!forms.size} run={async () => {
          if (!consent || forms.size) return;
          await exclusive(async () => { await onGenerate(consent); });
        }}>{generateLabel}（{count} 项）</Action>
      </div>
    </div>
  </div>;
}
