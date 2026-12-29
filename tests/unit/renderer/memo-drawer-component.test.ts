import * as React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';

const portal = vi.fn((node: React.ReactNode, _container: unknown) => node);
vi.mock('react-dom', () => ({ createPortal: (node: React.ReactNode, container: unknown) => portal(node, container) }));
const candidates = ['first', 'second'].map((id, i) => ({
  id, localId: 'row-' + (i + 1), source: 'manual', sourceId: 'source', revision: 1, state: 'pending'
}));
const listCandidates = vi.fn(async () => [...candidates].reverse());
const hideWindow = vi.fn();
const capture = vi.fn();
const acceptCandidate = vi.fn();
const splitCapture = vi.fn();
const dispose = vi.fn();
let insertSyncedNote: () => void;
vi.mock('../../../src/renderer/components/ui', () => ({
  api: {
    ai: { splitCapture },
    settings: { getAll: async () => ({ 'system.config': {}, 'vault.config': {} }) },
    markdown: { getVaultStatus: async () => ({ vaultPath: '/quick' }) },
    system: { onQuickNotePaste: () => vi.fn(), takeQuickNotePaste: async () => null, hideQuickNoteWindow: hideWindow },
    workdesk: {
      status: async () => ({ canWriteTasks: true }), capture, acceptCandidate,
      listCandidates
    }
  },
  Action: () => null, mod: "Ctrl", report: vi.fn(),
  failure: (error: unknown) => String(error),
  ipc: (value: unknown) => Promise.resolve(value),
  notify: vi.fn(),
  stamp: (value: string) => value,
  useSpace: () => ({ day: '2026-12-28', version: 0 })
}));
vi.mock('../../../src/renderer/lib/memo-controller', () => ({
  createMemoController: (_api: unknown, _day: string, changed: () => void) => {
    const notes = [{
      id: 'note-1', noteDate: '2026-12-28', content: '普通 **Markdown**\n- [ ] 待办甲\n- [x] 待办乙',
      category: 'idea', tags: ['测试'], pinned: true,
      createdAt: '2026-12-28T08:00:00.000Z', updatedAt: '2026-12-28T08:00:00.000Z'
    }];
    insertSyncedNote = () => {
      notes.push({ ...notes[0], id: 'note-2', createdAt: '2026-12-28T09:00:00.000Z' });
      changed();
    };
    return {
      notes,
      loaded: true,
      error: undefined,
      dispose,
      reload: vi.fn(),
      create: vi.fn(),
      pin: vi.fn(),
      remove: vi.fn(),
      toggleTodo: vi.fn()
    };
  }
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const componentPath = '../../../src/renderer/components/MemoDrawer';
const { MemoDrawer } = await import(componentPath);

it('renders the accessible in-app drawer, four categories and platform shortcut help', () => {
  const html = renderToStaticMarkup(React.createElement(MemoDrawer, { close: vi.fn() }));
  expect(html).toContain('data-state="open"');
  expect(html).toContain('class="workdesk-options" aria-hidden="true"');
  expect(html).toMatch(/<input type="date"[^>]*disabled/);
  expect(html).toMatch(/<article[^>]*data-category="idea"[^>]*--memo-index:0/);
  for (const key of ['memo', 'pitfall', 'idea', 'plan']) expect(html).toContain(`<button type="button" data-category="${key}"`);
  expect(html).toContain('role="dialog"');
  expect(html).toContain('aria-modal="true"');
  expect(html).toContain('aria-label="随手记内容"');
  expect(html).toContain('你现在在想什么？Shift+Enter 换行，⌘/Ctrl+Enter 保存');
  expect(html).toContain('aria-label="关闭随手记"');
  for (const category of ['备忘', '踩坑', '灵感', '计划']) expect(html).toContain(category);
  expect(html).toContain('aria-label="筛选今日随手记"');
  expect(html).toContain('type="checkbox"');
  expect(html).toContain('待办甲');
  expect(html).toContain('待办乙');
  expect(html).toContain('普通 **Markdown**');
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain('删除随手记');
  expect(html).toContain('与其他窗口实时同步');
});

it.each([200, 140])('guards close, cancels on reopen and clears timers on unmount (%i ms)', duration => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    setTimeout, clearTimeout, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    matchMedia: () => ({ matches: duration === 140 })
  });
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('HTMLElement', class {});
  const close = vi.fn();
  const drawer = (openRequest: number) => React.createElement(MemoDrawer, { close, openRequest });
  let view!: ReactTestRenderer;
  try {
    act(() => { view = create(drawer(1)); });
    const original = view.root.findByType('article');
    act(insertSyncedNote);
    const cards = view.root.findAllByType('article');
    expect(cards).toHaveLength(2);
    expect(cards[1]).toBe(original);
    expect(cards[1].props.style['--memo-index']).toBe(0);

    const filter = view.root.findByProps({ className: 'row memo-filter' });
    expect(filter.findByType('svg').props['aria-hidden']).toBe('true');
    const options = view.root.findByProps({ className: 'workdesk-options' });
    const toggle = view.root.findByProps({ 'aria-expanded': false });
    for (const hidden of [false, true]) {
      act(() => toggle.props.onClick());
      expect(options.props['aria-hidden']).toBe(hidden);
      expect(toggle.props['aria-expanded']).toBe(!hidden);
      const fields = options.findAll(node => node.type === 'input' || node.type === 'select');
      expect(fields.map(field => field.props.disabled)).toEqual([hidden, hidden, hidden]);
    }
    const shade = view.root.findByProps({ className: 'shade memo-shade' });
    const dismiss = view.root.findByProps({ 'aria-label': '关闭随手记' }).props.onClick;
    const stopPropagation = vi.fn();
    act(() => { dismiss(); dismiss(); });
    expect(shade.props['data-state']).toBe('closing');
    act(() => shade.props.onClick({ stopPropagation }));
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    act(() => view.update(drawer(2)));
    expect(shade.props['data-state']).toBe('open');
    expect(vi.getTimerCount()).toBe(0);
    act(() => shade.props.onClick({ stopPropagation }));
    vi.advanceTimersByTime(duration - 1);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledOnce();
    act(() => view.update(drawer(3)));
    act(() => dismiss());
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    act(() => view?.unmount());
    const remaining = vi.getTimerCount();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.stubGlobal('React', React);
    expect(remaining).toBe(0);
  }
});

it('portals review above the drawer, handles Esc and retries independent rows against one capture', async () => {
  const keys = new Set<(event: unknown) => void>();
  vi.stubGlobal('window', {
    addEventListener: (name: string, fn: () => void) => { if (name === 'keydown') keys.add(fn); },
    removeEventListener: (_name: string, fn: () => void) => keys.delete(fn), clearTimeout
  });
  vi.stubGlobal('HTMLElement', class {});
  let view!: ReactTestRenderer;
  const modal = () => view.root.findAllByProps({ className: 'workdesk-candidate-modal' })[0];
  vi.stubGlobal('document', { body: {}, activeElement: null, querySelector: modal });
  const focus = vi.fn();
  const buttons = (text: string) => view.root.findAllByType('button').filter(node => node.children.join('').includes(text));
  const click = async (text: string, index = 0) => act(async () => { buttons(text)[index].props.onClick(); });
  const content = '提交报告\n整理资料';
  capture.mockResolvedValue({ id: 'source', linkedCandidateIds: ['second', 'first'] });
  acceptCandidate.mockRejectedValueOnce(new Error('网络异常')).mockResolvedValue({});
  try {
    await act(async () => {
      view = create(React.createElement(MemoDrawer, { close: vi.fn() }), {
        createNodeMock: node => node.type === 'textarea' ? { focus } : null
      });
    });
    const editor = view.root.findByType('textarea');
    act(() => editor.props.onChange({ target: { value: content } }));
    expect(modal()).toBeUndefined();
    await click('发现 ');
    expect(portal).toHaveBeenCalledWith(expect.anything(), document.body);
    act(() => keys.forEach(fn => fn({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() })));
    expect(modal()).toBeUndefined();
    expect(view.root.findByProps({ className: 'shade memo-shade' }).props['data-state']).toBe('open');
    await click('发现 ');
    const second = buttons('加入待办')[1].props.onClick;
    await act(async () => { second(); second(); });
    expect(modal().findByProps({ role: 'alert' }).children.join('')).toContain('网络异常');
    expect(acceptCandidate).toHaveBeenCalledOnce();
    await click('加入待办', 1);
    expect(modal().findAllByType('fieldset')[1].props.disabled).toBe(true);
    listCandidates.mockResolvedValueOnce([candidates[0]]);
    await click('加入待办');
    expect(capture).toHaveBeenCalledOnce();
    expect(capture.mock.calls[0][0].candidates).toHaveLength(2);
    const requests = acceptCandidate.mock.calls.map(([input]) => input);
    expect(requests.map(input => input.candidateId)).toEqual(['second', 'second', 'first']);
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[1].task.requestId).not.toEqual(requests[2].task.requestId);
    focus.mockClear();
    await click('完成（其余');
    expect(focus).toHaveBeenCalledOnce();
    expect(modal()).toBeUndefined();
    expect(editor.props.value).toBe('');

    splitCapture.mockResolvedValue({ mode: 'ai', rows: [{
      localId: 'row-1', title: 'AI 摘要', selected: true, kind: 'task', timezone: 'Asia/Shanghai', dueDate: '', dueTime: ''
    }] });
    act(() => editor.props.onChange({ target: { value: content } }));
    splitCapture.mockResolvedValueOnce({ mode: 'local', rows: [] });
    await click('发现 ');
    await click('智能拆分');
    expect(modal().findAllByType('fieldset')).toHaveLength(2);
    expect(JSON.stringify(view.toJSON())).toContain('✓ 本地拆分完成');
    await click('使用 AI 重新拆分');
    expect(splitCapture).toHaveBeenLastCalledWith(content, expect.any(String), true);
    expect(modal().findByProps({ value: 'AI 摘要' })).toBeTruthy();
    await click('查看本地结果');
    expect(modal().findAllByType('fieldset')).toHaveLength(2);
    act(() => modal().findAllByProps({ type: 'checkbox' })[0].props.onChange({ target: { checked: false } }));
    await click('返回编辑');
    await act(async () => editor.props.onKeyDown({ key: 'Enter', ctrlKey: true, nativeEvent: {}, preventDefault: vi.fn() }));
    expect(capture.mock.calls[1][0].candidates).toMatchObject([{ title: '整理资料' }]);
    expect(acceptCandidate).toHaveBeenCalledTimes(3);

    act(() => editor.props.onChange({ target: { value: '周会\n提交报告' } }));
    await click('发现 ');
    await click('加入会议');
    expect(modal().findByProps({ role: 'alert' }).children.join('')).toContain('结束时间');
    expect(capture).toHaveBeenCalledTimes(2);
    const dates = modal().findAllByProps({ type: 'datetime-local' });
    act(() => {
      dates[0].props.onChange({ target: { value: '2027-01-12T10:00' } });
      dates[1].props.onChange({ target: { value: '2027-01-12T11:00' } });
    });
    capture.mockRejectedValueOnce(new Error('回执丢失'));
    await click('加入会议');
    expect(modal().findByProps({ role: 'alert' }).children.join('')).toContain('回执丢失');
    await click('加入会议');
    expect(capture.mock.calls[2][0]).toEqual(capture.mock.calls[3][0]);
    expect(acceptCandidate.mock.calls[3][0]).toMatchObject({ candidateId: 'first', kind: 'event' });
    await click('完成（其余');
  } finally {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
    vi.stubGlobal('React', React);
  }
});

it.each(['Escape', '关闭'])('keeps QuickNoteModal open after %s during AI split and validates candidate retries', async method => {
  const notesPath = '../../../src/renderer/components/Notes';
  const { QuickNoteModal } = await import(notesPath);
  const captureKeys = new Set<(event: unknown) => void>();
  const bubbleKeys = new Set<(event: unknown) => void>();
  vi.stubGlobal('window', {
    addEventListener: (name: string, fn: () => void, early = false) => {
      if (name === 'keydown') (early ? captureKeys : bubbleKeys).add(fn);
    },
    removeEventListener: (_: string, fn: () => void) => { captureKeys.delete(fn); bubbleKeys.delete(fn); }
  });
  vi.stubGlobal('document', { body: {}, documentElement: { dataset: {} } });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('confirm', vi.fn(() => true));
  let view!: ReactTestRenderer;
  const modal = () => view.root.findAllByProps({ className: 'workdesk-candidate-modal' })[0];
  const click = async (label: string) => act(async () => {
    view.root.findAllByType('button').find(node => node.children.join('').includes(label))!.props.onClick();
  });
  let resolve!: (value: unknown) => void;

  capture.mockClear();
  acceptCandidate.mockClear();
  try {
    await act(async () => { view = create(React.createElement(QuickNoteModal)); });
    const editor = view.root.findByType('textarea');
    act(() => editor.props.onChange({ target: { value: '提交报告\n整理资料' } }));
    await click('发现 ');
    let late!: (value: unknown) => void;
    splitCapture.mockReset().mockReturnValueOnce(new Promise(done => { late = done; }))
      .mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await click('智能拆分');
    await click('使用本地结果');
    await act(async () => late({ mode: 'ai', rows: [] }));
    expect(modal().findAllByType('fieldset')).toHaveLength(2);
    await click('智能拆分');
    expect(modal()).toBeTruthy();
    expect(bubbleKeys.size).toBe(1);
    if (method === 'Escape') {
      const event = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() };
      act(() => {
        captureKeys.forEach(fn => fn(event));
        if (!event.stopPropagation.mock.calls.length) bubbleKeys.forEach(fn => fn(event));
      });
      expect(event.stopImmediatePropagation).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
      expect(hideWindow).not.toHaveBeenCalled();
    } else await click(method);
    expect(modal()).toBeUndefined();
    await act(async () => resolve({ mode: 'ai', rows: candidates.map(({ localId }) => ({
      localId, title: 'AI ' + localId, selected: true, kind: 'task', timezone: 'Asia/Shanghai', dueDate: '', dueTime: ''
    })) }));
    expect(modal()).toBeUndefined();
    await click('AI 已拆分');
    expect(modal().findByProps({ value: 'AI row-1' })).toBeTruthy();
    for (const linkedCandidateIds of [undefined, ['first'], ['first', 'second', 'extra'], ['first', 'first']]) {
      capture.mockResolvedValueOnce({ id: 'source', linkedCandidateIds });
      await click('加入待办');
      await click('加入待办');
      expect(acceptCandidate).not.toHaveBeenCalled();
      expect(capture).toHaveBeenCalledOnce();
      expect(editor.props.disabled).toBe(true);
      await click('完成（其余');
      capture.mockClear();
      act(() => editor.props.onChange({ target: { value: '提交报告\n整理资料' } }));
      await click('发现 ');
    }
    capture.mockResolvedValue({ id: 'source', linkedCandidateIds: ['second', 'first'] });
    const [a, b] = candidates;
    for (const invalid of [[a], [a, b, { ...b, id: 'extra', localId: 'extra' }],
      [a, { ...b, id: a.id }], [a, { ...b, localId: a.localId }], [a, { ...b, localId: '' }],
      [a, { ...b, id: 'unknown' }], [a, { ...b, sourceId: 'other' }]]) {
      listCandidates.mockResolvedValueOnce(invalid);
      await click('加入待办');
      expect(modal().findByProps({ role: 'alert' }).children.join('')).toContain('原文已存入');
      expect(acceptCandidate).not.toHaveBeenCalled();
    }
    await click('加入待办');
    expect(acceptCandidate).toHaveBeenCalledWith(expect.objectContaining({ candidateId: 'first' }));
    expect(capture).toHaveBeenCalledOnce();
    await click('完成（其余');
    hideWindow.mockClear();
  } finally {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
    vi.stubGlobal('React', React);
  }
});
