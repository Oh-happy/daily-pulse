import { useEffect, useState } from 'react';
import { Play, Plus, Sparkles, Timer, X } from 'lucide-react';
import {
  normalizeCustomDates,
  readDayFilter,
  type ScheduleTaskKind
} from '@shared/scheduler-rules';
import type {
  ScheduledJob,
  UpsertScheduledJobInput,
  CronValidationResult,
  JobRunRecord
} from '@shared/types';
import {
  Action,
  api,
  failure,
  Field,
  ipc,
  notify,
  Num,
  Pick,
  stamp,
  Tabs,
  Toggle,
  useRead,
  useSpace
} from '../components/ui';
import { buildCron, describe, parseCron } from '../lib/cron-builder';
import { joinVaultPath } from '../lib/editor-state';
const types = {
  daily_summary: '每日总结',
  monthly_summary: '月度成长大总结',
  collect_only: '仅数据采集'
};
const editorTypes: Record<ScheduleTaskKind, string> = {
  daily_summary: '每日总结',
  weekly_summary: '每周复盘总结',
  monthly_summary: '月度成长大总结',
  collect_only: '仅数据采集',
  custom_prompt: '自定义 AI 任务'
};
const outputTargets = {
  quick_note: '保存到今日随手记',
  vault_custom: '写入知识库 Custom/ 目录'
};
function isCustomPromptJob(payload: Record<string, unknown> | undefined): boolean {
  return typeof payload?.customPrompt === 'string' && payload.customPrompt.trim().length > 0;
}
function isWeeklySummaryJob(payload: Record<string, unknown> | undefined): boolean {
  return payload?.summaryKind === 'weekly';
}
function resolveEditorKind(job: UpsertScheduledJobInput): ScheduleTaskKind {
  if (isCustomPromptJob(job.payload)) return 'custom_prompt';
  if (isWeeklySummaryJob(job.payload)) return 'weekly_summary';
  return job.jobType;
}
const status = {
  idle: '待命',
  success: '成功',
  running: '运行中',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已取消'
};
const triggers = { scheduled: '定时', manual: '手动', catch_up: '休眠补跑', retry: '重试' };
const scheduler = api.scheduler;
function Editor({ job, focusAi = false, close }: { job: UpsertScheduledJobInput; focusAi?: boolean; close: () => void }) {
  const { day, refresh } = useSpace();
  const [data, set] = useState(job),
    [quick, update] = useState(
      parseCron(job.cronExpr, job.payload) ?? {
        mode: 'daily' as const,
        time: '21:00',
        weekday: 0,
        monthDay: 1,
        customDates: []
      }
    );
  const [taskKind, setTaskKind] = useState<ScheduleTaskKind>(() => resolveEditorKind(job));
  const [customPrompt, setCustomPrompt] = useState(() =>
    typeof job.payload?.customPrompt === 'string' ? job.payload.customPrompt : ''
  );
  const [outputTarget, setOutputTarget] = useState<'quick_note' | 'vault_custom'>(() =>
    job.payload?.outputTarget === 'vault_custom' ? 'vault_custom' : 'quick_note'
  );
  const [dateInput, setDateInput] = useState(day);
  const [nlPrompt, setNlPrompt] = useState('');
  const [nlBusy, setNlBusy] = useState(false);
  const [aiNotice, setAiNotice] = useState('');
  const [advanced, mode] = useState(parseCron(job.cronExpr, job.payload) ? 0 : 1);
  const cron = advanced ? data.cronExpr : buildCron(quick);
  const [result, check] = useState<CronValidationResult>();
  const customMode = taskKind === 'custom_prompt';
  const builtinJob = 'isBuiltin' in job && Boolean(job.isBuiltin);

  async function applyAiDraft() {
    if (!nlPrompt.trim() || nlBusy) return;
    setNlBusy(true);
    setAiNotice('');
    try {
      const parsed = await ipc(scheduler.parseNaturalLanguage(nlPrompt.trim(), day));
      set((prev) => ({
        ...prev,
        name: parsed.name,
        description: parsed.description,
        jobType:
          parsed.kind === 'weekly_summary' || parsed.kind === 'custom_prompt'
            ? 'daily_summary'
            : parsed.kind
      }));
      if (!builtinJob) setTaskKind(parsed.kind);
      if (parsed.kind === 'custom_prompt') {
        setCustomPrompt(parsed.customPrompt || nlPrompt.trim());
        setOutputTarget(parsed.outputTarget === 'vault_custom' ? 'vault_custom' : 'quick_note');
      }
      update({
        mode: parsed.scheduleMode,
        time: parsed.time,
        weekday: parsed.weekday,
        monthDay: parsed.monthDay,
        customDates: parsed.customDates
      });
      mode(0);
      setAiNotice(parsed.explanation);
    } catch (e) {
      notify('AI 解析失败：' + failure(e));
    } finally {
      setNlBusy(false);
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  useEffect(() => {
    let live = true;
    check(undefined);
    const id = setTimeout(() => {
      ipc(scheduler.validateCron(cron, data.timezone))
        .then((r) => {
          if (live) check(r);
        })
        .catch((e) => {
          if (live) check({ valid: false, error: failure(e), nextRuns: [] });
        });
    }, 180);
    return () => {
      clearTimeout(id);
      live = false;
    };
  }, [cron, data.timezone]);
  return (
    <div className="shade">
      <section role="dialog" aria-modal className="dialog automation-editor-dialog">
        <h2>{job.id ? '编辑任务' : '新建定时任务'}</h2>
        {!builtinJob && (
          <div className="automation-ai-box">
            <div className="automation-ai-head">
              <Sparkles />
              <b>AI 一句话生成任务配置</b>
              <small>解析后自动填入下方表单，你确认无误再点「保存任务」</small>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <input
                className="grow"
                autoFocus={focusAi}
                value={nlPrompt}
                onChange={(e) => setNlPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void applyAiDraft();
                  }
                }}
                placeholder="例如：每个工作日晚上 8 点半自动采集数据，或 2027-01-05 10:00 提醒我复盘上线"
              />
              <button
                type="button"
                className="primary"
                disabled={nlBusy || !nlPrompt.trim()}
                onClick={() => void applyAiDraft()}
              >
                <Sparkles />
                {nlBusy ? '解析中…' : 'AI 解析填表'}
              </button>
            </div>
            {aiNotice && <div className="automation-ai-result">{aiNotice}</div>}
          </div>
        )}
        <Field label="名称" value={data.name} set={(name) => set({ ...data, name })} />
        <Field
          label="描述"
          value={data.description}
          set={(description) => set({ ...data, description })}
        />
        {builtinJob ? (
          <small>系统内置 · {editorTypes[taskKind]}</small>
        ) : (
          <Pick
            label="任务类型"
            options={editorTypes}
            value={taskKind}
            set={(selected) => {
              setTaskKind(selected);
              set({
                ...data,
                jobType:
                  selected === 'weekly_summary' || selected === 'custom_prompt'
                    ? 'daily_summary'
                    : selected
              });
            }}
          />
        )}
        {customMode && (
          <div className="stack" style={{ gap: 8 }}>
            <label>
              自定义 AI 提示词（自动附带当日随手记、待办、长期目标与采集摘要）
              <textarea
                rows={3}
                maxLength={4000}
                value={customPrompt}
                placeholder="例如：根据本周随手记和待办完成情况，帮我整理一份简洁的周五工作周报与下周重点建议。"
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            </label>
            <Pick
              label="结果保存方式"
              options={outputTargets}
              value={outputTarget}
              set={setOutputTarget}
            />
          </div>
        )}
        <Tabs
          items={['快捷时间', '高级 Cron']}
          index={advanced}
          set={(i) => {
            if (i === advanced) return;
            if (i) set({ ...data, cronExpr: cron });
            else update(parseCron(cron, data.payload) ?? quick);
            mode(i);
          }}
        />
        {advanced ? (
          <Field label="Cron 表达式" value={cron} set={(cronExpr) => set({ ...data, cronExpr })} />
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            <div className="row">
              <Pick
                label="执行频率"
                options={{
                  daily: '每天',
                  workday: '仅工作日（含法定调休）',
                  non_workday: '仅非工作日（周末/节假日）',
                  weekly: '每周',
                  monthly_day: '每月指定日期',
                  monthly: '每月最后一天',
                  custom_dates: '自定义指定日期'
                }}
                value={quick.mode}
                set={(m) => update({ ...quick, mode: m })}
              />
              {quick.mode === 'weekly' && (
                <label>
                  星期
                  <select
                    value={quick.weekday}
                    onChange={(e) => update({ ...quick, weekday: Number(e.target.value) })}
                  >
                    {[...'日一二三四五六'].map((d, i) => (
                      <option key={i} value={i}>
                        周{d}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {quick.mode === 'monthly_day' && (
                <Num
                  label="每月几号"
                  value={quick.monthDay}
                  max={31}
                  set={(monthDay) => update({ ...quick, monthDay: Math.max(1, Math.min(31, monthDay)) })}
                />
              )}
              <label>
                时间
                <input
                  type="time"
                  value={quick.time}
                  onChange={(e) => update({ ...quick, time: e.target.value })}
                />
              </label>
            </div>
            {quick.mode === 'custom_dates' && (
              <div className="automation-custom-dates">
                <div className="row" style={{ gap: 8 }}>
                  <input
                    type="date"
                    aria-label="选择自定义执行日期"
                    value={dateInput}
                    onChange={(e) => setDateInput(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!dateInput}
                    onClick={() => {
                      if (!dateInput) return;
                      update({
                        ...quick,
                        customDates: normalizeCustomDates([...quick.customDates, dateInput])
                      });
                    }}
                  >
                    <Plus />添加日期
                  </button>
                </div>
                {quick.customDates.length > 0 ? (
                  <div className="automation-date-chips">
                    {quick.customDates.map((d) => (
                      <span key={d} className="automation-date-chip">
                        {d}
                        <button
                          type="button"
                          aria-label={`移除 ${d}`}
                          onClick={() =>
                            update({
                              ...quick,
                              customDates: quick.customDates.filter((item) => item !== d)
                            })
                          }
                        >
                          <X />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <small>请至少添加一个执行日期。</small>
                )}
              </div>
            )}
          </div>
        )}
        <div className="notice">
          <code>{cron}</code>
          <p>
            {result?.valid
              ? '未来三次 · ' + result.nextRuns.map(stamp).join(' / ')
              : result?.error || '校验中…'}
          </p>
        </div>
        <div className="row">
          <Toggle
            label="错过自动补跑最近一次"
            value={data.catchUpPolicy === 'run_latest'}
            set={(b) => set({ ...data, catchUpPolicy: b ? 'run_latest' : 'skip' })}
          />
          {data.catchUpPolicy === 'run_latest' && (
            <Num
              label="补跑窗口（小时）"
              value={data.catchUpWindowHours ?? 48}
              max={168}
              set={(catchUpWindowHours) => set({ ...data, catchUpWindowHours })}
            />
          )}
        </div>
        <div className="row">
          <span className="grow" />
          <button onClick={close}>取消</button>
          <Action
            className="primary"
            disabled={
              !result?.valid ||
              !data.name.trim() ||
              (customMode && !customPrompt.trim()) ||
              (!advanced && quick.mode === 'custom_dates' && quick.customDates.length === 0)
            }
            run={async () => {
              const rawWindow = data.catchUpWindowHours ?? 48;
              const safeWindow = Number.isFinite(rawWindow)
                ? Math.min(168, Math.max(1, Math.round(rawWindow)))
                : 48;
              const nextPayload: Record<string, unknown> = { ...(data.payload ?? {}) };
              if (customMode) {
                nextPayload.customPrompt = customPrompt.trim();
                nextPayload.outputTarget = outputTarget;
                delete nextPayload.summaryKind;
              } else {
                delete nextPayload.customPrompt;
                delete nextPayload.outputTarget;
                if (taskKind === 'weekly_summary') nextPayload.summaryKind = 'weekly';
                else delete nextPayload.summaryKind;
              }
              if (!advanced && quick.mode === 'workday') {
                nextPayload.dayFilter = 'workday';
                delete nextPayload.customDates;
              } else if (!advanced && quick.mode === 'non_workday') {
                nextPayload.dayFilter = 'non_workday';
                delete nextPayload.customDates;
              } else if (!advanced && quick.mode === 'custom_dates') {
                delete nextPayload.dayFilter;
                nextPayload.customDates = normalizeCustomDates(quick.customDates);
              } else if (!advanced) {
                delete nextPayload.dayFilter;
                delete nextPayload.customDates;
              }
              const input: UpsertScheduledJobInput = {
                ...(data.id ? { id: data.id } : {}),
                name: data.name.trim(),
                ...(data.description !== undefined ? { description: data.description } : {}),
                jobType:
                  taskKind === 'weekly_summary' || taskKind === 'custom_prompt'
                    ? 'daily_summary'
                    : taskKind,
                cronExpr: cron,
                ...(data.timezone ? { timezone: data.timezone } : {}),
                ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
                catchUpPolicy: data.catchUpPolicy ?? 'run_latest',
                catchUpWindowHours: safeWindow,
                payload: nextPayload
              };
              await ipc(scheduler.upsertJob(input));
              refresh();
              close();
              notify('任务已保存');
            }}
          >
            保存任务
          </Action>
        </div>
      </section>
    </div>
  );
}
function Detail({ run: r }: { run: JobRunRecord }) {
  const { vault } = useSpace();
  const file = typeof r.detail.relativePath === 'string' ? r.detail.relativePath : '';
  const fullPath =
    file && vault.exists && vault.vaultPath ? joinVaultPath(vault.vaultPath, file) : '';
  const providerUsed =
    typeof r.detail.providerUsed === 'string' ? r.detail.providerUsed : undefined;
  const modelUsed = typeof r.detail.modelUsed === 'string' ? r.detail.modelUsed : undefined;
  const statsObj = (r.detail.collectorStats ?? r.detail.collectors) as
    | Record<string, { status?: string; itemCount?: number }>
    | undefined;
  const collectorEntries =
    statsObj && typeof statsObj === 'object' ? Object.entries(statsObj) : [];
  return (
    <div className="stack" style={{ gap: 8, marginTop: 8 }}>
      {(providerUsed || modelUsed || fullPath) && <div className="row">
        {providerUsed && <em>Provider · {providerUsed}</em>}
        {modelUsed && <em>模型 · {modelUsed}</em>}
        {fullPath && <Action run={() => ipc(api.system.openPath(fullPath))}>{file}</Action>}
      </div>}
      {collectorEntries.length > 0 && (
        <div className="row" style={{ gap: 6 }}>
          {collectorEntries.map(([name, info]) => (
            <em key={name}>
              {name}: {info?.itemCount ?? 0} 条{info?.status ? ` (${info.status})` : ''}
            </em>
          ))}
        </div>
      )}
      {r.summaryText && r.summaryText !== r.errorMessage && <small>{r.summaryText}</small>}
      {r.errorMessage && <small className="warn">{r.errorMessage}</small>}
      {r.errorStack && r.errorStack !== r.errorMessage && <details>
        <summary>技术详情</summary><pre>{r.errorStack}</pre>
      </details>}
    </div>
  );
}
function History() {
  const { version, refresh, jobs } = useSpace();
  const [id, open] = useState(''),
    [jobFilter, setJobFilter] = useState(''),
    [offset, more] = useState(0);
  useEffect(() => {
    if (jobFilter && !jobs.some((j) => j.id === jobFilter)) {
      setJobFilter('');
      more(0);
      open('');
    }
  }, [jobs, jobFilter]);
  const limit = 30;
  const list = useRead(
    () =>
      scheduler.listRuns({
        ...(jobFilter ? { jobId: jobFilter } : {}),
        limit: limit + 1,
        offset
      }),
    [version, offset, jobFilter]
  );
  return (
    <section>
      <div className="row">
        <h2>运行历史</h2>
        <select
          aria-label="按任务筛选运行历史"
          value={jobFilter}
          onChange={(e) => {
            setJobFilter(e.target.value);
            more(0);
            open('');
          }}
        >
          <option value="">全部任务</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </select>
      </div>
      {!list?.length && <small>任务运行后，可在这里查看耗时与执行详情。</small>}
      {!!list?.length && <div className="run-history-scroll" key={jobFilter + ':' + offset} role="region" aria-label="任务执行记录" tabIndex={0}>
        {list.slice(0,limit).map(r => {
          const label = [stamp(r.startedAt), r.jobName || r.jobId, triggers[r.triggerType], r.periodKey].filter(Boolean).join(' · ');
          const message = r.errorMessage || r.summaryText || '';
          const canExpand = Boolean(message || r.errorStack || r.detail?.relativePath || r.detail?.providerUsed ||
            r.detail?.modelUsed || Object.keys(r.detail?.collectorStats ?? r.detail?.collectors ?? {}).length);
          return <div key={r.id} className="entry run-history-entry">
            <div className="run-history-head">
              <button type="button" className="run-history-link" aria-expanded={r.id === id}
                title={label} disabled={!canExpand} onClick={() => open(id === r.id ? '' : r.id)}>
                <span aria-hidden="true">{canExpand ? id === r.id ? '▾' : '▸' : ''}</span>
                <span>{label}</span>
              </button>
              {id !== r.id && <small className="run-brief" title={message}>{message}</small>}
              <div className="run-history-meta">
                <em data-status={r.status}>{status[r.status]}</em>
                <small>{r.durationMs == null ? '—' : r.durationMs < 1000 ? r.durationMs + ' ms' : (r.durationMs / 1000).toFixed(1) + ' 秒'}</small>
                {r.status === 'failed' && <Action run={() => execute(scheduler.retryRun(r.id), refresh)}>重试</Action>}
                {r.status !== 'running' && <Action className="run-delete" title={'删除运行记录 · ' + label} run={async () => {
                  if (!confirm('删除这条运行记录？\n' + label + '\n不会删除定时任务或已生成的文件。删除后无法从此记录重试。')) return;
                  const deleted = await ipc(scheduler.deleteRun(r.id));
                  if (id === r.id) open('');
                  if (offset && list.length === 1) more(offset - limit);
                  refresh();
                  notify(deleted ? '已删除运行记录' : '记录已不存在或正在运行');
                }}>删除</Action>}
              </div>
            </div>
            {r.id === id && <Detail run={r} />}
          </div>;
        })}
      </div>}
      {(offset > 0 || (list?.length ?? 0) > limit) && <div className="row">
        {offset > 0 && <button onClick={() => { open(''); more(offset - limit); }}>上一页</button>}
        {(list?.length ?? 0) > limit && <button onClick={() => { open(''); more(offset + limit); }}>更多记录</button>}
      </div>}
    </section>
  );
}
async function execute(request: ReturnType<typeof scheduler.runNow>, refresh: () => void) {
  const r: JobRunRecord = await ipc(request);
  refresh();
  notify(r.errorMessage || r.summaryText || status[r.status]);
}
function extractCronTime(cron: string, payload?: Record<string, unknown>): { freq: string; time: string } {
  const parts = cron.trim().split(/\s+/);
  const full = describe(cron, payload);
  if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    const time = `${parts[1].padStart(2, '0')}:${parts[0].padStart(2, '0')}`;
    const freq = full.replace(time, '').trim() || '定时执行';
    return { freq, time };
  }
  return { freq: full, time: '' };
}

function formatCountdown(iso?: string | null): string {
  if (!iso) return '';
  const diffMs = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return '';
  if (diffMs <= 60_000) return '即将运行';
  const totalMin = Math.round(diffMs / 60_000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days >= 1) return hours > 0 ? `还有 ${days} 天 ${hours} 小时` : `还有 ${days} 天`;
  if (hours >= 1) return mins > 0 ? `还有 ${hours} 小时 ${mins} 分钟` : `还有 ${hours} 小时`;
  return `还有 ${mins} 分钟`;
}

function jobTone(job: ScheduledJob): string {
  if (!job.enabled) return 'disabled';
  if (isCustomPromptJob(job.payload)) return 'custom';
  if (isWeeklySummaryJob(job.payload)) return 'weekly';
  if (job.jobType === 'daily_summary') return 'daily';
  if (job.jobType === 'collect_only') return 'weekly';
  if (job.jobType === 'monthly_summary') return 'monthly';
  return 'custom';
}

function Job({ job, edit }: { job: ScheduledJob; edit: () => void }) {
  const { refresh } = useSpace();
  const { freq, time } = extractCronTime(job.cronExpr, job.payload);
  const countdown = job.enabled ? formatCountdown(job.nextRunAt) : '';
  const failed = job.lastStatus === 'failed';
  const succeeded = job.lastStatus === 'success';
  const dayFilter = readDayFilter(job.payload);
  const customDates = normalizeCustomDates(job.payload?.customDates);
  const typeLabel = isCustomPromptJob(job.payload)
    ? '自定义 AI 任务'
    : isWeeklySummaryJob(job.payload)
      ? '每周复盘总结'
      : types[job.jobType];
  return (
    <section className="automation-job-card" data-tone={jobTone(job)}>
      <div className="automation-job-head">
        <span className="automation-job-icon"><Timer /></span>
        <h2 className="grow">{job.name}</h2>
        <Toggle
          label={job.enabled ? '启用' : '停用'}
          value={job.enabled}
          set={async (b) => {
            await ipc(scheduler.toggleJob(job.id, b));
            refresh();
          }}
        />
      </div>

      <div className="automation-job-schedule">
        <div className="automation-job-freq">{freq}</div>
        {time && <div className="automation-job-time">{time}</div>}
        <small className="automation-job-desc">{job.description}</small>
      </div>

      <div className="automation-job-next">
        <span className="automation-job-meta-label">下次运行</span>
        <div className="automation-job-next-val">
          <b>{job.enabled ? stamp(job.nextRunAt) : '已暂停'}</b>
          {countdown && <small>· {countdown}</small>}
        </div>
        <div className="automation-job-tags">
          <em>{job.isBuiltin ? '系统内置' : '自定义'}</em>
          <em>{typeLabel}</em>
          {dayFilter === 'workday' && <em>仅工作日</em>}
          {dayFilter === 'non_workday' && <em>仅非工作日</em>}
          {customDates.length > 0 && (
            <em title={customDates.join('、')}>自定义日期 · {customDates.length}天</em>
          )}
          <em>
            {job.catchUpPolicy === 'skip' ? '错过跳过' : '自动补跑 · ' + job.catchUpWindowHours + 'h'}
          </em>
          <code title="Cron 表达式">{job.cronExpr}</code>
        </div>
      </div>

      <div className="automation-job-status" data-state={job.lastStatus}>
        <span className="automation-status-dot" />
        <span>
          上次 {stamp(job.lastRunAt)} · {succeeded ? '运行成功' : failed ? '运行失败' : status[job.lastStatus]}
        </span>
      </div>

      <div className="row automation-job-actions">
        <Action
          disabled={job.lastStatus === 'running'}
          run={() => execute(scheduler.runNow(job.id), refresh)}
        >
          <Play />
          {failed ? '重试' : '立即执行'}
        </Action>
        <button onClick={edit}>编辑</button>
        {!job.isBuiltin && (
          <Action
            run={async () => {
              if (confirm('删除任务及其历史记录？')) {
                await ipc(scheduler.deleteJob(job.id));
                refresh();
              }
            }}
          >
            删除
          </Action>
        )}
      </div>
    </section>
  );
}
export default function Automations() {
  const { jobs } = useSpace();
  const [job, edit] = useState<UpsertScheduledJobInput>();
  const [focusAi, setFocusAi] = useState(false);
  const enabledCount = jobs.filter((j) => j.enabled).length;
  const failedCount = jobs.filter((j) => j.lastStatus === 'failed').length;
  const openNew = (withAi: boolean) => {
    setFocusAi(withAi);
    edit({
      name: '',
      jobType: 'collect_only',
      cronExpr: '0 21 * * *',
      enabled: true,
      catchUpPolicy: 'run_latest',
      catchUpWindowHours: 48
    });
  };
  return (
    <>
      <div className="row">
        <div className="grow">
          <h1>定时任务自动化</h1>
          <div className="automation-summary-strip">
            <span>共 <b>{jobs.length}</b> 个任务</span>
            <span>·</span>
            <span>运行中 <b>{enabledCount}</b> 个</span>
            {failedCount > 0 && (
              <>
                <span>·</span>
                <span className="automation-summary-warn">异常 <b>{failedCount}</b> 个</span>
              </>
            )}
          </div>
        </div>
        <button type="button" className="automation-ai-trigger" onClick={() => openNew(true)}>
          <Sparkles />
          AI 建任务
        </button>
        <button className="primary" onClick={() => openNew(false)}>
          <Plus />
          新建定时任务
        </button>
      </div>
      <div className="cols">
        {jobs.map((j) => (
          <Job job={j} key={j.id} edit={() => { setFocusAi(false); edit(j); }} />
        ))}
      </div>
      <History />
      {job && <Editor job={job} focusAi={focusAi} close={() => edit(undefined)} />}
    </>
  );
}
