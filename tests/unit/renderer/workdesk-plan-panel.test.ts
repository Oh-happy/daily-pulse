import * as React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { serializeGoalsMarkdown, parseGoalsMarkdown } from '../../../src/renderer/lib/goals';

const taskId = '12345678-1234-1234-1234-123456789abc';
const scope = { goalId: 'goal-1', planId: 'plan-1' };
const question = { ...scope, id: 'q1', title: '如何上线', revision: 3, status: 'waiting' };
let workspace: string, sha: string, raw: string, view: ReactTestRenderer;
const desk = {
  status: async () => ({ canWriteTasks: !!workspace, workspaceId: workspace }),
  listQuestions: vi.fn(),
  saveQuestion: vi.fn(),
  saveDecision: vi.fn(),
  addQuestionNote: vi.fn(),
  confirmQuestion: vi.fn(),
  deriveTask: vi.fn(),
  capture: vi.fn()
};
const save = vi.fn();
vi.mock('../../../src/renderer/components/ui', () => ({
  api: {
    workdesk: desk,
    markdown: {
      readRawFile: async () => ({ content: raw, sha256: sha }),
      getVaultStatus: async () => ({ vaultPath: '/vault' }),
      saveRawFile: save
    }
  },
  failure: String,
  ipc: async (value: unknown) => value,
  notify: vi.fn(),
  today: () => '2026-12-30'
}));
const path = '../../../src/renderer/components/WorkdeskCaptureForm';
vi.stubGlobal('React', React);
const { WorkdeskCaptureForm } = await import(path);
const storage = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value)
  });
  storage.clear();
  vi.resetAllMocks();
  workspace = 'A';
  sha = 'v1';
  raw = serializeGoalsMarkdown([
    {
      id: scope.goalId,
      horizon: 'monthly',
      status: 'active',
      title: '上线',
      steps: [],
      plans: [{ id: scope.planId, title: '准备', taskIds: [] }]
    }
  ]);
  save.mockImplementation(async (_path: string, text: string) => {
    raw = text;
    sha += 'x';
    return { sha256: sha };
  });
  desk.listQuestions.mockResolvedValue([question]);
  desk.deriveTask.mockResolvedValue({ planId: taskId });
});
afterEach(() => {
  act(() => view.unmount());
  vi.unstubAllGlobals();
});
const button = (name: string) => view.root.findAllByType('button').find((b) => b.children.includes(name));
const text = () => JSON.stringify(view.toJSON());
const change = async (label: string, value: string) => {
  await act(async () => {
    const field =
      view.root.findAll((n) => n.props['aria-label'] === label)[0] ??
      view.root
        .findAllByType('label')
        .find((n) => n.children.includes(label))!
        .find((n) => n.type === 'select' || n.type === 'input');
    field.props.onChange({ target: { value } });
  });
};
const click = async (name: string) => {
  const b = button(name)!;
  expect(b?.props.disabled).toBeFalsy();
  await act(async () => {
    b.props.onClick();
  });
};
async function mount() {
  await act(async () => {
    view = create(
      React.createElement(WorkdeskCaptureForm, {
        draftKey: crypto.randomUUID(),
        inputRef: React.createRef(),
        onLegacySave: vi.fn()
      })
    );
  });
  await click('计划');
}
async function select() {
  await mount();
  await change('关联目标', scope.goalId);
  await change('阶段计划', scope.planId);
}
const body = () => view.root.findByType('textarea').props.value;
const type = (value: string) => change('随手记内容', value);
it('isolates and validates remembered choices and only enables joining with a plan', async () => {
  await mount();
  expect(button('加入计划')).toBeUndefined();
  await change('关联目标', scope.goalId);
  expect(button('加入计划')).toBeUndefined();
  await change('阶段计划', scope.planId);
  expect(button('加入计划')?.props.disabled).toBe(true);
  act(() => view.unmount());
  await mount();
  expect(button('加入计划')).toBeDefined();
  act(() => view.unmount());
  workspace = 'B';
  await mount();
  expect(button('加入计划')).toBeUndefined();
  act(() => view.unmount());
  workspace = 'A';
  raw = '';
  await mount();
  expect(button('加入计划')).toBeUndefined();
});
it('keeps the original capture path outside local mode', async () => {
  workspace = '';
  await mount();
  expect(text()).not.toContain('关联目标');
  expect(button('存入收集箱')).toBeDefined();
});
it('creates and selects a plan under SHA and vault guards', async () => {
  await mount();
  await change('关联目标', scope.goalId);
  await click('+ 新建计划');
  await change('计划名称', '联调');
  sha = 'v2';
  await click('创建并选中');
  expect(save).not.toHaveBeenCalled();
  expect(text()).toContain('已变更');
  await click('刷新计划');
  await click('创建并选中');
  expect(save).toHaveBeenCalledWith('Plans/goals.md', expect.any(String), 'v2', {
    expectedVaultPath: '/vault'
  });
  expect(parseGoalsMarkdown(raw)[0].plans?.[1].title).toBe('联调');
  expect(button('加入计划')).toBeDefined();
});
it('renders type-specific fields and submits explicit owner and follow-up', async () => {
  await select();
  await change('事项类型', 'todo');
  expect(text()).toContain('本周待办');
  expect(text()).toContain('截止日期');
  await change('事项类型', 'decision');
  expect(text()).toContain('确认结论');
  expect(text()).toContain('2026-12-30');
  await change('事项类型', 'question');
  expect(text()).not.toContain('截止日期');
  await change('确认对象', '小王');
  await change('跟进日期', '2026-12-31');
  await type('何时验收');
  await click('加入计划');
  expect(desk.saveQuestion).toHaveBeenCalledWith({
    ...scope,
    status: 'open',
    title: '何时验收',
    owner: '小王',
    followUpAt: expect.any(String)
  });
  expect(desk.capture).not.toHaveBeenCalled();
});
it('keeps only failed lines and reuses the failed receipt even for duplicate titles', async () => {
  await select();
  await type('? 谁确认\n- 测试\n! 上线\n测试');
  desk.deriveTask.mockResolvedValueOnce({ planId: taskId }).mockRejectedValueOnce(Error('重试'));
  await click('加入计划');
  expect(body()).toBe('测试');
  await click('加入计划');
  expect(body()).toBe('');
  expect(desk.deriveTask.mock.calls[1][0].requestId).toEqual(desk.deriveTask.mock.calls[2][0].requestId);
  expect(desk.deriveTask.mock.calls[0][0].requestId).not.toEqual(desk.deriveTask.mock.calls[1][0].requestId);
  expect(desk.saveQuestion).toHaveBeenCalledTimes(1);
  expect(desk.saveDecision).toHaveBeenCalledTimes(1);
  expect(desk.capture).not.toHaveBeenCalled();
});
it('shows the empty question state', async () => {
  desk.listQuestions.mockResolvedValue([]);
  await select();
  await click('补充答案');
  expect(text()).toContain('该计划下暂无待确认问题');
  expect(button('确认并保存')?.props.disabled).toBe(true);
});
async function answer() {
  await select();
  await click('补充答案');
  expect(desk.listQuestions).toHaveBeenCalledWith({ ...scope, statuses: ['open', 'waiting'] });
  await change('待确认问题', 'q1');
  await type('明天发布');
}
it('appends notes without changing status or saving the original', async () => {
  await answer();
  await click('确认并保存');
  expect(desk.addQuestionNote).toHaveBeenCalledWith({
    questionId: 'q1',
    content: '明天发布',
    requestId: expect.any(String)
  });
  expect(desk.confirmQuestion).not.toHaveBeenCalled();
  expect(desk.capture).not.toHaveBeenCalled();
});
it('opts out of both side effects by default', async () => {
  desk.confirmQuestion.mockResolvedValue({});
  await answer();
  await click('确认最终结论');
  expect(view.root.findAllByProps({ type: 'checkbox' }).map((n) => n.props.checked)).toEqual([false, false]);
  await click('确认并保存');
  expect(desk.confirmQuestion.mock.calls[0][0]).toEqual({
    id: 'q1',
    revision: 3,
    requestId: expect.any(String),
    resolution: '明天发布',
    createDecision: false
  });
});
it('retries only the link after a confirmation conflict', async () => {
  desk.confirmQuestion.mockResolvedValue({ taskPlanId: taskId });
  await answer();
  await click('确认最终结论');
  act(() => view.root.findAllByProps({ type: 'checkbox' })[1].props.onChange({ target: { checked: true } }));
  await change('待办标题', '检查上线');
  save.mockRejectedValueOnce({ code: 'MARKDOWN_CONFLICT' });
  await click('确认并保存');
  expect(body()).toBe('明天发布');
  expect(text()).toContain('已变更');
  await click('刷新计划');
  await click('重试关联');
  expect(desk.confirmQuestion).toHaveBeenCalledTimes(1);
  expect(desk.confirmQuestion.mock.calls[0][0].createTask.title).toBe('检查上线');
  expect(parseGoalsMarkdown(raw)[0].plans?.[0].taskIds).toEqual([taskId]);
});
it('does not replay committed rows after both a partial failure and a link conflict', async () => {
  await select();
  await type('? 已处理\n- 待关联\n! 未写入');
  desk.saveDecision.mockRejectedValueOnce(Error('失败'));
  save.mockRejectedValueOnce({ code: 'MARKDOWN_CONFLICT' });
  await click('加入计划');
  expect(body()).not.toContain('已处理');
  await click('刷新计划');
  await click('重试关联');
  expect(body()).toBe('! 未写入');
  await click('加入计划');
  expect(desk.deriveTask).toHaveBeenCalledTimes(1);
  expect(desk.saveQuestion).toHaveBeenCalledTimes(1);
  expect(desk.saveDecision).toHaveBeenCalledTimes(2);
});
it('blocks rapid double submission and stale workspace writes', async () => {
  await select();
  await type('? 发布');
  const submit = button('加入计划')!.props.onClick;
  await act(async () => {
    submit();
    submit();
  });
  expect(desk.saveQuestion).toHaveBeenCalledTimes(1);
  await click('计划');
  await type('? 新问题');
  workspace = 'B';
  await click('加入计划');
  expect(desk.saveQuestion).toHaveBeenCalledTimes(1);
  expect(body()).toBe('? 新问题');
});
