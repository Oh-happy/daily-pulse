import { expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/roadmap';
const { tasks, groups, editTask, addTask, editTaskDueDate, setTasksDone } = await import(
  modulePath
);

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
    { index: 0, group: '其他计划', name: '未分组任务', displayName: '未分组任务', done: false },
    { index: 2, group: '长期目标', name: '缩进任务', displayName: '缩进任务', done: false },
    { index: 9, group: '本周待办', name: '大写勾选', displayName: '大写勾选', done: true }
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

it('keeps raw names and parses only valid trailing Gregorian date markers', () => {
  for (const marker of ['📅 ', '@']) {
    const name = '检查 ' + marker + '2024-02-29';
    expect(tasks('- [x] ' + name)[0]).toMatchObject({
      name,
      displayName: '检查',
      dueDate: '2024-02-29',
      done: true
    });
  }
  for (const suffix of [
    '@1900-02-29',
    '📅 2025-04-31',
    '@0000-01-01',
    '@2024-13-10',
    '@2024-01-00',
    '@2024-02-12 later',
    '@2024-2-12',
    '2024-02-12'
  ]) {
    const name = '检查 ' + suffix;
    const item = tasks('- [ ] ' + name)[0];
    expect(item.displayName).toBe(name);
    expect(item.dueDate).toBeUndefined();
  }
});

it('adds, replaces and clears dates without changing title, status or line endings', () => {
  const source = '## 本周\r\n  * [X]  复盘\r\n';
  const dated = source.replace('复盘', '复盘 📅 2000-02-29');
  expect(addTask(source, '本周', '阅读', '2024-03-01')).toBe(
    source.replace('  *', '- [ ] 阅读 📅 2024-03-01\r\n  *')
  );
  expect(addTask(source, '本周', '阅读', '2023-02-29')).toBe(addTask(source, '本周', '阅读'));
  expect(editTaskDueDate(source, 1, '2000-02-29')).toBe(dated);
  expect(editTaskDueDate(dated, 1, null)).toBe(source);
  expect(editTaskDueDate(dated, 1, '2023-02-29')).toBe(dated);
  expect(editTaskDueDate(source.replace('复盘', '复盘 @2025-01-01'), 1, '2000-02-29')).toBe(dated);
});

it('limits edits and batch changes to real tasks outside fences', () => {
  const source = [
    '## 计划',
    '- [ ] A @2024-01-01',
    '~~~~',
    '- [ ] B',
    '~~~',
    '- [X] C',
    '~~~~',
    '+ [X] D',
    '- [ ] E'
  ].join('\r\n');
  const indices = [0, 1, 1, 3, 5, 7, -1, 1.2, 100];
  expect(setTasksDone(source, indices, true)).toBe(source.replace('[ ] A', '[x] A'));
  expect(setTasksDone(source, indices, false)).toBe(source.replace('[X] D', '[ ] D'));
  for (const index of [0, 3, 5, 99]) {
    expect(editTaskDueDate(source, index, '2024-03-01')).toBe(source);
    expect(editTask(source, index, null)).toBe(source);
    expect(editTask(source, index, true)).toBe(source);
  }
  expect(addTask('~~~', '项目', '测试')).toBe('~~~');
});

it('persists distinct UUIDs across reorder, rename and same-index replacement', async () => {
  const { ensurePlanIds } = await import(modulePath);
  const raw = ensurePlanIds('- [ ] same\n- [ ] same');
  const [a, b] = tasks(raw);
  expect(a.planId).toBeTruthy();
  expect(a.planId).not.toBe(b.planId);
  expect(ensurePlanIds(raw)).toEqual(raw);
  const edited = editTask(raw, 0, 'renamed');
  expect(tasks(edited.split('\n').reverse().join('\n'))[1]).toMatchObject({ name: 'renamed', planId: a.planId });
  expect(tasks(ensurePlanIds('- [ ] other\n' + raw.split('\n')[1]))[0].planId).not.toBe(a.planId);
});

it('migrates only unambiguous legacy matches and never uses the row index', async () => {
  const { ensurePlanIds, planSourceId } = await import(modulePath);
  const old = tasks('- [ ] legacy');
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? (key.startsWith('feishu.plan.uuid.') ? null : 'old-source'),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key)
  };
  for (const text of ['- [ ] new', '- [ ] legacy\n- [ ] legacy', '- [ ] legacy']) {
    const after = tasks(ensurePlanIds(text));
    const source = await planSourceId('/vault', after[0], old, after, storage);
    expect(source).toBe(text === '- [ ] legacy' ? 'old-source' : after[0].planId);
    expect(await planSourceId('/vault', after[0], [], after, storage)).toBe(source);
  }
});
