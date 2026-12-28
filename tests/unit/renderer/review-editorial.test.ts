import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/components/ui', () => ({
  Action: ({ children, className, disabled }: { children: React.ReactNode; className?: string; disabled?: boolean }) =>
    React.createElement('button', { type: 'button', className, disabled }, children),
  api: {
    markdown: {
      readRawFile: vi.fn(),
      readDocument: vi.fn(),
      saveUserZone: vi.fn(),
      saveRawFile: vi.fn(),
      onFileChanged: () => () => {}
    },
    system: {
      openPath: vi.fn(),
      openExternal: vi.fn()
    }
  },
  failure: (error: unknown) => String(error),
  ipc: vi.fn(),
  mod: '⌘',
  notify: vi.fn(),
  report: vi.fn(),
  useRead: () => undefined,
  useSpace: () => ({
    day: '2026-12-28',
    version: 0,
    vault: { exists: true, vaultPath: '/tmp/vault' },
    storageMode: 'local',
    refresh: vi.fn(),
    openTodo: vi.fn(),
    openBrowser: vi.fn()
  })
}));

vi.stubGlobal('React', React);
afterAll(() => vi.unstubAllGlobals());

const markdownPath = '../../../src/renderer/components/Markdown';
const { MarkdownDualEditor } = await import(markdownPath);
const modalPath = '../../../src/renderer/components/ReflectionModal';
const { ReflectionModal } = await import(modalPath);

describe('review single-column, dual-reports and suggested actions rendering', () => {
  it('renders a full-width single column without view-mode toggle bar or permanent write pane when no actions exist', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, {
        kind: 'daily',
        period: '2026-12-28',
        initialDraft: {
          base: { body: '', ai: '## 今日总结\n\n完成日常工作。', sha: 'sha-1' },
          text: '',
          conflict: false
        },
        workReport: { path: 'Daily/2026-12-28.report.md', content: '' }
      })
    );
    expect(html).toContain('editorial-sheet single');
    expect(html).toContain('个人复盘版');
    expect(html).toContain('aria-label="报告视图"');
    expect(html).toContain('并排对照');
    expect(html).toContain('disabled=""');
    expect(html).toMatch(/aria-pressed="true">个人复盘<\/button>/);
    expect(html).toContain('>工作汇报</button>');
    expect(html).not.toContain('双栏对照');
    expect(html).not.toContain('只看简报');
    expect(html).not.toContain('专注手写');
    expect(html).not.toContain('editorial-write-pane');
    expect(html).not.toContain('editorial-actions-pane');
    expect(html).not.toContain('editorial-work-pane');
  });

  it('shows the dynamic suggested-actions side card when AI output extracts actions and only one report exists', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, {
        kind: 'daily',
        period: '2026-12-28',
        initialDraft: {
          base: {
            body: '',
            ai: '## 今日总结\n\n进展顺利。\n\n## 明日建议行动项\n- [ ] 推进联调测试\n- [ ] 完善文档说明',
            sha: 'sha-2'
          },
          text: '',
          conflict: false
        },
        workReport: { path: 'Daily/2026-12-28.report.md', content: '' }
      })
    );
    expect(html).toContain('editorial-sheet with-actions');
    expect(html).toContain('editorial-actions-pane');
    expect(html).toContain('✨ 建议加入待办');
    expect(html).toContain('一键全部加入');
    expect(html).toContain('推进联调测试');
    expect(html).toContain('完善文档说明');
  });

  it('renders personal review and work report side-by-side when both exist, with actions below', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, {
        kind: 'daily',
        period: '2026-12-28',
        initialDraft: {
          base: {
            body: '',
            ai: '## 今日总结\n\n个人复盘内容。\n\n## 明日建议行动项\n- [ ] 跟进评审',
            sha: 'sha-3'
          },
          text: '',
          conflict: false
        },
        workReport: { path: 'Daily/2026-12-28.report.md', content: '## 工作汇报\n\n量化交付 3 项。' }
      })
    );
    expect(html).toContain('editorial-sheet dual-reports');
    expect(html).toMatch(/aria-pressed="true">并排对照<\/button>/);
    expect(html).toContain('个人复盘版');
    expect(html).toContain('工作汇报版');
    expect(html.indexOf('个人复盘版')).toBeLessThan(html.indexOf('工作汇报版'));
    expect(html).toContain('量化交付 3 项。');
    expect(html).toContain('editorial-actions-below');
    expect(html).toContain('✨ 建议加入待办');
    expect(html).toContain('跟进评审');
  });

  it('switches cleanly between single personal view and single work view when both reports exist', () => {
    const props = {
      kind: 'daily' as const,
      period: '2026-12-28',
      initialDraft: {
        base: {
          body: '',
          ai: '## 今日总结\n\n个人复盘内容。\n\n## 明日建议行动项\n- [ ] 跟进评审',
          sha: 'sha-4'
        },
        text: '',
        conflict: false
      },
      workReport: { path: 'Daily/2026-12-28.report.md', content: '## 工作汇报\n\n量化交付 3 项。' }
    };

    const personalHtml = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, { ...props, initialReportView: 'personal' })
    );
    expect(personalHtml).toContain('editorial-sheet with-actions');
    expect(personalHtml).toContain('editorial-actions-pane');
    expect(personalHtml).not.toContain('dual-reports');
    expect(personalHtml).not.toContain('工作汇报版');
    expect(personalHtml).toMatch(/aria-pressed="true">个人复盘<\/button>/);

    const workHtml = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, { ...props, initialReportView: 'work' })
    );
    expect(workHtml).toContain('editorial-sheet single');
    expect(workHtml).not.toContain('dual-reports');
    expect(workHtml).not.toContain('个人复盘版');
    expect(workHtml).toContain('量化交付 3 项。');
    expect(workHtml).toMatch(/aria-pressed="true">工作汇报<\/button>/);
  });

  it('renders ReflectionModal with three plain Chinese textareas and no leaked markdown syntax', () => {
    const html = renderToStaticMarkup(
      React.createElement(ReflectionModal, {
        kind: 'daily',
        period: '2026-12-28',
        close: vi.fn(),
        initialDoc: {
          sha256: 'sha-r1',
          userContent: [
            '## ✍️ 今日反思与总结',
            '',
            '今天思路清晰',
            '',
            '## 🎯 未来计划增补',
            '',
            '明天收尾验收',
            '',
            '## 🌱 个人成长感悟',
            '',
            '少即是多',
            '',
            '## 自定义段落',
            '',
            '保留的内容'
          ].join('\n')
        }
      })
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('今日反思与总结');
    expect(html).toContain('未来计划增补');
    expect(html).toContain('个人成长感悟');
    expect(html).toContain('今天思路清晰');
    expect(html).toContain('明天收尾验收');
    expect(html).toContain('少即是多');
    expect(html).not.toContain('## ✍️');
    expect(html).not.toContain('## 🎯');
    expect(html).not.toContain('## 🌱');
    expect(html).toContain('已自动保留文档中原有的自定义段落，保存时不会丢失');
  });
});
