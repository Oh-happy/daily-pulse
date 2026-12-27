import { expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/roadmap';
const { tasks, groups, editTask, addTask } = await import(modulePath);

it('updates only the chosen task and preserves CRLF and code blocks', () => {
  const md = '## 本月重点\r\n- [ ] test\r\n~~~\r\n- [x] code\r\n~~~';
  expect(tasks(md)).toHaveLength(1);
  expect(editTask(md, 1, true)).toBe(md.replace('[ ]', '[x]'));
  expect(editTask(md, 1, 'new')).toBe(md.replace('test', 'new'));
  expect(addTask(editTask(md, 1, null), '本月重点', 'test')).toBe(md);
});

it('extracts groups ignoring headings inside code fences and supports default group', () => {
  const md = [
    '- [ ] 未分组任务',
    '## 长期目标',
    '  * [ ] 缩进任务',
    '````md',
    '## 假标题',
    '```',
    '- [ ] 假任务',
    '````',
    '## 本周待办',
    '+ [X] 大写勾选',
    '## 长期目标'
  ].join('\n');

  expect(groups(md)).toEqual(['长期目标', '本周待办']);
  expect(tasks(md)).toEqual([
    { index: 0, group: '其他计划', name: '未分组任务', done: false },
    { index: 2, group: '长期目标', name: '缩进任务', done: false },
    { index: 9, group: '本周待办', name: '大写勾选', done: true }
  ]);
});

it('handles addTask edge cases: skips code fences, empty doc, and blank title', () => {
  const md = ['```md', '## 本周待办', '```', '## 本周待办', '- [ ] 已有'].join('\n');
  expect(addTask(md, '本周待办', '新任务')).toBe(
    ['```md', '## 本周待办', '```', '## 本周待办', '- [ ] 新任务', '- [ ] 已有'].join('\n')
  );
  expect(addTask('', '长期目标', '首个目标')).toBe('## 长期目标\n- [ ] 首个目标\n');
  expect(addTask(md, '本周待办', '   ')).toBe(md);
  expect(editTask(md, -1, true)).toBe(md);
  expect(editTask(md, 999, null)).toBe(md);
});
