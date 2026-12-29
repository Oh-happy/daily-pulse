import { useEffect, useState } from 'react';
import { Play, Plus, Timer } from 'lucide-react';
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
const editorTypes = {
  ...types,
  custom_prompt: '自定义 AI 任务'
};
const outputTargets = {
  quick_note: '保存到今日随手记',
  vault_custom: '写入知识库 Custom/ 目录'
};
function isCustomPromptJob(payload: Record<string, unknown> | undefined): boolean {
  return typeof payload?.customPrompt === 'string' && payload.customPrompt.trim().length > 0;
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
function Editor({ job, close }: { job: UpsertScheduledJobInput; close: () => void }) {
  const { refresh } = useSpace();
  const [data, set] = useState(job),
    [quick, update] = useState(parseCron(job.cronExpr) ?? parseCron('0 21 * * *')!);
  const [customMode, setCustomMode] = useState(() => isCustomPromptJob(job.payload));
  const [customPrompt, setCustomPrompt] = useState(() =>
    typeof job.payload?.customPrompt === 'string' ? job.payload.customPrompt : ''
  );
  const [outputTarget, setOutputTarget] = useState<'quick_note' | 'vault_custom'>(() =>
    job.payload?.outputTarget === 'vault_custom' ? 'vault_custom' : 'quick_note'
  );
  const [advanced, mode] = useState(parseCron(job.cronExpr) ? 0 : 1);
  const cron = advanced ? data.cronExpr : buildCron(quick);
  const [result, check] = useState<CronValidationResult>();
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
      <section role="dialog" aria-modal className="dialog">
        <h2>{job.id ? '编辑任务' : '新建定时任务'}</h2>
        <Field label="名称" value={data.name} set={(name) => set({ ...data, name })} />
        <Field
          label="描述"
          value={data.description}
          set={(description) => set({ ...data, description })}
        />
        {'isBuiltin' in job && job.isBuiltin ? (
          <small>系统内置 · {types[job.jobType]}</small>
        ) : (
          <Pick
            label="任务类型"
            options={editorTypes}
            value={customMode ? 'custom_prompt' : data.jobType}
            set={(selected) => {
              if (selected === 'custom_prompt') {
                setCustomMode(true);
                set({ ...data, jobType: 'daily_summary' });
              } else {
                setCustomMode(false);
                set({ ...data, jobType: selected });
              }
            }}
          />
        )}
        {customMode && (
          <div className="stack" style={{ gap: 8 }}>
            <label>
              自定义 AI 提示词（自动附带当日随手记、待办、长期目标与采集摘要）
              <textarea
                rows={4}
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
            else update(parseCron(cron) ?? quick);
            mode(i);
          }}
        />
        {advanced ? (
          <Field label="Cron 表达式" value={cron} set={(cronExpr) => set({ ...data, cronExpr })} />
        ) : (
          <div className="row">
            <Pick
              label="重复"
              options={{ daily: '每天', weekly: '每周', monthly: '每月最后一天' }}
              value={quick.mode}
              set={(mode) => update({ ...quick, mode })}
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
                      {d}
                    </option>
                  ))}
                </select>
              </label>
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
            disabled={!result?.valid || !data.name.trim() || (customMode && !customPrompt.trim())}
            run={async () => {
              const rawWindow = data.catchUpWindowHours ?? 48;
              const safeWindow = Number.isFinite(rawWindow)
                ? Math.min(168, Math.max(1, Math.round(rawWindow)))
                : 48;
              const nextPayload = customMode
                ? { ...(data.payload ?? {}), customPrompt: customPrompt.trim(), outputTarget }
                : (() => {
                    if (!data.payload) return undefined;
                    const rest = { ...data.payload };
                    delete rest.customPrompt;
                    delete rest.outputTarget;
                    return rest;
                  })();
              const input: UpsertScheduledJobInput = {
                ...(data.id ? { id: data.id } : {}),
                name: data.name.trim(),
                ...(data.description !== undefined ? { description: data.description } : {}),
                jobType: customMode ? 'daily_summary' : data.jobType,
                cronExpr: cron,
                ...(data.timezone ? { timezone: data.timezone } : {}),
                ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
                catchUpPolicy: data.catchUpPolicy ?? 'run_latest',
                catchUpWindowHours: safeWindow,
                ...(nextPayload ? { payload: nextPayload } : {})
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
function extractCronTime(cron: string): { freq: string; time: string } {
  const parts = cron.trim().split(/\s+/);
  const full = describe(cron);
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
  if (job.jobType === 'daily_summary') return 'daily';
  if (job.jobType === 'collect_only') return 'weekly';
  if (job.jobType === 'monthly_summary') return 'monthly';
  return 'custom';
}

function Job({ job, edit }: { job: ScheduledJob; edit: () => void }) {
  const { refresh } = useSpace();
  const { freq, time } = extractCronTime(job.cronExpr);
  const countdown = job.enabled ? formatCountdown(job.nextRunAt) : '';
  const failed = job.lastStatus === 'failed';
  const succeeded = job.lastStatus === 'success';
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
          <em>{isCustomPromptJob(job.payload) ? '自定义 AI 任务' : types[job.jobType]}</em>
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
  const enabledCount = jobs.filter((j) => j.enabled).length;
  const failedCount = jobs.filter((j) => j.lastStatus === 'failed').length;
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
        <button
          className="primary"
          onClick={() =>
            edit({
              name: '',
              jobType: 'collect_only',
              cronExpr: '0 21 * * *',
              enabled: true,
              catchUpPolicy: 'run_latest',
              catchUpWindowHours: 48
            })
          }
        >
          <Plus />
          新建定时任务
        </button>
      </div>
      <div className="cols">
        {jobs.map((j) => (
          <Job job={j} key={j.id} edit={() => edit(j)} />
        ))}
      </div>
      <History />
      {job && <Editor job={job} close={() => edit(undefined)} />}
    </>
  );
}
