import {
  isMaterialAudience, isMaterialPermission, isMaterialPolicySource, isMaterialPolicyItemId, isMaterialSourceId,
  MATERIAL_POLICY_DEFINITIONS, materialPermissionKey, materialPolicyDefaults,
  type MaterialAudience, type MaterialPermission, type MaterialPolicyChange, type MaterialPolicyResetInput,
  type MaterialPolicySnapshot, type MaterialPolicySource
} from '@shared/material-policy';
import { AppError, ERROR_CODES } from '@shared/types';
import type { DailyPulseDatabase } from '../database';

const invalid = (message: string) => new AppError(ERROR_CODES.INVALID_INPUT, message);
const conflict = () => invalid('素材授权已更新，请刷新当前工作区的设置后重试。');

function workspaceOk(value: unknown): value is string {
  return isMaterialSourceId(value) && value.length <= 128;
}
function revisionOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid('素材授权参数无效。');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw invalid('素材授权含未知字段。');
}

function scope(value: Record<string, unknown>, currentWorkspaceId: string): MaterialPolicyResetInput {
  const { workspaceId, expectedRevision } = value;
  if (!workspaceOk(workspaceId) || !revisionOk(expectedRevision)) throw invalid('素材授权工作区或版本无效。');
  // The renderer can present a stale workspace token but cannot select a different workspace.
  if (workspaceId !== currentWorkspaceId) throw invalid('工作区已切换，请重新打开素材授权。');
  return { workspaceId, expectedRevision };
}

const changeKeys = ['source','audience','sourceId','permission'] as const;
function rule(value: Record<string, unknown>): MaterialPolicyChange {
  const { source, audience, sourceId, permission } = value;
  if (!isMaterialPolicySource(source) || !isMaterialAudience(audience) ||
      (sourceId !== undefined && !isMaterialPolicyItemId(source, sourceId)) ||
      (permission !== null && !isMaterialPermission(permission))) throw invalid('素材来源、用途或授权模式无效。');
  if (MATERIAL_POLICY_DEFINITIONS[source].locked[audience] && permission !== 'deny' && permission !== null) {
    throw invalid('该素材用途受系统隐私规则保护，不能解除禁止。');
  }
  return { source, audience, ...(sourceId !== undefined ? { sourceId } : {}), permission };
}
type MaterialPolicyBatch = MaterialPolicyResetInput & { changes: MaterialPolicyChange[] };
export function parseMaterialPolicyUpdate(raw: unknown, currentWorkspaceId: string): MaterialPolicyBatch {
  const value = object(raw);
  const location = scope(value, currentWorkspaceId);
  if (Object.hasOwn(value, 'changes')) {
    keys(value, ['workspaceId','expectedRevision','changes']);
    if (!Array.isArray(value.changes) || !value.changes.length || value.changes.length > 100) {
      throw invalid('一次最多修改 100 条素材授权。');
    }
    const changes = Array.from(value.changes, change => {
      const parsed = object(change);
      keys(parsed, changeKeys);
      return rule(parsed);
    });
    const unique = new Set(changes.map(change => materialPermissionKey(change.source, change.audience, change.sourceId)));
    if (unique.size !== changes.length) throw invalid('批次中存在重复的素材授权。');
    return { ...location, changes };
  }
  keys(value, ['workspaceId','expectedRevision', ...changeKeys]);
  return { ...location, changes: [rule(value)] };
}

export function parseMaterialPolicyReset(raw: unknown, currentWorkspaceId: string): MaterialPolicyResetInput {
  const value = object(raw);
  keys(value, ['workspaceId','expectedRevision']);
  return scope(value, currentWorkspaceId);
}

interface PolicyRow {
  row_kind: number;
  revision: number | null;
  source: MaterialPolicySource | null;
  audience: MaterialAudience | null;
  source_id: string | null;
  permission: MaterialPermission | null;
}

/** Local SQLite policy repository. No material text or target workspace comes from IPC. */
export class MaterialPolicyRepository {
  constructor(private readonly db: DailyPulseDatabase, private readonly now: () => Date = () => new Date()) {}

  get(workspaceId: string): MaterialPolicySnapshot {
    if (!workspaceOk(workspaceId)) throw invalid('素材授权工作区无效。');
    const snapshot = materialPolicyDefaults(workspaceId);
    // A single read statement gives revision and rows from the same native SQLite snapshot.
    const rows = this.db.all<PolicyRow>(
      `SELECT 0 row_kind, revision, NULL source, NULL audience, NULL source_id, NULL permission
         FROM material_policy_revisions WHERE workspace_id=?
       UNION ALL SELECT 1, NULL, source, audience, NULL, permission
         FROM material_source_policies WHERE workspace_id=?
       UNION ALL SELECT 2, NULL, source, audience, source_id, permission
         FROM material_permission_overrides WHERE workspace_id=?
       ORDER BY row_kind, source, audience, source_id`, [workspaceId, workspaceId, workspaceId]);
    for (const row of rows) {
      if (row.row_kind === 0) {
        if (!revisionOk(row.revision)) throw invalid('素材授权版本异常，请检查本地数据。');
        snapshot.revision = row.revision;
        continue;
      }
      if (!isMaterialPolicySource(row.source) || !isMaterialAudience(row.audience) ||
          !isMaterialPermission(row.permission)) throw invalid('素材授权配置异常，请检查本地数据。');
      if (MATERIAL_POLICY_DEFINITIONS[row.source].locked[row.audience]) continue;
      if (row.row_kind === 1) snapshot.sources[row.source][row.audience] = row.permission;
      else {
        if (row.row_kind !== 2 || !isMaterialPolicyItemId(row.source, row.source_id)) throw invalid('单条素材授权标识异常。');
        snapshot.overrides.push({ source: row.source, audience: row.audience, sourceId: row.source_id, permission: row.permission });
      }
    }
    return snapshot;
  }

  async update(currentWorkspaceId: string, raw: unknown): Promise<MaterialPolicySnapshot> {
    const { expectedRevision, changes } = parseMaterialPolicyUpdate(raw, currentWorkspaceId);
    const saved = this.db.transaction(() => {
      this.advanceRevision(currentWorkspaceId, expectedRevision);
      const time = this.now().toISOString();
      for (const change of changes) this.saveChange(currentWorkspaceId, change, time);
      return this.get(currentWorkspaceId);
    });
    await this.db.persist();
    return saved;
  }

  async reset(currentWorkspaceId: string, raw: unknown): Promise<MaterialPolicySnapshot> {
    const { expectedRevision } = parseMaterialPolicyReset(raw, currentWorkspaceId);
    const saved = this.db.transaction(() => {
      // Keep and increment the revision to prevent an old revision-0 tab from
      // restoring stale settings after a reset (ABA).
      this.advanceRevision(currentWorkspaceId, expectedRevision);
      this.db.run('DELETE FROM material_source_policies WHERE workspace_id=?', [currentWorkspaceId]);
      this.db.run('DELETE FROM material_permission_overrides WHERE workspace_id=?', [currentWorkspaceId]);
      return this.get(currentWorkspaceId);
    });
    await this.db.persist();
    return saved;
  }

  private advanceRevision(workspaceId: string, expectedRevision: number): void {
    if (expectedRevision >= Number.MAX_SAFE_INTEGER - 1) throw invalid('素材授权版本已达上限。');
    this.db.run('INSERT INTO material_policy_revisions(workspace_id,revision) VALUES(?,0) ON CONFLICT(workspace_id) DO NOTHING', [workspaceId]);
    this.db.run('UPDATE material_policy_revisions SET revision=revision+1 WHERE workspace_id=? AND revision=?',
      [workspaceId, expectedRevision]);
    if (this.db.get<{ updated: number }>('SELECT changes() AS updated')?.updated !== 1) throw conflict();
  }

  private saveChange(workspaceId: string, { source, audience, sourceId, permission }: MaterialPolicyChange, time: string): void {
    if (sourceId !== undefined) {
      if (permission === null) this.db.run(
        'DELETE FROM material_permission_overrides WHERE workspace_id=? AND source=? AND audience=? AND source_id=?',
        [workspaceId, source, audience, sourceId]);
      else this.db.run(
        `INSERT INTO material_permission_overrides(workspace_id,source,audience,source_id,permission,updated_at)
         VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,source,audience,source_id)
         DO UPDATE SET permission=excluded.permission, updated_at=excluded.updated_at`,
        [workspaceId, source, audience, sourceId, permission, time]);
    } else if (permission === null) this.db.run(
      'DELETE FROM material_source_policies WHERE workspace_id=? AND source=? AND audience=?', [workspaceId, source, audience]);
    else this.db.run(
      `INSERT INTO material_source_policies(workspace_id,source,audience,permission,updated_at)
       VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,source,audience)
       DO UPDATE SET permission=excluded.permission, updated_at=excluded.updated_at`,
      [workspaceId, source, audience, permission, time]);
  }
}
