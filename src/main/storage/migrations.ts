import { WORKDESK_CLARIFY_SCHEMA_VERSION, WORKDESK_CLARIFY_SCHEMA } from './workdesk-migration';
import type { DailyPulseDatabase } from './database';
import { MATERIAL_POLICY_SCHEMA, MATERIAL_POLICY_SCHEMA_VERSION } from './material-policy-migration';
import { WORKDESK_SCHEMA_VERSION, WORKDESK_SCHEMA, WORKDESK_EVENTS_SCHEMA_VERSION, WORKDESK_EVENTS_SCHEMA } from './workdesk-migration';

export interface DatabaseMigration {
  version: number;
  name: string;
  statements: string[];
}

export const MESSAGE_IMPORT_SCHEMA_VERSION = 7;

export const MIGRATIONS: DatabaseMigration[] = [
  {
    version: 1,
    name: 'v1_initial_schema',
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS secrets (
        secret_key TEXT PRIMARY KEY,
        encrypted_base64 TEXT NOT NULL,
        encryption_mode TEXT NOT NULL CHECK(encryption_mode IN ('safe_storage', 'plain_fallback_test')),
        updated_at TEXT NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS quick_notes (
        id TEXT PRIMARY KEY,
        note_date TEXT NOT NULL,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'memo',
        tags_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_quick_notes_date ON quick_notes(note_date);`,
      `CREATE TABLE IF NOT EXISTS scheduled_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        job_type TEXT NOT NULL CHECK(job_type IN ('daily_summary', 'monthly_summary', 'collect_only')),
        cron_expr TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'local',
        enabled INTEGER NOT NULL DEFAULT 1,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        catch_up_policy TEXT NOT NULL DEFAULT 'run_latest' CHECK(catch_up_policy IN ('run_latest', 'skip')),
        catch_up_window_hours INTEGER NOT NULL DEFAULT 48,
        payload_json TEXT NOT NULL DEFAULT '{}',
        last_scheduled_period TEXT,
        last_run_at TEXT,
        last_status TEXT CHECK(last_status IN ('idle', 'running', 'success', 'failed', 'skipped')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`,
      `CREATE TABLE IF NOT EXISTS job_runs (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        trigger_type TEXT NOT NULL CHECK(trigger_type IN ('scheduled', 'catch_up', 'manual', 'retry')),
        period_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('running', 'success', 'failed', 'cancelled')),
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_ms INTEGER,
        summary_text TEXT,
        detail_json TEXT NOT NULL DEFAULT '{}',
        error_message TEXT,
        error_stack TEXT,
        retry_of_run_id TEXT,
        FOREIGN KEY (job_id) REFERENCES scheduled_jobs(id) ON DELETE CASCADE
      );`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_id, started_at DESC);`,
      `CREATE INDEX IF NOT EXISTS idx_job_runs_period ON job_runs(job_id, period_key);`,
      `CREATE TABLE IF NOT EXISTS app_activity_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        activity_date TEXT NOT NULL,
        hour_bucket INTEGER NOT NULL,
        app_id TEXT NOT NULL,
        app_name TEXT NOT NULL,
        window_title TEXT NOT NULL DEFAULT '',
        duration_sec INTEGER NOT NULL DEFAULT 0,
        sample_count INTEGER NOT NULL DEFAULT 0,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        UNIQUE(activity_date, hour_bucket, app_id, window_title)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_app_activity_date ON app_activity_samples(activity_date);`,
      `CREATE TABLE IF NOT EXISTS collector_snapshots (
        id TEXT PRIMARY KEY,
        collector_id TEXT NOT NULL,
        target_date TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('success', 'partial', 'failed', 'skipped')),
        item_count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        error_message TEXT,
        collected_at TEXT NOT NULL,
        UNIQUE(collector_id, target_date)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_collector_snapshots_date ON collector_snapshots(target_date);`,
      `CREATE TABLE IF NOT EXISTS summary_records (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('daily', 'monthly')),
        period_key TEXT NOT NULL,
        file_path TEXT NOT NULL,
        provider_used TEXT NOT NULL,
        model_used TEXT NOT NULL,
        token_usage_json TEXT,
        source_stats_json TEXT NOT NULL DEFAULT '{}',
        generated_at TEXT NOT NULL,
        UNIQUE(kind, period_key)
      );`,
      `CREATE TABLE IF NOT EXISTS growth_milestones (
        id TEXT PRIMARY KEY,
        period_key TEXT NOT NULL,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        evidence TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'dismissed')),
        adopted_at TEXT,
        created_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_growth_milestones_period ON growth_milestones(period_key);`
    ]
  },
  {
    version: 2,
    name: 'v2_wechat_imports',
    statements: [
      `CREATE TABLE IF NOT EXISTS wechat_imports (
        id TEXT PRIMARY KEY,
        import_date TEXT NOT NULL,
        source_type TEXT NOT NULL CHECK(source_type IN ('paste', 'file_drop')),
        source_name TEXT NOT NULL DEFAULT '',
        chat_name TEXT NOT NULL DEFAULT '未命名会话',
        message_count INTEGER NOT NULL DEFAULT 0,
        participants_json TEXT NOT NULL DEFAULT '[]',
        messages_json TEXT NOT NULL DEFAULT '[]',
        summary_preview TEXT NOT NULL DEFAULT '',
        content_sha256 TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS idx_wechat_imports_date ON wechat_imports(import_date);`,
      `CREATE INDEX IF NOT EXISTS idx_wechat_imports_date_sha ON wechat_imports(import_date, content_sha256);`
    ]
  },
  {
    version: 3,
    name: 'v3_feishu_doc_mappings',
    statements: [
      `CREATE TABLE IF NOT EXISTS feishu_doc_mappings (
        id TEXT PRIMARY KEY,
        period_type TEXT NOT NULL CHECK(period_type IN ('daily', 'monthly')),
        period_key TEXT NOT NULL,
        document_id TEXT NOT NULL,
        document_url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        container_type TEXT NOT NULL DEFAULT 'folder' CHECK(container_type IN ('folder', 'wiki')),
        container_token TEXT NOT NULL DEFAULT '',
        wiki_node_token TEXT,
        last_revision_id INTEGER NOT NULL DEFAULT 1,
        last_ai_sha256 TEXT,
        last_user_sha256 TEXT,
        last_synced_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(period_type, period_key)
      );`,
      `CREATE INDEX IF NOT EXISTS idx_feishu_doc_mappings_type_key
        ON feishu_doc_mappings(period_type, period_key);`
    ]
  },
  {
    version: 4,
    name: 'v4_mobile_devices',
    statements: [
      `CREATE TABLE IF NOT EXISTS mobile_devices (
        id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        last_ip TEXT,
        revoked_at TEXT
      );`,
      'CREATE INDEX IF NOT EXISTS idx_mobile_devices_token_hash ON mobile_devices(token_hash);',
      'CREATE INDEX IF NOT EXISTS idx_mobile_devices_revoked ON mobile_devices(revoked_at);'
    ]
  },
  { version: WORKDESK_SCHEMA_VERSION, name: 'v5_workdesk_local', statements: WORKDESK_SCHEMA },
  { version: WORKDESK_EVENTS_SCHEMA_VERSION, name: 'v6_workdesk_agenda', statements: WORKDESK_EVENTS_SCHEMA },
  { version: MESSAGE_IMPORT_SCHEMA_VERSION, name: 'v7_message_import_platform', statements: [
    "ALTER TABLE wechat_imports ADD COLUMN platform TEXT NOT NULL DEFAULT 'wechat' CHECK(platform IN ('wechat','wecom','feishu','dingtalk','qq','slack','teams','email','other','unknown'));",
    "CREATE INDEX IF NOT EXISTS idx_message_imports_platform_date_sha ON wechat_imports(platform, import_date, content_sha256);"
  ] },
  { version: MATERIAL_POLICY_SCHEMA_VERSION, name: 'v8_material_policy', statements: MATERIAL_POLICY_SCHEMA },
  { version: WORKDESK_CLARIFY_SCHEMA_VERSION, name: 'v9_workdesk_clarify', statements: WORKDESK_CLARIFY_SCHEMA }
];

export const CURRENT_SCHEMA_VERSION = MIGRATIONS.reduce((max, migration) => Math.max(max, migration.version), 0);

export function runMigrations(db: DailyPulseDatabase): boolean {
  db.execRaw(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );`);

  const appliedRows = db.all<{ version: number }>('SELECT version FROM schema_migrations');
  const appliedVersions = new Set(appliedRows.map((row) => row.version));

  let appliedAny = false;
  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    db.transaction(() => {
      for (const stmt of migration.statements) {
        db.execRaw(stmt);
      }
      db.execRaw(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        [migration.version, migration.name, new Date().toISOString()]
      );
    });
    appliedAny = true;
  }

  return appliedAny;
}
