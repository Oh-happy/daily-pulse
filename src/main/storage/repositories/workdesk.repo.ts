import { createHash, randomUUID } from 'node:crypto';
import {
  AppError, ERROR_CODES, type QuickNoteCategory, type WorkdeskCaptureInput,
  type WorkdeskOperation, type WorkdeskOutcome, type WorkdeskOutcomeFilter,
  type WorkdeskOutcomeReviewInput, type WorkdeskPriority, type WorkdeskRecord,
  type WorkdeskRecordFilter, type WorkdeskRecordState, type WorkdeskReviewState,
  type WorkdeskSaveOutcomeInput, type WorkdeskTaskMeta, type WorkdeskTaskState,
  type WorkdeskTaskTrash, type WorkdeskVisibility, type WorkdeskEvent, type WorkdeskEventInput, type WorkdeskEventRef, type WorkdeskCandidate, type WorkdeskCandidateDraft, type WorkdeskRecordRef, type WorkdeskCandidateResult
} from '@shared/types';
import type { DailyPulseDatabase } from '../database';
import { formatLocalDate } from './notes.repo';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
export const workdeskTrashExpiry = (date: Date): string =>
  new Date(date.getTime() + THIRTY_DAYS_MS).toISOString();

interface RecordRow {
  id: string; note_date: string; content: string; category: QuickNoteCategory;
  tags_json: string; source: string; priority: WorkdeskPriority;
  state: WorkdeskRecordState; previous_state: 'inbox' | 'archived' | null;
  revision: number; created_at: string; updated_at: string;
  deleted_at: string | null; expires_at: string | null;
}

interface MetaRow {
  plan_id: string; state: WorkdeskTaskState; due_time: string | null; timezone: string | null;
  waiting_for: string | null; follow_up_at: string | null; completed_at: string | null;
  source_record_id: string | null; last_known_due_date: string | null;
  last_completed_at: string | null; due_reminder_paused: number; revision: number;
}

interface OperationRow {
  request_id: string; kind: string; digest: string; plan_id: string | null;
  stage: WorkdeskOperation['stage']; data_json: string | null; result_json: string | null;
}

interface OutcomeRow {
  id: string; plan_id: string; occurred_at: string | null; visibility: WorkdeskVisibility;
  revision: number; highlight: number; review_state: WorkdeskReviewState;
  payload_json: string; created_at: string; updated_at: string;
}

interface EventRow {
 id:string; revision:number; title:string; start_at:string; end_at:string; timezone:string;
 reminder_minutes:number|null; location:string|null; link:string|null; source_record_id:string|null; state:WorkdeskEvent['state'];
 created_at:string; updated_at:string;
}
interface CandidateRow {
 id:string; payload_json:string;revision:number;state:WorkdeskCandidate['state'];
 acceptance_digest:string|null;acceptance_source_revision:number|null;accepted_id:string|null;result_json:string|null;created_at:string;
}
function eventItem(row:EventRow):WorkdeskEvent {
 return {id:row.id,revision:row.revision,title:row.title,startAt:row.start_at,endAt:row.end_at,
  timezone:row.timezone,reminderMinutes:row.reminder_minutes,...(row.location?{location:row.location}:{}),
  ...(row.link?{link:row.link}:{}),...(row.source_record_id?{sourceRecordId:row.source_record_id}:{}),state:row.state,createdAt:row.created_at,updatedAt:row.updated_at};
}
function candidateItem(row:CandidateRow):WorkdeskCandidate {
 return {...JSON.parse(row.payload_json) as WorkdeskCandidateDraft,id:row.id,revision:row.revision,state:row.state,
  ...(row.accepted_id?{acceptedId:row.accepted_id}:{}),createdAt:row.created_at};
}
const taskMeta = (row: MetaRow): WorkdeskTaskMeta => ({
  planId: row.plan_id, state: row.state, dueTime: row.due_time, timezone: row.timezone,
  waitingFor: row.waiting_for, followUpAt: row.follow_up_at, completedAt: row.completed_at,
  sourceRecordId: row.source_record_id, revision: row.revision,
  lastKnownDueDate: row.last_known_due_date, lastCompletedAt: row.last_completed_at,
  ...(row.due_reminder_paused ? { dueReminderPaused: true } : {})
});

const operation = (row: OperationRow): WorkdeskOperation => ({
  requestId: row.request_id, kind: row.kind, digest: row.digest, stage: row.stage,
  ...(row.plan_id ? { planId: row.plan_id } : {}),
  ...(row.data_json ? { data: JSON.parse(row.data_json) as unknown } : {}),
  ...(row.result_json ? { result: JSON.parse(row.result_json) as unknown } : {})
});

const outcome = (row: OutcomeRow): WorkdeskOutcome => ({
  ...JSON.parse(row.payload_json), id: row.id, planId: row.plan_id || undefined, occurredAt: row.occurred_at,
  visibility: row.visibility, revision: row.revision, highlight: row.highlight === 1,
  reviewState: row.review_state, createdAt: row.created_at, updatedAt: row.updated_at
});
const marker = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = () => new AppError(ERROR_CODES.INVALID_INPUT, '记录已更新或请求不一致，请刷新后重试。');
const missing = () => new AppError(ERROR_CODES.NOT_FOUND, '该记录不存在、已清理或不在当前工作区。');

/** Storage scoped to a main-process workspace identifier, never a renderer-supplied one. */
export class WorkdeskRepository {
  constructor(readonly db: DailyPulseDatabase, private readonly now: () => Date = () => new Date()) {}
  persist(): Promise<void> { return this.db.persist(); }

  private record(row: RecordRow, links: string[]): WorkdeskRecord {
    return {
      id: row.id, noteDate: row.note_date, content: row.content, category: row.category,
      tags: JSON.parse(row.tags_json) as string[], pinned: false, source: row.source,
      priority: row.priority, state: row.state, revision: row.revision, deletedAt: row.deleted_at,
      expiresAt: row.expires_at, createdAt: row.created_at, updatedAt: row.updated_at, linkedPlanIds: links
    };
  }

  private recordRow(workspace: string, id: string): RecordRow | undefined {
    return this.db.get<RecordRow>(
      'SELECT * FROM workdesk_records WHERE workspace_id = ? AND id = ? AND (expires_at IS NULL OR expires_at > ?)',
      [workspace, id, this.now().toISOString()]
    );
  }

  getRecord(workspace: string, id: string): WorkdeskRecord | null {
    const row = this.recordRow(workspace, id);
    if (!row) return null;
    const links = this.db.all<{ plan_id: string }>(
      `SELECT m.plan_id FROM workdesk_task_meta m
         WHERE m.workspace_id = ? AND m.source_record_id = ?
         AND NOT EXISTS (SELECT 1 FROM workdesk_task_trash t WHERE t.workspace_id = m.workspace_id AND t.plan_id = m.plan_id)`,
      [workspace, id]
    );
    return {...this.record(row, links.map((link) => link.plan_id)),
      linkedCandidateIds:this.db.all<{id:string}>("SELECT id FROM workdesk_candidates WHERE workspace_id=? AND json_extract(payload_json,'$.source')='manual' AND json_extract(payload_json,'$.sourceId')=?",[workspace,id]).map(x=>x.id),
      linkedEventIds:this.db.all<{id:string}>('SELECT id FROM workdesk_events WHERE workspace_id=? AND source_record_id=?',[workspace,id]).map(x=>x.id)
    };
  }

  listRecords(workspace: string, filter: WorkdeskRecordFilter = {}): WorkdeskRecord[] {
    const clauses = ['workspace_id = ?', '(expires_at IS NULL OR expires_at > ?)'];
    const params: unknown[] = [workspace, this.now().toISOString()];
    if (filter.state && filter.state !== 'all') {
      clauses.push('state = ?');
      params.push(filter.state);
    } else {
      clauses.push("state <> 'trash'");
    }
    if (filter.source) {
      clauses.push('source = ?');
      params.push(filter.source);
    }
    const query = filter.query?.trim();
    if (query) {
      const search = '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
      clauses.push("(content LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')");
      params.push(search, search, search);
    }
    const rows = this.db.all<RecordRow>(
      `SELECT * FROM workdesk_records WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, filter.limit ?? 100, filter.offset ?? 0]
    );
    if (!rows.length) return [];
    const planLinks = this.db.all<{ plan_id: string; source_record_id: string }>(
      `SELECT m.plan_id,m.source_record_id FROM workdesk_task_meta m
       WHERE m.workspace_id = ? AND m.source_record_id IN (${rows.map(() => '?').join(',')})
       AND NOT EXISTS (SELECT 1 FROM workdesk_task_trash t WHERE t.workspace_id = m.workspace_id AND t.plan_id = m.plan_id)`,
      [workspace, ...rows.map((row) => row.id)]
    );
    const byRecord = new Map<string, string[]>();
    for (const row of planLinks) {
      const links = byRecord.get(row.source_record_id) ?? [];
      links.push(row.plan_id);
      byRecord.set(row.source_record_id, links);
    }
    return rows.map(row=>({...this.record(row,byRecord.get(row.id)??[]),
      linkedCandidateIds:this.db.all<{id:string}>("SELECT id FROM workdesk_candidates WHERE workspace_id=? AND json_extract(payload_json,'$.source')='manual' AND json_extract(payload_json,'$.sourceId')=?",[workspace,row.id]).map(x=>x.id),
      linkedEventIds:this.db.all<{id:string}>('SELECT id FROM workdesk_events WHERE workspace_id=? AND source_record_id=?',[workspace,row.id]).map(x=>x.id)
    }));
  }

  async capture(workspace: string, input: WorkdeskCaptureInput): Promise<WorkdeskRecord> {
    const at = this.now();
    const values = [input.content, input.noteDate ?? null, input.category ?? 'memo',
      input.tags ?? [], input.source ?? '', input.priority ?? 'normal'] as const;
    const digest = marker(input.candidates?.length?[...values,input.candidates]:values);
    const id = this.db.transaction(() => {
      const previous = this.getOperation(workspace, input.requestId);
      if (previous) {
        if (previous.kind !== 'capture' || previous.digest !== digest || typeof previous.result !== 'string') throw conflict();
        return previous.result;
      }
      const id = randomUUID();
      const [content, date, category, tags, source, priority] = values;
      this.db.run(`INSERT INTO workdesk_records(workspace_id,id,note_date,content,category,tags_json,
        source,priority,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'inbox',?,?)`, [
        workspace, id, date ?? formatLocalDate(at), content, category, JSON.stringify(tags),
        source, priority, at.toISOString(), at.toISOString()
      ]);
      for(const draft of input.candidates??[]) {
        const {localId,...fields}=draft;
        const candidateId='manual-'+marker([id,localId]);
        const candidate:WorkdeskCandidateDraft={...fields,localId,id:candidateId,sourceId:id,source:'manual',date:date??formatLocalDate(at)};
        this.db.run("INSERT INTO workdesk_candidates(workspace_id,id,date,payload_json,revision,state,created_at) VALUES (?,?,?,?,1,'pending',?)",
          [workspace,candidate.id,candidate.date,JSON.stringify(candidate),at.toISOString()]);
      }
      this.putOperation(workspace, { requestId: input.requestId, digest, kind: 'capture', stage: 'complete', result: id });
      return id;
    });
    const item = this.getRecord(workspace, id);
    if (!item) throw missing();
    await this.persist();
    return item;
  }

  /** Synchronous so a task service can include capture disposition in one DB transaction. */
  setRecordState(workspace: string, id: string, revision: number, state: WorkdeskRecordState): WorkdeskRecord {
    const row = this.recordRow(workspace, id);
    if (!row) throw missing();
    if (row.revision !== revision) throw conflict();
    if (row.state === state) return this.getRecord(workspace, id)!;
    const at = this.now();
    const restoreState = row.state === 'trash' ? row.previous_state ?? 'inbox' : state;
    this.db.run(`UPDATE workdesk_records SET state = ?, previous_state = ?, revision = revision + 1,
       updated_at = ?, deleted_at = ?, expires_at = ? WHERE workspace_id = ? AND id = ? AND revision = ?`,
      [state === 'trash' ? state : restoreState, state === 'trash' ? row.state : null, at.toISOString(),
        state === 'trash' ? at.toISOString() : null, state === 'trash' ? workdeskTrashExpiry(at) : null,
        workspace, id, revision]);
    return this.getRecord(workspace, id)!;
  }

  restoreRecord(workspace: string, id: string, revision: number): WorkdeskRecord {
    const row = this.recordRow(workspace, id);
    if (!row || row.state !== 'trash') throw missing();
    return this.setRecordState(workspace, id, revision, row.previous_state ?? 'inbox');
  }

  purgeRecord(workspace: string, id: string, revision: number): void {
    const row = this.recordRow(workspace, id);
    if (!row || row.state !== 'trash') throw missing();
    if (row.revision !== revision) throw conflict();
    // Do not cascade into derived tasks. A dangling source reference represents missing original.
    this.db.run("DELETE FROM workdesk_records WHERE workspace_id = ? AND id = ? AND state = 'trash' AND revision = ?",
      [workspace, id, revision]);
  }

  async purgeExpired(workspace: string): Promise<void> {
    const iso = this.now().toISOString();
    const next = this.db.get<{ found: number }>(
      'SELECT 1 AS found FROM workdesk_records WHERE workspace_id = ? AND expires_at <= ? UNION ALL SELECT 1 FROM workdesk_task_trash WHERE workspace_id = ? AND expires_at <= ? LIMIT 1',
      [workspace, iso, workspace, iso]
    );
    if (!next) return;
    this.db.transaction(() => {
      const completed = this.db.all<{plan_id: string}>(`SELECT plan_id FROM workdesk_task_trash t
        WHERE workspace_id = ? AND expires_at <= ? AND NOT EXISTS (
          SELECT 1 FROM workdesk_operations op WHERE op.workspace_id = t.workspace_id
          AND op.plan_id = t.plan_id AND op.stage = 'pending')`, [workspace, iso]);
      for (const row of completed) this.eraseTaskTrash(workspace, row.plan_id);
      this.db.run('DELETE FROM workdesk_records WHERE workspace_id = ? AND expires_at <= ?', [workspace, iso]);
    });
    await this.persist();
  }

  getTaskMeta(workspace: string, planId: string): WorkdeskTaskMeta | null {
    const row = this.db.get<MetaRow>('SELECT * FROM workdesk_task_meta WHERE workspace_id = ? AND plan_id = ?', [workspace, planId]);
    return row ? taskMeta(row) : null;
  }

  listTaskMeta(workspace: string, { visibleSourcesOnly = false } = {}): WorkdeskTaskMeta[] {
    // Keep the stored link intact so restoring the record restores navigation.
    return this.db.all<MetaRow & { visible_source_id: string | null }>(
      `SELECT m.*, r.id AS visible_source_id FROM workdesk_task_meta m
       LEFT JOIN workdesk_records r ON r.workspace_id = m.workspace_id AND r.id = m.source_record_id
         AND r.state <> 'trash' AND (r.expires_at IS NULL OR r.expires_at > ?)
       WHERE m.workspace_id = ? AND NOT EXISTS
       (SELECT 1 FROM workdesk_task_trash t WHERE t.workspace_id = m.workspace_id AND t.plan_id = m.plan_id)`,
      [this.now().toISOString(), workspace]
    ).map(row => taskMeta(visibleSourcesOnly ? { ...row, source_record_id: row.visible_source_id } : row));
  }

  listPrivateTaskIds(workspace?: string): string[] {
    // Keep plan-ID-only tombstones for old Git history and backup files even after trash purge.
    const filter = workspace === undefined ? '' : 'AND workspace_id = ?';
    const parameters = workspace === undefined ? [] : [workspace, workspace, workspace];
    return this.db.all<{plan_id: string}>(`SELECT plan_id FROM workdesk_task_meta WHERE 1=1 ${filter}
      UNION SELECT plan_id FROM workdesk_operations WHERE kind LIKE 'task.%' AND plan_id IS NOT NULL ${filter}
      UNION SELECT plan_id FROM workdesk_outcomes WHERE plan_id <> '' ${filter}`,
      parameters).map(row => row.plan_id);
  }

  putTaskMeta(workspace: string, value: WorkdeskTaskMeta): void {
    this.db.run(`INSERT INTO workdesk_task_meta(workspace_id,plan_id,state,due_time,timezone,waiting_for,
      follow_up_at,completed_at,source_record_id,last_known_due_date,last_completed_at,due_reminder_paused,revision)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,plan_id) DO UPDATE SET
        state=excluded.state,due_time=excluded.due_time,timezone=excluded.timezone,waiting_for=excluded.waiting_for,
        follow_up_at=excluded.follow_up_at,completed_at=excluded.completed_at,source_record_id=excluded.source_record_id,
        last_known_due_date=excluded.last_known_due_date,last_completed_at=excluded.last_completed_at,
        due_reminder_paused=excluded.due_reminder_paused,revision=excluded.revision`, [
      workspace, value.planId, value.state, value.dueTime, value.timezone, value.waitingFor, value.followUpAt,
      value.completedAt, value.sourceRecordId, value.lastKnownDueDate, value.lastCompletedAt, value.dueReminderPaused ? 1 : 0, value.revision
    ]);
  }

  getOperation(workspace: string, requestId: string): WorkdeskOperation | null {
    const row = this.db.get<OperationRow>('SELECT * FROM workdesk_operations WHERE workspace_id = ? AND request_id = ?', [workspace, requestId]);
    return row ? operation(row) : null;
  }

  listPendingOperations(workspace: string, kind?: string): WorkdeskOperation[] {
    const filter = kind === undefined ? '' : 'AND kind = ?';
    return this.db.all<OperationRow>(`SELECT * FROM workdesk_operations WHERE workspace_id = ? AND stage = 'pending' ${filter} ORDER BY created_at,request_id`,
      kind === undefined ? [workspace] : [workspace, kind]).map(operation);
  }

  putOperation(workspace: string, action: WorkdeskOperation): void {
    const old = this.getOperation(workspace, action.requestId);
    if (old && (old.kind !== action.kind || old.digest !== action.digest || old.planId !== action.planId)) throw conflict();
    if (old?.stage === 'complete') return;
    this.db.run(`INSERT INTO workdesk_operations(workspace_id,request_id,kind,digest,plan_id,stage,data_json,result_json,created_at)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,request_id) DO UPDATE SET
      stage=excluded.stage,data_json=excluded.data_json,result_json=excluded.result_json`, [
      workspace, action.requestId, action.kind, action.digest, action.planId, action.stage,
      action.data === undefined ? null : JSON.stringify(action.data),
      action.result === undefined ? null : JSON.stringify(action.result), this.now().toISOString()
    ]);
  }

  getTaskTrash(workspace: string, planId: string): WorkdeskTaskTrash | null {
    const row = this.db.get<{ payload_json: string }>('SELECT payload_json FROM workdesk_task_trash WHERE workspace_id = ? AND plan_id = ? AND expires_at > ?', [workspace, planId, this.now().toISOString()]);
    return row ? JSON.parse(row.payload_json) as WorkdeskTaskTrash : null;
  }

  listTaskTrash(workspace: string): WorkdeskTaskTrash[] {
    return this.db.all<{ payload_json: string }>(
      'SELECT payload_json FROM workdesk_task_trash WHERE workspace_id = ? AND expires_at > ? ORDER BY deleted_at DESC',
      [workspace, this.now().toISOString()]).map((row) => JSON.parse(row.payload_json) as WorkdeskTaskTrash);
  }

  putTaskTrash(workspace: string, item: WorkdeskTaskTrash): void {
    this.db.run(`INSERT INTO workdesk_task_trash(workspace_id,plan_id,payload_json,deleted_at,expires_at)
      VALUES (?,?,?,?,?) ON CONFLICT(workspace_id,plan_id) DO UPDATE SET
      payload_json=excluded.payload_json,deleted_at=excluded.deleted_at,expires_at=excluded.expires_at`,
      [workspace, item.planId, JSON.stringify(item), item.deletedAt, item.expiresAt]);
  }

  deleteTaskTrash(workspace: string, planId: string): void {
    this.db.run('DELETE FROM workdesk_task_trash WHERE workspace_id = ? AND plan_id = ?', [workspace, planId]);
  }

  purgeTaskTrash(workspace: string, planId: string): void {
    if (!this.getTaskTrash(workspace, planId)) throw missing();
    if (this.db.get(`SELECT 1 FROM workdesk_operations WHERE workspace_id=? AND plan_id=? AND stage='pending'`, [workspace, planId])) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '有未完成的任务恢复操作，请刷新后重试。');
    }
    this.db.transaction(() => this.eraseTaskTrash(workspace, planId));
  }

  private eraseTaskTrash(workspace: string, planId: string): void {
    this.db.run('DELETE FROM workdesk_task_meta WHERE workspace_id = ? AND plan_id = ?', [workspace, planId]);
    this.db.run('DELETE FROM workdesk_reminder_claims WHERE workspace_id = ? AND plan_id = ?', [workspace, planId]);
    this.db.run('UPDATE workdesk_operations SET data_json=NULL,result_json=NULL WHERE workspace_id=? AND plan_id=?',
      [workspace, planId]);
    this.deleteTaskTrash(workspace, planId);
  }

  hasTaskReminder(workspace: string, planId: string, kind: 'follow_up' | 'due', triggerAt: string): boolean {
    return !!this.db.get(`SELECT 1 FROM workdesk_reminder_claims WHERE workspace_id=? AND plan_id=? AND kind=? AND trigger_at=?`,
      [workspace, planId, kind, triggerAt]);
  }

  claimTaskReminder(workspace: string, planId: string, kind: 'follow_up' | 'due', triggerAt: string,
                    revision: number, claimedAt: string): boolean {
    this.db.run(`INSERT OR IGNORE INTO workdesk_reminder_claims(workspace_id,plan_id,kind,trigger_at,revision,claimed_at)
        VALUES (?,?,?,?,?,?)`, [workspace, planId, kind, triggerAt, revision, claimedAt]);
    return this.db.get<{ n: number }>('SELECT changes() AS n')?.n === 1;
  }

  getOutcome(workspace: string, id: string): WorkdeskOutcome | null {
    const row = this.db.get<OutcomeRow>('SELECT * FROM workdesk_outcomes WHERE workspace_id = ? AND id = ?', [workspace, id]);
    return row ? outcome(row) : null;
  }

  listOutcomes(workspace: string, input: WorkdeskOutcomeFilter = {}): WorkdeskOutcome[] {
    const clauses = ['workspace_id = ?'];
    const params: unknown[] = [workspace];
    if (input.planId) { clauses.push('plan_id = ?'); params.push(input.planId); }
    if (input.reviewState) { clauses.push('review_state = ?'); params.push(input.reviewState); }
    // Calendar boundaries use this machine's local time; DST handled by Date.
    if (input.fromDate) { clauses.push('occurred_at >= ?'); params.push(new Date(input.fromDate + 'T00:00:00').toISOString()); }
    if (input.toDate) {
      const nextDay = new Date(input.toDate + 'T00:00:00');
      nextDay.setDate(nextDay.getDate() + 1);
      clauses.push('occurred_at < ?');
      params.push(nextDay.toISOString());
    }
    return this.db.all<OutcomeRow>(
      `SELECT * FROM workdesk_outcomes WHERE ${clauses.join(' AND ')}
        ORDER BY occurred_at IS NULL, occurred_at DESC, created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, input.limit ?? 200, input.offset ?? 0]).map(outcome);
  }

  async saveOutcome(workspace: string, input: WorkdeskSaveOutcomeInput): Promise<WorkdeskOutcome> {
    const saved = this.db.transaction(() => {
      const { requestId, id: requestedId, revision, occurredAt, visibility, highlight, expectedWorkspaceId,
        planId: inputTask, goalId: inputGoal, linkedPlanId: inputPlan, ...fields } = input;
      if (expectedWorkspaceId !== undefined && expectedWorkspaceId !== workspace) throw conflict();
      const digest = marker(input);
      const oldRequest = this.getOperation(workspace, requestId);
      if (oldRequest) {
        if (oldRequest.kind !== 'outcome' || oldRequest.digest !== digest || typeof oldRequest.result !== 'string') throw conflict();
        const saved = this.getOutcome(workspace, oldRequest.result);
        if (!saved) throw missing();
        return saved;
      }
      const previous = requestedId ? this.getOutcome(workspace, requestedId) : null;
      if (requestedId && (!previous || previous.revision !== revision)) throw conflict();
      const taskId = inputTask === undefined ? previous?.planId : inputTask || undefined;
      const goalId = inputGoal === undefined ? previous?.goalId : inputGoal || undefined;
      const linkedPlanId = inputPlan === undefined
        ? (inputGoal !== undefined && goalId !== previous?.goalId ? undefined : previous?.linkedPlanId)
        : inputPlan || undefined;
      if (linkedPlanId && !goalId) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '关联计划前请选择所属目标。');
      }
      const meta = taskId ? this.getTaskMeta(workspace, taskId) : null;
      // Only a newly attached task needs to be completed; old outcomes remain
      // independently editable after the originating task is reopened or deleted.
      if (taskId && taskId !== previous?.planId && (!meta || meta.state !== 'done' || this.getTaskTrash(workspace, taskId))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '只有当前工作区已完成的待办可以关联成果。');
      }
      const actualDate = occurredAt === undefined ? (previous ? previous.occurredAt : meta?.completedAt ?? null) : occurredAt;
      if (!taskId && !actualDate) throw new AppError(ERROR_CODES.INVALID_INPUT, '独立成果必须填写完成日期。');
      const payload = { ...fields, ...(goalId ? { goalId } : {}), ...(linkedPlanId ? { linkedPlanId } : {}) };
      const id = requestedId ?? randomUUID();
      const at = this.now().toISOString();
      const effectiveHighlight = highlight ?? previous?.highlight ?? false;
      const changed = previous && (
        previous.title !== payload.title || previous.contribution !== payload.contribution ||
        previous.result !== payload.result || previous.evidence !== payload.evidence ||
        JSON.stringify(previous.metric) !== JSON.stringify(payload.metric)
      );
      const reviewState = !effectiveHighlight ? 'none'
        : (!previous?.highlight || changed ? 'pending' : previous.reviewState);
      this.db.run(`INSERT INTO workdesk_outcomes(workspace_id,id,plan_id,revision,occurred_at,visibility,
        highlight,review_state,payload_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(workspace_id,id) DO UPDATE SET plan_id=excluded.plan_id,revision=excluded.revision,occurred_at=excluded.occurred_at,
        visibility=excluded.visibility,highlight=excluded.highlight,review_state=excluded.review_state,
        payload_json=excluded.payload_json,updated_at=excluded.updated_at`, [
        workspace, id, taskId ?? '', (previous?.revision ?? 0) + 1, actualDate,
        visibility ?? previous?.visibility ?? 'local', effectiveHighlight, reviewState, JSON.stringify(payload), previous?.createdAt ?? at, at
      ]);
      this.putOperation(workspace, { requestId, digest, kind: 'outcome', stage: 'complete', result: id });
      return this.getOutcome(workspace, id)!;
    });
    await this.persist();
    return saved;
  }

  async deleteOutcome(workspace: string, id: string, revision: number): Promise<void> {
    this.db.transaction(() => {
      const previous = this.getOutcome(workspace, id);
      if (!previous) throw missing();
      if (previous.revision !== revision) throw conflict();
      // Intentionally leave source records, tasks and other outcomes untouched.
      this.db.run('DELETE FROM workdesk_outcomes WHERE workspace_id = ? AND id = ? AND revision = ?',
        [workspace, id, revision]);
    });
    await this.persist();
  }

  async reviewOutcome(workspace: string, input: WorkdeskOutcomeReviewInput): Promise<WorkdeskOutcome> {
    const item = this.getOutcome(workspace, input.id);
    if (!item) throw missing();
    if (item.revision !== input.revision || !item.highlight || item.reviewState !== 'pending') throw conflict();
    this.db.run(`UPDATE workdesk_outcomes SET review_state = ?, revision=revision+1, updated_at = ?
       WHERE workspace_id = ? AND id = ? AND revision = ?`, [input.decision, this.now().toISOString(), workspace, input.id, input.revision]);
    await this.persist();
    return this.getOutcome(workspace, input.id)!;
  }
  getEvent(workspace:string,id:string):WorkdeskEvent|null {
    const row=this.db.get<EventRow>('SELECT * FROM workdesk_events WHERE workspace_id=? AND id=?',[workspace,id]);
    return row?eventItem(row):null;
  }
  listEvents(workspace:string):WorkdeskEvent[] {
    return this.db.all<EventRow>('SELECT * FROM workdesk_events WHERE workspace_id=? ORDER BY start_at,id',[workspace]).map(eventItem);
  }
  async saveEvent(workspace:string,input:WorkdeskEventInput,sourceRecordId?:string):Promise<WorkdeskEvent> {
    const item=this.db.transaction(()=>{
      const digest=marker(input),op=this.getOperation(workspace,input.requestId);
      if(op) {
        if(op.kind!=='event.save'||op.digest!==digest||typeof op.result!=='string')throw conflict();
        const existing=this.getEvent(workspace,op.result);if(!existing)throw missing();return existing;
      }
      const old=input.id?this.getEvent(workspace,input.id):null;
      if(input.id&&(!old||old.revision!==input.revision||old.state!=='scheduled'))throw conflict();
      const id=input.id??randomUUID(),at=this.now().toISOString(),revision=(old?.revision??0)+1;
      this.db.run(`INSERT INTO workdesk_events(workspace_id,id,revision,title,start_at,end_at,timezone,reminder_minutes,location,link,source_record_id,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'scheduled',?,?) ON CONFLICT(workspace_id,id) DO UPDATE SET
      revision=excluded.revision,title=excluded.title,start_at=excluded.start_at,end_at=excluded.end_at,timezone=excluded.timezone,
      reminder_minutes=excluded.reminder_minutes,location=excluded.location,link=excluded.link,updated_at=excluded.updated_at`,
        [workspace,id,revision,input.title,input.startAt,input.endAt,input.timezone,input.reminderMinutes,input.location??null,input.link??null,sourceRecordId??old?.sourceRecordId??null,old?.createdAt??at,at]);
      if(sourceRecordId) {
        const source=this.getRecord(workspace,sourceRecordId);
        if(!source||source.state==='trash')throw missing();
        if(source.state==='inbox')this.setRecordState(workspace,source.id,source.revision,'archived');
      }
      this.putOperation(workspace,{requestId:input.requestId,kind:'event.save',digest,stage:'complete',result:id});
      return this.getEvent(workspace,id)!;
    });
    await this.persist();return item;
  }
  async cancelEvent(workspace:string,ref:WorkdeskEventRef):Promise<WorkdeskEvent> {
    const item=this.db.transaction(()=>{
      const digest=marker(ref),op=this.getOperation(workspace,ref.requestId);
      if(op) {
        if(op.kind!=='event.cancel'||op.digest!==digest||op.result!==ref.id)throw conflict();
        const existing=this.getEvent(workspace,ref.id);if(!existing)throw missing();return existing;
      }
      const old=this.getEvent(workspace,ref.id);
      if(!old||old.revision!==ref.revision||old.state!=='scheduled')throw conflict();
      this.db.run("UPDATE workdesk_events SET state='cancelled',revision=revision+1,updated_at=? WHERE workspace_id=? AND id=? AND revision=?",
        [this.now().toISOString(),workspace,ref.id,ref.revision]);
      this.putOperation(workspace,{requestId:ref.requestId,kind:'event.cancel',digest,stage:'complete',result:ref.id});
      return this.getEvent(workspace,ref.id)!;
    });
    await this.persist();return item;
  }
  hasEventReminder(workspace:string,id:string,triggerAt:string):boolean {
    return !!this.db.get('SELECT 1 FROM workdesk_event_reminder_claims WHERE workspace_id=? AND event_id=? AND trigger_at=?',[workspace,id,triggerAt]);
  }
  claimEventReminder(workspace:string,id:string,triggerAt:string,revision:number,claimedAt:string):boolean {
    this.db.run('INSERT OR IGNORE INTO workdesk_event_reminder_claims(workspace_id,event_id,trigger_at,revision,claimed_at) VALUES (?,?,?,?,?)',[workspace,id,triggerAt,revision,claimedAt]);
    return this.db.get<{n:number}>('SELECT changes() AS n')?.n===1;
  }
  candidateRow(workspace:string,id:string):CandidateRow|undefined {
    return this.db.get<CandidateRow>('SELECT * FROM workdesk_candidates WHERE workspace_id=? AND id=?',[workspace,id]);
  }
  findCandidateByTarget(workspace:string,id:string):WorkdeskCandidate|null {
    const row=this.db.get<CandidateRow>("SELECT * FROM workdesk_candidates WHERE workspace_id=? AND accepted_id=? AND state='accepted' LIMIT 1",[workspace,id]);
    return row?candidateItem(row):null;
  }
  getCandidate(workspace:string,id:string):WorkdeskCandidate|null {
    const row=this.candidateRow(workspace,id);return row?candidateItem(row):null;
  }
  candidateSourceRevision(workspace:string,id:string):number|undefined {
    return this.candidateRow(workspace,id)?.acceptance_source_revision??undefined;
  }
  listCandidates(workspace:string,date?:string):WorkdeskCandidate[] {
    return this.db.all<CandidateRow>(`SELECT * FROM workdesk_candidates WHERE workspace_id=?
      AND state='pending' ${date===undefined?'':'AND date=?'} ORDER BY date DESC,created_at,id`,
      date===undefined?[workspace]:[workspace,date]).map(candidateItem);
  }
  async persistCandidates(workspace:string,drafts:WorkdeskCandidateDraft[]):Promise<void> {
    if(!drafts.length)return;
    this.db.transaction(()=>{
      for(const draft of drafts) {
        this.db.run("INSERT OR IGNORE INTO workdesk_candidates(workspace_id,id,date,payload_json,revision,state,created_at) VALUES (?,?,?,?,1,'pending',?)",
          [workspace,draft.id,draft.date,JSON.stringify(draft),this.now().toISOString()]);
      }
    });
    await this.persist();
  }
  /** The request ID is invariant across candidate revisions and renderer retries. */
  candidateRequestId(workspace:string,id:string):string {
    return 'candidate-'+createHash('sha256').update(workspace+':'+id).digest('hex');
  }
  /** Called only under the main-process per-candidate mutation lock. A journal
   * is never discarded, even when its corresponding file has not been written yet. */
  async dismissCandidate(workspace:string,ref:WorkdeskRecordRef):Promise<WorkdeskCandidate> {
    const old=this.candidateRow(workspace,ref.id);
    if(old?.state==='dismissed'&&old.revision===ref.revision+1) {
      await this.persist();return candidateItem(old);
    }
    if(!old||old.revision!==ref.revision||old.state!=='pending'||
      this.getOperation(workspace,this.candidateRequestId(workspace,ref.id)))throw conflict();
    this.db.run("UPDATE workdesk_candidates SET state='dismissed',revision=revision+1,acceptance_digest=NULL,acceptance_source_revision=NULL WHERE workspace_id=? AND id=? AND revision=? AND state='pending'",[workspace,ref.id,ref.revision]);
    await this.persist();return candidateItem(this.candidateRow(workspace,ref.id)!);
  }
  /** Lock a reviewed candidate before any awaited file write. A reservation
   * left by a previous process is replaceable only if no operation exists. */
  async reserveCandidate(workspace:string,ref:WorkdeskRecordRef,digest:string,sourceRevision?:number):Promise<WorkdeskCandidateResult|null> {
    const old=this.candidateRow(workspace,ref.id);
    const operation=this.getOperation(workspace,this.candidateRequestId(workspace,ref.id));
    if(!old||old.state==='dismissed')throw conflict();
    if(old.state==='accepted') {
      if(old.acceptance_digest!==digest)throw conflict();
      return JSON.parse(old.result_json!) as WorkdeskCandidateResult;
    }
    if(old.revision!==ref.revision||(operation&&old.acceptance_digest!==digest))throw conflict();
    this.db.run(`UPDATE workdesk_candidates SET acceptance_digest=?,acceptance_source_revision=? WHERE workspace_id=? AND id=? AND revision=? AND state='pending'`,
      [digest,operation?old.acceptance_source_revision:sourceRevision??null,workspace,ref.id,ref.revision]);
    await this.persist();return null;
  }
  /** Compare-and-clear only the exact owned reservation and only when NO
   * durable task/event journal exists (including complete/tombstoned ones). */
  async releaseCandidateReservation(workspace:string,ref:WorkdeskRecordRef,digest:string):Promise<void> {
    this.db.run(`UPDATE workdesk_candidates SET acceptance_digest=NULL,acceptance_source_revision=NULL
      WHERE workspace_id=? AND id=? AND revision=? AND state='pending' AND acceptance_digest=?
      AND NOT EXISTS (SELECT 1 FROM workdesk_operations WHERE workspace_id=? AND request_id=?)`,
      [workspace,ref.id,ref.revision,digest,workspace,this.candidateRequestId(workspace,ref.id)]);
    await this.persist();
  }
  async finishCandidate(workspace:string,ref:WorkdeskRecordRef,digest:string,result:WorkdeskCandidateResult):Promise<WorkdeskCandidateResult> {
    const old=this.candidateRow(workspace,ref.id);
    if(!old||old.acceptance_digest!==digest||old.state==='dismissed')throw conflict();
    if(old.state==='accepted')return JSON.parse(old.result_json!) as WorkdeskCandidateResult;
    const acceptedId=result.kind==='event'?result.result.id:result.result.planId;
    this.db.run("UPDATE workdesk_candidates SET state='accepted',accepted_id=?,revision=revision+1,result_json=? WHERE workspace_id=? AND id=?",
      [acceptedId,JSON.stringify(result),workspace,ref.id]);
    await this.persist();return result;
  }

}
