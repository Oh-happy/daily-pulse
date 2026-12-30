import type { WorkdeskQuestion } from '@shared/types/workdesk';
import { localDateTimeValue } from '../lib/workdesk-tasks';
export function TodoQuestionRow({ question, open }: { question: WorkdeskQuestion; open: () => void }) {
  return (
    <button type="button" className="compact-question" onClick={open} aria-haspopup="dialog">
      <b data-phase={question.status}>?</b>
      <span className="compact-title" title={question.title}>
        {question.title}
      </span>
      <small>{question.owner}</small>
      <small data-phase={question.status}>{question.status === 'waiting' ? '等待回复' : '待确认'}</small>
      {question.followUpAt && (
        <small>{localDateTimeValue(question.followUpAt).slice(5, 16).replace('T', ' ')}</small>
      )}
    </button>
  );
}
