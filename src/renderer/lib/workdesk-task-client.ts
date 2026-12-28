import { useEffect, useRef, useState } from 'react';
import type { WorkdeskTaskMeta, WorkdeskTaskRef, WorkdeskTaskUpdateInput } from '@shared/types/workdesk';
import { api, ipc, useRead, useSpace } from '../components/ui';
import type { RoadmapTask } from './roadmap';

export const workdeskEmptySha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

export function useWorkdeskRevision() {
  const [revision, bump] = useState(0);
  useEffect(() => api.workdesk?.onChanged?.(() => bump(value => value + 1)), []);
  return revision;
}

export function useWorkdeskTaskState() {
  const space = useSpace();
  const revision = useWorkdeskRevision();
  const deps = [space?.version, space?.vault?.vaultPath, space?.storageMode, revision];
  const status = useRead(() => api.workdesk?.status() ?? Promise.resolve({
    ok: true as const, data: { canWriteTasks: false }
  }), deps);
  const meta = useRead<WorkdeskTaskMeta[]>(() => api.workdesk?.listTaskMeta() ??
    Promise.resolve({ ok: true as const, data: [] }), deps);
  return { status, meta: meta ?? [], revision };
}

/** Keep an ID on retry of an identical operation, not on a new user action. */
export function useWorkdeskRequestIds() {
  const pending = useRef(new Map<string, string>());
  return async <T,>(key: string, run: (requestId: string) => Promise<T>): Promise<T> => {
    if (pending.current.size >= 256 && !pending.current.has(key)) {
      pending.current.delete(pending.current.keys().next().value!);
    }
    const requestId = pending.current.get(key) ?? crypto.randomUUID();
    pending.current.set(key, requestId);
    const result = await run(requestId);
    pending.current.delete(key);
    return result;
  };
}

export function workdeskTaskRef(item: RoadmapTask, sha: string, revision?: number): Omit<WorkdeskTaskRef, 'requestId'> {
  if (sha.length !== 64) throw new Error('任务版本不可确认，请重新读取后再试');
  return {
    expectedSha256: sha,
    ...(item.planId ? { planId: item.planId } : { index: item.index }),
    ...(revision !== undefined ? { revision } : {})
  };
}

export function useWorkdeskTaskActions() {
  const run = useWorkdeskRequestIds();
  const { refresh } = useSpace() ?? {};
  return {
    update(item: RoadmapTask, sha: string, revision: number | undefined,
      patch: Omit<WorkdeskTaskUpdateInput, keyof WorkdeskTaskRef>) {
      const input = { ...workdeskTaskRef(item, sha, revision), ...patch };
      return run('update:' + JSON.stringify(input), async requestId => {
        const result = await ipc(api.workdesk.updateTask({ ...input, requestId }));
        refresh?.();
        return result;
      });
    },
    trash(item: RoadmapTask, sha: string, revision?: number) {
      const input = workdeskTaskRef(item, sha, revision);
      return run('trash:' + JSON.stringify(input), async requestId => {
        const result = await ipc(api.workdesk.trashTask({ ...input, requestId }));
        refresh?.();
        return result;
      });
    }
  };
}
