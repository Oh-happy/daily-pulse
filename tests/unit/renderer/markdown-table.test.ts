import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Load web project modules dynamically as in markdown-safe.test.ts.
const parserPath = '../../../src/renderer/lib/markdown-safe';
const { parseMarkdownBlocks } = await import(parserPath);
const text = (value: string) => [{ type: 'text', text: value }];

describe('Markdown tables', () => {
  it('supports optional outer pipes, all alignments and normalized row widths', () => {
    expect(
      parseMarkdownBlocks('| A | B | C | D |\r\n:- | :-: | --: | -\r\nx | y\r\n|1||3|4|5|')
    ).toEqual([
      {
        type: 'table',
        headers: ['A', 'B', 'C', 'D'].map(text),
        alignments: ['left', 'center', 'right', null],
        rows: [
          [text('x'), text('y'), [], []],
          [text('1'), [], text('3'), text('4')]
        ]
      }
    ]);
  });

  it('keeps escaped pipes and code together and applies the inline URL policy', () => {
    const input = [
      '**A** | B\\|C',
      '|---|---|',
      '`a|b` | x\\|y\\|',
      '[site](https://example.org) | [unsafe](javascript:bad)'
    ];
    expect(parseMarkdownBlocks(input.join('\n'))).toEqual([
      {
        type: 'table',
        headers: [[{ type: 'bold', text: 'A' }], text('B|C')],
        alignments: [null, null],
        rows: [
          [[{ type: 'code', text: 'a|b' }], text('x|y|')],
          [[{ type: 'link', text: 'site', href: 'https://example.org/' }], text('unsafe')]
        ]
      }
    ]);
  });

  it.each(['', '-|-|-', '-|:', '-|x', '-||', '\n-|-'])('rejects invalid separator %j', (line) => {
    expect(parseMarkdownBlocks('A | B\n' + line)[0]).toEqual({
      type: 'paragraph',
      tokens: text('A | B')
    });
  });

  it.each(['plain', 'a\\|b', '`a|b`'])('requires a structural pipe in %s', (line) => {
    expect(parseMarkdownBlocks(line + '\n---')[0].type).toBe('paragraph');
    expect(parseMarkdownBlocks('A|B\n-|-\n' + line)[0].rows).toEqual([]);
  });

  it('stops at blank lines and leaves subsequent blocks intact', () => {
    expect(parseMarkdownBlocks('|A|\n-\n|x|\n  \ny|z\n# Next')).toEqual([
      {
        type: 'table',
        headers: [text('A')],
        alignments: [null],
        rows: [[text('x')]]
      },
      { type: 'paragraph', tokens: text('y|z') },
      { type: 'heading', level: 1, tokens: text('Next') }
    ]);
  });

  it.each(['```', '~~~'])('stops before %s and ignores fenced tables', (fence) => {
    const table = 'a|b\n-|-';
    expect(parseMarkdownBlocks([table, fence + 'md|info', table, fence].join('\n'))).toEqual([
      {
        type: 'table',
        headers: [text('a'), text('b')],
        alignments: [null, null],
        rows: []
      },
      { type: 'code', content: table }
    ]);
  });

  it('renders semantic aligned cells and escapes HTML', async () => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('window', {});
    vi.stubGlobal('navigator', { platform: '' });
    try {
      const componentPath = '../../../src/renderer/components/Markdown';
      const { Markdown } = await import(componentPath);
      const html = renderToStaticMarkup(
        React.createElement(Markdown, {
          text: '**A**|B\n-:|:-:\n`x|y`|[ok](https://example.org)\n<img src=x>|[bad](javascript:bad)'
        })
      );
      expect(html).toContain('<div class="md-table-wrap"><table><thead><tr>');
      expect(html).toContain('<th scope="col" style="text-align:right"><b>A</b></th>');
      expect(html).toContain('<tbody><tr><td style="text-align:right"><code>x|y</code></td>');
      expect(html).toContain('<td style="text-align:center"><a href="https://example.org/"');
      expect(html).toContain('&lt;img src=x&gt;');
      expect(html).toContain('>bad</td>');
      expect(html).not.toContain('javascript:');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
