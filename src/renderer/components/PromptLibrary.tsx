import { useState } from 'react';
import { AlertTriangle, Copy, RotateCcw } from 'lucide-react';
import * as library from '@shared/constants/prompt-library';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import type { PromptsConfig, ScheduledJob } from '@shared/types';
import { Action, api, ipc, notify, useRead, useSpace } from './ui';
import '../styles/prompt-library.css';

type TemplateKey = 'dailyTemplate' | 'monthlyTemplate' | library.PromptOverrideKey;
type Drafts = Partial<Record<TemplateKey, string>>;
type Entry = {
  key: TemplateKey;
  group: string;
  name: string;
  note?: string;
  variables?: readonly string[];
};
const dailyVariables = ['date', 'weekday', 'collected_context', 'user_notes', 'existing_roadmap'] as const;
const monthlyVariables = ['month', 'daily_summaries', 'user_reflections', 'previous_month_summary', 'monthly_app_stats', 'roadmap', 'existing_milestones'] as const;
export const PROMPT_ENTRIES: readonly Entry[] = [
  {group:'个人复盘',name:'每日总结',key:'dailyTemplate',variables:dailyVariables},
  {group:'个人复盘',name:'每周总结',key:'weeklyPersonal',note:'生成时独立附加本周记录、计划和统计数据。'},
  {group:'个人复盘',name:'月度成长',key:'monthlyTemplate',variables:monthlyVariables},
  {group:'工作汇报',name:'日报',key:'workDaily',note:'本次确认的工作事实由系统另外附加，不需要手写变量。'},
  {group:'工作汇报',name:'周报',key:'workWeekly',note:'只使用本次获准写入工作汇报的素材。'},
  {group:'工作汇报',name:'月报',key:'workMonthly',note:'本次确认的工作事实与里程碑输出约束由系统另外附加。'},
  {group:'AI 对话',name:'日报复盘',key:'chatDaily'},
  {group:'AI 对话',name:'周报复盘',key:'chatWeekly'},
  {group:'AI 对话',name:'月报复盘',key:'chatMonthly'},
  {group:'AI 对话',name:'目标拆解',key:'chatGoal'},
  {group:'AI 对话',name:'网页伴读',key:'chatBrowser'},
  {group:'AI 对话',name:'全局问答',key:'chatGlobal'},
  {group:'阅读与收集',name:'长文分段提炼',key:'readingPart'},
  {group:'阅读与收集',name:'文章摘要与标签',key:'readingSummary'},
  {group:'阅读与收集',name:'智能拆分',key:'captureSplit'},
  {group:'定时任务',name:'自定义任务系统指令',key:'scheduledSystem',note:'公共模板适用于自定义 AI 任务。每个任务的专用提示词也在下方列出。'}
];
export function promptDefault(key: TemplateKey): string {
  if (key === 'dailyTemplate' || key === 'monthlyTemplate') return DEFAULT_APP_SETTINGS['prompts.config'][key];
  return library.DEFAULT_PROMPT_OVERRIDES[key];
}
export function promptValue(config: PromptsConfig, key: TemplateKey): string {
  if (key === 'dailyTemplate' || key === 'monthlyTemplate') return config[key] ?? promptDefault(key);
  return library.customizedPrompt(config, key);
}
export function missingPromptVariables(key: TemplateKey, text: string): string[] {
  return [...(PROMPT_ENTRIES.find(e => e.key === key)?.variables ?? [])]
    .filter(variable => !text.toLowerCase().includes('{{' + variable + '}}'));
}
export function promptSavePatch(key: TemplateKey, text: string) {
  if (key === 'dailyTemplate' || key === 'monthlyTemplate') return { [key]: text };
  return { overrides: { [key]: text } };
}

function promptJobRows(jobs: ScheduledJob[]) {
  return jobs.flatMap(job => typeof job.payload?.customPrompt === 'string' && job.payload.customPrompt.trim()
    ? [{ id: 'job:' + job.id, name: job.name, text: job.payload.customPrompt }] : []);
}

export function PromptLibrary() {
  const prompts = useRead(api.ai.getPrompts, []);
  const jobs = useRead(api.scheduler.listJobs, []);
  const { go } = useSpace();
  if (!prompts) return <small>读取模板中…</small>;
  return <PromptLibraryEditor initial={prompts} jobs={jobs ?? []} openJobs={() => go(3)} />;
}

export function PromptLibraryEditor({ initial, jobs, openJobs }: {initial: PromptsConfig; jobs: ScheduledJob[]; openJobs: () => void}) {
  const [saved, setSaved] = useState(initial);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [selected, select] = useState<string>('dailyTemplate');
  const [saving, setSaving] = useState(false);
  const jobRows = promptJobRows(jobs);
  const entry = PROMPT_ENTRIES.find(e => e.key === selected);
  const job = jobRows.find(row => row.id === selected);
  const current = entry ?? (!job ? PROMPT_ENTRIES[0] : undefined);
  const key = current?.key;
  const value = key ? drafts[key] ?? promptValue(saved, key) : job?.text ?? '';
  const dirty = (k: TemplateKey) => drafts[k] !== undefined && drafts[k] !== promptValue(saved, k);
  const changed = PROMPT_ENTRIES.some(({key}) => dirty(key));
  const missing = key ? missingPromptVariables(key, value) : [];
  const invalidLength = value.length > library.MAX_PROMPT_CHARS;
  const invalidText = invalidLength || !value.trim() || value.includes('\0');
  const baselineLength = key ? promptDefault(key).length : value.length;
  const difference = value.length - baselineLength;
  function change(k: TemplateKey, text: string) {
    setDrafts(previous => ({...previous, [k]: text}));
  }
  async function save(k: TemplateKey, text: string) {
    setSaving(true);
    try {
      const next = await ipc(api.ai.savePrompts(promptSavePatch(k, text)));
      setSaved(next);
      setDrafts(previous => {
        if (previous[k] !== text) return previous;
        const updated = {...previous};
        delete updated[k];
        return updated;
      });
      notify('已保存' + PROMPT_ENTRIES.find(e => e.key === k)?.name + '模板（影响后续请求）');
    } finally {
      setSaving(false);
    }
  }

  return <section data-dirty={changed} className="prompt-library">
    <nav aria-label="提示词目录">
      <b>内置模板 · {PROMPT_ENTRIES.length}</b>
      {PROMPT_ENTRIES.map((item,i) => <div key={item.key}>
        {item.group !== PROMPT_ENTRIES[i-1]?.group && <small>{item.group}</small>}
        <button type="button" aria-pressed={key===item.key} onClick={()=>select(item.key)}>
          <span>{item.name}</span><small>{dirty(item.key) ? '未保存' : promptValue(saved,item.key) !== promptDefault(item.key) ? '已自定义' : '可编辑'}</small>
        </button>
      </div>)}
      {!!jobRows.length && <div className="prompt-job-list"><small>任务专用提示词 · {jobRows.length}</small>
        {jobRows.map(row => <button key={row.id} type="button" aria-pressed={row.id===job?.id} onClick={()=>select(row.id)}>
          <span>{row.name}</span><small>任务编辑</small>
        </button>)}
      </div>}
    </nav>
    <div className="stack prompt-detail">
      <div className="row"><h2 className="grow">{current ? current.group + ' · ' + current.name : '定时任务 · ' + job?.name}</h2>
        <small>{key ? '可编辑' : '按任务管理'}</small>
        <Action run={async()=>{await navigator.clipboard.writeText(value);notify('已复制提示词');}}><Copy size={14}/>复制</Action>
      </div>
      <div className="prompt-meta-bar">
        <small className="grow">{current?.note ?? (job ? '这是定时任务自己的专用指令，与公共模板分开保存。' : '自定义生成语气、重点和输出内容。')}</small>
        <details className="prompt-token-tip">
          <summary><AlertTriangle size={13} aria-hidden="true" /> Token 用量说明</summary>
          <p>修改模板会影响 Token 用量和费用。模板越长，通常输入 Token 越多。实际消耗取决于模型、变量展开后的素材、上下文、会话历史及生成内容。一键生成两版共需两次报告生成调用（失败重试另计）。这里只统计字符数，不等于实际 Token；保存仅影响后续请求，不会立即调用 AI 或修改旧报告。</p>
        </details>
      </div>
      {current?.variables?.length ? <>
        <div className="prompt-variables"><small>可用变量</small>
          <div>{current.variables.map(variable => <code key={variable}>{'{{'+variable+'}}'}</code>)}</div>
        </div>
        {!!missing.length && <div className="notice warn" role="alert">模板缺少 {missing.map(v=>'{{'+v+'}}').join('、')}，相应数据可能不会进入模板，请确认是否有意省略。</div>}
      </> : null}
      <textarea key={selected} aria-label={(current?.name ?? job?.name ?? '模板')+'提示词'} className="editor" readOnly={!key}
        spellCheck={false} value={value} onChange={e=>{if(key) change(key,e.target.value);}} />
      <div className="prompt-char-stats">
        <small>当前 {value.length.toLocaleString()} 字符 {key && <> / 上限 {library.MAX_PROMPT_CHARS.toLocaleString()}</>}</small>
        {!!key && <small>默认 {baselineLength.toLocaleString()} 字符{difference !== 0 ? ' · '+(difference>0?'+':'')+difference.toLocaleString() : ''}</small>}
      </div>
      {invalidText && !invalidLength && key && value.length > 0 && value.includes('\0') && <div className="notice warn" role="alert">模板包含无效字符，请移除后保存。</div>}
      {invalidLength && key && <div className="notice warn" role="alert">模板超过系统字符上限，请精简后保存。</div>}
      {key && <>
        <details><summary>系统固定保护（不可编辑）</summary>
          <p>系统仍保留素材授权校验，以及固定的事实、防注入和所需输出格式指令。模板不能取消这些保护。</p>
          {key === 'dailyTemplate' || key === 'monthlyTemplate' ? <pre>{key === 'dailyTemplate' ? library.dailySystem(false) : library.monthlySystem(false)}</pre> : null}
        </details>
        <div className="row prompt-actions">
          <Action className="primary" disabled={saving || !dirty(key) || invalidText}
            run={()=>save(key,value)}>保存当前模板</Action>
          <button type="button" disabled={saving || value===promptDefault(key)} onClick={()=>{
            if(confirm('恢复当前模板的默认内容？保存后生效，不会改变其他模板。')) change(key,promptDefault(key));
          }}><RotateCcw size={14}/>恢复当前默认值</button>
        </div>
        {changed && <small>未保存的模板会继续保留草稿，切换模板不会丢失；离开设置页前请保存。</small>}
      </>}
      {job && !key && <div className="row"><button type="button" className="primary" onClick={openJobs}>前往定时任务编辑「{job.name}」</button></div>}
    </div>
  </section>;
}
