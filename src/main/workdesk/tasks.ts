import type {WorkdeskConfirmQuestionInput} from '@shared/types';
import {ClarifyRepository} from '../storage/repositories/workdesk-clarify.repo';
import type {WorkdeskRepository} from '../storage/repositories/workdesk.repo';
import { randomUUID } from 'node:crypto';
import { AppError, ERROR_CODES } from '@shared/types';
import type {
  WorkdeskDeriveTaskInput,
  WorkdeskEvent,
  WorkdeskOperation,
  WorkdeskRecord,
  WorkdeskReminderNotice,
  WorkdeskTaskMeta,
  WorkdeskTaskRef,
  WorkdeskTaskRestoreInput,
  WorkdeskTaskResult,
  WorkdeskTaskTrash,
  WorkdeskTaskUpdateInput
} from '@shared/types/workdesk';
import { computeSha256, type VaultManager } from '../markdown';
import type { RoadmapCommittedEvent } from '../markdown/vault-manager';
import type { SettingsRepository } from '../storage';
import { editTask, editTaskDueDate, tasks, type RoadmapTask } from '../../renderer/lib/roadmap';
import {
  addRoadmapTask,
  assignRoadmapId,
  deadlineInstant,
  conflict,
  inputError,
  PLAN_ID_RE,
  reminderCandidates,
  requireDate,
  requireInstant,
  requireTime,
  requireTimezone,
  resolveRow,
  ROADMAP,
  SHA_RE,
  uniqueRow,
  type ReminderKind
} from './task-rules';
import { resolveWorkdeskWorkspace } from './workspace';

const EMPTY_SHA = computeSha256('');
const THIRTY_DAYS = 30 * 86_400_000;
const TASK_TYPES = ['task.derive', 'task.update', 'task.trash', 'task.restore'] as const;
type TaskType = typeof TASK_TYPES[number];
interface Snapshot { content: string; sha256: string; exists: boolean }
export interface WorkdeskTaskScope { id: string; vaultPath: string }
type Scope = WorkdeskTaskScope;
interface TaskJournal {
  confirmation?: WorkdeskConfirmQuestionInput;
  baseSha256: string;
  targetSha256: string;
  meta: WorkdeskTaskMeta;
  sourceRevision?: number;
  trash?: WorkdeskTaskTrash;
}

/** Storage owns schema/transactions. Task service owns the cross-file protocol. */
export interface WorkdeskTaskRepository {
  readonly db: { transaction<T>(fn: () => T): T };
  persist(): Promise<void>;
  getTaskMeta(w: string, planId: string): WorkdeskTaskMeta | null;
  listTaskMeta(w: string): WorkdeskTaskMeta[];
  putTaskMeta(w: string, meta: WorkdeskTaskMeta): void;
  getOperation(w: string, requestId: string): WorkdeskOperation | null;
  putOperation(w: string, operation: WorkdeskOperation): void;
  listPendingOperations(w: string, kind?: string): WorkdeskOperation[];
  getRecord(w: string, id: string): WorkdeskRecord | null;
  setRecordState(w: string, id: string, revision: number, state: 'archived'): WorkdeskRecord;
  getTaskTrash(w: string, id: string): WorkdeskTaskTrash | null;
  putTaskTrash(w: string, item: WorkdeskTaskTrash): void;
  deleteTaskTrash(w: string, id: string): void;
  listEvents(w: string): WorkdeskEvent[];
  getEvent(w: string, id: string): WorkdeskEvent | null;
  hasEventReminder(w: string, id: string, triggerAt: string): boolean;
  claimEventReminder(w: string, id: string, triggerAt: string, revision: number, claimedAt: string): boolean;
  hasTaskReminder(w: string, planId: string, kind: ReminderKind, triggerAt: string): boolean;
  claimTaskReminder(w: string, planId: string, kind: ReminderKind, triggerAt: string, revision: number, claimedAt: string): boolean;
}

interface WorkdeskTaskDeps {
  vaultManager: VaultManager;
  settingsRepo: Pick<SettingsRepository, 'getSection'>;
  now?: () => Date;
  intervalMs?: number;
  /** Returns true only when at least one delivery surface accepted this notice. */
  onReminder?: (notices: WorkdeskReminderNotice[]) => boolean | Promise<boolean>;
  onChange?: () => void;
}

const timestamp = (date: Date) => date.toISOString();
const blankMeta = (planId: string, row?: RoadmapTask): WorkdeskTaskMeta => ({
  planId,
  state: row?.done ? 'done' : 'pending',
  dueTime: null,
  dueReminderPaused: false,
  timezone: null,
  waitingFor: null,
  followUpAt: null,
  completedAt: null,
  lastCompletedAt: null,
  lastKnownDueDate: row?.dueDate ?? null,
  sourceRecordId: null,
  revision: 0
});

function withoutWaiting(meta: WorkdeskTaskMeta): WorkdeskTaskMeta {
  return { ...meta, waitingFor: null, followUpAt: null };
}
function changeDigest(input: object): string {
  // The expected SHA is an optimistic precondition, not operation identity.
  const entries = Object.entries(input).filter(([key, value]) => key !== 'expectedSha256' && value !== undefined);
  entries.sort(([a], [b]) => a.localeCompare(b, 'en'));
  return computeSha256(JSON.stringify(entries));
}

export class WorkdeskTaskService {
  private sequence: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private tickInFlight: Promise<WorkdeskReminderNotice[]> | null = null;
  private readonly clock: () => Date;
  private readonly handledReminders = new Set<string>();

  constructor(private readonly repo: WorkdeskTaskRepository, private readonly deps: WorkdeskTaskDeps) {
    this.clock = deps.now ?? (() => new Date());
  }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.deps.vaultManager.setOnRoadmapCommitted((event) => {
      const changedAt = timestamp(this.clock());
      void this.serial(() => this.observeAppWrite(event, changedAt)).catch(() => undefined);
    });
    void this.checkReminders().catch(() => undefined);
    this.timer = setInterval(() => { void this.checkReminders().catch(() => undefined); }, this.deps.intervalMs ?? 15_000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopped = true;
    this.deps.vaultManager.setOnRoadmapCommitted(undefined);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.sequence.then(fn, fn);
    this.sequence = result.catch(() => undefined);
    return result;
  }

  private activeScope(): Scope | null {
    const scope = resolveWorkdeskWorkspace(this.deps.settingsRepo, this.deps.vaultManager);
    return scope.canWriteTasks && scope.vaultPath ? { id: scope.id, vaultPath: scope.vaultPath } : null;
  }

  private requireScope(): Scope {
    return this.activeScope() ?? inputError('此操作仅支持未启用 Git 同步的本地知识库；飞书及混合模式保留原待办操作。');
  }

  private scopeIsActive(scope: Scope): boolean {
    const active = this.activeScope();
    return !!active && active.id === scope.id && active.vaultPath === scope.vaultPath;
  }

  private checkScope(scope: Scope) {
    if (!this.scopeIsActive(scope)) conflict('工作区或存储模式已切换，未应用本次操作。');
  }

  private async read(scope: Scope): Promise<Snapshot> {
    this.checkScope(scope);
    const file = await this.deps.vaultManager.readRawFile(ROADMAP);
    this.checkScope(scope);
    return { content: file?.content ?? '', sha256: file?.sha256 ?? EMPTY_SHA, exists: file !== null };
  }

  private notifyChanged() {
    try { this.deps.onChange?.(); } catch { /* A UI listener cannot fail a completed write. */ }
  }

  private assertSha(expected: string | undefined, current: Snapshot) {
    if (expected !== undefined && !SHA_RE.test(expected)) inputError('路线图版本无效。');
    if (expected !== undefined && expected !== current.sha256) conflict();
  }

  private validateSource(scope: Scope, input: WorkdeskDeriveTaskInput) {
    if (!input.sourceRecordId) return;
    const r = this.repo.getRecord(scope.id, input.sourceRecordId);
    if (!r || r.state === 'trash') throw new AppError(ERROR_CODES.NOT_FOUND, '来源记录已删除，未创建待办。');
    if (input.sourceRevision !== undefined && r.revision !== input.sourceRevision) {
      conflict('来源记录已修改，请刷新后重试。');
    }
    return r;
  }

  private currentMeta(scope: Scope, row: RoadmapTask, planId: string, revision?: number) {
    const stored = this.repo.getTaskMeta(scope.id, planId);
    if (revision !== undefined && revision !== (stored?.revision ?? 0)) conflict('任务详情已变更，请刷新后重试。');
    return stored ? this.reconcileMeta(stored, row) : blankMeta(planId, row);
  }

  /** Markdown stays authoritative for due date and checkbox state. */
  private reconcileMeta(meta: WorkdeskTaskMeta, row: RoadmapTask, exactCompletedAt?: string): WorkdeskTaskMeta {
    let next = meta;
    const dueDate = row.dueDate ?? null;
    if (meta.lastKnownDueDate !== dueDate) {
      next = {
        ...next, lastKnownDueDate: dueDate,
        ...(meta.lastKnownDueDate === undefined && dueDate
          ? {} : { dueTime: null, timezone: null, dueReminderPaused: true })
      };
    }
    if (row.done && meta.state !== 'done') {
      next = withoutWaiting({
        ...next, state: 'done', completedAt: exactCompletedAt ?? null,
        lastCompletedAt: exactCompletedAt ?? next.completedAt ?? next.lastCompletedAt ?? null
      });
    } else if (!row.done && meta.state === 'done') {
      next = withoutWaiting({
        ...next, state: 'pending', completedAt: null, dueReminderPaused: true,
        lastCompletedAt: next.completedAt ?? next.lastCompletedAt ?? null
      });
    }
    return next;
  }

  private setWaiting(
    meta: WorkdeskTaskMeta,
    state: WorkdeskTaskMeta['state'],
    waitingFor: string | null | undefined,
    followUpAt: string | null | undefined
  ): WorkdeskTaskMeta {
    if (state !== 'waiting') {
      if (followUpAt != null || waitingFor?.trim()) inputError('请先把任务状态设为等待他人。');
      return withoutWaiting({ ...meta, state });
    }
    const person = waitingFor !== undefined ? waitingFor?.trim() || null : meta.waitingFor;
    if (!person || person.length > 120 || /[\r\n\u0000-\u001f\u007f]/.test(person)) inputError('等待状态需要填写有效的跟进对象。');
    const followUp = followUpAt === undefined ? meta.followUpAt : requireInstant(followUpAt);
    return { ...meta, state, waitingFor: person, followUpAt: followUp };
  }

  /**
   * Outcome writes are serialized with task transitions. A stale SQLite row
   * alone cannot prove completion after an external Markdown edit.
   */
  async withCompletedTask<T>(expectedScope: WorkdeskTaskScope, planId: string, work: (workspaceId: string) => Promise<T>): Promise<T> {
    const scope = { ...expectedScope };
    this.checkScope(scope);
    if (!PLAN_ID_RE.test(planId)) inputError('任务标识无效。');
    return this.serial(async () => {
      const first = await this.read(scope);
      await this.recover(scope, first);
      const fresh = await this.read(scope);
      const row = uniqueRow(fresh.content, planId.toLowerCase());
      if (!row?.done || this.repo.getTaskTrash(scope.id, planId.toLowerCase())) {
        inputError('路线图中没有此已完成的任务，请刷新任务后再记录成果。');
      }
      const previous = this.repo.getTaskMeta(scope.id, planId.toLowerCase());
      const reconciled = previous ? this.reconcileMeta(previous, row) : blankMeta(planId.toLowerCase(), row);
      this.checkScope(scope);
      if (!previous || reconciled !== previous) {
        this.repo.putTaskMeta(scope.id, { ...reconciled, revision: reconciled.revision + 1 });
      }
      // No await between the current scope check and the repository's synchronous
      // SQLite transaction; only its persistence step yields.
      const result = await work(scope.id);
      this.checkScope(scope);
      return result;
    });
  }

  private async finish(scope: Scope, op: WorkdeskOperation, journal: TaskJournal, current: Snapshot): Promise<WorkdeskTaskResult> {
    this.checkScope(scope);
    let meta = journal.meta;
    if (op.kind !== 'task.trash') {
      const row = uniqueRow(current.content, meta.planId);
      if (!row) conflict('无法确认路线图任务标识，已保留待恢复记录。');
      meta = this.reconcileMeta(meta, row);
    }
    const result: WorkdeskTaskResult = { planId: meta.planId, sha256: current.sha256, meta };
    this.repo.db.transaction(() => {
      if (op.kind === 'task.derive' && meta.sourceRecordId) {
        const source = this.repo.getRecord(scope.id, meta.sourceRecordId);
        // Do not resurrect a source which was deleted while writing the roadmap.
        if (!source || source.state === 'trash') {
          meta = { ...meta, sourceRecordId: null };
          result.meta = meta;
        } else if (source.state === 'inbox' &&
          (journal.sourceRevision === undefined || source.revision === journal.sourceRevision)) {
          this.repo.setRecordState(scope.id, source.id, source.revision, 'archived');
        }
      }
      if (op.kind === 'task.trash' && journal.trash) this.repo.putTaskTrash(scope.id, journal.trash);
      if (op.kind === 'task.restore') this.repo.deleteTaskTrash(scope.id, meta.planId);
      if(journal.confirmation) new ClarifyRepository(this.repo as WorkdeskRepository,scope.id).confirm(journal.confirmation,meta.planId);
      this.repo.putTaskMeta(scope.id, meta);
      this.repo.putOperation(scope.id, { ...op, stage: 'complete', data: undefined, result });
    });
    await this.repo.persist();
    this.checkScope(scope);
    this.notifyChanged();
    return result;
  }

  private observed(op: WorkdeskOperation, journal: TaskJournal, current: Snapshot) {
    if (current.sha256 === journal.targetSha256) return true;
    // Once inserted, a unique preallocated marker is sufficient even if the
    // user subsequently reorders/renames the roadmap before the next launch.
    // Ambiguous external duplicate IDs never block unrelated pending recovery or reminders.
    return op.kind === 'task.derive' && indexStableRows(current.content).has(journal.meta.planId);
  }

  private async recover(scope: Scope, current: Snapshot) {
    for (const op of this.repo.listPendingOperations(scope.id)) {
      if (!TASK_TYPES.includes(op.kind as TaskType) || !op.data || !op.planId) continue;
      const journal = op.data as TaskJournal;
      if (!journal.meta || journal.meta.planId !== op.planId) continue;
      if (this.observed(op, journal, current)) await this.finish(scope, op, journal, current);
      else if (journal.confirmation && !current.content.includes(journal.meta.planId)) {
        (this.repo as WorkdeskRepository).db.run(
          "DELETE FROM workdesk_operations WHERE workspace_id=? AND request_id=? AND stage='pending'",
          [scope.id, op.requestId]
        );
      }
    }
  }

  private async execute<I extends { confirmation?: WorkdeskConfirmQuestionInput; requestId: string; expectedSha256?: string }>(
    kind: TaskType,
    input: I,
    stage: (scope: Scope, current: Snapshot, planId?: string) => {
      content: string; meta: WorkdeskTaskMeta; sourceRevision?: number; trash?: WorkdeskTaskTrash;
    },
    expectedScope?: WorkdeskTaskScope
  ): Promise<WorkdeskTaskResult> {
    // Capture the workspace synchronously, before the serial queue can yield.
    // An IPC-provided snapshot takes precedence; a service caller may omit it.
    const scope = expectedScope ? { ...expectedScope } : this.requireScope();
    this.checkScope(scope);
    return this.serial(async () => {
      if (!/^[a-zA-Z0-9._:@-]{1,128}$/.test(input.requestId)) inputError('请求标识无效。');
      this.checkScope(scope);
      const current = await this.read(scope);
      await this.recover(scope, current);
      this.checkScope(scope);
      const digest = changeDigest(input);
      const previous = this.repo.getOperation(scope.id, input.requestId);
      if (previous && (previous.kind !== kind || previous.digest !== digest)) {
        inputError('请求标识已被使用，请使用新的请求标识。');
      }
      if (previous?.stage === 'complete') {
        if (!previous.result) throw new AppError(ERROR_CODES.NOT_FOUND, '这项操作对应的任务已彻底清理。');
        await this.repo.persist();
        this.checkScope(scope);
        return previous.result as WorkdeskTaskResult;
      }
      this.assertSha(input.expectedSha256, current);
      if (previous?.data && kind !== 'task.derive' &&
          (previous.data as TaskJournal).baseSha256 !== current.sha256) {
        conflict('此前操作未能确认，路线图又发生了变化。请核对任务后发起新操作。');
      }
      const { content, meta, sourceRevision, trash } = stage(scope, current, previous?.planId);
      const targetSha256 = computeSha256(content);
      if(input.confirmation){
        const store=new ClarifyRepository(this.repo as WorkdeskRepository,scope.id);
        if (store.replay(input.confirmation)) conflict('确认请求已经处理，请刷新。');
        store.prepare(input.confirmation);
        store.unlocked(input.confirmation.id,input.requestId);
      }
      const journal: TaskJournal = { confirmation:input.confirmation, meta, targetSha256, baseSha256: current.sha256, sourceRevision, trash };
      const pending: WorkdeskOperation = {
        requestId: input.requestId, kind, digest, planId: meta.planId, stage: 'pending', data: journal
      };
      // Persist intent before any file write; no awaited work inside SQLite transactions.
      this.checkScope(scope);
      this.repo.putOperation(scope.id, pending);
      await this.repo.persist();
      this.checkScope(scope);
      if (content !== current.content) {
        try {
          await this.deps.vaultManager.writeRawFile(
            ROADMAP, content, current.exists ? current.sha256 : undefined,
            { exclusiveCreate: !current.exists, expectedVaultPath: scope.vaultPath, checkWriteScope: () => this.checkScope(scope) },
            'workdesk'
          );
        } catch (error) {
          if (input.confirmation && this.scopeIsActive(scope)) {
            await this.recover(scope, await this.read(scope));
            await this.repo.persist();
          }
          throw error;
        }
      }
      const saved = await this.read(scope);
      if (!this.observed(pending, journal, saved)) conflict('路线图已变更，未应用本次设置。');
      return this.finish(scope, pending, journal, saved);
    });
  }

  deriveTask(input: WorkdeskDeriveTaskInput, expectedScope?: WorkdeskTaskScope, confirmation?:WorkdeskConfirmQuestionInput) {
    return this.execute('task.derive', {...input,confirmation}, (scope, current, existingPlanId) => {
      const source = this.validateSource(scope, input);
      const planId = existingPlanId ?? randomUUID();
      const dueDate = requireDate(input.dueDate);
      const dueTime = requireTime(input.dueTime);
      if (dueTime && !dueDate) inputError('设置截止时间时需要先选择截止日期。');
      const timezone = dueTime || dueDate ? requireTimezone(input.timezone) : null;
      const state = input.state ?? (input.waitingFor || input.followUpAt ? 'waiting' : 'pending');
      const meta = this.setWaiting({
        ...blankMeta(planId), dueTime, timezone, lastKnownDueDate: dueDate,
        sourceRecordId: source?.id ?? null, revision: 1
      }, state, input.waitingFor, input.followUpAt);
      const content = addRoadmapTask(
        current.content, input.group?.trim() || '收集箱待办', input.title.trim(), dueDate, planId
      );
      return { content, meta, sourceRevision: source?.revision };
    }, expectedScope);
  }

  updateTask(input: WorkdeskTaskUpdateInput, expectedScope?: WorkdeskTaskScope) {
    return this.execute('task.update', input, (scope, current, existingPlanId) => {
      const row = resolveRow(current.content, input.planId, input.index);
      const planId = row.planId?.toLowerCase() ?? existingPlanId ?? randomUUID();
      const previous = this.currentMeta(scope, row, planId, input.revision);
      const dueDate = input.dueDate === undefined ? row.dueDate ?? null : requireDate(input.dueDate);
      const dateChanged = dueDate !== (row.dueDate ?? null);
      const dueTime = input.dueTime !== undefined ? requireTime(input.dueTime) : dateChanged ? null : previous.dueTime;
      if (dueTime && !dueDate) inputError('设置截止时间时需要先选择截止日期。');
      const timezone = dueDate
        ? input.timezone === undefined ? dateChanged ? null : previous.timezone : requireTimezone(input.timezone)
        : null;
      const nextState = input.state ?? previous.state;
      const done = nextState === 'done';
      const now = timestamp(this.clock());
      const backfill = requireInstant(input.completedAt);
      if (backfill && (!done || backfill > now)) inputError('只能为已完成任务补录非未来的完成时间。');
      const completedAt = done ? backfill ?? (row.done ? previous.completedAt : now) : null;
      const explicitlyScheduled = input.dueDate !== undefined || input.dueTime !== undefined || input.timezone !== undefined;
      const dueReminderPaused = row.done && !done ? true : explicitlyScheduled ? false : previous.dueReminderPaused;
      const meta = this.setWaiting({
        ...previous, dueTime, timezone, dueReminderPaused, lastKnownDueDate: dueDate, completedAt,
        lastCompletedAt: completedAt ?? previous.completedAt ?? previous.lastCompletedAt ?? null,
        revision: previous.revision + 1
      }, nextState, input.waitingFor, input.followUpAt);
      let content = assignRoadmapId(current.content, row, planId);
      if (dateChanged) content = editTaskDueDate(content, row.index, dueDate);
      if (row.done !== done) content = editTask(content, row.index, done);
      return { content, meta };
    }, expectedScope);
  }

  trashTask(input: WorkdeskTaskRef, expectedScope?: WorkdeskTaskScope) {
    return this.execute('task.trash', input, (scope, current, existingPlanId) => {
      const row = resolveRow(current.content, input.planId, input.index);
      assertStandaloneTrashable(current.content, row);
      const planId = row.planId?.toLowerCase() ?? existingPlanId ?? randomUUID();
      const previous = this.currentMeta(scope, row, planId, input.revision);
      const now = this.clock();
      const meta = { ...previous, revision: previous.revision + 1 };
      const trash: WorkdeskTaskTrash = {
        planId, title: row.displayName, group: row.group, dueDate: row.dueDate ?? null,
        done: row.done, meta, deletedAt: timestamp(now), expiresAt: timestamp(new Date(now.getTime() + THIRTY_DAYS))
      };
      return { content: editTask(current.content, row.index, null), meta, trash };
    }, expectedScope);
  }

  restoreTask(input: WorkdeskTaskRestoreInput, expectedScope?: WorkdeskTaskScope) {
    return this.execute('task.restore', input, (scope, current) => {
      if (!PLAN_ID_RE.test(input.planId)) inputError('任务标识无效。');
      const planId = input.planId.toLowerCase();
      const trash = this.repo.getTaskTrash(scope.id, planId);
      const now = timestamp(this.clock());
      if (!trash || trash.expiresAt <= now) throw new AppError(ERROR_CODES.NOT_FOUND, '回收站中未找到可恢复的任务。');
      const previous = trash.meta ?? blankMeta(planId);
      const due = deadlineInstant(trash.dueDate ?? undefined, previous.dueTime, previous.timezone);
      const meta: WorkdeskTaskMeta = {
        ...previous, revision: Math.max(previous.revision, this.repo.getTaskMeta(scope.id, planId)?.revision ?? 0) + 1, lastKnownDueDate: trash.dueDate,
        dueReminderPaused: previous.dueReminderPaused || (!!due && due <= now),
        // Past reminders must be scheduled again by the user after restore.
        followUpAt: previous.followUpAt && previous.followUpAt > now ? previous.followUpAt : null
      };
      const content = addRoadmapTask(current.content, trash.group, trash.title, trash.dueDate, planId, trash.done);
      return { content, meta };
    }, expectedScope);
  }

  private async observeAppWrite(event: RoadmapCommittedEvent, changedAt: string) {
    const scope = this.activeScope();
    if (!scope || scope.vaultPath !== event.vaultPath || event.previous === null) return;
    const current = await this.read(scope);
    if (current.sha256 !== event.sha256) return;
    const before = indexStableRows(event.previous);
    const after = indexStableRows(event.content);
    let changed = false;
    this.repo.db.transaction(() => {
      for (const [planId, row] of after) {
        const old = before.get(planId);
        if (!old) continue;
        const stored = this.repo.getTaskMeta(scope.id, planId);
        if (!stored && old.done === row.done) continue;
        const meta = this.reconcileMeta(stored ?? blankMeta(planId, old), row,
          !old.done && row.done ? changedAt : undefined);
        if (meta !== stored) {
          this.repo.putTaskMeta(scope.id, { ...meta, revision: meta.revision + 1 });
          changed = true;
        }
      }
    });
    if (changed) {
      await this.repo.persist();
      this.notifyChanged();
    }
  }

  /** Meetings are SQLite-only and use the selected workspace, even when task
   * editing is disabled by a remote or synchronized vault. Their reminder
   * lifecycle is independent of the Markdown checklist and task completion. */
  private eventScope() {
    return resolveWorkdeskWorkspace(this.deps.settingsRepo, this.deps.vaultManager).id;
  }

  private async checkEventReminders(workspace: string): Promise<WorkdeskReminderNotice[]> {
    if (this.stopped || !this.deps.onReminder || this.eventScope() !== workspace) return [];
    const now = timestamp(this.clock());
    const key = (id: string, triggerAt: string) => JSON.stringify([workspace, 'event', id, triggerAt]);
    const candidates = this.repo.listEvents(workspace).flatMap(event => {
      const triggerAt = eventReminderInstant(event, now);
      if (!triggerAt || this.handledReminders.has(key(event.id, triggerAt)) ||
          this.repo.hasEventReminder(workspace, event.id, triggerAt)) return [];
      return [{ event, triggerAt }];
    });
    // Revalidate just before delivery; a cancelled/moved event is not actionable.
    const dispatches = candidates.flatMap(({ event, triggerAt }) => {
      const current = this.repo.getEvent(workspace, event.id);
      return current && current.revision === event.revision &&
        eventReminderInstant(current, timestamp(this.clock())) === triggerAt ? [{ event: current, triggerAt }] : [];
    });
    if (!dispatches.length || this.stopped || this.eventScope() !== workspace) return [];
    const notices: WorkdeskReminderNotice[] = dispatches.map(({ event, triggerAt }) => ({
      eventId: event.id, kinds: ['event'], triggerAt
    }));
    let accepted = false;
    try { accepted = await this.deps.onReminder(notices); } catch { return []; }
    if (!accepted || this.stopped || this.eventScope() !== workspace) return [];
    // Same delivery guarantees as tasks: retry a failed surface, persist accepted
    // notifications, and prefer at-least-once on the crash-after-send boundary.
    this.repo.db.transaction(() => {
      for (const { event, triggerAt } of dispatches) {
        const current = this.repo.getEvent(workspace, event.id);
        if (!current || eventReminderInstant(current, now) !== triggerAt) continue;
        this.repo.claimEventReminder(workspace, event.id, triggerAt, current.revision, timestamp(this.clock()));
        if (this.handledReminders.size >= 10_000) this.handledReminders.clear();
        this.handledReminders.add(key(event.id, triggerAt));
      }
    });
    await this.repo.persist();
    return notices;
  }

  checkReminders(): Promise<WorkdeskReminderNotice[]> {
    if (this.stopped) return Promise.resolve([]);
    if (this.tickInFlight) return this.tickInFlight;
    const run = this.serial(async () => {
      const workspace = this.eventScope();
      let eventNotices: WorkdeskReminderNotice[] = [];
      // Neither reader may suppress an unrelated reminder stream because one
      // source is temporarily unavailable (e.g. an unreadable roadmap).
      try { eventNotices = await this.checkEventReminders(workspace); } catch { /* retry next tick */ }
      if (this.stopped || this.eventScope() !== workspace) return [];
      try { return [...eventNotices, ...await this.checkTaskReminders()]; }
      catch (error) { if (eventNotices.length) return eventNotices; throw error; }
    });
    this.tickInFlight = run;
    void run.finally(() => { if (this.tickInFlight === run) this.tickInFlight = null; }).catch(() => undefined);
    return run;
  }

  private async checkTaskReminders(): Promise<WorkdeskReminderNotice[]> {
    const scope = this.activeScope();
    if (!scope) return [];
    const current = await this.read(scope);
    await this.recover(scope, current);
    const indexed = indexStableRows(current.content);
    const now = timestamp(this.clock());
    const updates: WorkdeskTaskMeta[] = [];
    const eligibleClaims: { meta: WorkdeskTaskMeta; candidates: ReturnType<typeof reminderCandidates> }[] = [];
    const keyFor = (planId: string, kind: ReminderKind, triggerAt: string) => [scope.id, planId, kind, triggerAt].join(':');
    for (const prior of this.repo.listTaskMeta(scope.id)) {
      const row = indexed.get(prior.planId);
      if (!row) {
        // Preserve the metadata/ID for historical outcomes and privacy filtering,
        // but never treat a removed or ambiguous task as completed or remindable.
        if (prior.state !== 'pending' || prior.completedAt || prior.followUpAt || prior.waitingFor || !prior.dueReminderPaused) {
          updates.push(withoutWaiting({
            ...prior, state: 'pending', completedAt: null,
            lastCompletedAt: prior.completedAt ?? prior.lastCompletedAt ?? null,
            dueReminderPaused: true, revision: prior.revision + 1
          }));
        }
        continue;
      }
      let meta = this.reconcileMeta(prior, row);
      if (meta !== prior) {
        meta = { ...meta, revision: meta.revision + 1 };
        updates.push(meta);
      }
      const candidates = reminderCandidates(row, meta, now).filter(({ kind, triggerAt }) =>
        !this.handledReminders.has(keyFor(meta.planId, kind, triggerAt)) &&
        !this.repo.hasTaskReminder(scope.id, meta.planId, kind, triggerAt)
      );
      if (candidates.length) eligibleClaims.push({ meta, candidates });
    }
    if (updates.length) {
      this.checkScope(scope);
      this.repo.db.transaction(() => {
        for (const meta of updates) this.repo.putTaskMeta(scope.id, meta);
      });
      await this.repo.persist();
      this.notifyChanged();
    }
    // Do not persist a delivered marker until truly dispatched. The serial queue
    // prevents concurrent ticks. A crash after dispatch/before durable marking
    // may repeat a notification on restart, rather than losing an unsent one.
    if (!eligibleClaims.length || this.stopped || !this.scopeIsActive(scope) || !this.deps.onReminder) return [];
    const latest = await this.read(scope);
    const latestRows = indexStableRows(latest.content);
    const dispatches = eligibleClaims.flatMap(({ meta, candidates }) => {
      const row = latestRows.get(meta.planId);
      const currentMeta = this.repo.getTaskMeta(scope.id, meta.planId);
      if (!row || !currentMeta || currentMeta.revision !== meta.revision ||
        (row.dueDate ?? null) !== (currentMeta.lastKnownDueDate ?? null)) return [];
      const stillDue = reminderCandidates(row, currentMeta, timestamp(this.clock()));
      const valid = candidates.filter(candidate => stillDue.some(current =>
        candidate.kind === current.kind && candidate.triggerAt === current.triggerAt));
      return valid.length ? [{ meta: currentMeta, candidates: valid }] : [];
    });
    if (!dispatches.length || this.stopped || !this.scopeIsActive(scope)) return [];
    const notices: WorkdeskReminderNotice[] = dispatches.map(({ meta, candidates }) => ({
      planId: meta.planId, kinds: candidates.map(({ kind }) => kind),
      triggerAt: candidates.map(({ triggerAt }) => triggerAt).sort().at(-1)!
    }));
    let delivered = false;
    try { delivered = await this.deps.onReminder(notices); } catch { return []; }
    if (!delivered || this.stopped || !this.scopeIsActive(scope)) return [];
    // The marker is written only after dispatch acceptance and a fresh scope check.
    // Keep the in-memory marker too, so a disk flush failure cannot spam notifications.
    this.checkScope(scope);
    this.repo.db.transaction(() => {
      for (const { meta, candidates } of dispatches) {
        for (const { kind, triggerAt } of candidates) {
          this.repo.claimTaskReminder(scope.id, meta.planId, kind, triggerAt, meta.revision, timestamp(this.clock()));
          if (this.handledReminders.size >= 10_000) this.handledReminders.clear();
          this.handledReminders.add(keyFor(meta.planId, kind, triggerAt));
        }
      }
    });
    await this.repo.persist();
    this.notifyChanged();
    return notices;
  }
}

function eventReminderInstant(event: WorkdeskEvent, now: string): string | null {
  if (event.state !== 'scheduled' || event.reminderMinutes === null) return null;
  const start = Date.parse(event.startAt);
  const end = Date.parse(event.endAt);
  const current = Date.parse(now);
  const lead = event.reminderMinutes;
  if (!Number.isSafeInteger(lead) || lead < 0 || !Number.isFinite(start) ||
      !Number.isFinite(end) || end <= start || current >= end) return null;
  const trigger = start - lead * 60000;
  // No catch-up once the meeting is over. Waking during a meeting still
  // allows one useful reminder; no status change or follow-up is fabricated.
  return Number.isFinite(trigger) && Math.abs(trigger) <= 8.64e15 && current >= trigger ? new Date(trigger).toISOString() : null;
}

function indexStableRows(content: string): Map<string, RoadmapTask> {
  const index = new Map<string, RoadmapTask>();
  const duplicates = new Set<string>();
  for (const row of tasks(content)) {
    const id = row.planId?.toLowerCase();
    if (!id || duplicates.has(id)) continue;
    if (index.has(id)) {
      index.delete(id);
      duplicates.add(id);
      continue;
    }
    index.set(id, row);
  }
  return index;
}


/** The existing trash snapshot contains one standalone task line only. */
function assertStandaloneTrashable(content: string, row: RoadmapTask) {
  const lines = content.split(/\r?\n/);
  if (/^\s/.test(lines[row.index] ?? '')) {
    inputError('此任务位于缩进列表中，暂不能移入回收站。请先处理父子关系。');
  }
  for (let index = row.index + 1; index < lines.length; index++) {
    const following = lines[index];
    if (!following.trim()) continue;
    if (/^\s/.test(following)) {
      inputError('此任务含缩进子项或附注，暂不能移入回收站。请先移除或整理附注，避免丢失原文。');
    }
    break;
  }
}
