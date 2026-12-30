import { useState } from 'react';
import type { ClarifyPlan, WorkdeskDecision, WorkdeskDecisionStatus } from '@shared/types';
import { DetailDialog } from './DetailDialog';
import { api, ipc, failure } from './ui';
import { workdeskLocalDate } from '../lib/workdesk-tasks';
export function GoalDecisionDialog({
  plan,
  breadcrumb,
  initial,
  close,
  source
}: {
  plan: ClarifyPlan;
  breadcrumb: string;
  initial?: WorkdeskDecision;
  close: () => void;
  source: (id: string) => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? ''),
    [conclusion, setConclusion] = useState(initial?.conclusion ?? '');
  const [date, setDate] = useState(workdeskLocalDate(initial ? new Date(initial.decidedAt) : new Date()));
  const [status, setStatus] = useState<WorkdeskDecisionStatus>(initial?.status ?? 'active');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(remove = false) {
    if (busy) return;
    setBusy(true);
    try {
      if (remove && initial) {
        if (!confirm('删除该决策？')) return;
        await ipc(api.workdesk.deleteDecision({ id: initial.id, revision: initial.revision }));
      } else
        await ipc(
          api.workdesk.saveDecision({
            goalId: plan.goalId,
            planId: plan.planId,
            id: initial?.id,
            revision: initial?.revision,
            title: title.trim(),
            conclusion,
            status,
            decidedAt: date
          })
        );
      close();
    } catch (e) {
      setError(failure(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DetailDialog
      title={initial ? '编辑决策' : '新建决策'}
      close={() => {
        if (!busy) close();
      }}
    >
      <fieldset className="stack clarify-fields" disabled={busy}>
        <small>{breadcrumb}</small>
        <label>
          标题
          <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          结论
          <textarea
            rows={5}
            maxLength={4000}
            value={conclusion}
            onChange={(e) => setConclusion(e.target.value)}
          />
        </label>
        <div className="row">
          <label>
            状态
            <select value={status} onChange={(e) => setStatus(e.target.value as WorkdeskDecisionStatus)}>
              <option value="active">有效</option>
              <option value="superseded">已变更</option>
            </select>
          </label>
          <label>
            决策日期
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        {initial?.sourceQuestionId && (
          <button type="button" onClick={() => source(initial.sourceQuestionId!)}>
            查看来源问题
          </button>
        )}
        {error && <small role="alert">{error}</small>}
        <div className="row">
          {initial && (
            <button type="button" onClick={() => void submit(true)}>
              删除决策
            </button>
          )}
          <span className="grow" />
          <button type="button" onClick={close}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!title.trim() || !conclusion.trim() || !date}
            onClick={() => void submit()}
          >
            保存
          </button>
        </div>
      </fieldset>
    </DetailDialog>
  );
}
