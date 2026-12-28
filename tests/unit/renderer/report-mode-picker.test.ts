import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
const generatePath = '../../../src/renderer/components/Generate';
const { ReportModePicker, readReportMode, persistReportMode } = await import(generatePath);

const storage = new Map<string, string>();
vi.mock('../../../src/renderer/components/ui', () => ({
  Action: ({ children }: { children: React.ReactNode }) => React.createElement('button', null, children),
  api: {}, ipc: vi.fn(), notify: vi.fn(), useSpace: () => ({})
}));
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); }
});
afterAll(() => vi.unstubAllGlobals());

describe('shared report mode picker', () => {
  beforeEach(() => storage.clear());

  it('uses one persisted mode to switch personal and work reports in both directions', () => {
    expect(readReportMode()).toBe('personal_review');
    let mode = readReportMode();
    const select = (next: typeof mode) => { mode = next; persistReportMode(next); };
    let html = renderToStaticMarkup(React.createElement(ReportModePicker, { mode, select }));
    expect(html).toContain('aria-label="生成模式"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('个人复盘');
    expect(html).toContain('工作汇报');
    html.match(/aria-pressed="false"[^>]*>/) && select('work_report');
    expect(mode).toBe('work_report');
    expect(readReportMode()).toBe('work_report');
    html = renderToStaticMarkup(React.createElement(ReportModePicker, { mode, select }));
    expect(html).toMatch(/aria-pressed="false"[^>]*>个人复盘/);
    expect(html).toMatch(/aria-pressed="true"[^>]*>工作汇报/);
    select('personal_review');
    expect(readReportMode()).toBe('personal_review');
  });

  it('can render an empty-storage personal default and disabled cloud work mode', () => {
    const html = renderToStaticMarkup(React.createElement(ReportModePicker, {
      mode:'personal_review', select:vi.fn(), disabled:true
    }));
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(html).toContain('飞书主文档仅保存个人复盘');
  });
});

it('has three explicit mutually exclusive viewing tabs in the expanded report header', () => {
  const html = renderToStaticMarkup(React.createElement(ReportModePicker, {
    mode:'personal_review', select:vi.fn(), compare:true, onCompare:vi.fn()
  }));
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html).toContain('aria-pressed="true">对比查看');
});
