import { IPC_CHANNELS as C } from '@shared/ipc/channels';
import type {
  UpsertFeishuPlanInput,
  ListFeishuMilestonesFilter,
  ListFeishuPlansFilter
} from '@shared/types';
import { assertSafeFeishuToken as id, type FeishuWorkspaceService } from '../feishu';
import { isValidDailyPeriodKey, isValidMonthlyPeriodKey } from '../markdown';
import { requireInput } from './collector.ipc';
import { validateFeishuWorkspaceConfig } from './settings.ipc';
import { trackRegisteredChannel as track, wrapIpc } from './index';

function kind(k: unknown): asserts k is 'daily' | 'monthly' {
  requireInput(k === 'daily' || k === 'monthly');
}
function period(k: unknown, p: string): asserts k is 'daily' | 'monthly' {
  kind(k);
  requireInput(
    typeof p === 'string' && (k === 'daily' ? isValidDailyPeriodKey(p) : isValidMonthlyPeriodKey(p))
  );
}
function shape(raw: unknown, keys: string[]) {
  requireInput(
    raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      Object.keys(raw).every((k) => keys.includes(k))
  );
}
const statuses = ['待开始', '进行中', '已完成'];
const short = (s: unknown, n: number) => typeof s === 'string' && s.length <= n;
const draft = (raw: unknown) =>
  raw === undefined ? undefined : validateFeishuWorkspaceConfig(raw);
export function registerFeishuWorkspaceIpcHandlers(service: FeishuWorkspaceService, assertLocalVaultShareable?: (plan: UpsertFeishuPlanInput) => void) {
  wrapIpc(track(C.FEISHU_WORKSPACE_GET_STATUS), () => service.getStatus());
  wrapIpc(track(C.FEISHU_WORKSPACE_TEST_CONNECTION), (_, raw?: unknown) =>
    service.testConnection(draft(raw))
  );
  wrapIpc(track(C.FEISHU_WORKSPACE_INIT_BITABLE_TABLES), (_, raw?: unknown) =>
    service.initBitableTables(draft(raw))
  );
  wrapIpc(track(C.FEISHU_WORKSPACE_LIST_DOCS), (_, k: unknown) => {
    kind(k);
    return service.listDocs(k);
  });
  wrapIpc(track(C.FEISHU_WORKSPACE_READ_DOC), (_, k: unknown, p: string) => {
    period(k, p);
    return service.readDoc(k, p);
  });
  wrapIpc(
    track(C.FEISHU_WORKSPACE_SAVE_USER_ZONE),
    (_, k: unknown, p: string, s: string, r?: number) => {
      period(k, p);
      requireInput(short(s, 500000) && (r === undefined || (Number.isSafeInteger(r) && r > 0)));
      return service.saveUserZone(k, p, s, r);
    }
  );
  wrapIpc(track(C.FEISHU_WORKSPACE_LIST_PLANS), (_, f: ListFeishuPlansFilter = {}) => {
    shape(f, ['status', 'group']);
    requireInput(
      (f.status === undefined || statuses.includes(f.status)) &&
        (f.group === undefined || short(f.group, 64))
    );
    return service.tables().listPlans(f);
  });
  wrapIpc(track(C.FEISHU_WORKSPACE_UPSERT_PLAN), (_, p: UpsertFeishuPlanInput) => {
    shape(p, ['title', 'group', 'status', 'priority', 'period', 'notes', 'recordId', 'sourceId']);
    requireInput(
      short(p.title, 200) &&
        p.title.trim() &&
        short(p.group, 64) &&
        statuses.includes(p.status) &&
        (p.priority === undefined || ['高', '中', '低'].includes(p.priority)) &&
        (p.period === undefined || short(p.period, 64)) &&
        (p.notes === undefined || short(p.notes, 2000))
    );
    if (p.recordId !== undefined) id(p.recordId);
    if (p.sourceId !== undefined) id(p.sourceId);
    // Hybrid mirroring receives plain display text from the renderer; never rely on its filters.
    assertLocalVaultShareable?.(p);
    return service.tables().upsertPlan(p);
  });
  wrapIpc(track(C.FEISHU_WORKSPACE_DELETE_PLAN), (_, record: string) => {
    id(record);
    return service.tables().deletePlan(record);
  });
  wrapIpc(track(C.FEISHU_WORKSPACE_LIST_MILESTONES), (_, f: ListFeishuMilestonesFilter = {}) => {
    shape(f, ['periodKey', 'status']);
    requireInput(
      (f.status === undefined || ['已采纳', '待确认'].includes(f.status)) &&
        (f.periodKey === undefined ||
          (typeof f.periodKey === 'string' && isValidMonthlyPeriodKey(f.periodKey)))
    );
    return service.tables().listMilestones(f);
  });
}
