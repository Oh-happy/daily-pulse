import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  api: { wechat: {}, settings: {} },
  Action: ({ children, disabled }: { children: React.ReactNode; disabled?: boolean }) =>
    React.createElement('button', { disabled }, children),
  Toggle: () => null,
  ipc: vi.fn(), notify: vi.fn(), report: vi.fn(), stamp: vi.fn(),
  useSpace: () => ({ settings: { 'collectors.config': { wechat: { enabled: true } } }, version: 0, refresh: vi.fn() })
}));
vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());
const panelPath = '../../../src/renderer/components/WeChatImportPanel';
const { WeChatImportPanel } = await import(panelPath);
describe('manual message import UI', () => {
  it('offers explicit source options with unknown as the default, and no unpreviewed import', () => {
    const html = renderToStaticMarkup(React.createElement(WeChatImportPanel, { defaultDate: '2026-12-29' }));
    expect(html).toContain('aria-label="消息来源"');
    for (const platform of ['wechat','wecom','feishu','dingtalk','qq','slack','teams','email','other','unknown']) {
      expect(html).toContain('value="' + platform + '"');
    }
    expect(html).toMatch(/<option value="unknown" selected="">/);
    expect(html).toContain('已导入消息记录');
    expect(html).toContain('不保证兼容各平台所有专有导出格式');
    expect(html).toMatch(/<button disabled=""><svg[^>]*>[\s\S]*?确认导入<\/button>/);
  });
});
