import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, ShieldCheck } from 'lucide-react';
import {
  MATERIAL_POLICY_SOURCES, MATERIAL_POLICY_DEFINITIONS, MATERIAL_PERMISSION_LABELS,
  isAiMaterialPolicySource, isAiMaterialProjectId, isAiMaterialSessionId,
  type MaterialAudience, type MaterialPermission, type MaterialPolicySnapshot, type MaterialPolicySource
} from '@shared/material-policy';
import { Action, api, failure, ipc, notify, useSpace } from './ui';
import '../styles/material-permissions.css';

const audiences = ['personal', 'work'] as const;
const audienceLabel = { personal: '个人复盘', work: '工作汇报' };
const permissions = ['auto_select', 'confirm_each_time', 'deny'] as const;
type SourceDraft = MaterialPolicySnapshot['sources'];

export function MaterialPermissions({ onChanged, onBack }: { onChanged?: () => void; onBack?: () => void }) {
  const { storageMode, vault } = useSpace();
  const workspace = JSON.stringify([storageMode, vault?.vaultPath]);
  return <MaterialPermissionEditor key={workspace} onChanged={onChanged} onBack={onBack} />;
}

function MaterialPermissionEditor({ onChanged, onBack }: { onChanged?: () => void; onBack?: () => void }) {
  const [state, setState] = useState<MaterialPolicySnapshot>();
  const [draft, setDraft] = useState<SourceDraft>();
  const [headsUp, setHeadsUp] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [showAi, setShowAi] = useState(false);
  const lock = useRef(false);
  const supportsPolicy = typeof api.workdesk?.getMaterialPolicy === 'function' && typeof api.workdesk?.updateMaterialPolicy === 'function' &&
    typeof api.workdesk?.resetMaterialPolicy === 'function';

  useEffect(() => {
    if (!supportsPolicy) return;
    let active = true;
    setLoading(true);
    setError('');
    ipc(api.workdesk.getMaterialPolicy()).then(next => {
      if (active) {
        setState(next);
        setDraft(next.sources);
      }
    }).catch(reason => { if (active) setError(failure(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [supportsPolicy, reload]);

  const changes = state && draft ? MATERIAL_POLICY_SOURCES.flatMap(source => audiences.flatMap(audience =>
    draft[source][audience] === state.sources[source][audience] ? [] :
      [{ source, audience, permission: draft[source][audience] }])) : [];
  const changeCount = changes.length;
  function patch(source: MaterialPolicySource, audience: MaterialAudience, permission: MaterialPermission) {
    setDraft(previous => previous && ({ ...previous, [source]: { ...previous[source], [audience]: permission } }));
    setHeadsUp('');
  }

  async function apply(method: (snapshot: MaterialPolicySnapshot) => Promise<MaterialPolicySnapshot>, message: string,
    preserveSourceDraft = false) {
    if (!state || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setHeadsUp('');
    try {
      const next = await method(state);
      if (next.workspaceId !== state.workspaceId) throw new Error('当前工作区已变化，请重新读取授权设置。');
      setState(next);
      if (!preserveSourceDraft) setDraft(next.sources);
      setHeadsUp(message);
      onChanged?.();
      notify(message);
    } catch (reason) {
      setError(failure(reason));
      // A revision conflict is never retried over a newer policy automatically.
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function back() {
    if (busy || !onBack) return;
    if (changeCount && !window.confirm('授权设置尚未保存。返回素材中心并放弃本页改动？')) return;
    onBack();
  }

  function sourceTable(draft: SourceDraft, ai: boolean) {
    return <div className="material-permission-table-wrap">
      <table className="material-permission-table" aria-label={ai ? 'AI 对话来源规则' : '其他素材来源规则'}>
        <thead><tr><th scope="col">素材来源</th><th scope="col">个人复盘</th><th scope="col">工作汇报</th></tr></thead>
        <tbody>{MATERIAL_POLICY_SOURCES.filter(source => ai === isAiMaterialPolicySource(source)).map(source => {
          const definition = MATERIAL_POLICY_DEFINITIONS[source];
          return <tr key={source}>
            <th scope="row"><span>{definition.label}</span><details><summary>来源说明</summary><small>{definition.description}</small></details></th>
            {audiences.map(audience => <td key={audience}>{definition.locked[audience] ?
              <span className="material-permission-locked" title="密码、密钥和凭证始终排除"><LockKeyhole size={14} aria-hidden="true" />安全排除</span> :
              <select aria-label={definition.label + ' · ' + audienceLabel[audience]} value={draft[source][audience]} disabled={busy}
                onChange={event => patch(source, audience, event.target.value as MaterialPermission)}>
                {permissions.map(permission => <option key={permission} value={permission}>{MATERIAL_PERMISSION_LABELS[permission]}</option>)}
              </select>}</td>)}
          </tr>;
        })}</tbody>
      </table>
    </div>;
  }

  return <section className="material-permissions" aria-label="素材授权管理" data-dirty={changeCount > 0}>
    <div className="material-permission-intro">
      <div className="row"><ShieldCheck size={18} aria-hidden="true" /><h3>素材授权管理</h3>
        {onBack && <button type="button" disabled={busy} onClick={back}>返回素材中心</button>}
      </div>
      <p>控制当前工作区的素材能否用于 AI 复盘和汇报。修改授权不会停止采集、删除本地记录或自动发送。</p>
      <ul>
        <li><b>允许（默认勾选）</b> 手动生成依然需要确认；启用的定时个人复盘可能使用默认勾选的素材。</li>
        <li><b>每次询问</b> 进入候选但不预选，定时任务不使用。</li>
        <li><b>禁止使用</b> 不进入对应用途的候选。本地原始记录保留。</li>
      </ul>
      <small>未接入的来源可以预设规则，但不会产生候选。授权不解除原始记录限制，也不会发送密码、密钥或凭证。</small>
    </div>
    {!supportsPolicy ? <p role="status">当前应用版本不支持素材授权，请重启至最新版本。</p> :
      loading ? <p role="status">正在读取当前工作区授权…</p> :
      !state || !draft ? <p role="alert">{error || '无法读取素材授权'} <button type="button" onClick={() => setReload(n => n + 1)}>重试</button></p> : <>
        <div className="material-permission-ai">
          <b>AI 对话授权</b>
          <p>只有已审核的安全摘要可进入候选；本表的来源不代表已接入或已采集。可在素材中心按项目或会话单独授权。</p>
          <button type="button" aria-expanded={showAi} onClick={() => setShowAi(value => !value)}>
            {showAi ? '收起 AI 来源规则' : '展开 AI 来源规则'}
          </button>
        </div>
        {showAi && sourceTable(draft, true)}
        {sourceTable(draft, false)}
        {!!state.overrides.length && <details className="material-permission-overrides">
          <summary>单条、会话及项目授权 · {state.overrides.length} 项</summary>
          <p>不在此处显示原始标题或内容。清除单条规则后，该记录重新按来源及原始可见性判断。</p>
          <ul>{state.overrides.map(rule => <li key={JSON.stringify([rule.source, rule.sourceId, rule.audience])}>
            <span>{MATERIAL_POLICY_DEFINITIONS[rule.source].label}{isAiMaterialProjectId(rule.sourceId) ? ' · 项目' : isAiMaterialSessionId(rule.sourceId) ? ' · 会话' : ''} · {audienceLabel[rule.audience]} · {MATERIAL_PERMISSION_LABELS[rule.permission]} <code title={rule.sourceId}>{rule.sourceId.slice(-8)}</code></span>
            <Action disabled={busy} run={() => {
              if (!window.confirm('清除此单条规则？之后将按对应来源规则判断。')) return;
              return apply(snapshot => ipc(api.workdesk.updateMaterialPolicy({
                workspaceId: snapshot.workspaceId, expectedRevision: snapshot.revision,
                source: rule.source, sourceId: rule.sourceId, audience: rule.audience, permission: null
              })), '已清除单条授权', true);
            }}>清除规则</Action>
          </li>)}</ul>
        </details>}
        {error && <p className="notice warn" role="alert">{error} <button type="button" disabled={busy} onClick={() => {
          if (!changeCount || window.confirm('重新读取将放弃未保存的授权修改。继续？')) setReload(n => n + 1);
        }}>重新读取</button></p>}
        {headsUp && <small role="status">{headsUp}</small>}
        <div className="row material-permission-footer">
          <small>{changeCount ? `${changeCount} 项更改未保存` : '授权更改只影响此工作区'}</small>
          <Action disabled={busy} run={() => {
            if (!window.confirm('恢复当前工作区的来源默认设置，并清除全部单条规则？本地记录不会删除。')) return;
            return apply(snapshot => ipc(api.workdesk.resetMaterialPolicy({
              workspaceId: snapshot.workspaceId, expectedRevision: snapshot.revision
            })), '已恢复素材授权默认设置');
          }}>恢复默认设置</Action>
          <Action className="primary" disabled={busy || !changeCount} run={() => apply(snapshot =>
            ipc(api.workdesk.updateMaterialPolicy({
              workspaceId: snapshot.workspaceId, expectedRevision: snapshot.revision, changes
            })), '已保存素材授权')}>保存设置</Action>
        </div>
      </>}
  </section>;
}
