import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';

const dispose = vi.fn();
vi.mock('../../../src/renderer/components/ui', () => ({
  api: {},
  failure: (error: unknown) => String(error),
  ipc: vi.fn(),
  notify: vi.fn(),
  stamp: (value: string) => value,
  useSpace: () => ({ day: '2026-12-28', version: 0 })
}));
vi.mock('../../../src/renderer/lib/memo-controller', () => ({
  createMemoController: () => ({
    notes: [{
      id: 'note-1', noteDate: '2026-12-28', content: '普通 **Markdown**\n- [ ] 待办甲\n- [x] 待办乙',
      category: 'idea', tags: ['测试'], pinned: true,
      createdAt: '2026-12-28T08:00:00.000Z', updatedAt: '2026-12-28T08:00:00.000Z'
    }],
    loaded: true,
    error: undefined,
    dispose,
    reload: vi.fn(),
    create: vi.fn(),
    pin: vi.fn(),
    remove: vi.fn(),
    toggleTodo: vi.fn()
  })
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const componentPath = '../../../src/renderer/components/MemoDrawer';
const { MemoDrawer } = await import(componentPath);

it('renders the accessible in-app drawer, four categories and platform shortcut help', () => {
  const html = renderToStaticMarkup(React.createElement(MemoDrawer, { close: vi.fn() }));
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
