export const MATERIAL_POLICY_SCHEMA_VERSION = 8;

// Frozen v8 schema shape. A future source enum extension needs its own migration.
const sourceConstraint = "'outcome','completed','timed_completed','meeting','git','feishu_doc','feishu_task','wecom','note','goal_progress','ai_summary','app_usage','reading','habit','reflection','private_chat','attachment','credential','ai_codex','ai_claude','ai_cursor','ai_chatgpt','ai_gemini','ai_dsh','ai_antigravity','ai_magpie','ai_other'";
const ruleFields = `source TEXT NOT NULL CHECK(source IN (${sourceConstraint})),
  audience TEXT NOT NULL CHECK(audience IN ('personal','work')),
  permission TEXT NOT NULL CHECK(permission IN ('auto_select','confirm_each_time','deny')),
  updated_at TEXT NOT NULL`;

/** The three authorization tables deliberately have no payload/title/body columns.
 * The migration ledger provides idempotence. An unexpected unversioned table
 * with the same name is a conflict, not permission to use an unknown schema. */
export const MATERIAL_POLICY_SCHEMA = [
  `CREATE TABLE material_policy_revisions (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL CHECK(revision >= 0)
  );`,
  `CREATE TABLE material_source_policies (
    workspace_id TEXT NOT NULL REFERENCES material_policy_revisions(workspace_id) ON DELETE CASCADE,
    ${ruleFields},
    PRIMARY KEY (workspace_id, source, audience)
  );`,
  `CREATE TABLE material_permission_overrides (
    workspace_id TEXT NOT NULL REFERENCES material_policy_revisions(workspace_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL CHECK(length(source_id) BETWEEN 1 AND 256),
    ${ruleFields},
    PRIMARY KEY (workspace_id, source, audience, source_id)
  );`,
  // Stores bounded safe projections only; no conversation body or tool output.
  `CREATE TABLE ai_work_summary_cache (
    workspace_id TEXT NOT NULL,
    summary_key TEXT NOT NULL,
    source_digest TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, summary_key)
  );`,
  `CREATE INDEX idx_ai_work_summary_cache_updated ON ai_work_summary_cache(workspace_id, updated_at);`
];
