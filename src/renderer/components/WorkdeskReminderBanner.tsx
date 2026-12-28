import type { WorkdeskReminderNotice } from '@shared/types/workdesk';
import type { WorkdeskTodoTarget } from '../lib/workdesk-tasks';

export function WorkdeskReminderBanner({ notices, open, dismiss }: {
  notices: WorkdeskReminderNotice[];
  open: (target: WorkdeskTodoTarget) => void;
  dismiss: () => void;
}) {
  if (!notices.length) return null;
  const unique = new Set(notices.map(item => 'eventId' in item ? 'event:' + item.eventId : 'task:' + item.planId));
  const singular = unique.size === 1;
  const kinds = new Set<string>(notices.flatMap(item => [...item.kinds]));
  const events = notices.every(item => 'eventId' in item);
  const label = kinds.has('event') ? '日程或任务提醒' : kinds.has('due') && kinds.has('follow_up')
    ? '截止或跟进提醒' : kinds.has('due') ? '截止提醒' : '跟进提醒';
  return <section className="notice row" aria-label="本地任务提醒">
    <span className="grow" role="status">{unique.size} 项事项触发{label}。</span>
    <button type="button" onClick={() => open(singular
      ? ('eventId' in notices[0] ? {view:'tasks',kind:'event',eventId:notices[0].eventId} : { view: 'tasks', planId: notices[0].planId })
      : { view: 'tasks', kind: events ? 'event' : 'all', filter: kinds.has('event') ? 'all' : kinds.has('due') ? 'pending' : 'follow_up' })}>查看{singular ? '任务' : '待办'}</button>
    <button type="button" onClick={dismiss}>关闭提示</button>
  </section>;
}
