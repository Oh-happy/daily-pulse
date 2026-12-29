import * as React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';

const dispose = vi.fn();
let insertSyncedNote: () => void;
vi.mock('../../../src/renderer/components/ui', () => ({
  api: {},
  failure: (error: unknown) => String(error),
  ipc: vi.fn(),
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
