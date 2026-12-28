import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { DEFAULT_PROMPT_OVERRIDES, PROMPT_OVERRIDE_KEYS } from '@shared/constants/prompt-library';
import type { PromptOverrideKey, ScheduledJob } from '@shared/types';

vi.mock('../../../src/renderer/components/ui', () => ({
  Action: (props: {disabled?:boolean; children:React.ReactNode}) => React.createElement('button',{type:'button',disabled:props.disabled},props.children),
  api: {}, ipc:vi.fn(), notify:vi.fn(), useRead:vi.fn(), useSpace:vi.fn()
}));
vi.stubGlobal('React', React);
afterAll(()=>vi.unstubAllGlobals());
const path = '../../../src/renderer/components/PromptLibrary';
const { PromptLibraryEditor, PROMPT_ENTRIES, promptSavePatch, missingPromptVariables, promptDefault, promptValue } = await import(path);
const defaults = DEFAULT_APP_SETTINGS['prompts.config'];
it('makes each of the 16 built-in prompt entries editable with the matching runtime default', () => {
  const keys = PROMPT_ENTRIES.map((entry: { key: string })=>entry.key);
  expect(keys).toHaveLength(16);
  expect(new Set(keys)).toEqual(new Set(['dailyTemplate','monthlyTemplate',...PROMPT_OVERRIDE_KEYS]));
  for (const key of PROMPT_OVERRIDE_KEYS) {
    expect(promptDefault(key)).toBe(DEFAULT_PROMPT_OVERRIDES[key]);
    expect(promptValue(defaults,key)).toBe(DEFAULT_PROMPT_OVERRIDES[key]);
  }
  expect(promptValue(defaults,'dailyTemplate')).toBe(defaults.dailyTemplate);
  expect(promptValue(defaults,'monthlyTemplate')).toBe(defaults.monthlyTemplate);
  const html = renderToStaticMarkup(React.createElement(PromptLibraryEditor,{
    initial:defaults,jobs:[],openJobs:vi.fn()
  }));
  expect(html).toContain('内置模板 · 16');
  expect(html.match(/>可编辑<\/small>/g)).toHaveLength(17);
  expect(html).not.toContain('readonly');
  expect(html).toContain('修改模板会影响 Token 用量和费用');
  expect(html).toContain('不等于实际 Token');
  expect(html).toContain('共需两次报告生成调用');
  expect(html).toContain('系统固定保护（不可编辑）');
});
it('reads customized values and writes sparse single-key patches, including restoring current defaults',()=>{
  const key: PromptOverrideKey = 'chatBrowser';
  const config={...defaults,overrides:{chatBrowser:'网页摘要',chatGoal:'目标模板'}};
  expect(promptValue(config,key)).toBe('网页摘要');
  expect(promptValue(config,'chatGoal')).toBe('目标模板');
  expect(promptSavePatch(key,'改写')).toEqual({overrides:{chatBrowser:'改写'}});
  expect(promptSavePatch(key,promptDefault(key))).toEqual({overrides:{chatBrowser:DEFAULT_PROMPT_OVERRIDES.chatBrowser}});
  expect(promptSavePatch('dailyTemplate','改写日报')).toEqual({dailyTemplate:'改写日报'});
});
it('warns about missing original context variables and matches case-insensitive runtime interpolation',()=>{
  expect(missingPromptVariables('dailyTemplate',defaults.dailyTemplate)).toEqual([]);
  expect(missingPromptVariables('monthlyTemplate',defaults.monthlyTemplate)).toEqual([]);
  expect(missingPromptVariables('dailyTemplate','{{DATE}}')).toEqual(['weekday','collected_context','user_notes','existing_roadmap']);
  expect(missingPromptVariables('workDaily','只写工作成果')).toEqual([]);
});
it('lists custom scheduled prompts separately instead of treating them as template overrides',()=>{
  const job={id:'j-1',name:'自定义工作周报',payload:{customPrompt:'提炼本周任务'}} as unknown as ScheduledJob;
  const html=renderToStaticMarkup(React.createElement(PromptLibraryEditor,{
    initial:defaults,jobs:[job],openJobs:vi.fn()
  }));
  expect(html).toContain('任务专用提示词 · 1');
  expect(html).toContain('自定义工作周报');
  expect(html).toContain('任务编辑');
});
