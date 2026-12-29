import { expect, it } from 'vitest';
import { holidayOn, holidaySummary } from '@shared/china-holidays';

it('marks the New Year break and cross-month Spring Festival workday', () => {
  expect(holidaySummary('2027-01')).toBe('元旦 1–3日 · 31日春节补班');
  expect(holidayOn('2027-01-03')?.mark).toBe('休');
  expect(holidayOn('2027-01-04')).toBeUndefined();
  expect(holidayOn('2027-01-31')?.mark).toBe('班');
});
it('keeps single-day holidays and adjacent shifts separate', () => {
  expect(holidaySummary('2027-06')).toBe('端午节 9日');
  expect(holidayOn('2027-06-10')).toBeUndefined();
  expect(holidayOn('2026-09-20')?.label).toBe('国庆节调休补班');
  expect(holidayOn('2026-09-27')?.label).toBe('中秋节假期');
  expect(holidayOn('2028-01-03')).toBeUndefined();
});
