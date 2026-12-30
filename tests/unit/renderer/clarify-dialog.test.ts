import { vi, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('../../../src/renderer/components/ui', () => ({
  useSpace: () => ({ vault: {} }),
  useRead: () => undefined,
  api: {}
}));
vi.mock('../../../src/renderer/components/DetailDialog', () => ({
  DetailDialog: ({ children }: { children: unknown }) => children
}));
const components = '../../../src/renderer/components/';
it('separates notes and conclusion and requires explicit opt in', async () => {
  const { GoalQuestionDetailDialog } = await import(components + 'GoalQuestionDetailDialog');
  const html = renderToStaticMarkup(
    createElement(GoalQuestionDetailDialog, {
      plan: { goalId: 'g', planId: 'p' },
      breadcrumb: '目标 / 计划',
      close: vi.fn()
    })
  );
  expect(html).toContain('沟通记录');
  expect(html).toContain('最终确认结论');
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html).not.toContain('checked=""');
  expect(html).toContain('沉淀为决策记录');
  expect(html).toContain('同时创建执行待办');
});
it('renders decision source and status', async () => {
  const { GoalDecisionDialog } = await import(components + 'GoalDecisionDialog');
  const html = renderToStaticMarkup(
    createElement(GoalDecisionDialog, {
      plan: { goalId: 'g', planId: 'p' },
      initial: { sourceQuestionId: 'q', decidedAt: new Date().toISOString() },
      close: vi.fn()
    })
  );
  expect(html).toContain('查看来源问题');
  expect(html).toContain('已变更');
});
