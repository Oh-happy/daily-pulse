// 国务院办公厅 国办发明电〔2025〕7号、〔2026〕10号
// https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
// https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html
const schedule: [string, string, number, number, ...string[]][] = [
  ['元旦', '2026-01', 1, 3, '2026-01-04'],
  ['春节', '2026-02', 15, 23, '2026-02-14', '2026-02-28'],
  ['清明节', '2026-04', 4, 6],
  ['劳动节', '2026-05', 1, 5, '2026-05-09'],
  ['端午节', '2026-06', 19, 21],
  ['中秋节', '2026-09', 25, 27],
  ['国庆节', '2026-10', 1, 7, '2026-09-20', '2026-10-10'],
  ['元旦', '2027-01', 1, 3],
  ['春节', '2027-02', 5, 13, '2027-01-31', '2027-02-14'],
  ['清明节', '2027-04', 3, 5],
  ['劳动节', '2027-05', 1, 5, '2027-05-08'],
  ['端午节', '2027-06', 9, 9],
  ['中秋节', '2027-09', 15, 15],
  ['国庆节', '2027-10', 1, 7, '2027-09-26', '2027-10-09']
];

const days = new Map<string, { mark: '休' | '班'; label: string }>();
const months = new Map<string, string[]>();
function add(month: string, day: number, text: string) {
  const rows = months.get(month) ?? [];
  rows[day] = text;
  months.set(month, rows);
}
for (const [name, month, first, last, ...workdays] of schedule) {
  const range = first === last ? first + '日' : first + '–' + last + '日';
  add(month, first, name + ' ' + range);
  for (let d = first; d <= last; d++) {
    days.set(month + '-' + String(d).padStart(2, '0'), { mark: '休', label: name + '假期' });
  }
  for (const date of workdays) {
    const day = Number(date.slice(-2));
    add(date.slice(0, 7), day, day + '日' + name + '补班');
    days.set(date, { mark: '班', label: name + '调休补班' });
  }
}
export const holidayOn = (date: string) => days.get(date);
export const holidaySummary = (month: string) => months.get(month)?.filter(Boolean).join(' · ');
