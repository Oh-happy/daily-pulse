import { segmentNoteText } from '@shared/types/browser';
import type { WorkdeskManualCandidateDraft } from '@shared/types/workdesk';
import type { CandidateReviewFields } from './workdesk-candidates';
import { detectCaptureCandidates } from './workdesk-capture';
import { meetingWallToIso, type WorkdeskItemKind } from './workdesk-events';
import { validDate } from './roadmap';

export interface ManualCaptureRow {
  localId: string;
  title: string;
  kind: WorkdeskItemKind;
  selected: boolean;
  dueDate: string;
  dueTime: string;
  start: string;
  end: string;
  timezone: string;
  link?: string;
  hint?: string;
}

const limit = 8;
const action = /^(?:待办[：:]?\s*|请(?:帮我)?\s*|记得\s*|需要\s*|务必\s*|帮我\s*|提醒我\s*)[\p{L}\d]|^(?:交(?:付|接|稿|材料|文档|报告|作业|方案)|提交|完成|办理|处理|整理|更新|准备|发送|发给|跟进|确认|检查|核对|回复|预约|联系|阅读|阅读完|复习|修复|测试|验收|部署|购买|取件|复盘|安排|参加)(?=$|[\p{L}\d])/u;
const meeting = /^(?:请\s*|需要\s*|记得\s*|安排\s*|参加\s*|召开\s*)?(?:开会|(?:项目|需求|研发|工作|部门)?例会|会议|评审会|讨论会|周会|晨会|立会)(?:$|[：:\s]|\p{L})|(?:开会|例会|会议|评审会|周会|晨会|立会)$/u;
const notAction = /(?:已(?:经)?(?:经办|交付|交接|交稿|提交|交了|完成|确认|发送|回复|修复|取消|处理)|刚(?:刚)?(?:提交|完成|处理|确认|发送|回复|修复)|(?:提交|完成|参加|确认|发送|回复|修复|交付|处理|开)了|取消(?:了|掉)|会议取消|不(?:再|用|要|必|需要)(?:上报|交|提交|完成|开会|参加|安排|记录|确认|跟进|回复)|(?:不一定|可能|也许|或许|如果|假如|要是|如有|还没确定|尚未确定|待定|暂定|是否|能否|要不要)|昨天|前天|上周|上个月|去年)|[?？]/u;

// Collect invitation metadata before splitting prose or removing URLs.
function invitations(plain: string, timezone: string) {
  const rows: ManualCaptureRow[] = [];
  const lines = plain.replace(/\\[ \t]*$/gm, '').replace(/https?\\:\/\//gi, s => s.replace('\\', '')).split('\n');
  for (let i = 0; i < lines.length && rows.length < limit; i++) {
    const topic = /^\s*会议(?:主题|名称|标题)\s*[:：]\s*(.+?)\s*$/.exec(lines[i])?.[1];
    if (!topic) continue;
    lines[i] = '';
    let time = '', link = '';
    for (let j = i + 1; j < lines.length && j <= i + 12; j++) {
      const line = lines[j].trim();
      if (!line) continue;
      const date = /^会议时间\s*[:：]\s*(.+)/.exec(line);
      if (date && !time) { time = date[1].normalize('NFKC'); lines[j] = ''; continue; }
      if (/^(?:点击链接入会|入会链接|会议链接|加入会议|会议号|腾讯会议号|会议密码)/.test(line)) {
        lines[j] = '';
      } else if (!/^https?:\/\/(?:meeting\.tencent\.com|[\w.-]+\.zoom\.us|vc\.feishu\.cn)\//i.test(line)) break;
      const url = line.match(/https?:\/\/[^\s<>，。]+/i)?.[0];
      if (url && !link && url.length <= 2048) {
        try {
          const parsed = new URL(url);
          if (!parsed.username && !parsed.password) link = url;
        } catch { /* Keep malformed links only in the source. */ }
      }
      lines[j] = '';
    }
    if (notAction.test(topic) || /已取消|取消会议/.test(time)) continue;
    const wall = /^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*[-–—~至到]\s*(\d{1,2}:\d{2}(?::\d{2})?)(?![:\d])/.exec(time);
    const china = /(?:GMT|UTC)\s*\+0?8:?00|中国标准时间|北京时间/i.test(time);
    const zone = china ? 'Asia/Shanghai' : timezone;
    let start = '', end = '';
    if (wall && !notAction.test(time) && !/左右|大约|次日/.test(time) && (china || !/GMT|UTC/i.test(time))) {
      const date = [wall[1],wall[2].padStart(2,'0'),wall[3].padStart(2,'0')].join('-');
      const clock = (s:string) => date + 'T' + s.replace(/^(\d):/, '0$1:');
      const a = clock(wall[4]), b = clock(wall[5]);
      const from = meetingWallToIso(a,zone), to = meetingWallToIso(b,zone);
      if (from && to && to > from) { start = a; end = b; }
    }
    rows.push({ localId: 'invite-' + i, kind: 'event', title: topic.slice(0,240), selected: true,
      timezone: zone, start, end, dueDate: '', dueTime: '', link,
      ...(!start ? { hint: '会议时间待确认，请核对原文。' } : {}) });
  }
  return { rows, body: lines.join('\n') };
}

function sections(text: string, timezone: string) {
  let fence: string | undefined;
  const plain = text.slice(0, 20000).split(/\r?\n/).map(line => {
    const start = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (start && start[0] === fence[0] && start.length >= fence.length && line.trim() === start) fence = undefined;
      return '';
    }
    if (start) { fence = start; return ''; }
    if (/^[\t ]{4,}\S/.test(line) || /^\s*>/.test(line)) return '';
    return line.replace(/\x60+[^\x60]*\x60+/g, ' ');
  }).join('\n');
  // Protect complete URLs, including a semicolon in a path or query.
  const { rows, body } = invitations(plain, timezone);
  const parts = segmentNoteText(body).map(part => part.type === 'url' ? ' ' : part.text).join('')
    .split(/[\n;；。！？!]+/u)
    .map(line => line.trim().replace(/^(?:[-*•]\s+|\d+[.)、]\s*)/, ''))
    .filter(Boolean);
  if (!rows.length) return { rows, parts };
  // Only extract independent instructions. Introductory rollout dates do not
  // become deadlines for actions later in the invitation.
  const instructions = parts.flatMap(part => {
    if (notAction.test(part)) return [];
    const clauses = part.split(/[，,]/);
    const tasks = clauses.flatMap(clause => {
      const value = clause.trim().replace(/^(?:辛苦|麻烦|请)(?:大家)?\s*/, '');
      const assigned = /^((?:各|所有|相关)[\p{L}]{1,12})(?:需要|需|务必)(.+)$/u.exec(value);
      if (assigned) return ['请' + assigned[1] + assigned[2]];
      if (/^(?:提前)?(?:确认|安排|准备|提交|完成|检查|跟进|核对|联系|整理|发送|巡检)/.test(value)) return [value.replace(/^提前/, '')];
      return [];
    });
    if (tasks.length && (clauses.length === 1 || /召开|各项目组|辛苦|麻烦|请|需要/.test(part))) return tasks;
    return /(?:召开|参加|举行|安排).{0,80}会$/.test(part) ? [] : [part];
  });
  return { rows, parts: instructions };
}

function explicitTime(value: string, label: string): string | undefined {
  const suffix = /:\d{2}:(\d{2})$/.exec(label)?.[1];
  if (suffix && Number(suffix) > 59) return undefined;
  return suffix ? value + ':' + suffix : value;
}
function uncertainClock(label: string): boolean {
  // A one-digit clock without an explicit day part (e.g. 2:30) is
  // conventionally ambiguous in pasted text. 02:30 and 下午2:30 are not.
  return /^\d:/.test(label);
}
function uniqueSpans(value: string, labels: string[]) {
  return labels.reduce((rest, label) => rest.replace(label, ' '), value);
}

/** A lightweight local preview, never a write or a schedule confirmation. */
export function splitManualCapture(
  content: string, reference: Date, timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
): ManualCaptureRow[] {
  const { rows, parts } = sections(content, timezone);
  for (const [index, source] of parts.entries()) {
    if (rows.length >= limit) break;
    if (notAction.test(source)) continue;
    const normalized = source.normalize('NFKC');
    const detected = detectCaptureCandidates(normalized, reference);
    const labels = [...detected.dates, ...detected.times].map(item => item.label);
    const text = uniqueSpans(normalized, labels).replace(/^[\s:：、，,-]+/, '')
      .replace(/^(?:之前|以前|前|截至)\s*/, '').trim();
    const hasDate = detected.dates.length > 0;
    const isMeeting = meeting.test(text) || /^(?:开会|会议|例会|周会)(?:[：:，,\s]|$)/u.test(normalized) ||
      (/(?:开会|会议|例会|评审会|周会|晨会|立会)/.test(text) && /^(?:安排|参加|召开)/.test(text));
    if (!isMeeting && !action.test(text)) continue;
    // Detect multiple or invalid day mentions independently of the clock. Bare
    // weekdays and dates without a year stay blank for a person to confirm.
    const dateCheck = detectCaptureCandidates(uniqueSpans(normalized, detected.times.map(item => item.label)), reference);
    const dueDate = dateCheck.dates.length === 1 && !dateCheck.ambiguous ? dateCheck.dates[0].value : '';
    let dueTime = '';
    let start = '';
    let end = '';
    const clocks = detected.times;
    const approximate = /(?:大致|大约|差不多|左右|前后)/.test(normalized);
    if (!approximate && dueDate && clocks.length === 1 && !detected.ambiguous && !clocks[0].uncertain && !uncertainClock(clocks[0].label)) {
      dueTime = explicitTime(clocks[0].value, clocks[0].label) || '';
    }
    if (isMeeting && dueDate) {
      if (dueTime) start = dueDate + 'T' + dueTime;
      // Only accept distinct, explicitly supplied 24-hour endpoints from an
      // unmistakable same-day range. Never infer a duration or overnight end.
      const span = /(?<![\d:])(\d{1,2}:\d{2}(?::\d{2})?)\s*(?:-|–|—|~|至|到)\s*(\d{1,2}:\d{2}(?::\d{2})?)(?![\d:])/u.exec(normalized);
      if (!approximate && span && clocks.length === 2 && !clocks.some(clock => clock.uncertain || uncertainClock(clock.label)) &&
          clocks[0].label === span[1] && clocks[1].label === span[2]) {
        const a = explicitTime(clocks[0].value, clocks[0].label);
        const b = explicitTime(clocks[1].value, clocks[1].label);
        const ai = a && meetingWallToIso(dueDate + 'T' + a, timezone);
        const bi = b && meetingWallToIso(dueDate + 'T' + b, timezone);
        if (ai && bi && bi > ai) {
          start = dueDate + 'T' + a;
          end = dueDate + 'T' + b;
        }
      }
    }
    // A mention like 周五前 stays in the original/title but has no numeric
    // deadline until confirmed. Moments with no date stay as timed drafts.
    const wantsTime = clocks.length > 0;
    const title = source.slice(0, 240).trim();
    rows.push({
      localId: 'row-' + (index + 1), selected: true, title, timezone,
      kind: isMeeting ? 'event' : wantsTime ? 'timed' : 'task',
      dueDate, dueTime, start, end,
      ...(isMeeting && (!start || !end) ? { hint: '开始或结束时间待确认，未自动补时长。' } :
        (!isMeeting && ((hasDate && !dueDate) || (wantsTime && !dueTime))) ? { hint: '原文日期或时间不明确，未自动填入。' } : {})
    });
  }
  return rows;
}

export function manualPendingInput(row: ManualCaptureRow): WorkdeskManualCandidateDraft {
  const title = row.title.trim();
  if (!title || title.length > 240 || /[\r\n]/.test(title)) throw new Error('请填写选中候选的单行名称（最多 240 字）。');
  const timezone = row.timezone;
  const base = { localId: row.localId, title, timezone };
  if (row.kind === 'event') {
    const startAt = row.start ? meetingWallToIso(row.start, timezone) : undefined;
    const endAt = row.end ? meetingWallToIso(row.end, timezone) : undefined;
    if ((row.start && !startAt) || (row.end && !endAt) || (startAt && endAt && endAt <= startAt)) {
      throw new Error('请检查会议的开始或结束时间。');
    }
    return { ...base, kind: 'event', ...(row.link?.trim() ? { link: row.link.trim() } : {}), ...(startAt ? { startAt } : {}), ...(endAt ? { endAt } : {}),
      ...(!startAt && row.dueDate ? { dueDate: row.dueDate } : {}) };
  }
  if (row.dueDate && !validDate(row.dueDate)) throw new Error('请选择实际截止日期。');
  let dueTime = '';
  if (row.kind === 'timed' && row.dueDate && row.dueTime) {
    if (!meetingWallToIso(row.dueDate + 'T' + row.dueTime, timezone)) throw new Error('请检查截止日期或时间。');
    dueTime = row.dueTime;
  }
  return { ...base, kind: 'task', ...(row.dueDate ? { dueDate: row.dueDate } : {}), ...(dueTime ? { dueTime } : {}) };
}

export function manualReviewFields(row: ManualCaptureRow): CandidateReviewFields {
  return {
    kind: row.kind, title: row.title, dueDate: row.dueDate, dueTime: row.dueTime, timezone: row.timezone,
    meeting: { title: row.title, start: row.start, end: row.end, timezone: row.timezone,
      location: '', link: row.link ?? '', reminderMinutes: '' }
  };
}
