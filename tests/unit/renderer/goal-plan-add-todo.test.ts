import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/DetailDialog', () => ({
  DetailDialog: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'aria-label': title }, children)
}));

const dialogPath = '../../../src/renderer/components/GoalPlanAddTodoDialog';
const { GoalPlanAddTodoDialog, parseBatchTodoLines } = await import(dialogPath);

describe('parseBatchTodoLines', () => {
  it('trims lines, ignores blank lines, and keeps plain todo titles', () => {
    const result = parseBatchTodoLines('  第一条  \n\n  \r\n第二条\n', 'todo');
    expect(result.error).toBeUndefined();
    expect(result.items).toEqual([
      { raw: '第一条', title: '第一条' },
      { raw: '第二条', title: '第二条' }
    ]);
  });

  it('prefixes question lines with [待确认] without duplicating existing prefix', () => {
    const result = parseBatchTodoLines('触发条件放哪里合适？\n[待确认] 接口是否支持批量查询？', 'question');
    expect(result.error).toBeUndefined();
    expect(result.items).toEqual([
      { raw: '触发条件放哪里合适？', title: '[待确认] 触发条件放哪里合适？' },
      { raw: '[待确认] 接口是否支持批量查询？', title: '[待确认] 接口是否支持批量查询？' }
    ]);
  });

  it('rejects lines with markdown comment markers, overlong text, or inline date suffixes', () => {
    expect(parseBatchTodoLines('正常\n含有 <!-- 注释 -->', 'todo').error).toContain('第 2 行');
    expect(parseBatchTodoLines('a'.repeat(501), 'todo').error).toContain('超过 500 字符');
    expect(parseBatchTodoLines('补充触发条件 @2027-01-19', 'todo').error).toContain('截止日期');
  });
});

describe('GoalPlanAddTodoDialog renderer', () => {
  it('renders target goal/plan info, kind toggles, textarea, group select and date input', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoalPlanAddTodoDialog, {
        goalTitle: '幻觉检测上线',
        planTitle: '需求拆解',
        groups: ['本周待办', '工作'],
        onClose: vi.fn(),
        onSubmit: vi.fn(async () => ({ failedLines: [] }))
      })
    );
    expect(html).toContain('添加待办到计划');
    expect(html).toContain('幻觉检测上线');
    expect(html).toContain('需求拆解');
    expect(html).toContain('待办');
    expect(html).toContain('待确认');
    expect(html).toContain('<textarea');
    expect(html).toContain('本周待办');
    expect(html).toContain('type="date"');
  });
});
