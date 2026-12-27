import { describe, expect, it } from 'vitest';

// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const goalsPath = '../../../src/renderer/lib/goals';
const { applyGoalChanges, parseGoalsMarkdown, removeGoalBlock, replaceGoalBlock, moveGoalToHorizon } =
  await import(goalsPath);

const RAW = [
  '# 未来目标与长期计划',
  '',
  '> 个人备注：这是我自己写的导语，绝对不能被覆盖。',
  '',
  '## 长期愿景',
  '',
  '<!-- goal-id:goal-a -->',
  '### 目标A',
  '- 状态：进行中',
  '- 目标时间：2027-06-30',
  '- 成长方向：成为架构师',
  '- 进度：33%',
  '- [x] 步骤一',
  '- [ ] 步骤二',
  '- [ ] 步骤三',
  '- 自定义字段：保留我',
  '',
  '```md',
  '## 代码块里的假标题',
  '- [ ] 假步骤',
  '```',
  '',
  '手写段落：这是我的复盘备注。',
  '',
  '## 季度目标',
  '',
  '<!-- goal-id:goal-b -->',
  '### 目标B',
  '- 状态：进行中',
  '- 进度：0%',
  ''
].join('\n');

describe('surgical goal block updates (H1)', () => {
  it('keeps handwritten notes, custom fields, code fences and unknown paragraphs when toggling a step', () => {
    const goals = parseGoalsMarkdown(RAW);
    expect(goals).toHaveLength(2);
    const target = goals[0];
    const nextGoals = goals.map(
      (g: { id: string; steps: { text: string; done: boolean }[] }) =>
        g.id === target.id
          ? {
              ...g,
              steps: g.steps.map((s, i) =>
                i === 1 ? { ...s, done: !s.done } : s
              )
            }
          : g
    );

    const nextRaw = applyGoalChanges(RAW, goals, nextGoals);

    // 手写导语、代码块、手写段落、自定义字段、另一目标全部原样保留
    expect(nextRaw).toContain('> 个人备注：这是我自己写的导语，绝对不能被覆盖。');
    expect(nextRaw).toContain('```md\n## 代码块里的假标题\n- [ ] 假步骤\n```');
    expect(nextRaw).toContain('手写段落：这是我的复盘备注。');
    expect(nextRaw).toContain('- 自定义字段：保留我');
    expect(nextRaw).toContain('### 目标B');

    // 被编辑的步骤已切换且进度重新计算
    const parsed = parseGoalsMarkdown(nextRaw);
    expect(parsed[0].steps).toEqual([
      { text: '步骤一', done: true },
      { text: '步骤二', done: true },
      { text: '步骤三', done: false }
    ]);
    expect(nextRaw).toContain('- 进度：67%');
    // 只有目标A 相关行发生变化：文件头与目标B 区块逐字节相同
    expect(nextRaw.startsWith('# 未来目标与长期计划\n\n> 个人备注：这是我自己写的导语，绝对不能被覆盖。')).toBe(true);
    const tail = RAW.slice(RAW.indexOf('## 季度目标'));
    expect(nextRaw.endsWith(tail)).toBe(true);
  });

  it('preserves CRLF line endings and BOM when rewriting a block', () => {
    const raw = '\uFEFF# 未来目标与长期计划\r\n\r\n## 长期愿景\r\n\r\n<!-- goal-id:g1 -->\r\n### 目标\r\n- 状态：进行中\r\n- 进度：0%\r\n- [ ] 步骤\r\n';
    const next = replaceGoalBlock(raw, {
      id: 'g1',
      horizon: 'long_term',
      title: '目标',
      status: 'completed',
      steps: [{ text: '步骤', done: true }]
    });
    expect(next.startsWith('\uFEFF')).toBe(true);
    expect(next.includes('\r\n')).toBe(true);
    expect(next.replace(/\r\n/g, '\n')).toContain('- 状态：已达成');
    expect(parseGoalsMarkdown(next)[0].status).toBe('completed');
  });

  it('deletes a block without touching surrounding handwritten content', () => {
    const raw = [
      '# 标题',
      '',
      '## 长期愿景',
      '',
      '<!-- goal-id:g1 -->',
      '### 目标一',
      '- 状态：进行中',
      '',
      '<!-- goal-id:g2 -->',
      '### 目标二',
      '- 状态：进行中',
      '',
      '## 季度目标',
      '',
      '手写备注'
    ].join('\n');
    const next = removeGoalBlock(raw, 'g1');
    expect(next).not.toContain('### 目标一');
    expect(next).toContain('### 目标二');
    expect(next).toContain('手写备注');
    expect(parseGoalsMarkdown(next).map((g: { id: string }) => g.id)).toEqual(['g2']);
  });

  it('moves a goal to another horizon section while preserving other content', () => {
    const goals = parseGoalsMarkdown(RAW);
    const moved = { ...goals[0], horizon: 'quarterly' as const };
    const next = moveGoalToHorizon(RAW, moved);
    const parsed = parseGoalsMarkdown(next);
    const movedGoal = parsed.find((g: { id: string }) => g.id === goals[0].id);
    expect(movedGoal.horizon).toBe('quarterly');
    expect(parsed.filter((g: { horizon: string }) => g.horizon === 'long_term')).toHaveLength(0);
    expect(next).toContain('手写段落：这是我的复盘备注。');
    expect(next).toContain('> 个人备注：这是我自己写的导语，绝对不能被覆盖。');
  });

  it('returns the raw unchanged when nothing changed', () => {
    const goals = parseGoalsMarkdown(RAW);
    expect(applyGoalChanges(RAW, goals, goals)).toBe(RAW);
  });
});

it('inserts into the requested section and keeps legacy IDs, unknown lines and formatting', () => {
  const raw = '\uFEFF## 长期愿景\r\n### 旧\r\n<!-- goal-id:old -->\r\n  * [X] 保留\r\n备注\r\n## 季度目标';
  const [old] = parseGoalsMarkdown(raw);
  const added = { ...old, id: 'new', title: '新' };
  const next = applyGoalChanges(raw, [old], [{ ...old, title: '改' }, added]);
  expect(next).toContain('### 改\r\n<!-- goal-id:old -->\r\n  * [X] 保留\r\n备注');
  expect(next).not.toMatch(/(?<!\r)\n/);
  expect(parseGoalsMarkdown(next)).toContainEqual(added);
  expect(removeGoalBlock(next, 'old')).toContain('备注');
});

it('preserves allocated sibling IDs when the first duplicate is deleted', () => {
  for (const marker of ['', '<!-- goal-id:same -->\n']) {
    const raw = (marker + '### 重名\n- 状态：进行中\n').repeat(2);
    const [first, second] = parseGoalsMarkdown(raw);
    expect(parseGoalsMarkdown(removeGoalBlock(raw, first.id))).toEqual([second]);
  }
});

it('keeps a dirty snapshot across creation, edits, deletion and subsequent refresh until discard', async () => {
  const { keepGoalDraft } = await import(goalsPath);
  expect(keepGoalDraft(undefined, 'created', true, false, false)).toBe(true);
  expect(keepGoalDraft('old', 'new', true, false, false)).toBe(true);
  expect(keepGoalDraft('old', undefined, true, false, false)).toBe(true);
  expect(keepGoalDraft('old', 'new', false, true, false)).toBe(true);
  expect(keepGoalDraft('old', 'new', true, true, true)).toBe(false);
  expect(keepGoalDraft('old', 'new', false, false, false)).toBe(false);
});
