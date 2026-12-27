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

export function tasks(text: string) {
  const list: { index: number; name: string; done: boolean; group: string }[] = [];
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
    if (match) list.push({ index, group, name: match[4], done: match[2] !== ' ' });
  });
  return list;
}

export function editTask(text: string, index: number, change: string | boolean | null) {
  const lines = text.split(/(?<=\n)/);
  if (index < 0 || index >= lines.length) return text;
  if (change === null) {
    lines.splice(index, 1);
  } else {
    lines[index] = lines[index].replace(
      /^(\s*[-*+] \[)([ xX])(\])([ \t]*)([^\r\n]*)/,
      (_, start: string, status: string, close: string, spaces: string, rest: string) =>
        start +
        (typeof change === 'boolean' ? (change ? 'x' : ' ') : status) +
        close +
        (typeof change === 'string' ? (spaces || ' ') + change.trim() : spaces + rest)
    );
  }
  return lines.join('');
}

export function addTask(text: string, group: string, title: string) {
  const trimmedTitle = title.trim();
  if (!trimmedTitle) return text;
  const trimmedGroup = group.trim() || '其他计划';
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const task = '- [ ] ' + trimmedTitle + nl;
  const lines = text.split(/(?<=\n)/);
  let fence: FenceState = null;
  let groupIndex = -1;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].replace(/\r?\n$/, '');
    const fenceStep = nextFenceState(rawLine, fence);
    fence = fenceStep.state;
    if (fence || fenceStep.isFenceLine) continue;
    if (rawLine.trim() === '## ' + trimmedGroup) {
      groupIndex = i;
      break;
    }
  }

  if (groupIndex < 0) {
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
