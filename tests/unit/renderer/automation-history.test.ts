import * as React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

const records = vi.hoisted(() => [
  { id:'running', startedAt:'12/29 21:00', jobName:'每日总结', triggerType:'scheduled',
    periodKey:'2026-12-29', status:'running', durationMs:null, detail:{} },
  {
    id: 'failed', startedAt: '12/28 21:00', jobName: '每日总结', triggerType: 'scheduled',
    periodKey: '2026-12-28', status: 'failed', durationMs: 1234, errorMessage: '模拟执行失败'
  },
  {
    id: 'success', startedAt: '12/27 21:00', jobName: '每日总结', triggerType: 'scheduled',
    periodKey: '2026-12-27', status: 'success', durationMs: 2345, summaryText: '模拟执行成功'
  }
]);
vi.mock('../../../src/renderer/components/ui', () => ({
  api: { scheduler: {} },
  useSpace: () => ({ jobs: [], version: 0, refresh: vi.fn(), vault: {} }),
  useRead: () => records,
  stamp: (v: string) => v,
  Action: ({ children }: { children: React.ReactNode }) => React.createElement('button', null, children),
  Field: () => null, Num: () => null, Pick: () => null, Tabs: () => null, Toggle: () => null,
  ipc: vi.fn(), notify: vi.fn(), failure: String
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const automationsPath = '../../../src/renderer/pages/AutomationsPage';
const { default: Automations } = await import(automationsPath);

describe('automation run history rows', () => {
  it('uses the same expandable title and metadata columns regardless of retry availability', () => {
    const html = renderToStaticMarkup(React.createElement(Automations));
    expect(html.match(/class="entry run-history-entry"/g)).toHaveLength(3);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(3);
    expect(html.match(/>删除<\/button>/g)).toHaveLength(2);
    expect(html.match(/>重试<\/button>/g)).toHaveLength(1);
    expect(html).toContain('1.2 秒');
    expect(html).toContain('模拟执行失败');
    expect(html).not.toContain('<pre>');
    expect(html).toContain('run-history-scroll');
  });
  it('limits height and keeps long summaries in one line', () => {
    const css = readFileSync(new URL('../../../src/renderer/styles/globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.run-history-scroll\s*\{[^}]*max-height:[^}]*overflow-y: auto/);
    expect(css).toMatch(/\.run-brief\s*\{[^}]*text-overflow:ellipsis/);
  });
});
