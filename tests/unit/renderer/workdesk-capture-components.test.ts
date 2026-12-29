import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  api: {}, failure: vi.fn(), ipc: vi.fn(), notify: vi.fn(), stamp: vi.fn(),
  useSpace: () => ({ settings: { 'vault.config': {storageMode:'local'} }, vault: { vaultPath: '/fixture' } })
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const capturePath = '../../../src/renderer/components/WorkdeskCaptureForm';
const derivePath = '../../../src/renderer/components/WorkdeskDeriveForm';
const inboxPath = '../../../src/renderer/components/WorkdeskInbox';
const { WorkdeskCaptureForm } = await import(capturePath);
const { WorkdeskDeriveForm, emptyDeriveFields, deriveDetails } = await import(derivePath);
const { WorkdeskInbox } = await import(inboxPath);

it('keeps the existing save path and explicit clipboard/inbox/derive actions separate', () => {
  const html = renderToStaticMarkup(React.createElement(WorkdeskCaptureForm, {
    draftKey: 'fixture', inputRef: React.createRef<HTMLTextAreaElement>(), onLegacySave: vi.fn()
  }));
  for (const label of ['从剪贴板粘贴', '保存随手记', '存入收集箱', '直接建待办', '时间、来源与优先级', '清空草稿'])
    expect(html).toContain(label);
  expect(html).not.toContain('连续记录');
  expect(html).not.toContain('class="composer');
  for (const part of ['workdesk-editor-card', 'workdesk-meta-card', 'workdesk-footer-bar']) expect(html).toContain(part);
  const compact = renderToStaticMarkup(React.createElement(WorkdeskCaptureForm, {
    draftKey: 'compact', compact: true, inputRef: React.createRef<HTMLTextAreaElement>(), onLegacySave: vi.fn(), onSaved: vi.fn()
  }));
  expect(compact).toContain('连续记录');
  expect(compact).toContain('data-compact="true"');
  expect(compact).toContain('⌘/Ctrl+Enter');
  expect(html).toContain('aria-label="随手记内容"');
});
it('displays absolute time candidates without preselecting them on an unconfirmed source', () => {
  const html = renderToStaticMarkup(React.createElement(WorkdeskDeriveForm, {
    content: '明天 14:30 确认名单，等小林回复。',
    capturedAt: new Date(2026, 11, 28, 9).toISOString(),
    fields: emptyDeriveFields, setFields: vi.fn(), submit: vi.fn(), cancel: vi.fn(), busy: false
  }));
  expect(html).toContain('2026-12-29');
  expect(html).toContain('14:30');
  expect(html).toContain('aria-pressed="false"');
  expect(html).toContain('type="date" value=""');
  expect(html).not.toContain('确认名单，等小林回复');
});
it('validates explicit task fields without appending source text; follow-up is not the deadline', () => {
  const fields = { ...emptyDeriveFields, title: ' 确认上线名单 ', dueDate: '2026-12-29', dueTime: '14:30',
    waiting: true, waitingFor: '小林', followUp: '2026-12-29T10:00' };
  expect(deriveDetails(fields)).toMatchObject({
    title: '确认上线名单', dueDate: '2026-12-29', dueTime: '14:30',
    state: 'waiting', waitingFor: '小林', followUpAt: new Date(2026, 11, 29, 10).toISOString()
  });
  expect(() => deriveDetails({ ...fields, dueDate: '' })).toThrow();
  expect(() => deriveDetails({ ...fields, waitingFor: '' })).toThrow();
  expect(deriveDetails({ ...fields, followUp: '' })).not.toHaveProperty('followUpAt');
});
it('gives the inbox a distinct loading/list view and all records a source filter', () => {
  const html = renderToStaticMarkup(React.createElement(WorkdeskInbox, { view: 'inbox' }));
  expect(html).toContain('收集箱');
  expect(html).toContain('正在读取记录');
  const all = renderToStaticMarkup(React.createElement(WorkdeskInbox, { view: 'all' }));
  expect(all).toContain('全部记录');
  expect(all).toContain('来源');
});

it('keeps source archiving exclusive to inbox conversion', () => {
  const render = (direct: boolean) => renderToStaticMarkup(React.createElement(WorkdeskDeriveForm, {
    direct, content: '明天确认名单', capturedAt: '2026-12-28T09:00:00Z',
    fields: { ...emptyDeriveFields, title: '明天确认名单' },
    setFields: vi.fn(), submit: vi.fn(), cancel: vi.fn(), busy: false
  }));
  expect(render(true)).toContain('>创建待办<');
  expect(render(true)).not.toMatch(/原文|归档|收集箱/);
  expect(render(false)).toContain('创建待办并归档原文');
});
