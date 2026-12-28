import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { QuickNote } from '@shared/types';

const controller = {
  notes: [] as QuickNote[],
  loaded: true,
  error: undefined as unknown,
  reload: vi.fn(async () => true),
  edit: vi.fn(async () => true),
  remove: vi.fn(async () => true),
  dispose: vi.fn()
};
vi.mock('../../../src/renderer/lib/memo-controller', () => ({
  createMemoController: () => controller
}));
vi.mock('../../../src/renderer/components/ui', () => ({
  api: {},
  ipc: vi.fn(),
  failure: (error: unknown) => String(error),
  notify: vi.fn(),
  stamp: (value: string) => value.slice(11, 16),
  mod: '⌘',
  useSpace: () => ({ day:'2026-12-28', version:0, openMemo:vi.fn() })
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const componentPath = '../../../src/renderer/components/DashboardMemoCard';
const { DashboardMemoCard, EditMemoDialog } = await import(componentPath);
const modulePath = '../../../src/renderer/lib/dashboard-memos';
const { dashboardMemoCounts, dashboardMemos } = await import(modulePath);

function note(id: string, category: QuickNote['category'], content: string, createdAt: string, pinned = false): QuickNote {
  return { id, noteDate:'2026-12-28', category, content, tags:['测试'], pinned,
    createdAt, updatedAt:createdAt };
}

describe('dashboard memo categories and filtering', () => {
  it('counts all four categories in real time and sorts pinned then newest without mutating notes', () => {
    const notes = [
      note('memo','memo','备忘','2026-12-28T08:00:00.000Z'),
      note('pitfall','pitfall','踩坑','2026-12-28T09:00:00.000Z'),
      note('idea','idea','灵感','2026-12-28T10:00:00.000Z'),
      note('plan','plan','计划','2026-12-28T11:00:00.000Z'),
      note('pinned','memo','置顶','2026-12-28T07:00:00.000Z', true)
    ];
    expect(dashboardMemoCounts(notes)).toEqual({ all:5, memo:2, pitfall:1, idea:1, plan:1 });
    expect(dashboardMemos(notes, 'memo').map((item: QuickNote) => item.id)).toEqual(['pinned','memo']);
    expect(dashboardMemos(notes, 'all').map((item: QuickNote) => item.id)).toEqual(['pinned','plan','idea','pitfall','memo']);
    expect(notes.map(item => item.id)).toEqual(['memo','pitfall','idea','plan','pinned']);
  });

  it('renders five colored filters, counts, category, time, tag and pinned note previews', () => {
    controller.notes = [note('one','idea','正文 **Markdown**\n- [ ] 保留待办','2026-12-28T10:00:00.000Z',true)];
    const html = renderToStaticMarkup(React.createElement(DashboardMemoCard));
    expect(html).toContain('今日随手记');
    expect(html).toContain('记一条');
    expect(html).toContain('aria-label="随手记分类筛选"');
    for (const category of ['all','memo','pitfall','idea','plan']) expect(html).toContain(`data-category="${category}"`);
    expect(html).toContain('全部<span>1</span>');
    expect(html).toContain('灵感<span>1</span>');
    expect(html).toContain('备忘<span>0</span>');
    expect(html).toContain('data-category="idea"');
    expect(html).toContain('10:00');
    expect(html).toContain('#测试');
    expect(html).toContain('aria-label="已置顶"');
    expect(html).toContain('正文 **Markdown**');
    expect(html).toContain('- [ ] 保留待办');
    expect(html).toContain('与其他窗口实时同步');
  });

  it('distinguishes an empty day from an empty selected category', () => {
    controller.notes = [];
    const all = renderToStaticMarkup(React.createElement(DashboardMemoCard));
    expect(all).toContain('今日暂无随手记，点击右上角『＋ 记一条』或按 ⌘+⇧+N 记录');
    expect(all).toContain('0/0 条');
    controller.notes = [note('one','memo','已有备忘','2026-12-28T10:00:00.000Z')];
    expect(dashboardMemos(controller.notes, 'idea')).toHaveLength(0);
    expect(dashboardMemoCounts(controller.notes).idea).toBe(0);
  });

  it('renders an accessible editor preserving Markdown, category, tags, pin and guarded delete controls', () => {
    const current = note('one','pitfall','原文\r\n- [ ] 待办','2026-12-28T10:00:00.000Z',true);
    controller.notes = [current];
    const html = renderToStaticMarkup(React.createElement(EditMemoDialog, {
      id:'one', controller:controller as never, close:vi.fn()
    }));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('编辑随手记');
    expect(html).toContain('原文\r\n- [ ] 待办');
    expect(html).toContain('data-category="pitfall" aria-pressed="true"');
    expect(html).toContain('aria-label="编辑随手记标签"');
    expect(html).toContain('value="测试"');
    expect(html).toContain('置顶这条随手记');
    expect(html).toContain('checked=""');
    expect(html).toContain('保存修改');
    expect(html).toContain('删除');
    expect(html).toContain('aria-label="关闭编辑随手记"');
    expect(html).toContain('⌘/Ctrl+Enter 保存');
  });

  it('guards backdrop dismissal with onMouseDown target checks and binds isMemoSaveKey shortcuts', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/renderer/components/DashboardMemoCard.tsx'), 'utf8');
    expect(source).toContain('onMouseDown={event => {');
    expect(source).toContain('event.target === event.currentTarget');
    expect(source).not.toContain('className="shade dashboard-memo-shade" onClick=');
    expect(source).toContain('isMemoSaveKey(');
    expect(source).toContain('onKeyDown={onFieldKeyDown}');
    expect(source).toContain('ensureMemoController(');
  });

  it('shows a truthful missing-note state when another window removed the edited item', () => {
    controller.notes = [];
    const html = renderToStaticMarkup(React.createElement(EditMemoDialog, {
      id:'missing', controller:controller as never, close:vi.fn()
    }));
    expect(html).toContain('这条随手记已在其他窗口删除');
    expect(html).not.toContain('保存修改');
  });
});
