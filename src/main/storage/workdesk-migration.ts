// Additive migration: older releases ignore these tables. Do not expose private
// captures through legacy quick_notes readers (reports, mobile bridge, and Git).
export const WORKDESK_SCHEMA_VERSION = 5;
export const WORKDESK_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS workdesk_records (
    workspace_id TEXT NOT NULL, id TEXT NOT NULL, note_date TEXT NOT NULL,
    content TEXT NOT NULL, category TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL, priority TEXT NOT NULL CHECK(priority IN ('normal','high','low')),
    state TEXT NOT NULL CHECK(state IN ('inbox','archived','trash')),
    previous_state TEXT CHECK(previous_state IN ('inbox','archived')),
    revision INTEGER NOT NULL DEFAULT 1, deleted_at TEXT, expires_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_records_state ON workdesk_records(workspace_id,state,created_at DESC);',
  'CREATE INDEX IF NOT EXISTS idx_workdesk_records_expiry ON workdesk_records(workspace_id,expires_at);',
  `CREATE TABLE IF NOT EXISTS workdesk_task_meta (
    workspace_id TEXT NOT NULL, plan_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','in_progress','waiting','done')),
    due_time TEXT, timezone TEXT, waiting_for TEXT, follow_up_at TEXT, completed_at TEXT,
    source_record_id TEXT, last_known_due_date TEXT, last_completed_at TEXT, due_reminder_paused INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL,
    PRIMARY KEY(workspace_id,plan_id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_task_source ON workdesk_task_meta(workspace_id,source_record_id);',
  'CREATE INDEX IF NOT EXISTS idx_workdesk_task_followup ON workdesk_task_meta(workspace_id,follow_up_at);',
  `CREATE TABLE IF NOT EXISTS workdesk_operations (
    workspace_id TEXT NOT NULL, request_id TEXT NOT NULL,
    kind TEXT NOT NULL, digest TEXT NOT NULL, plan_id TEXT,
    stage TEXT NOT NULL CHECK(stage IN ('pending','complete')), data_json TEXT, result_json TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,request_id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_operations_pending ON workdesk_operations(workspace_id,stage,kind);',
  `CREATE TABLE IF NOT EXISTS workdesk_task_trash (
    workspace_id TEXT NOT NULL, plan_id TEXT NOT NULL, payload_json TEXT NOT NULL,
    deleted_at TEXT NOT NULL, expires_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,plan_id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_task_trash_expiry ON workdesk_task_trash(workspace_id,expires_at);',
  `CREATE TABLE IF NOT EXISTS workdesk_reminder_claims (
    workspace_id TEXT NOT NULL, plan_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('follow_up','due')),
    trigger_at TEXT NOT NULL, revision INTEGER NOT NULL, claimed_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,plan_id,kind,trigger_at)
  );`,
  `CREATE TABLE IF NOT EXISTS workdesk_outcomes (
    workspace_id TEXT NOT NULL, id TEXT NOT NULL, plan_id TEXT NOT NULL,
    revision INTEGER NOT NULL, occurred_at TEXT,
    visibility TEXT NOT NULL CHECK(visibility IN ('local','personal','work')),
    highlight INTEGER NOT NULL,
    review_state TEXT NOT NULL CHECK(review_state IN ('none','pending','accepted','dismissed')),
    payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_outcome_time ON workdesk_outcomes(workspace_id,occurred_at);',
  'CREATE INDEX IF NOT EXISTS idx_workdesk_outcome_plan ON workdesk_outcomes(workspace_id,plan_id);'
];

export const WORKDESK_EVENTS_SCHEMA_VERSION = 6;
export const WORKDESK_EVENTS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS workdesk_events (
    workspace_id TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
    title TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL, timezone TEXT NOT NULL,
    reminder_minutes INTEGER, location TEXT, link TEXT, source_record_id TEXT,
    state TEXT NOT NULL CHECK(state IN ('scheduled','cancelled')),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_events_time ON workdesk_events(workspace_id,start_at);',
  `CREATE TABLE IF NOT EXISTS workdesk_event_reminder_claims (
    workspace_id TEXT NOT NULL,event_id TEXT NOT NULL,trigger_at TEXT NOT NULL,
    revision INTEGER NOT NULL,claimed_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,event_id,trigger_at)
  );`,
  `CREATE TABLE IF NOT EXISTS workdesk_candidates (
    workspace_id TEXT NOT NULL,id TEXT NOT NULL,date TEXT NOT NULL,
    payload_json TEXT NOT NULL,revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','dismissed','accepted')),
    acceptance_digest TEXT, acceptance_source_revision INTEGER, accepted_id TEXT, result_json TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY(workspace_id,id)
  );`,
  'CREATE INDEX IF NOT EXISTS idx_workdesk_candidates_date ON workdesk_candidates(workspace_id,date,state);'
];

export const WORKDESK_CLARIFY_SCHEMA_VERSION = 9;
export const WORKDESK_CLARIFY_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS workdesk_questions (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('open','waiting','confirmed','deferred')),
  owner TEXT,
  follow_up_at TEXT,
  resolution TEXT,
  decision_id TEXT,
  linked_task_plan_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT,
  PRIMARY KEY(workspace_id, id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_workdesk_questions_plan
  ON workdesk_questions(workspace_id, goal_id, plan_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_workdesk_questions_followup
  ON workdesk_questions(workspace_id, status, follow_up_at)`,
  `CREATE TABLE IF NOT EXISTS workdesk_question_notes (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id, id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_workdesk_question_notes_q
  ON workdesk_question_notes(workspace_id, question_id, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS workdesk_decisions (
  workspace_id TEXT NOT NULL,
  id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  title TEXT NOT NULL,
  conclusion TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','superseded')),
  source_question_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  decided_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(workspace_id, id)
)`,
  `CREATE INDEX IF NOT EXISTS idx_workdesk_decisions_plan
  ON workdesk_decisions(workspace_id, goal_id, plan_id, status)`
];
