import { useState } from 'react';
import type { WorkdeskTrashItem, WorkdeskTrashRef } from '@shared/types/workdesk';
import { formatWorkdeskDateTime } from '../lib/workdesk-tasks';
import { useWorkdeskRequestIds, useWorkdeskRevision, workdeskEmptySha } from '../lib/workdesk-task-client';
import { DetailDialog } from './DetailDialog';
import { Action, api, ipc, notify, useRead, useSpace } from './ui';
import '../styles/workdesk-tasks.css';

export function WorkdeskTrash({ canWriteTasks, onChanged }: { canWriteTasks: boolean; onChanged: () => void }) {
  const { vault, storageMode, refresh } = useSpace();
  const [attempt, retry] = useState(0);
  const [confirmPurge, setConfirmPurge] = useState<WorkdeskTrashItem | null>(null);
  const revision = useWorkdeskRevision();
  const req = useWorkdeskRequestIds();
  const items = useRead(() => api.workdesk.listTrash(), [vault.vaultPath, storageMode, revision, attempt]);
  async function mutate(item: WorkdeskTrashItem, op: 'restoreTrash' | 'purgeTrash') {
    if (item.kind === 'record') {
      const ref: WorkdeskTrashRef = { kind: 'record', id: item.record.id, revision: item.record.revision };
      await ipc<unknown>(api.workdesk[op](ref));
    } else {
      if (!canWriteTasks) return;
      const file = await ipc(api.markdown.readRawFile('Plans/roadmap.md'));
      const expectedSha256 = file?.sha256 ?? workdeskEmptySha;
      await req(op + ':' + item.task.planId + ':' + expectedSha256, requestId =>
        ipc<unknown>(api.workdesk[op]({ kind: 'task', id: item.task.planId, requestId, expectedSha256 })));
    }
    if (op === 'purgeTrash') setConfirmPurge(null);
    notify(op === 'restoreTrash' ? '已恢复，请检查跟进提醒是否需要重新安排' : '已永久删除');
    retry(n => n + 1);
    refresh();
    onChanged();
  }
  return <section className="workdesk-task-form" aria-label="回收站">
    <div className="row"><h2 className="grow">回收站</h2><button type="button" onClick={() => retry(n => n + 1)}>刷新</button></div>
    <p className="workdesk-task-muted">删除的记录与任务在此保留 30 天；永久删除不可撤销。</p>
    {!items ? <small role="status">正在读取回收站…</small> : !items.length && <small>回收站为空。</small>}
    {items?.map(item => {
      const row = item.kind === 'task' ? item.task : item.record;
      const key = item.kind === 'task' ? item.task.planId : item.record.id;
      const title = item.kind === 'task' ? item.task.title : item.record.content.trim().split(/\r?\n/)[0].slice(0, 120);
      const locked = item.kind === 'task' && !canWriteTasks;
      return <article className="entry workdesk-trash-row" key={item.kind + ':' + key}>
        <div>
          <strong>{title || '未命名记录'}</strong>
          <div className="workdesk-task-muted">{item.kind === 'task' ? '任务 · ' + item.task.group : '原始记录'}</div>
          <small>{row.deletedAt ? '删除于 ' + formatWorkdeskDateTime(row.deletedAt) : ''}{row.expiresAt ? ' · 清理于 ' + formatWorkdeskDateTime(row.expiresAt) : ''}</small>
        </div>
        <div className="row">
          <Action disabled={locked} run={() => mutate(item, 'restoreTrash')}>恢复</Action>
          <button type="button" disabled={locked} onClick={() => setConfirmPurge(item)}>永久删除</button>
        </div>
        {locked && <small>此存储模式下不可恢复或删除本地任务，请切换到原本地知识库。</small>}
      </article>;
    })}
    {confirmPurge && <DetailDialog title="确认永久删除" close={() => setConfirmPurge(null)}>
      <p>永久删除这条{confirmPurge.kind === 'task' ? '任务' : '记录'}后无法恢复。</p>
      <div className="row">
        <button type="button" onClick={() => setConfirmPurge(null)}>取消</button>
        <Action className="danger" run={() => mutate(confirmPurge, 'purgeTrash')}>确认永久删除</Action>
      </div>
    </DetailDialog>}
  </section>;
}
