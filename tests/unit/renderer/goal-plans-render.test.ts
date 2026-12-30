import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RoadmapTask } from '../../../src/renderer/lib/roadmap';

const componentPath = '../../../src/renderer/components/GoalPlans';
const { GoalPlans } = await import(componentPath);
const completedId = '11111111-1111-4111-8111-111111111111';
const missingId = '22222222-2222-4222-8222-222222222222';
const ordinaryTaskId = '33333333-3333-4333-8333-333333333333';
const roadmap: RoadmapTask[] = [
  { planId: completedId, index: 0, done: true, name: '完成接口开发', displayName: '完成接口开发', group: '工作' },
  { planId: ordinaryTaskId, index: 1, done: false, name: '普通待办', displayName: '普通待办', group: '日常' }
];
const plan = { id: '44444444-4444-4444-8444-444444444444', title: '幻觉检测系统建设', taskIds: [completedId, missingId] };
const props = {
  plans: [plan], tasks: roadmap, tasksReady: true, disabled: false, onAdd: vi.fn(),
  onEdit: vi.fn(), onDelete: vi.fn(), onChangeDraft: vi.fn(),
  onSaveDraft: vi.fn(), onCancelDraft: vi.fn(), onOpenTask: vi.fn()
};

describe('Goal plans renderer', () => {
  it('renders only valid linked tasks and excludes missing references from progress', () => {
    const html = renderToStaticMarkup(React.createElement(GoalPlans, props));
    expect(html).toContain('幻觉检测系统建设');
    expect(html).toContain('完成接口开发');
    expect(html).toContain('title="编辑待办标题" aria-haspopup="dialog"');
    expect(html).toContain('已完成 1 / 1 条有效待办');
    expect(html).toContain('value="100"');
    expect(html).toContain('1 条关联待办已移除');
    expect(html).not.toContain('普通待办');
    expect(html).not.toContain('标记完成');
  });

  it('groups linked tasks and shows question state',()=>{
 const html=renderToStaticMarkup(React.createElement(GoalPlans,{...props,workspace:{questions:[{id:'q',planId:plan.id,title:'确认范围',status:'waiting'}],decisions:[]}}));
 expect(html).toContain('data-phase="waiting"');
 expect(html).toContain('<details><summary>已完成 1');
 expect(html).toContain('执行待办 (1/1)')
 })
  it('shows meeting links and historical manual marks without showing a task completion percentage', () => {
    const event = { id: missingId, title: '复盘会议', state: 'cancelled' as const, revision: 2, timezone: 'Asia/Shanghai',
      startAt: '2026-12-29T01:00:00.000Z', endAt: '2026-12-29T02:00:00.000Z', reminderMinutes: null,
      createdAt: '2026-12-28T01:00:00.000Z', updatedAt: '2026-12-28T01:00:00.000Z' };
    const html = renderToStaticMarkup(React.createElement(GoalPlans, { ...props,
      events: [event], plans: [{ ...plan, taskIds: [], eventIds: [event.id], done: true }] }));
    expect(html).toContain('尚未拆解');
    expect(html).toContain('复盘会议');
    expect(html).toContain('已取消');
    expect(html).toContain('关联会议 · 不计入任务完成率');
    expect(html).toContain('保留历史手动完成标记');
    expect(html).not.toContain('<progress');
  });

  it('shows unavailable rather than an invented progress while the roadmap is unreadable', () => {
    const html = renderToStaticMarkup(React.createElement(GoalPlans, { ...props, tasksReady: false }));
    expect(html).toContain('进度暂不可用');
    expect(html).not.toContain('<progress');
    expect(html).not.toContain('完成接口开发');
  });

  it('supports editing a plan and directs the user to associate tasks in the to-do page', () => {
    const empty = renderToStaticMarkup(React.createElement(GoalPlans, { ...props, plans: [] }));
    expect(empty).toContain('再到待办事项关联具体任务');
    const editing = renderToStaticMarkup(React.createElement(GoalPlans, { ...props, draft: { planId: plan.id, title: '修改后的计划' } }));
    expect(editing).toContain('aria-label="修改计划名称"');
    expect(editing).toContain('value="修改后的计划"');
    expect(editing).toContain('保存计划');
  });

  it('renders add-todo button only when onAddTask is provided', () => {
    const withoutAdd = renderToStaticMarkup(React.createElement(GoalPlans, props));
    expect(withoutAdd).not.toContain('添加待办到 ');
    const withAdd = renderToStaticMarkup(React.createElement(GoalPlans, { ...props, onAddTask: vi.fn() }));
    expect(withAdd).toContain('aria-label="添加待办到 幻觉检测系统建设"');
    expect(withAdd).toContain('添加待办');
  });
});
