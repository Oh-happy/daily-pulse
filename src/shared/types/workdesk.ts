import type { QuickNote, QuickNoteCategory } from './notes';
import type { CollectorId } from './collector';
import type { MaterialPermission, MaterialPolicySource } from '../material-policy';

export type WorkdeskPriority = 'normal' | 'high' | 'low';
export type WorkdeskVisibility = 'local' | 'personal' | 'work';
export type WorkdeskRecordState = 'inbox' | 'archived' | 'trash';
export type WorkdeskTaskState = 'pending' | 'in_progress' | 'waiting' | 'done';
export type WorkdeskReviewState = 'none' | 'pending' | 'accepted' | 'dismissed';

export interface WorkdeskRecord extends QuickNote {
  state: WorkdeskRecordState;
  source: string;
  priority: WorkdeskPriority;
  revision: number;
  deletedAt: string | null;
  expiresAt: string | null;
  linkedPlanIds: string[];
  linkedCandidateIds?: string[];
  linkedEventIds?: string[];
}

export interface WorkdeskCaptureInput {
  requestId: string;
  content: string;
  noteDate?: string;
  category?: QuickNoteCategory;
  tags?: string[];
  source?: string;
  priority?: WorkdeskPriority;
  candidates?: WorkdeskManualCandidateDraft[];
}

export interface WorkdeskRecordFilter {
  state?: WorkdeskRecordState | 'all';
  query?: string;
  source?: string;
  limit?: number;
  offset?: number;
}

export interface WorkdeskRecordRef { id: string; revision: number }
export interface WorkdeskTaskMeta {
  planId: string;
  state: WorkdeskTaskState;
  dueTime: string | null;
  timezone: string | null;
  waitingFor: string | null;
  followUpAt: string | null;
  completedAt: string | null;
  lastKnownDueDate?: string | null;
  lastCompletedAt?: string | null;
  dueReminderPaused?: boolean;
  sourceRecordId: string | null;
  revision: number;
}
export interface WorkdeskDeriveTaskInput {
  requestId: string;
  sourceRecordId?: string;
  sourceRevision?: number;
  title: string;
  group?: string;
  expectedSha256?: string;
  dueDate?: string | null;
  dueTime?: string | null;
  timezone?: string | null;
  state?: Exclude<WorkdeskTaskState, 'done'>;
  waitingFor?: string | null;
  followUpAt?: string | null;
}
export interface WorkdeskTaskUpdateInput {
  expectedVaultPath?: string;
  requestId: string;
  planId?: string;
  index?: number;
  revision?: number;
  expectedSha256: string;
  state?: WorkdeskTaskState;
  completedAt?: string;
  dueDate?: string | null;
  dueTime?: string | null;
  timezone?: string | null;
  waitingFor?: string | null;
  followUpAt?: string | null;
}
export interface WorkdeskTaskResult { meta: WorkdeskTaskMeta; planId: string; sha256: string }
export interface WorkdeskTaskRef { requestId: string; planId?: string; index?: number; revision?: number; expectedSha256: string }
export interface WorkdeskTaskRestoreInput { requestId: string; planId: string; expectedSha256: string }

export interface WorkdeskTaskTrash {
  planId: string;
  title: string;
  group: string;
  dueDate: string | null;
  done: boolean;
  meta: WorkdeskTaskMeta | null;
  deletedAt: string;
  expiresAt: string;
}
export type WorkdeskTrashRef =
  | { kind: 'record'; id: string; revision: number }
  | { kind: 'task'; id: string; requestId: string; expectedSha256: string };
export type WorkdeskTrashItem =
  | { kind: 'record'; record: WorkdeskRecord }
  | { kind: 'task'; task: WorkdeskTaskTrash };

export interface WorkdeskSaveOutcomeInput {
  requestId: string;
  id?: string;
  revision?: number;
  /** Expected active workspace; never used to address data in another workspace. */
  expectedWorkspaceId?: string;
  /** Stable ID of an optional associated roadmap task (legacy name). */
  planId?: string | null;
  /** Optional personal goal and one plan within it; not the task ID. */
  goalId?: string | null;
  linkedPlanId?: string | null;
  title: string;
  contribution: string;
  result: string;
  occurredAt?: string | null;
  visibility?: WorkdeskVisibility;
  highlight?: boolean;
  evidence?: string;
  background?: string;
  difficulty?: string;
  approach?: string;
  artifact?: string;
  metric?: { before: number; after: number; unit: string; basis?: string };
}
export interface WorkdeskOutcome extends Omit<WorkdeskSaveOutcomeInput,
  'requestId' | 'id' | 'revision' | 'expectedWorkspaceId' | 'planId' | 'goalId' | 'linkedPlanId' | 'occurredAt' | 'visibility' | 'highlight'> {
  planId?: string;
  goalId?: string;
  linkedPlanId?: string;
  id: string;
  revision: number;
  occurredAt: string | null;
  visibility: WorkdeskVisibility;
  highlight: boolean;
  reviewState: WorkdeskReviewState;
  createdAt: string;
  updatedAt: string;
}
export interface WorkdeskOutcomeFilter {
  fromDate?: string;
  toDate?: string;
  reviewState?: WorkdeskReviewState;
  planId?: string;
  limit?: number;
  offset?: number;
}
export interface WorkdeskOutcomeDeleteInput { id: string; revision: number; expectedWorkspaceId: string }
export interface WorkdeskOutcomeReviewInput { id: string; revision: number; decision: 'accepted' | 'dismissed' }
export interface WorkdeskMaterialsInput {
  fromDate: string;
  toDate: string;
  audience: 'local' | 'personal' | 'work';
  suggestions?: boolean;
  excludeIds?: string[];
}
export type WorkdeskMaterialSource = 'outcome' | 'completed' | 'meeting' | 'git' | 'feishu' | 'note';
export interface WorkdeskMaterialSourceRef {
  source: MaterialPolicySource;
  /** Stable opaque local identifier. Never includes filesystem paths or raw text. */
  sourceId: string;
  collectorId?: CollectorId;
  projectSourceId?: string;
  permission?: MaterialPermission;
  date?: string;
  planId?: string;
  eventId?: string;
}
export type WorkdeskMaterialWorkStatus = 'discussion' | 'requested' | 'implemented_unverified' | 'user_confirmed' | 'future' | 'learning';

export type WorkdeskMaterialQualifier = 'schedule_only' | 'git_unverified_author' | 'document_title_only' | 'task_status_only' | 'goal_activity_only' | 'reading_bookmark';

export interface WorkdeskMaterialItem {
  id: string;
  title: string;
  kind: 'outcome' | 'completed' | 'follow_up';
  /** Primary group and matching source categories; never include raw content or links. */
  source?: WorkdeskMaterialSource;
  sources?: WorkdeskMaterialSource[];
  policySource?: MaterialPolicySource;
  sourceId?: string;
  permission?: MaterialPermission;
  relatedSources?: WorkdeskMaterialSourceRef[];
  projectSourceId?: string;
  projectLabel?: string;
  workStatus?: WorkdeskMaterialWorkStatus;
  turnCount?: number;
  categoryLabel?: string;
  qualifier?: WorkdeskMaterialQualifier;
  description?: string;
  date?: string;
  highlight?: boolean;
  planId?: string;
}
export interface WorkdeskMaterialsPreview {
  /** Local navigation counts only. Never include captured text in report consent. */
  captures?: { day: string; source: import('./collector').CollectorId; count: number; internal: number }[];
  /** Omitted for the unrestricted local-only materials browser. */
  policyRevision?: number;
  contentRevision?: string;
  excludedByPolicy?: number;
  /** Source availability and scope warnings, never raw record content. */
  warnings?: string[];
  candidates?: WorkdeskMaterialItem[];
  workspaceId?: string;
  items: WorkdeskMaterialItem[];
  markdown: string;
  text: string;
  blocked?: { id: string; fields: string[]; planId?: string }[];
}

export interface WorkdeskOperation {
  requestId: string;
  kind: string;
  digest: string;
  planId?: string;
  stage: 'pending' | 'complete';
  data?: unknown;
  result?: unknown;
}

export interface WorkdeskStatus { canWriteTasks: boolean; workspaceId?: string }
export interface WorkdeskChange { kind: 'clarify' | 'records' | 'tasks' | 'outcomes' | 'trash' | 'events' | 'candidates' | 'material-policies' }

/** Private notifications contain only an opaque ID and trigger metadata, never text. */
export type WorkdeskReminderNotice =
  | { planId: string; kinds: Array<'follow_up' | 'due'>; triggerAt: string }
  | { eventId: string; kinds: ['event']; triggerAt: string };

export type WorkdeskEventState = 'scheduled' | 'cancelled';
export interface WorkdeskEvent {
  id: string;
  revision: number;
  title: string;
  startAt: string;
  endAt: string;
  timezone: string;
  reminderMinutes: number | null;
  location?: string;
  link?: string;
  state: WorkdeskEventState;
  sourceRecordId?: string;
  createdAt: string;
  updatedAt: string;
}
export interface WorkdeskEventInput {
  requestId: string;
  id?: string;
  revision?: number;
  title: string;
  startAt: string;
  endAt: string;
  timezone: string;
  reminderMinutes: number | null;
  location?: string;
  link?: string;
}
export interface WorkdeskEventRef { requestId: string; id: string; revision: number }

export interface WorkdeskManualCandidateDraft extends Omit<WorkdeskCandidateDraft,'id'|'sourceId'|'source'|'date'> { localId: string }
export interface WorkdeskCandidateDraft {
  /** Manual row identity, unique within sourceId. Absent on legacy records. */
  localId?: string;
  link?: string;
  /** Deterministic source-based ID. No raw conversation body. */
  id: string;
  sourceId: string;
  source: string;
  date: string;
  title: string;
  kind: 'task' | 'event';
  dueDate?: string;
  dueTime?: string;
  startAt?: string;
  endAt?: string;
  timezone?: string;
}
export interface WorkdeskCandidate extends WorkdeskCandidateDraft {
  revision: number;
  state: 'pending' | 'dismissed' | 'accepted';
  acceptedId?: string;
  createdAt: string;
}
export type WorkdeskCandidateAcceptance =
  | { candidateId: string; revision: number; kind: 'task'; task: WorkdeskDeriveTaskInput }
  | { candidateId: string; revision: number; kind: 'event'; event: WorkdeskEventInput };
export type WorkdeskCandidateResult =
  | { kind: 'task'; result: WorkdeskTaskResult }
  | { kind: 'event'; result: WorkdeskEvent };

export type WorkdeskCandidateSource =
  | { kind: 'record'; record: WorkdeskRecord }
  | { kind: 'snapshot'; date: string; source: string; sourceId: string; excerpt: string }
  | { kind: 'unavailable'; message: string };

export type WorkdeskQuestionStatus = 'open' | 'waiting' | 'confirmed' | 'deferred';
export type WorkdeskDecisionStatus = 'active' | 'superseded';
export interface ClarifyRef {
  id: string;
  revision: number;
}
export interface ClarifyPlan {
  goalId: string;
  planId: string;
}
export interface QuestionFilter extends Partial<ClarifyPlan> {
  statuses?: WorkdeskQuestionStatus[];
}
export interface DecisionFilter extends Partial<ClarifyPlan> {
  status?: WorkdeskDecisionStatus;
}
export interface WorkdeskSaveQuestionInput extends ClarifyPlan, Partial<ClarifyRef> {
  title: string;
  detail?: string;
  status: WorkdeskQuestionStatus;
  owner?: string | null;
  followUpAt?: string | null;
  resolution?: string | null;
}
export type WorkdeskQuestion = Required<WorkdeskSaveQuestionInput> & {
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  linkedTaskPlanId: string | null;
  decisionId: string | null;
  noteCount: number;
};
export interface WorkdeskQuestionNote {
  id: string;
  questionId: string;
  content: string;
  createdAt: string;
}
export type WorkdeskQuestionDetail = WorkdeskQuestion & { notes: WorkdeskQuestionNote[] };
export interface WorkdeskSaveDecisionInput extends ClarifyPlan, Partial<ClarifyRef> {
  title: string;
  conclusion: string;
  status: WorkdeskDecisionStatus;
  decidedAt: string;
}
export type WorkdeskDecision = Required<WorkdeskSaveDecisionInput> & {
  createdAt: string;
  updatedAt: string;
  sourceQuestionId: string | null;
};
export interface WorkdeskConfirmQuestionInput extends ClarifyRef {
  requestId: string;
  resolution: string;
  createDecision?: boolean;
  createTask?: { title?: string; group?: string; dueDate?: string | null };
  draft?: WorkdeskSaveQuestionInput;
}
export interface WorkdeskConfirmQuestionResult {
  question: WorkdeskQuestion;
  taskPlanId?: string;
  decisionId?: string;
}
