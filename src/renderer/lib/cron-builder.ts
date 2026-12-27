export type Quick = { mode: 'daily' | 'weekly' | 'monthly'; time: string; weekday: number };
export function buildCron({ mode, time, weekday }: Quick) {
  if (
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    !Number.isInteger(weekday) ||
    weekday < 0 ||
    weekday > 6
  )
    return '';
  const [hour, minute] = time.split(':').map(Number);
  return [
    minute,
    hour,
    mode === 'monthly' ? 'L' : '*',
    '*',
    mode === 'weekly' ? weekday : '*'
  ].join(' ');
}
export function parseCron(s: string): Quick | null {
  const m = s.trim().match(/^([0-5]?\d)\s+([01]?\d|2[0-3])\s+([*L])\s+\*\s+([*0-6])$/);
  if (!m || (m[3] === 'L' && m[4] !== '*')) return null;
  return {
    time: m[2].padStart(2, '0') + ':' + m[1].padStart(2, '0'),
    mode: m[3] === 'L' ? 'monthly' : m[4] === '*' ? 'daily' : 'weekly',
    weekday: m[4] === '*' ? 1 : Number(m[4])
  };
}
export function describe(s: string) {
  const q = parseCron(s);
  return q
    ? { daily: '每天', weekly: '每周' + '日一二三四五六'[q.weekday], monthly: '每月最后一天' }[
        q.mode
      ] +
        ' ' +
        q.time
    : '自定义时间';
}
