import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  useSpace: () => ({ day: '2024-02-29' })
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const componentPath = '../../../src/renderer/components/InsightsWidgets';
const { CategoryBreakdownBar, DailyScoreStrip, ReviewHeatmap } = await import(componentPath);

it('shows ten options with no selection for missing or invalid scores', () => {
  const day = '2024-02-29';
  for (const value of [undefined, 0, 11, 1, 10]) {
    const config = { items: [], scores: value === undefined ? undefined : { [day]: value } };
    const html = renderToStaticMarkup(React.createElement(DailyScoreStrip, { day, config }));
    expect(html.match(/class="score-pill/g)).toHaveLength(10);
    expect(html.includes('aria-pressed="true"')).toBe(value === 1 || value === 10);
  }
});

it('counts unique in-month reviews, including leap day, and averages only valid scores', () => {
  const render = (month: string, reviewDays: string[], scores?: Record<string, number>) =>
    renderToStaticMarkup(React.createElement(ReviewHeatmap, { month, reviewDays, scores }));
  const empty = render('2023-02', []);
  expect(empty.match(/<button/g)).toHaveLength(28);
  expect(empty).toContain('已复盘 0 天');
  expect(empty).not.toContain('均分');
  expect(render('2024-13', [])).not.toContain('<button');
  const html = render('2024-02', ['2024-02-29', '2024-02-29', '2024-03-01'], {
    '2024-02-01': 1, '2024-02-02': 11, '2024-02-29': 10, '2024-03-01': 4
  });
  expect(html.match(/<button/g)).toHaveLength(29);
  expect(html).toContain('已复盘 1 天');
  expect(html).toContain('均分 5.5');
});

it('hides empty or zero totals and groups positive app seconds under the top four and others', () => {
  const render = (seconds?: number[]) => renderToStaticMarkup(React.createElement(CategoryBreakdownBar, {
    stats: seconds && { apps: seconds.map((totalDurationSec, i) => ({
      appId: String(i), appName: 'App' + i, totalDurationSec
    })) }
  }));
  expect(render()).toBe('');
  expect(render([])).toBe('');
  expect(render([0, 0])).toBe('');
  expect(render([-1, NaN, Infinity])).toBe('');
  const html = render([0, 15, 1800, 900, 450, 420, 15]);
  expect(html).toContain('共 1.0h');
  expect(html).toContain('App2 · 30m (50%)');
  expect(html).toContain('其他 · 30s (&lt;1%)');
  expect(html).not.toMatch(/App0|NaN|Infinity/);
});
