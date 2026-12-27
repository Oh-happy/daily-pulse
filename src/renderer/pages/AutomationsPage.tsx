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
function Detail({ id }: { id: string }) {
  const { version, vault } = useSpace();
  const r = useRead(() => scheduler.getRunDetail(id), [id, version]);
  if (!r) return null;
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
      <div className="row">
        {providerUsed && <em>Provider · {providerUsed}</em>}
        {modelUsed && <em>模型 · {modelUsed}</em>}
        {fullPath && <Action run={() => ipc(api.system.openPath(fullPath))}>{file}</Action>}
      </div>
      {collectorEntries.length > 0 && (
        <div className="row" style={{ gap: 6 }}>
          {collectorEntries.map(([name, info]) => (
            <em key={name}>
              {name}: {info?.itemCount ?? 0} 条{info?.status ? ` (${info.status})` : ''}
            </em>
          ))}
        </div>
      )}
      {(r.errorMessage || r.errorStack) && (
        <pre className="warn">
          {[r.errorMessage, r.errorStack].filter(Boolean).join('\n')}
        </pre>
      )}
      <pre>{JSON.stringify(r.detail, null, 2)}</pre>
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
        limit,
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
      {list?.map((r) => (
        <div key={r.id} className="entry">
          <div className="row">
            <button className="grow" onClick={() => open(id === r.id ? '' : r.id)}>
              {stamp(r.startedAt)} · {r.jobName || r.jobId} · {triggers[r.triggerType]} · {r.periodKey}
            </button>
            <em data-status={r.status}>{status[r.status]}</em>
            <small>{r.durationMs === null ? '—' : r.durationMs + ' ms'}</small>
            {r.status === 'failed' && (
              <Action run={() => execute(scheduler.retryRun(r.id), refresh)}>重试本次执行</Action>
            )}
          </div>
          <small>{r.summaryText || r.errorMessage}</small>
          {r.id === id && <Detail id={id} />}
        </div>
      ))}
      <div className="row">
        {offset > 0 && <button onClick={() => more(offset - limit)}>上一页</button>}
        {list?.length === limit && <button onClick={() => more(offset + limit)}>更多记录</button>}
      </div>
    </section>
  );
}
async function execute(request: ReturnType<typeof scheduler.runNow>, refresh: () => void) {
  const r: JobRunRecord = await ipc(request);
  refresh();
  notify(r.errorMessage || r.summaryText || status[r.status]);
}
function Job({ job, edit }: { job: ScheduledJob; edit: () => void }) {
  const { refresh } = useSpace();
  return (
    <section>
      <div className="row">
        <Timer />
        <h2>{job.name}</h2>
        <Toggle
          label={job.enabled ? '启用' : '停用'}
          value={job.enabled}
          set={async (b) => {
            await ipc(scheduler.toggleJob(job.id, b));
            refresh();
          }}
        />
      </div>
      <small>{job.description}</small>
      <div className="row">
        <em>{job.isBuiltin ? '系统内置' : '自定义'}</em>
        <em>{isCustomPromptJob(job.payload) ? '自定义 AI 任务' : types[job.jobType]}</em>
        <em>
          {job.catchUpPolicy === 'skip' ? '错过跳过' : '自动补跑 · ' + job.catchUpWindowHours + 'h'}
        </em>
      </div>
      <p>
        {describe(job.cronExpr)}　<code>{job.cronExpr}</code>
      </p>
      <small>
        下次 {stamp(job.nextRunAt)}　上次 {stamp(job.lastRunAt)} · {status[job.lastStatus]}
      </small>
      <div className="row">
        <Action
          disabled={job.lastStatus === 'running'}
          run={() => execute(scheduler.runNow(job.id), refresh)}
        >
          <Play />
          立即执行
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
  return (
    <>
      <div className="row">
        <div className="grow">
          <h1>定时任务自动化</h1>
          <small>按计划归集记录，休眠后自动补跑最近一次。</small>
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
