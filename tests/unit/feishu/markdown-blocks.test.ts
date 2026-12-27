import { it, expect } from 'vitest';
import {
  markdownToFeishuBlocks as blocks,
  feishuBlocksToMarkdown as markdown,
  neutralizeMarkers
} from '@main/feishu/markdown-blocks';
import { AI_ZONE_END } from '@shared/constants/markers';
it('round trips headings, lists, rich runs, code and dividers', () => {
  const s = [
    ...Array.from({ length: 6 }, (_, i) => '#'.repeat(i + 1) + ' 标题'),
    '- item',
    '1. item',
    '- [x] done',
    '- [ ] open',
    '> quote',
    '---',
    '```python',
    'print(1)',
    '```',
    '**bold** `code` [link](https://example.org)'
  ].join('\n');
  expect(markdown(blocks(s))).toBe(s);
});
it('neutralizes standalone and inline marker injection and unsafe URLs', () => {
  expect(neutralizeMarkers(AI_ZONE_END)).toContain('ESCAPED');
  expect(markdown(blocks('`' + AI_ZONE_END + '`'))).not.toContain(AI_ZONE_END);
  for (const scheme of ['javascript:', 'file:', 'http:'])
    expect(JSON.stringify(blocks('[bad](' + scheme + '//test)'))).not.toContain('"link"');
});
it('chunks long paragraphs and renders nested and unsupported blocks safely', () => {
  expect(blocks('a'.repeat(8001))).toHaveLength(3);
  expect(
    markdown(
      [
        { block_type: 19, children: ['b'] },
        { block_type: 27 },
        { block_type: 31 },
        { block_type: 23 },
        { block_type: 999 }
      ],
      new Map([['b', blocks('note')[0]]])
    )
  ).toBe('note\n[图片]\n[表格]\n[文件]\n[其他内容]');
});
