import { act, create, type ReactTestRenderer } from 'react-test-renderer';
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
const manualMilestonePath = '../../../src/renderer/components/ManualMilestoneForm';
const { ManualMilestoneForm } = await import(manualMilestonePath);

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

  it('removes raw Markdown editor and toggle on milestones and roadmap even on search, conflict, or dirty states', () => {
    const roadmapDraft = {
      base: { body: '## 本周待办\n- [ ] 完成验收\n', ai: '', sha: 'sha-r' },
      text: '## 本周待办\n- [ ] 完成验收\n',
      conflict: false
    };
    const milestonesDraft = {
      base: { body: '### 关键突破\n完成架构升级', ai: '', sha: 'sha-m' },
      text: '### 关键突破\n完成架构升级',
      conflict: false
    };

    for (const props of [
      { kind: 'milestones' as const, initialDraft: milestonesDraft },
      { kind: 'milestones' as const, initialDraft: milestonesDraft, focusQuery: '关键突破' },
      { kind: 'milestones' as const, initialDraft: { ...milestonesDraft, conflict: true } },
      { kind: 'milestones' as const, initialDraft: { ...milestonesDraft, text: '### 关键突破\n未保存改动' } },
      { kind: 'roadmap' as const, initialDraft: roadmapDraft },
      { kind: 'roadmap' as const, initialDraft: roadmapDraft, focusQuery: '完成验收' },
      { kind: 'roadmap' as const, initialDraft: { ...roadmapDraft, conflict: true } },
      { kind: 'roadmap' as const, initialDraft: { ...roadmapDraft, text: '## 本周待办\n- [ ] 新计划\n' } }
    ]) {
      const html = renderToStaticMarkup(
        React.createElement(MarkdownDualEditor, props as React.ComponentProps<typeof MarkdownDualEditor>)
      );
      expect(html).toContain(props.kind === 'roadmap' ? '打开路线图原文' : '系统打开');
      expect(html).toContain('Obsidian');
      expect(html).not.toContain('<textarea');
      expect(html).not.toContain('Markdown 原文');
      expect(html).not.toContain('查看/编辑 Markdown 原文');
      expect(html).not.toContain('收起 Markdown 原文');
    }

    const roadmapHtml = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, { kind: 'roadmap', initialDraft: roadmapDraft })
    );
    expect(roadmapHtml).toContain('进行中');
    expect(roadmapHtml).toContain('已完成');
    expect(roadmapHtml).toContain('添加计划');
    expect(roadmapHtml).toContain('完成验收');

    const roadmapDirtyHtml = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, {
        kind: 'roadmap',
        initialDraft: { ...roadmapDraft, text: '## 本周待办\n- [ ] 新计划\n' }
      })
    );
    expect(roadmapDirtyHtml).toContain('计划修改尚未保存');
    expect(roadmapDirtyHtml).toContain('重试保存');
    expect(roadmapDirtyHtml).toContain('放弃修改并重新读取');

    const conflictHtml = renderToStaticMarkup(
      React.createElement(MarkdownDualEditor, {
        kind: 'milestones',
        initialDraft: { ...milestonesDraft, conflict: true }
      })
    );
    expect(conflictHtml).toContain('文件已在外部修改');
    expect(conflictHtml).toContain('重新加载外部版本');
  });

  it('renders ManualMilestoneForm with plain Chinese fields and zero Markdown syntax', () => {
    const html = renderToStaticMarkup(
      React.createElement(ManualMilestoneForm, {
        defaultDate: '2026-12-28',
        onCancel: vi.fn(),
        onSaved: vi.fn()
      })
    );
    expect(html).toContain('标题');
    expect(html).toContain('日期');
    expect(html).toContain('简短描述/收获');
    expect(html).toContain('value="2026-12-28"');
    expect(html).toContain('保存里程碑');
    expect(html).toContain('取消');
    expect(html).not.toContain('###');
    expect(html).not.toContain('**');
    expect(html).not.toContain('<!--');
    expect(html).not.toContain('Markdown');
  });
});

it('keeps the selected report in sync without a second version picker', () => {
  const render = (activeReportMode:string,content:string) => renderToStaticMarkup(
    React.createElement(MarkdownDualEditor, {
      kind:'daily', period:'2026-12-28', activeReportMode,
      initialDraft:{base:{body:'',ai:'私人复盘内容',sha:'sha'},text:'',conflict:false},
      workReport:{path:'Daily/test.report.md',content}
    }));
  const empty=render('work_report','');
  expect(empty).toContain('还没有生成工作汇报版');
  expect(empty).not.toContain('私人复盘内容');
  expect(empty).not.toContain('写个人反思');
  expect(empty).not.toContain('并排对照');
  const work=render('work_report','工作交付说明');
  expect(work).toContain('工作交付说明');
  expect(work).not.toContain('私人复盘内容');
  expect(work).toContain('并排对照');
  expect(work).not.toContain('aria-label="报告视图"');
  expect(render('personal_review','工作交付说明')).not.toContain('工作交付说明');
});

it('renders controlled comparison before either or both versions exist with compact tools', () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownDualEditor, {
    kind:'daily', period:'2026-12-28', activeReportMode:'personal_review', compareReports:true, compactReportTools:true,
    initialDraft:{base:{body:'',ai:'私人复盘已生成',sha:'sha'},text:'',conflict:false},
    workReport:{path:'Daily/test.report.md',content:''}
  }));
  expect(html).toContain('editorial-sheet dual-reports');
  expect(html).toContain('私人复盘已生成');
  expect(html).toContain('还没有生成工作汇报版');
  expect(html).not.toContain('并排对照</button>');
  expect(html).not.toContain('追问 AI');
  expect(html).toContain('更多操作');
});

it('offers weekly paper and draft tools only in the personal layout', () => {
  const render = (activeReportMode: 'personal_review' | 'work_report') => renderToStaticMarkup(
    React.createElement(MarkdownDualEditor, {
      kind: 'weekly', period: '2026-W53', activeReportMode,
      initialDraft: { base: { body: '', ai: '本周简报', sha: 'sha' }, text: '个人草稿', conflict: false },
      workReport: { path: 'Weekly/2026-W53.report.md', content: '量化交付' }
    }));
  const personal = render('personal_review');
  expect(personal).toMatch(/双栏对照.*只看简报.*专注手写.*本周简报.*核心复盘模板.*个人草稿/s);
  expect(personal).not.toContain('量化交付');
  const work = render('work_report');
  expect(work).toContain('量化交付');
  expect(work).toContain('data-dirty="true"');
  expect(work).not.toMatch(/个人草稿|本周简报|核心复盘模板/);
});

it('confirms conflict reload, retains cancelled edits and copies the entire reflection draft', async () => {
  const uiPath = '../../../src/renderer/components/ui';
  const { api, ipc } = await import(uiPath);
  const ipcClientPath = '../../../src/renderer/lib/ipc-client';
  const { IpcClientError } = await import(ipcClientPath);
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('window', { confirm, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.stubGlobal('document', { activeElement: null });
  vi.stubGlobal('HTMLElement', class {});
  let view!: ReactTestRenderer;
  const button = (label: string) => view.root.findAllByType('button').find(b => b.children.includes(label))!;
  const summary = () => view.root.findAllByType('textarea')[0];
  try {
    await act(async () => {
      view = create(React.createElement(ReflectionModal, {
        kind: 'weekly', period: '2026-W53', close: vi.fn(),
        initialDoc: { sha256: 'original', userContent: '## ✍️ 本周反思与总结\n旧稿\n## 自定义\n附加段落' }
      }));
    });
    act(() => summary().props.onChange({ target: { value: '本地未保存' } }));
    vi.mocked(ipc).mockRejectedValueOnce(new IpcClientError({ code: 'MARKDOWN_CONFLICT', message: '外部修改' }));
    await act(async () => { view.root.findByProps({ className: 'primary' }).props.onClick(); });
    await act(async () => { await button('重新加载外部版本').props.onClick(); });
    expect(confirm).toHaveBeenCalledOnce();
    expect(api.markdown.readDocument).not.toHaveBeenCalled();
    expect(summary().props.value).toBe('本地未保存');
    await act(async () => { await button('复制我的修改').props.onClick(); });
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/本地未保存.*附加段落/s));
    expect(summary().props.value).toBe('本地未保存');
    vi.mocked(ipc).mockResolvedValueOnce({ sha256: 'new', userContent: '## ✍️ 本周反思与总结\n外部反思' });
    await act(async () => { await button('重新加载外部版本').props.onClick(); });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.markdown.readDocument).toHaveBeenCalledWith('weekly', '2026-W53');
    expect(summary().props.value).toBe('外部反思');
    expect(button('复制我的修改')).toBeUndefined();
  } finally {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
    vi.stubGlobal('React', React);
  }
});
