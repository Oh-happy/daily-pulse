import { expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/cron-builder';
const { buildCron, parseCron, describe } = await import(modulePath);
import { validateCronExpression } from '@main/scheduler/catch-up';

it.each(['30 21 L * *', '0 0 * * 0', '5 8 * * 6', '0 21 * * *'])('round trips %s', (s) => {
  expect(buildCron(parseCron(s)!)).toBe(s);
  expect(validateCronExpression(s).nextRuns).toHaveLength(3);
});

it.each(['60 0 * * *', '0 24 * * *', '1 1 L * 1', '*/15 * * * *', 'bad'])(
  'does not silently simplify %s',
  (s) => expect(parseCron(s)).toBeNull()
);

it('handles invalid time and weekday boundaries', () => {
  expect(buildCron({ mode: 'daily', time: '', weekday: 0 })).toBe('');
  expect(buildCron({ mode: 'daily', time: '24:00', weekday: 0 })).toBe('');
  expect(buildCron({ mode: 'daily', time: '12:60', weekday: 0 })).toBe('');
  expect(buildCron({ mode: 'daily', time: '9:00', weekday: 0 })).toBe('');
  expect(buildCron({ mode: 'weekly', time: '09:00', weekday: -1 })).toBe('');
  expect(buildCron({ mode: 'weekly', time: '09:00', weekday: 7 })).toBe('');
  expect(buildCron({ mode: 'weekly', time: '09:00', weekday: 1.5 })).toBe('');
});

it('describes cron expressions in readable Chinese', () => {
  expect(describe('0 21 * * *')).toBe('每天 21:00');
  expect(describe('15 9 * * 1')).toBe('每周一 09:15');
  expect(describe('30 21 L * *')).toBe('每月最后一天 21:30');
  expect(describe('*/15 * * * *')).toBe('自定义时间');
});
