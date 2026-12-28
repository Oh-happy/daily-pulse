import { useEffect, useState } from 'react';
import type { WorkdeskCandidate, WorkdeskCandidateSource } from '@shared/types/workdesk';
import { DetailDialog } from './DetailDialog';
import { api, failure, ipc, stamp } from './ui';
import '../styles/workdesk-candidates.css';

export function candidateSourceLabel(source: string) {
  return source === 'manual' ? '手动记录' : source.startsWith('ai_sessions:') ? 'AI 会话 · ' + source.slice('ai_sessions:'.length) : source;
}

/** Render only after the user asks to see this particular candidate's bound source. */
export function WorkdeskCandidateSourceContent({ candidate }: { candidate: WorkdeskCandidate }) {
  const [data, setData] = useState<WorkdeskCandidateSource>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError('');
    if (!api.workdesk.getCandidateSource) {
      setError('当前版本暂无候选来源查看接口。');
      return;
    }
    void ipc(api.workdesk.getCandidateSource({ id: candidate.id, revision: candidate.revision })).then(source => {
      if (active) setData(source);
    }).catch(e => {
      if (active) setError(failure(e));
    });
    return () => { active = false; };
  }, [candidate.id, candidate.revision, retry]);
  return <div className="workdesk-candidate-source">
    <small>{candidateSourceLabel(candidate.source)} · 采集日期 {candidate.date}</small>
    <p>{candidate.title}</p>
    {error ? <div role="alert" className="notice warn">{error} <button type="button" onClick={() => setRetry(n => n+1)}>重试</button></div> :
      !data ? <p role="status">读取本机来源…</p> :
        data.kind === 'unavailable' ? <p role="status" className="notice warn">{data.message} 不会发起重新采集。</p> :
          data.kind === 'record' ? data.record.state === 'trash' ?
            <p role="status">原文已移入回收站，可通过「回收站」恢复。</p> : <>
              <h3>原始手动记录</h3>
              <small>{stamp(data.record.createdAt)} · {data.record.state === 'archived' ? '已归档' : '待整理'}</small>
              <pre>{data.record.content}</pre>
            </> : <>
              <h3>已保存的用户请求片段</h3>
              <small>仅显示与该日期、来源及会话 ID 对应的已存用户请求片段（脱敏、可能截断），不是完整会话，不触发重新采集或 AI 调用。</small>
              <small>会话 ID：{data.sourceId}</small>
              <pre>{data.excerpt || '当前快照没有保存片段正文。'}</pre>
            </>}
  </div>;
}

export function WorkdeskCandidateSourceDialog({ candidate, close }: { candidate: WorkdeskCandidate; close: () => void }) {
  return <DetailDialog title="候选来源" close={close}>
    <WorkdeskCandidateSourceContent candidate={candidate} />
  </DetailDialog>;
}
