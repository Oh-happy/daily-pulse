import { randomUUID, createHash } from 'node:crypto';
import {
  AppError,
  ERROR_CODES,
  type WorkdeskQuestion,
  type WorkdeskQuestionNote,
  type WorkdeskDecision,
  type WorkdeskSaveQuestionInput,
  type WorkdeskSaveDecisionInput,
  type ClarifyRef,
  type QuestionFilter,
  type DecisionFilter,
  type WorkdeskConfirmQuestionInput,
  type WorkdeskConfirmQuestionResult
} from '@shared/types';
import type { WorkdeskRepository } from './workdesk.repo';

const conflict = () => new AppError(ERROR_CODES.INVALID_INPUT, '记录已更新或请求冲突，请刷新后重试。');
const questionSql = `SELECT id,goal_id goalId,plan_id planId,title,detail,status,owner,follow_up_at followUpAt,resolution,decision_id decisionId,linked_task_plan_id linkedTaskPlanId,revision,created_at createdAt,updated_at updatedAt,confirmed_at confirmedAt,
(SELECT count(*) FROM workdesk_question_notes n WHERE n.workspace_id=q.workspace_id AND n.question_id=q.id) noteCount FROM workdesk_questions q WHERE workspace_id=?`;
const decisionSql = `SELECT id,goal_id goalId,plan_id planId,title,conclusion,status,source_question_id sourceQuestionId,revision,decided_at decidedAt,created_at createdAt,updated_at updatedAt FROM workdesk_decisions WHERE workspace_id=?`;

export class ClarifyRepository {
  constructor(
    readonly repo: WorkdeskRepository,
    readonly workspace: string
  ) {}
  private get db() {
    return this.repo.db;
  }
  listQuestions(f: QuestionFilter = {}) {
    const statuses = f.statuses;
    if (statuses && !statuses.length) return [];
    return this.db.all<WorkdeskQuestion>(
      questionSql +
        (f.goalId ? ' AND goal_id=?' : '') +
        (f.planId ? ' AND plan_id=?' : '') +
        (statuses ? ' AND status IN (' + statuses.map(() => '?').join(',') + ')' : '') +
        ' ORDER BY created_at,rowid',
      [this.workspace, ...[f.goalId, f.planId].filter(Boolean), ...(statuses ?? [])]
    );
  }
  question(id: string) {
    return this.db.get<WorkdeskQuestion>(questionSql + ' AND id=?', [this.workspace, id]);
  }
  getQuestion(id: string) {
    const q = this.question(id);
    if (!q) return null;
    return {
      ...q,
      notes: this.db.all<WorkdeskQuestionNote>(
        'SELECT id,question_id questionId,content,created_at createdAt FROM workdesk_question_notes WHERE workspace_id=? AND question_id=? ORDER BY created_at,rowid',
        [this.workspace, id]
      )
    };
  }
  check(ref: ClarifyRef) {
    const q = this.question(ref.id);
    if (!q || q.revision !== ref.revision) throw conflict();
    return q;
  }
  unlocked(id: string, except?: string) {
    if (
      this.repo
        .listPendingOperations(this.workspace, 'task.derive')
        .some(
          (op) =>
            op.requestId !== except && (op.data as { confirmation?: ClarifyRef })?.confirmation?.id === id
        )
    )
      throw conflict();
  }
  saveQuestion(input: WorkdeskSaveQuestionInput) {
    if (input.id) this.unlocked(input.id);
    return this.writeQuestion(input);
  }
  private writeQuestion(i: WorkdeskSaveQuestionInput, decision?: string, task?: string) {
    const id = i.id ?? randomUUID(),
      now = new Date().toISOString(),
      w = this.workspace;
    const old = i.id ? this.check({ id, revision: i.revision! }) : undefined;
    if (old && (old.goalId !== i.goalId || old.planId !== i.planId)) throw conflict();
    const values = [
      i.title,
      i.detail ?? '',
      i.status,
      i.owner ?? null,
      i.followUpAt ?? null,
      i.resolution ?? null,
      now,
      i.status === 'confirmed' ? (old?.confirmedAt ?? now) : null
    ];
    if (old)
      this.db.run(
        'UPDATE workdesk_questions SET title=?,detail=?,status=?,owner=?,follow_up_at=?,resolution=?,updated_at=?,confirmed_at=?,decision_id=?,linked_task_plan_id=?,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?',
        [...values, decision ?? old.decisionId, task ?? old.linkedTaskPlanId, w, id, i.revision]
      );
    else
      this.db.run(
        'INSERT INTO workdesk_questions(workspace_id,id,goal_id,plan_id,created_at,title,detail,status,owner,follow_up_at,resolution,updated_at,confirmed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [w, id, i.goalId, i.planId, now, ...values]
      );
    return this.question(id)!;
  }
  deleteQuestion(ref: ClarifyRef) {
    this.unlocked(ref.id);
    this.check(ref);
    const args = [this.workspace, ref.id];
    this.db.run('DELETE FROM workdesk_question_notes WHERE workspace_id=? AND question_id=?', args);
    this.db.run(
      'UPDATE workdesk_decisions SET source_question_id=NULL,revision=revision+1 WHERE workspace_id=? AND source_question_id=?',
      args
    );
    this.db.run('DELETE FROM workdesk_questions WHERE workspace_id=? AND id=?', args);
  }
  addQuestionNote(i: { requestId: string; questionId: string; content: string }) {
    if (!this.question(i.questionId)) throw conflict();
    return this.once('note', i, () => {
      const note = {
        id: randomUUID(),
        questionId: i.questionId,
        content: i.content,
        createdAt: new Date().toISOString()
      };
      this.db.run(
        'INSERT INTO workdesk_question_notes(workspace_id,id,question_id,content,created_at) VALUES(?,?,?,?,?)',
        [this.workspace, note.id, note.questionId, note.content, note.createdAt]
      );
      return note;
    });
  }
  deleteQuestionNote(i: { id: string; questionId: string }) {
    this.db.run('DELETE FROM workdesk_question_notes WHERE workspace_id=? AND question_id=? AND id=?', [
      this.workspace,
      i.questionId,
      i.id
    ]);
  }
  listDecisions(f: DecisionFilter = {}) {
    return this.db.all<WorkdeskDecision>(
      decisionSql +
        (f.goalId ? ' AND goal_id=?' : '') +
        (f.planId ? ' AND plan_id=?' : '') +
        (f.status ? ' AND status=?' : '') +
        ' ORDER BY decided_at DESC,rowid DESC',
      [this.workspace, ...[f.goalId, f.planId, f.status].filter(Boolean)]
    );
  }
  private decision(id: string) {
    return this.db.get<WorkdeskDecision>(decisionSql + ' AND id=?', [this.workspace, id]);
  }
  saveDecision(i: WorkdeskSaveDecisionInput, source?: string) {
    const id = i.id ?? randomUUID(),
      now = new Date().toISOString(),
      values = [i.title, i.conclusion, i.status, i.decidedAt, now];
    if (i.id) {
      const old = this.decision(id);
      if (!old || old.revision !== i.revision || old.goalId !== i.goalId || old.planId !== i.planId)
        throw conflict();
      this.db.run(
        'UPDATE workdesk_decisions SET title=?,conclusion=?,status=?,decided_at=?,updated_at=?,revision=revision+1 WHERE workspace_id=? AND id=? AND revision=?',
        [...values, this.workspace, id, i.revision]
      );
    } else
      this.db.run(
        'INSERT INTO workdesk_decisions(workspace_id,id,goal_id,plan_id,source_question_id,created_at,title,conclusion,status,decided_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        [this.workspace, id, i.goalId, i.planId, source ?? null, now, ...values]
      );
    return this.decision(id)!;
  }
  deleteDecision(ref: ClarifyRef) {
    const d = this.decision(ref.id);
    if (!d || d.revision !== ref.revision) throw conflict();
    if (d.sourceQuestionId) this.unlocked(d.sourceQuestionId);
    this.db.run(
      'UPDATE workdesk_questions SET decision_id=NULL,revision=revision+1 WHERE workspace_id=? AND decision_id=?',
      [this.workspace, ref.id]
    );
    this.db.run('DELETE FROM workdesk_decisions WHERE workspace_id=? AND id=?', [this.workspace, ref.id]);
  }
  replay(input: WorkdeskConfirmQuestionInput) {
    const id = 'clarify:' + createHash('sha256').update(input.requestId).digest('hex');
    if (this.repo.getOperation(this.workspace, id)) return this.confirm(input);
  }
  prepare(input: WorkdeskConfirmQuestionInput) {
    const q = this.check(input),
      d = input.draft;
    if (
      q.linkedTaskPlanId ||
      (d && (d.id !== q.id || d.revision !== q.revision || d.goalId !== q.goalId || d.planId !== q.planId))
    )
      throw conflict();
    return q;
  }
  private once<T>(kind: string, input: { requestId: string }, run: () => T): T {
    const requestId = 'clarify:' + createHash('sha256').update(input.requestId).digest('hex');
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const old = this.repo.getOperation(this.workspace, requestId);
    if (old) {
      if (old.kind !== kind || old.digest !== digest) throw conflict();
      return old.result as T;
    }
    const result = run();
    this.repo.putOperation(this.workspace, { requestId, kind, digest, stage: 'complete', result });
    return result;
  }
  confirm(i: WorkdeskConfirmQuestionInput, taskPlanId?: string): WorkdeskConfirmQuestionResult {
    return this.once('confirm', i, () => {
      const q = this.check(i);
      if (!taskPlanId) this.unlocked(i.id);
      if (i.createTask && (!taskPlanId || q.linkedTaskPlanId)) throw conflict();
      const draft = i.draft ?? q;
      if (
        draft.id !== q.id ||
        draft.revision !== q.revision ||
        draft.planId !== q.planId ||
        draft.goalId !== q.goalId
      )
        throw conflict();
      const decisionId =
        i.createDecision && !q.decisionId
          ? this.saveDecision(
              {
                goalId: q.goalId,
                planId: q.planId,
                title: draft.title,
                conclusion: i.resolution,
                status: 'active',
                decidedAt: new Date().toISOString()
              },
              q.id
            ).id
          : (q.decisionId ?? undefined);
      const question = this.writeQuestion(
        { ...draft, resolution: i.resolution, status: 'confirmed' },
        decisionId,
        taskPlanId
      );
      return { question, decisionId, taskPlanId };
    });
  }
}
