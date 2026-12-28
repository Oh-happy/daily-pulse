import { describe, it, expect } from 'vitest';
const capturePath = '../../../src/renderer/lib/workdesk-capture';
const { detectCaptureCandidates, localDateTimeToIso } = await import(capturePath);

const monday = new Date(2026, 11, 28, 9, 20);

describe('WorkDesk local capture suggestions', () => {
  it('anchors tomorrow to received date, detects an absolute deadline and contact without rewriting the source', () => {
    const raw = '明天 14:30 前请确认上线名单，等小林回复。';
    const parsed = detectCaptureCandidates(raw, monday);
    expect(parsed.dates).toEqual([{ value: '2026-12-29', label: '明天' }]);
    expect(parsed.times[0].value).toBe('14:30');
    expect(parsed.contact).toBe('小林');
    expect(parsed.ambiguous).toBe(false);
  });

  it('flags multiple dates, missing years, standalone times and invalid dates', () => {
    expect(detectCaptureCandidates('12月31日或者明天 14:30', monday).ambiguous).toBe(true);
    expect(detectCaptureCandidates('12月31日', monday).ambiguous).toBe(true);
    expect(detectCaptureCandidates('晚点 14:30', monday).ambiguous).toBe(true);
    expect(detectCaptureCandidates('2026-02-30', monday)).toMatchObject({ ambiguous: true, dates: [] });
  });

  it('handles week/year boundaries and afternoon times', () => {
    const result = detectCaptureCandidates('下周一 下午2点半', monday);
    expect(result.dates[0].value).toBe('2027-01-04');
    expect(result.times[0].value).toBe('14:30');
    expect(detectCaptureCandidates('后天 08:30', new Date(2026, 11, 31)).dates[0].value).toBe('2027-01-02');
  });

  it('extracts allowed URLs but does not mistake URLs, emails or code for a deadline', () => {
    const result = detectCaptureCandidates('https://example.com/2026-12-29#abc \x60明天 14:30\x60 someone@example.com\n\x60\x60\x60\n2026-12-30 18:00\n\x60\x60\x60', monday);
    expect(result.urls).toEqual(['https://example.com/2026-12-29#abc']);
    expect(result.dates).toEqual([]);
    expect(result.times).toEqual([]);
  });

  it('does not normalize invalid dates into another day', () => {
    expect(localDateTimeToIso('2026-02-30T14:30')).toBeUndefined();
    expect(localDateTimeToIso('2026-12-28T24:30')).toBeUndefined();
    expect(localDateTimeToIso('2026-12-29T10:00')).toBe(new Date(2026, 11, 29, 10).toISOString());
  });
});
