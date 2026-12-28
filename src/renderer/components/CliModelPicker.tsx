import { useEffect, useState } from 'react';
import { ReasoningEffortPicker } from './ReasoningEffortPicker';
import type { AiModelOption, CliToolKind, ReasoningEffort } from '@shared/types';
import { api, failure, ipc, Field } from './ui';

type ReasoningProps = { effort?: ReasoningEffort | ''; onEffortChange?: (effort: ReasoningEffort | '') => void };
function ClaudeModelCatalog({ value, onChange, effort, onEffortChange }: { value: string; onChange: (model: string) => void } & ReasoningProps) {
  const [models, setModels] = useState<AiModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setModels([]);
    setError('');
    void (async () => {
      try {
        const options = await ipc(api.ai.listClaudeModels());
        if (current) setModels(options);
      } catch (e) {
        if (current) setError(failure(e));
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => { current = false; };
  }, [revision]);

  return (
    <div className="stack">
      <div className="row end">
        <label>
          Claude Code · Magpie 可选模型
          <select value={value} disabled={loading || models.length === 0} onChange={(e) => onChange(e.target.value)}>
            <option value="">沿用 Claude Code 默认模型</option>
            {value && !models.some(m => m.id === value) && <option value={value}>{value}（当前配置）</option>}
            {models.map(m => <option key={m.id} value={m.id}>{m.name === m.id ? m.id : `${m.name} (${m.id})`}</option>)}
          </select>
        </label>
        <button type="button" disabled={loading} onClick={() => setRevision(r => r + 1)}>刷新 Magpie 模型列表</button>
      </div>
      {onEffortChange && <ReasoningEffortPicker model={value} models={models} value={effort ?? ''} onChange={onEffortChange} disabled={loading}/>}
      <small role="status">
        {loading ? '正在读取 Magpie 的 Claude Code 模型列表…' : error ? `读取失败：${error}。当前模型配置已保留，可手动填写。` : `已读取 ${models.length} 个模型；使用该列表的模型前请确认 Claude Code 已连接 Magpie。`}
      </small>
    </div>
  );
}

export function CliModelPicker({ tool, value, onChange, effort, onEffortChange }: {
  tool: CliToolKind;
  value: string;
  onChange: (model: string) => void;
} & ReasoningProps) {
  if (tool === 'dsh') return <small>DeepSeek Harness 暂沿用本机 CLI 默认模型。</small>;
  return (
    <div className="stack">
      {tool === 'claude' && <ClaudeModelCatalog value={value} onChange={onChange} effort={effort} onEffortChange={onEffortChange}/>}
      <Field label="模型 ID（可选）" value={value} set={onChange}
        hint={tool === 'claude' ? '例如 my-claude/glm-5.4 或 sonnet' : '填写当前 Codex 配置支持的模型 ID'}/>
      <small>留空沿用本机默认模型。保存档案后只为 DailyPulse 的单次 CLI 调用指定模型，不修改全局配置。</small>
    </div>
  );
}
