import { needsSemanticSplit } from '@main/ai/capture-split';
import { describe, expect, it } from 'vitest';

const splitPath = '../../../src/renderer/lib/workdesk-manual-split';
const { manualPendingInput, manualReviewFields, splitManualCapture } = await import(splitPath);
const ref = new Date(2026, 11, 28, 9);
const parse = (text: string) => splitManualCapture(text, ref, 'Asia/Shanghai');

describe('manual quick note split preview', () => {
  it('splits explicit actions while retaining ambiguous weekday text and not inventing a meeting end', () => {
    const [event, task] = parse('明天下午2点开会；周五前交文档');
    expect(event).toMatchObject({ kind: 'event', title: '明天下午2点开会', start: '2026-12-29T14:00', end: '', selected: true });
    expect(manualPendingInput(event)).toMatchObject({ kind: 'event', startAt: '2026-12-29T06:00:00.000Z' });
    expect(manualPendingInput(event)).not.toHaveProperty('endAt');
    expect(task).toMatchObject({ kind: 'task', title: '周五前交文档', dueDate: '', selected: true });
    expect(manualPendingInput(task)).not.toHaveProperty('dueDate');
    expect(new Set([event.localId, task.localId]).size).toBe(2);
  });

  it('preserves an explicit range and exact seconds in both pending and confirmation fields', () => {
    const [event, task] = parse('明天14:30:29-15:00:55开会\n明天下午4:20:09提交文档');
    expect(event).toMatchObject({ start: '2026-12-29T14:30:29', end: '2026-12-29T15:00:55' });
    expect(manualReviewFields(event).meeting).toMatchObject({ title: event.title, reminderMinutes: '', timezone: 'Asia/Shanghai' });
    expect(manualPendingInput(event)).toMatchObject({ endAt: '2026-12-29T07:00:55.000Z' });
    expect(task).toMatchObject({ kind: 'timed', dueDate: '2026-12-29', dueTime: '16:20:09' });
    expect(manualPendingInput(task)).toMatchObject({ kind: 'task', dueTime: '16:20:09' });
  });

  it('supports date-only deadlines without silently choosing midnight', () => {
    const [row] = parse('本周五前交文档');
    expect(row).toMatchObject({ kind: 'task', dueDate: '2027-01-01' });
    expect(manualPendingInput(row)).not.toHaveProperty('dueTime');
  });

  it('does not turn uncertain clocks, overnight ranges or invalid times into exact schedules', () => {
    expect(parse('明天2:30开会')[0]).toMatchObject({ kind: 'event', start: '', end: '' });
    expect(parse('明天23:00-01:00开会')[0]).toMatchObject({ kind: 'event', end: '' });
    expect(parse('明天14:30:95提交文档')[0]).toMatchObject({ kind: 'timed', dueTime: '' });
    expect(parse('明天下午2点左右开会')[0]).toMatchObject({ kind: 'event', start: '' });
    expect(parse('下午2点提交文档')[0]).toMatchObject({ kind: 'timed', dueDate: '', dueTime: '' });
  });

  it('does not convert ordinary notes, completed items, code, URLs or hypothetical actions', () => {
    expect(parse('今天读到一个不错的案例。已经提交文档；下周如果确定就安排会议；\n```md\n明天14:30开会\n```\n> 明天14:30开会\nhttps://example.org/api;开会/')).toEqual([]);
    expect(parse('资料 https://example.org/api;route=1 ；明天提交报告')).toHaveLength(1);
  });

  it('accepts edited fields and validates malformed values before writing', () => {
    const [row] = parse('明天提交文档');
    const edited = { ...row, title: '提交最终方案', kind: 'timed' as const, dueTime: '14:43:56' };
    expect(manualPendingInput(edited)).toMatchObject({ title: '提交最终方案', dueDate: '2026-12-29', dueTime: '14:43:56' });
    expect(() => manualPendingInput({ ...edited, title: '' })).toThrow(/单行名称/);
    expect(() => manualPendingInput({ ...edited, dueTime: '29:12:03' })).toThrow(/截止日期或时间/);
    expect(parse(Array(12).fill('明天提交文档').join('\n'))).toHaveLength(8);
  });
});

it('keeps an invitation together and separates instructions from launch dates', () => {
  const text = [
    '各位老师，今天晚上1223窗口，涉及手机银行智能助理面客的相关需求。1223投产内容验证通过后，业务计划1225打开手机银行智能助理维度3面客开关（开放UI、图片上传、转人工、人相关功能），首次开放5个地区。',
    '计划本周五（12.25）上午9点，召开手机银行智能助理维度3面客保障会，各项目组需要进行生产巡检及保障工作。辛苦提前确认面客后生产保障的责任人，安排相关老师参会。',
    '会议主题：手机银行智能助理维度3面客开放宣贯会',
    '会议时间：2026/12/25 09:00-10:00 (GMT+08:00) 中国标准时间 - 北京',
    '', '点击链接入会，或添加至会议列表：','https\\://meeting.tencent.com/dm/example'
  ].join('\\\n');
  const [event,...tasks] = splitManualCapture(text,ref,'UTC');
  expect(needsSemanticSplit(text, [event,...tasks])).toBe(false);
  expect(needsSemanticSplit(text + '\n另请协调资源', [event,...tasks])).toBe(true);
  expect(event.title).toBe('手机银行智能助理维度3面客开放宣贯会');
  expect(manualPendingInput(event)).toMatchObject({kind:'event',startAt:'2026-12-25T01:00:00.000Z',endAt:'2026-12-25T02:00:00.000Z',link:'https://meeting.tencent.com/dm/example'});
  expect(manualReviewFields(event).meeting.link).toBe(event.link);
  expect(tasks.map((r:{title:string})=>r.title)).toEqual(['请各项目组进行生产巡检及保障工作','确认面客后生产保障的责任人','安排相关老师参会']);
  expect(tasks.every((r:{dueDate:string})=>!r.dueDate)).toBe(true);
});

it('keeps consecutive invites separate and does not invent missing or invalid times', () => {
  const [a,b] = parse('会议主题：甲\n会议时间：2026-12-25 09:00-10:00\n入会链接：https://meeting.tencent.com/dm/a\n会议主题：乙\n会议时间：2026/02/30 09:00-10:00');
  expect(a).toMatchObject({ title:'甲',start:'2026-12-25T09:00',link:'https://meeting.tencent.com/dm/a' });
  expect(b).toMatchObject({ title:'乙',start:'',end:'',link:'' });
  expect(parse('会议主题：甲\n会议时间：2026/12/25 09:00-09:00:00')[0].end).toBe('');
});
