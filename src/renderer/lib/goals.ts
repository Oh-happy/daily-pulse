export type GoalHorizon = 'long_term' | 'quarterly' | 'monthly';
export type GoalStatus = 'active' | 'completed' | 'paused';

export interface GoalStep {
  text: string;
  done: boolean;
}

export interface GoalItem {
  id: string;
  horizon: GoalHorizon;
  title: string;
  status: GoalStatus;
  targetDate?: string;
  motivation?: string;
  manualProgress?: number;
  steps: GoalStep[];
}

export interface GoalsSummary {
  total: number;
  active: number;
  completed: number;
  paused: number;
  avgProgress: number;
  byHorizon: Record<GoalHorizon, number>;
}

export const GOAL_HORIZON_ORDER: readonly GoalHorizon[] = ['long_term', 'quarterly', 'monthly'];

export const GOAL_HORIZON_HEADINGS: Record<GoalHorizon, string> = {
  long_term: '长期愿景',
  quarterly: '季度目标',
  monthly: '本月重点'
};

export const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  active: '进行中',
  completed: '已达成',
  paused: '已暂停'
};

type FenceState = { char: '`' | '~'; len: number } | null;

interface DraftGoal {
  id: string;
  horizon: GoalHorizon;
  title: string;
  status: GoalStatus;
  targetDate?: string;
  motivation?: string;
  parsedProgress?: number;
  steps: GoalStep[];
}

function nextFenceState(
  line: string,
  current: FenceState
): { state: FenceState; isFenceLine: boolean } {
  if (current) {
    const closeMatch = line.match(/^\s*(`{3,}|~{3,})\s*$/);
    if (
      closeMatch &&
      closeMatch[1][0] === current.char &&
      closeMatch[1].length >= current.len
    ) {
      return { state: null, isFenceLine: true };
    }
    return { state: current, isFenceLine: false };
  }
  const openMatch = line.match(/^\s*(`{3,}|~{3,})/);
  if (openMatch) {
    return {
      state: { char: openMatch[1][0] as '`' | '~', len: openMatch[1].length },
      isFenceLine: true
    };
  }
  return { state: null, isFenceLine: false };
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function sanitizeSingleLine(value: string): string {
  return value.replace(/\r?\n+/g, ' ').trim();
}

function hashText(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function isGoalHorizon(value: unknown): value is GoalHorizon {
  return value === 'long_term' || value === 'quarterly' || value === 'monthly';
}

function isGoalStatus(value: unknown): value is GoalStatus {
  return value === 'active' || value === 'completed' || value === 'paused';
}

function parseHorizonHeading(heading: string): GoalHorizon | null {
  const normalized = heading.trim().toLowerCase();
  if (
    normalized === '长期愿景' ||
    normalized === '长期目标' ||
    normalized === '长期计划' ||
    normalized === 'long_term'
  ) {
    return 'long_term';
  }
  if (
    normalized === '季度目标' ||
    normalized === '季度计划' ||
    normalized === 'quarterly'
  ) {
    return 'quarterly';
  }
  if (
    normalized === '本月重点' ||
    normalized === '本月目标' ||
    normalized === '月度目标' ||
    normalized === 'monthly'
  ) {
    return 'monthly';
  }
  return null;
}

function parseStatusValue(raw: string): GoalStatus | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '进行中' || normalized === 'active') return 'active';
  if (
    normalized === '已达成' ||
    normalized === '已完成' ||
    normalized === '完成' ||
    normalized === 'completed' ||
    normalized === 'done'
  ) {
    return 'completed';
  }
  if (
    normalized === '已暂停' ||
    normalized === '暂停' ||
    normalized === '搁置' ||
    normalized === 'paused'
  ) {
    return 'paused';
  }
  return null;
}

function allocateUniqueId(baseId: string, usedIds: Set<string>): string {
  const cleaned = baseId.trim().replace(/[^A-Za-z0-9_-]/g, '');
  const root = cleaned || `goal-${hashText(baseId || 'empty')}`;
  if (!usedIds.has(root)) {
    usedIds.add(root);
    return root;
  }
  let suffix = 2;
  while (usedIds.has(`${root}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${root}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

function finalizeGoal(draft: DraftGoal): GoalItem {
  const item: GoalItem = {
    id: draft.id,
    horizon: draft.horizon,
    title: draft.title,
    status: draft.status,
    steps: draft.steps
  };
  if (draft.targetDate) {
    item.targetDate = draft.targetDate;
  }
  if (draft.motivation) {
    item.motivation = draft.motivation;
  }
  if (draft.steps.length === 0 && draft.parsedProgress !== undefined) {
    item.manualProgress = draft.parsedProgress;
  }
  return item;
}

export function createGoalId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) {
    return `goal-${uuid.replace(/-/g, '').slice(0, 8).toLowerCase()}`;
  }
  return `goal-${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`;
}

export function computeGoalProgress(goal: GoalItem): number {
  if (goal.status === 'completed') {
    return 100;
  }
  if (goal.steps.length > 0) {
    const doneCount = goal.steps.filter((step) => step.done).length;
    return Math.round((doneCount / goal.steps.length) * 100);
  }
  return clampProgress(goal.manualProgress ?? 0);
}

export function summarizeGoals(goals: GoalItem[]): GoalsSummary {
  const byHorizon: Record<GoalHorizon, number> = {
    long_term: 0,
    quarterly: 0,
    monthly: 0
  };
  let active = 0;
  let completed = 0;
  let paused = 0;
  let progressSum = 0;

  for (const goal of goals) {
    const horizon = isGoalHorizon(goal.horizon) ? goal.horizon : 'long_term';
    byHorizon[horizon] += 1;
    if (goal.status === 'completed') {
      completed += 1;
    } else if (goal.status === 'paused') {
      paused += 1;
    } else {
      active += 1;
    }
    progressSum += computeGoalProgress(goal);
  }

  return {
    total: goals.length,
    active,
    completed,
    paused,
    avgProgress: goals.length > 0 ? Math.round(progressSum / goals.length) : 0,
    byHorizon
  };
}

type Field = 'status' | 'targetDate' | 'motivation' | 'progress';
interface GoalBlock {
  goal: GoalItem;
  start: number;
  end: number;
  title: number;
  idLine?: number;
  rawId?: string;
  fields: Record<Field, number[]>;
  steps: number[];
}

export function parseGoalsMarkdown(text: string): GoalItem[] {
  return scanGoals(text || '').blocks.map(block => block.goal);
}

function scanGoals(raw: string) {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const eol = raw.match(/\r?\n/)?.[0] ?? '\n';
  // Keep the original terminator on every line, including mixed endings and missing final LF.
  const source = raw.slice(bom.length).split(/(?<=\n)/);
  const lines = source.map(line => line.replace(/\r?\n$/, ''));
  const blocks: GoalBlock[] = [];
  const sections = new Map<GoalHorizon, number>();
  const usedIds = new Set<string>();
  const occurrences = new Map<string, number>();
  let fence: FenceState = null;
  let horizon: GoalHorizon = 'long_term';
  let current: DraftGoal | undefined;
  let block: GoalBlock | undefined;
  let pending: { id: string; line: number } | undefined;

  function flush(end: number) {
    if (!current || !block) return;
    const key = horizon + ':' + current.title;
    if (!current.id) {
      const count = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, count);
      current.id = 'goal-' + hashText(key + ':' + count);
    }
    if (block.idLine !== undefined) block.rawId = current.id;
    current.id = allocateUniqueId(current.id, usedIds);
    block.goal = finalizeGoal(current);
    block.end = end;
    blocks.push(block);
    current = undefined;
    block = undefined;
  }

  for (const [i, line] of lines.entries()) {
    const step = nextFenceState(line, fence);
    fence = step.state;
    if (fence || step.isFenceLine) continue;
    const heading = line.match(/^##\s+(.+)$/);
    if (heading || /^#\s/.test(line)) {
      flush(i);
      pending = undefined;
      const mapped = heading && parseHorizonHeading(heading[1]);
      if (mapped) {
        horizon = mapped;
        sections.set(horizon, i);
      }
      continue;
    }
    const id = line.match(/^\s*<!--\s*goal-id\s*:\s*([A-Za-z0-9_-]+)\s*-->\s*$/)?.[1];
    if (id) {
      if (current && block && !current.id && i === block.title + 1 && !/^###\s/.test(lines[i+1] ?? '')) {
        current.id = id;
        block.idLine = i;
      } else {
        flush(i);
        pending = { id, line: i };
      }
      continue;
    }
    const title = line.match(/^###\s+(.+)$/)?.[1]?.trim();
    if (title) {
      flush(i);
      current = { id: pending?.id ?? '', horizon, title, status: 'active', steps: [] };
      block = {
        goal: current, title: i, start: pending?.line ?? i, end: i, idLine: pending?.line,
        fields: { status: [], targetDate: [], motivation: [], progress: [] }, steps: []
      };
      pending = undefined;
      continue;
    }
    if (!current || !block) continue;
    const stepMatch = line.match(/^\s*[-*+]\s+\[([ xX])\]\s*(.*)$/);
    if (stepMatch) {
      const stepText = sanitizeSingleLine(stepMatch[2]);
      if (stepText) {
        block.steps.push(i);
        current.steps.push({ text: stepText, done: stepMatch[1] !== ' ' });
      }
      continue;
    }

    const metaMatch = line.match(
      /^\s*[-*+]\s+(?:\*\*)?(状态|目标时间|截止日期|周期|成长方向|为什么做|动机|进度)(?:\*\*)?\s*[：:]\s*(.*)$/
    );
    if (metaMatch) {
      const key = metaMatch[1];
      const rawValue = sanitizeSingleLine(metaMatch[2]);
      if (key === '状态') {
        block.fields.status.push(i);
        const parsedStatus = parseStatusValue(rawValue);
        if (parsedStatus) current.status = parsedStatus;
      } else if (key === '目标时间' || key === '截止日期' || key === '周期') {
        block.fields.targetDate.push(i);
        if (rawValue) current.targetDate = rawValue;
      } else if (key === '成长方向' || key === '为什么做' || key === '动机') {
        block.fields.motivation.push(i);
        if (rawValue) current.motivation = rawValue;
      } else if (key === '进度') {
        block.fields.progress.push(i);
        const numMatch = rawValue.match(/(-?\d+(?:\.\d+)?)/);
        if (numMatch) current.parsedProgress = clampProgress(Number(numMatch[1]));
      }
    }
  }
  flush(lines.length);
  return { source, lines, bom, eol, sections, blocks };
}

export function serializeGoalsMarkdown(goals: GoalItem[]): string {
  const lines: string[] = [
    '# 未来目标与长期计划',
    '',
    '> 本文件由 DailyPulse 与 Obsidian 双向同步，并自动纳入每日总结与月度成长的 AI 上下文。'
  ];

  const usedIds = new Set<string>();
  const grouped: Record<GoalHorizon, GoalItem[]> = {
    long_term: [],
    quarterly: [],
    monthly: []
  };

  for (const goal of goals) {
    const horizon = isGoalHorizon(goal.horizon) ? goal.horizon : 'long_term';
    grouped[horizon].push(goal);
  }

  for (const horizon of GOAL_HORIZON_ORDER) {
    lines.push('', `## ${GOAL_HORIZON_HEADINGS[horizon]}`);
    for (const goal of grouped[horizon]) {
      const title = sanitizeSingleLine(goal.title);
      if (!title) {
        continue;
      }
      const id = allocateUniqueId(goal.id || 'goal-' + hashText(horizon + ':' + title), usedIds);
      lines.push('', ...buildGoalBlockLines({ ...goal, id }));
    }
  }

  return `${lines.join('\n')}\n`;
}


function normalizeGoalInput(goal: GoalItem): GoalItem {
  const horizon = isGoalHorizon(goal.horizon) ? goal.horizon : 'long_term';
  const status = isGoalStatus(goal.status) ? goal.status : 'active';
  const steps = (Array.isArray(goal.steps) ? goal.steps : [])
    .map((step) => ({ text: sanitizeSingleLine(step.text), done: Boolean(step.done) }))
    .filter((step) => step.text.length > 0);
  const normalized: GoalItem = {
    id: goal.id,
    horizon,
    title: sanitizeSingleLine(goal.title),
    status,
    steps
  };
  const targetDate = goal.targetDate ? sanitizeSingleLine(goal.targetDate) : '';
  const motivation = goal.motivation ? sanitizeSingleLine(goal.motivation) : '';
  if (targetDate) normalized.targetDate = targetDate;
  if (motivation) normalized.motivation = motivation;
  if (steps.length === 0 && goal.manualProgress !== undefined && Number.isFinite(goal.manualProgress)) {
    normalized.manualProgress = clampProgress(goal.manualProgress);
  }
  return normalized;
}

function buildGoalBlockLines(goal: GoalItem): string[] {
  const clean = normalizeGoalInput(goal);
  const out: string[] = [];
  out.push(`<!-- goal-id:${clean.id} -->`);
  out.push(`### ${clean.title}`);
  out.push(`- 状态：${GOAL_STATUS_LABELS[clean.status]}`);
  if (clean.targetDate) out.push(`- 目标时间：${clean.targetDate}`);
  if (clean.motivation) out.push(`- 成长方向：${clean.motivation}`);
  if (clean.steps.length > 0) {
    const progress = computeGoalProgress(clean);
    out.push(`- 进度：${progress}%`);
    for (const step of clean.steps) {
      out.push(`- [${step.done ? 'x' : ' '}] ${step.text}`);
    }
  } else if (clean.manualProgress !== undefined) {
    out.push(`- 进度：${clean.manualProgress}%`);
  }
  return out;
}

export function applyGoalChanges(raw: string, previous: GoalItem[], next: GoalItem[]): string {
  const { source, lines, bom, eol, sections, blocks } = scanGoals(raw);
  const previousIds = new Set(previous.map(g => g.id));
  const remaining = new Map(next.map(g => [g.id, normalizeGoalInput(g)]));
  const additions = new Map<GoalHorizon, string[]>();
  function insert(horizon: GoalHorizon, text: string) {
    const list = additions.get(horizon) ?? [];
    list.push(text.endsWith('\n') ? text : text + eol);
    additions.set(horizon, list);
  }
  function replace(i: number, text: string) {
    source[i] = text + source[i].slice(lines[i].length);
  }
  function append(i: number, text: string) {
    source[i] += (source[i].endsWith('\n') ? '' : eol) + text + eol;
  }
  // If an earlier duplicate is deleted or moved, persist its siblings' allocated IDs.
  const affected = new Set<string>();
  for (const { goal, rawId } of blocks) {
    const nextGoal = remaining.get(goal.id);
    if ((!nextGoal && previousIds.has(goal.id)) ||
        (nextGoal && (nextGoal.title !== goal.title || nextGoal.horizon !== goal.horizon))) {
      affected.add(rawId ?? goal.horizon + ':' + goal.title);
    }
  }
  for (const block of blocks) {
    const old = block.goal;
    const goal = remaining.get(old.id);
    remaining.delete(old.id);
    const { title, idLine, fields, steps } = block;
    if (!goal && previousIds.has(old.id)) {
      // Unknown lines are user content, even when deleting a goal.
      for (const i of [title, idLine, ...Object.values(fields).flat(), ...steps]) {
        if (i !== undefined) source[i] = '';
      }
      continue;
    }
    const changed = goal && JSON.stringify(normalizeGoalInput(old)) !== JSON.stringify(goal);
    const key = block.rawId ?? old.horizon + ':' + old.title;
    if (goal && goal.title !== old.title) {
      replace(title, lines[title].replace(/^(###\s+).+$/, (_, prefix) => prefix + goal.title));
    }
    if (affected.has(key) || (changed && idLine !== undefined)) {
      const marker = '<!-- goal-id:' + old.id + ' -->';
      if (idLine === undefined) source[title] = marker + eol + source[title];
      else if (block.rawId !== old.id) replace(idLine, marker);
    }
    if (!goal || !changed) continue;
    const anchor = Math.max(title, idLine ?? title);
    function field(key: Field, label: string, value?: string) {
      const indices = fields[key];
      const last = indices.at(-1);
      if (!value) {
        for (const i of indices) source[i] = '';
      } else if (last === undefined) append(anchor, '- ' + label + '：' + value);
      else replace(last, lines[last].replace(/^([^：:]+[：:]\s*).*$/, (_, prefix) => prefix + value));
    }
    if (old.status !== goal.status) field('status', '状态', GOAL_STATUS_LABELS[goal.status]);
    if (old.targetDate !== goal.targetDate) field('targetDate', '目标时间', goal.targetDate);
    if (old.motivation !== goal.motivation) field('motivation', '成长方向', goal.motivation);
    const stepsChanged = JSON.stringify(goal.steps) !== JSON.stringify(old.steps);
    if (stepsChanged || old.manualProgress !== goal.manualProgress || (goal.steps.length && old.status !== goal.status)) {
      const progress = goal.steps.length ? computeGoalProgress(goal) : goal.manualProgress;
      field('progress', '进度', progress === undefined ? undefined : progress + '%');
    }
    steps.forEach((i, n) => {
      const step = goal.steps[n];
      if (!step) { source[i] = ''; return; }
      let line = lines[i];
      if (step.done !== old.steps[n].done) line = line.replace(/\[[ xX]\]/, step.done ? '[x]' : '[ ]');
      if (step.text !== old.steps[n].text) line = line.replace(/^(.*?\[[ xX]\]\s*).*$/, (_, prefix) => prefix + step.text);
      replace(i, line);
    });
    for (const step of goal.steps.slice(steps.length)) {
      append(steps.at(-1) ?? anchor, '- [' + (step.done ? 'x' : ' ') + '] ' + step.text);
    }
    if (old.horizon !== goal.horizon) {
      insert(goal.horizon, source.slice(block.start, block.end).join(''));
      source.fill('', block.start, block.end);
    }
  }
  for (const goal of remaining.values()) insert(goal.horizon, buildGoalBlockLines(goal).join(eol));
  for (const [horizon, entries] of additions) {
    const i = sections.get(horizon);
    if (i !== undefined) append(i, eol + entries.join(eol));
    else source.push(eol + '## ' + GOAL_HORIZON_HEADINGS[horizon] + eol + eol + entries.join(eol));
  }
  return bom + source.join('');
}

export function replaceGoalBlock(raw: string, goal: GoalItem): string {
  return applyGoalChanges(raw, [], [goal]);
}

export function removeGoalBlock(raw: string, goalId: string): string {
  return applyGoalChanges(raw, parseGoalsMarkdown(raw).filter(g => g.id === goalId), []);
}

export const moveGoalToHorizon = replaceGoalBlock;


export function keepGoalDraft(
  previousSha: string | undefined,
  incomingSha: string | undefined,
  editing: boolean,
  conflict: boolean,
  discard: boolean
): boolean {
  return !discard && (conflict || (editing && previousSha !== incomingSha));
}
