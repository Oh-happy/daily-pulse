type FenceState = { char: '`' | '~'; len: number } | null;

function nextFenceState(line: string, current: FenceState): { state: FenceState; isFenceLine: boolean } {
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

export function groups(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  let fence: FenceState = null;

  for (const line of text.split(/\r?\n/)) {
    const fenceStep = nextFenceState(line, fence);
    fence = fenceStep.state;
    if (fence || fenceStep.isFenceLine) continue;
    const match = line.match(/^## (.+)$/);
    if (!match) continue;
    const heading = match[1].trim();
    if (heading && !seen.has(heading)) {
      seen.add(heading);
      result.push(heading);
    }
  }
  return result;
}

export interface RoadmapTask {
  planId?: string;
  index: number;
  group: string;
  name: string;
  displayName: string;
  dueDate?: string;
  done: boolean;
}

export function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function parseTitle(name: string) {
  const suffix = /(?:^|\s)(?:📅 |@)(\d{4}-\d{2}-\d{2})\s*$/.exec(name);
  return suffix && validDate(suffix[1])
    ? { displayName: name.slice(0, suffix.index).trimEnd(), dueDate: suffix[1] }
    : { displayName: name };
}

const planMarker = /\s*<!-- plan-id:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}) -->\s*$/i;

export function ensurePlanIds(text: string) {
  const lines = text.split(/(?<=\n)/);
  const seen = new Set<string>();
  for (const task of tasks(text)) {
    if (task.planId && !seen.has(task.planId)) {
      seen.add(task.planId);
      continue;
    }
    const line = lines[task.index];
    const end = line.match(/\r?\n$/)?.[0] ?? '';
    lines[task.index] = line.trimEnd().replace(planMarker, '') +
      ' <!-- plan-id:' + crypto.randomUUID() + ' -->' + end;
  }
  return lines.join('');
}

export function tasks(text: string) {
  const list: RoadmapTask[] = [];
  let group = '其他计划';
  let fence: FenceState = null;

  text.split(/\r?\n/).forEach((line, index) => {
    const fenceStep = nextFenceState(line, fence);
    fence = fenceStep.state;
    if (fence || fenceStep.isFenceLine) return;
    const headingMatch = line.match(/^## (.+)$/);
    if (headingMatch) {
      group = headingMatch[1].trim() || '其他计划';
      return;
    }
    const match = line.match(/^(\s*[-*+] \[)([ xX])(\]\s*)(.*)$/);
    if (match) {
      const planId = planMarker.exec(match[4])?.[1];
      const name = match[4].replace(planMarker, '');
      list.push({ index, group, name, ...(planId && { planId }), ...parseTitle(name), done: match[2] !== ' ' });
    }
  });
  return list;
}

export function editTask(text: string, index: number, change: string | boolean | null) {
  const lines = text.split(/(?<=\n)/);
  if (!tasks(text).some((item) => item.index === index)) return text;
  if (typeof change === 'string' && /[\r\n]/.test(change)) return text;
  if (change === null) {
    lines.splice(index, 1);
  } else {
    lines[index] = lines[index].replace(
      /^(\s*[-*+] \[)([ xX])(\])([ \t]*)([^\r\n]*)/,
      (_, start: string, status: string, close: string, spaces: string, rest: string) =>
        start +
        (typeof change === 'boolean' ? (change ? 'x' : ' ') : status) +
        close +
        (typeof change === 'string' ? (spaces || ' ') + change.trim() + (rest.match(planMarker)?.[0] ?? '') : spaces + rest)
    );
  }
  return lines.join('');
}

export function editTaskDueDate(text: string, index: number, dueDate: string | null) {
  const item = tasks(text).find((task) => task.index === index);
  if (!item || (dueDate !== null && !validDate(dueDate)) || (!dueDate && !item.dueDate))
    return text;
  return editTask(text, index, item.displayName + (dueDate ? ' 📅 ' + dueDate : ''));
}

export function setTasksDone(text: string, indices: number[], done: boolean) {
  const selected = new Set(indices);
  const lines = text.split(/(?<=\n)/);
  for (const task of tasks(text)) {
    if (selected.has(task.index) && task.done !== done) {
      lines[task.index] = lines[task.index].replace(/\[[ xX]\]/, done ? '[x]' : '[ ]');
    }
  }
  return lines.join('');
}

export function addTask(text: string, group: string, title: string, dueDate?: string) {
  const trimmedTitle = title.trim();
  if (!trimmedTitle || /[\r\n]/.test(trimmedTitle + group)) return text;
  const trimmedGroup = group.trim() || '其他计划';
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const task =
    '- [ ] ' + trimmedTitle + (dueDate && validDate(dueDate) ? ' 📅 ' + dueDate : '') + nl;
  const lines = text.split(/(?<=\n)/);
  let fence: FenceState = null;
  let groupIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].replace(/\r?\n$/, '');
    const fenceStep = nextFenceState(rawLine, fence);
    fence = fenceStep.state;
    if (fence || fenceStep.isFenceLine) continue;
    if (rawLine.startsWith('## ') && rawLine.slice(3).trim() === trimmedGroup) {
      groupIndex = i;
      break;
    }
  }

  if (groupIndex < 0) {
    if (fence) return text;
    if (!text.trim()) return '## ' + trimmedGroup + nl + task;
    const separator = text.endsWith(nl + nl)
      ? ''
      : text.endsWith('\n')
        ? nl
        : nl + nl;
    return text + separator + '## ' + trimmedGroup + nl + task;
  }

  if (!lines[groupIndex].endsWith('\n')) lines[groupIndex] += nl;
  lines.splice(groupIndex + 1, 0, task);
  return lines.join('');
}

export async function planSourceId(
  vault: string, t: RoadmapTask, before: RoadmapTask[], after: RoadmapTask[],
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
) {
  if (!t.planId) throw new Error('计划缺少唯一标识');
  const key = 'feishu.plan.uuid.' + JSON.stringify([vault, t.planId]);
  let stable = storage.getItem(key);
  if (!stable) {
    stable = t.planId;
    const same = (row: typeof t) => row.group === t.group && row.name === t.name;
    const old = before.filter(same);
    if (old.length === 1 && !old[0].planId && after.filter(same).length === 1) {
      const seed = JSON.stringify([vault, t.group, t.name]) + '0';
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
      const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
      const legacy = 'feishu.plan.' + hash;
      stable = storage.getItem(legacy) ?? t.planId;
      storage.removeItem(legacy);
    }
    storage.setItem(key, stable);
  }
  return stable;
}
