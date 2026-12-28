import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { RawMarkdownFile } from '@shared/types';
import { parseGoalsMarkdown, serializeGoalsMarkdown, type GoalItem } from '../../../src/renderer/lib/goals';
import { eventPlanLink, taskPlanLink } from '../../../src/renderer/lib/goal-task-links';
import { tasks } from '../../../src/renderer/lib/roadmap';
import { saveMeetingPlanLink, saveTodoPlanLink, todoGoalsPath, todoRoadmapPath } from '../../../src/renderer/lib/todo-plan-write';

vi.mock('../../../src/renderer/components/ui', () => ({
  api: {},
  ipc: vi.fn(),
  Action: ({ children, disabled }: { children: React.ReactNode; disabled: boolean }) =>
    React.createElement('button', { disabled }, children)
}));
vi.mock('../../../src/renderer/components/DetailDialog', () => ({
  DetailDialog: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'aria-label': title }, children)
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const pickerPath = '../../../src/renderer/components/TodoPlanPicker';
const { TodoPlanPicker, TodoPlanTag } = await import(pickerPath);
const id = '00000000-0000-4000-8000-000000000001';
const plan = { id: 'plan-a', title: '幻觉检测系统建设', taskIds: [] as string[] };
const other = { id: 'plan-b', title: 'Agent 实践', taskIds: [id] };
const goals: GoalItem[] = [
  { id: 'goal-a', title: '提升工程化能力', status: 'active', horizon: 'long_term', steps: [], plans: [plan, other] }
];
const destination = { goalId: 'goal-a', planId: 'plan-a' };
const file = (content: string, sha256 = 'a'.repeat(64)): RawMarkdownFile => ({ content, sha256, mtimeMs: 0 });
const goalFile = file(serializeGoalsMarkdown(goals) + '\n> 写给自己的历史备注须留下。\n');
const fixture = (roadmap = file('## 日常待办\n- [x] 下线旧服务 <!-- plan-id:' + id + ' -->\n', 'b'.repeat(64))) => {
  let current: RawMarkdownFile | null = roadmap;
  const save = vi.fn(async (_content: string, _sha: string, _vaultPath: string) => {});
  return {
    save,
    input: { task: tasks(roadmap.content)[0], roadmapSha: roadmap.sha256, goalSnapshot: goalFile,
      destination, vaultPath: '/work/vault' },
    ports: { assertScope: vi.fn(async () => {}),
      read: vi.fn(async (path: string) => path === todoGoalsPath ? goalFile : path === todoRoadmapPath ? current : null),
      identify: vi.fn(async () => {
        current = file(roadmap.content.replace('- [x] 下线旧服务', '- [x] 下线旧服务 <!-- plan-id:' + id + ' -->'));
        return id;
      }), save }
  };
};

describe('待办计划关联', () => {
  it('按稳定标识移动到一个新计划，保留目标文件其他内容', async () => {
    const { input, ports, save } = fixture();
    await saveTodoPlanLink(input, ports);
    expect(ports.identify).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(expect.stringContaining('> 写给自己的历史备注须留下。'), goalFile.sha256, '/work/vault');
    const result = parseGoalsMarkdown(save.mock.calls[0][0]);
    expect(taskPlanLink(result, id)).toEqual(destination);
    expect(result[0].plans?.[1].taskIds).toEqual([]);
  });

  it('解除关联只写目标文件，不修改待办或完成状态', async () => {
    const { input, ports, save } = fixture();
    await saveTodoPlanLink({ ...input, destination: null }, ports);
    expect(ports.identify).not.toHaveBeenCalled();
    const result = parseGoalsMarkdown(save.mock.calls[0][0]);
    expect(taskPlanLink(result, id)).toBeUndefined();
    expect(input.task.done).toBe(true);
  });

  it('只有确认关联才标识旧待办，使用原始版本与知识库路径', async () => {
    const { input, ports, save } = fixture(file('## 日常待办\n- [x] 下线旧服务\n- [ ] 下线旧服务\n', 'b'.repeat(64)));
    await saveTodoPlanLink({ ...input, destination: null }, ports);
    expect(ports.identify).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    await saveTodoPlanLink(input, ports);
    expect(ports.identify).toHaveBeenCalledWith(1, input.roadmapSha, '/work/vault');
    expect(save).toHaveBeenCalledOnce();
  });

  it('拒绝旧版本或有重复 ID 的待办，绝不按标题猜测', async () => {
    const old = fixture(file('## 日常待办\n- [x] 下线旧服务\n', 'b'.repeat(64)));
    await expect(saveTodoPlanLink({ ...old.input, roadmapSha: 'c'.repeat(64) }, old.ports)).rejects.toThrow('待办已改动');
    expect(old.ports.identify).not.toHaveBeenCalled();
    const line = '- [x] 下线旧服务 <!-- plan-id:' + id + ' -->\n';
    const duplicate = fixture(file(line + line));
    await expect(saveTodoPlanLink(duplicate.input, duplicate.ports)).rejects.toThrow('重复');
    expect(duplicate.save).not.toHaveBeenCalled();
  });

  it('目标版本改变或工作区切换时不写入', async () => {
    const { input, ports, save } = fixture();
    await expect(saveTodoPlanLink({ ...input, goalSnapshot: file('', 'd'.repeat(64)) }, ports)).rejects.toThrow('目标或计划已改动');
    ports.assertScope.mockRejectedValueOnce(new Error('知识库已切换'));
    await expect(saveTodoPlanLink(input, ports)).rejects.toThrow('知识库已切换');
    expect(save).not.toHaveBeenCalled();
  });

  it('保持会议独立标识，不挪动待办关联；取消后只能解除关联', async () => {
    const { ports, save } = fixture();
    const event = { id, title: 'Agent 会议', state: 'scheduled' as const, revision: 1, timezone: 'Asia/Shanghai',
      startAt: '2026-12-29T01:00:00.000Z', endAt: '2026-12-29T02:00:00.000Z', reminderMinutes: null,
      createdAt: '2026-12-28T01:00:00.000Z', updatedAt: '2026-12-28T01:00:00.000Z' };
    const input = { event, destination, goalSnapshot: goalFile, vaultPath: '/work/vault' };
    await saveMeetingPlanLink(input, { ...ports, readEvents: async () => [event] });
    const saved = save.mock.calls[0][0], linked = parseGoalsMarkdown(saved);
    expect(ports.read).not.toHaveBeenCalledWith(todoRoadmapPath);
    expect(save).toHaveBeenCalledWith(saved, goalFile.sha256, '/work/vault');
    expect(eventPlanLink(linked, id)).toEqual(destination);
    expect(taskPlanLink(linked, id)).toEqual({ goalId: 'goal-a', planId: other.id });
    const cancelled = { ...event, revision: 2, state: 'cancelled' as const };
    await expect(saveMeetingPlanLink(input, { ...ports, readEvents: async () => [cancelled] })).rejects.toThrow('会议已改动');
    const linkedFile = file(saved, 'c'.repeat(64));
    const linkedPorts = { ...ports, read: vi.fn(async () => linkedFile), readEvents: async () => [cancelled] };
    await expect(saveMeetingPlanLink({ ...input, goalSnapshot: linkedFile, event: cancelled }, linkedPorts)).rejects.toThrow('会议已改动');
    await saveMeetingPlanLink({ ...input, destination: null, goalSnapshot: linkedFile, event: cancelled }, linkedPorts);
    expect(eventPlanLink(parseGoalsMarkdown(save.mock.calls[1][0]), id)).toBeUndefined();
    expect(taskPlanLink(parseGoalsMarkdown(save.mock.calls[1][0]), id)).toEqual({ goalId: 'goal-a', planId: other.id });
  });

  it('展现可选的关联标签和两级选择，默认不归属任何计划', () => {
    const tag = renderToStaticMarkup(React.createElement(TodoPlanTag, { taskTitle: '测试待办', goals, open: vi.fn() }));
    expect(tag).toContain('测试待办：关联计划');
    expect(tag).not.toContain(other.title);
    const html = renderToStaticMarkup(React.createElement(TodoPlanPicker, {
      title: '测试待办', goals, close: vi.fn(), save: vi.fn()
    }));
    expect(html).toContain('选择目标');
    expect(html).toContain('请先选择目标');
    expect(html).not.toContain('解除关联');
  });

  it('会议标签不使用同 ID 待办的计划，已取消只显示解除关联', () => {
    const linkedGoals = [{ ...goals[0], plans: [{ ...plan, eventIds: [id] }, other] }];
    const tag = renderToStaticMarkup(React.createElement(TodoPlanTag, {
      eventId: id, taskTitle: '测试会议', goals: linkedGoals, open: vi.fn()
    }));
    expect(tag).toContain(plan.title);
    expect(tag).not.toContain(other.title);
    const html = renderToStaticMarkup(React.createElement(TodoPlanPicker, {
      eventId: id, canAssociate: false, title: '测试会议', goals: linkedGoals, close: vi.fn(), save: vi.fn()
    }));
    expect(html).toContain('会议始终不计入任务完成率');
    expect(html).toContain('已取消的会议不可新建关联');
    expect(html).toContain('解除关联');
    expect(html).not.toContain('保存关联');
    expect(html).not.toContain('<select');
  });

  it('已关联显示计划标签和解除关联；无计划引导创建', () => {
    const tag = renderToStaticMarkup(React.createElement(TodoPlanTag, { taskId: id, taskTitle: '测试待办', goals, open: vi.fn() }));
    expect(tag).toContain(other.title);
    const html = renderToStaticMarkup(React.createElement(TodoPlanPicker, {
      taskId: id, title: '测试待办', goals, close: vi.fn(), save: vi.fn()
    }));
    expect(html).toContain('解除关联');
    expect(html).toContain(plan.title);
    const empty = renderToStaticMarkup(React.createElement(TodoPlanPicker, {
      title: '测试待办', goals: [], close: vi.fn(), save: vi.fn(), openGoals: vi.fn()
    }));
    expect(empty).toContain('还没有可关联的计划');
    expect(empty).toContain('前往目标与计划');
  });
});
