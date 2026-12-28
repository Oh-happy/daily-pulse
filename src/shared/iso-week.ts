const DAY = 86400000;

export function weekDates(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  const monday = date.getTime() - (date.getUTCDay() + 6) % 7 * DAY;
  return Array.from({ length: 7 }, (_, i) => new Date(monday + i * DAY).toISOString().slice(0, 10));
}

export function isoWeek(day: string) {
  const thursday = weekDates(day)[3];
  const year = thursday.slice(0, 4);
  const week = 1 + Math.floor((Date.parse(thursday) - Date.parse(year + '-01-01')) / (7 * DAY));
  return year + '-W' + String(week).padStart(2, '0');
}

export function weekStart(key: string, offset = 0) {
  const first = weekDates(key.slice(0, 4) + '-01-04')[0];
  return new Date(Date.parse(first) + (Number(key.slice(6)) - 1 + offset) * DAY * 7).toISOString().slice(0, 10);
}

export function validWeek(key: string) {
  return typeof key === 'string' && /^[1-9]\d{3}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(key) &&
    isoWeek(weekStart(key)) === key;
}

export function weekLabel(key: string) {
  const dates = weekDates(weekStart(key));
  const short = (date: string) => date.slice(5).replace('-', '/');
  return key + ' · ' + short(dates[0]) + '–' + short(dates[6]);
}
