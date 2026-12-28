import { useEffect, useState } from 'react';
import { ReasoningEffortPicker } from './ReasoningEffortPicker';
import type { AiModelOption, ReasoningEffort } from '@shared/types';
import { api, failure, ipc } from './ui';

export function MagpieFallbackModelPicker({
  profileId, value, onChange, effort, onEffortChange, disabled
}: {
  profileId: string;
  value: string;
  onChange: (model: string) => void;
  effort?: ReasoningEffort | '';
  onEffortChange?: (effort: ReasoningEffort | '') => void;
  disabled?: boolean;
}) {
  const [models, setModels] = useState<AiModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setModels([]);
    setError('');
    const load = async () => {
      try {
        const options = await ipc(api.ai.listProfileModels(profileId));
        if (!current) return;
        setModels(Array.from(new Map(options.map((m) => [m.id, m])).values()));
      } catch (e) {
        if (current) setError(failure(e));
      } finally {
        if (current) setLoading(false);
      }
    };
    void load();
    return () => { current = false; };
  }, [profileId, revision]);

  return (
    <div className="stack">
      <div className="row end">
        <label>
          备用 Magpie 模型
          <select value={value} disabled={disabled || loading || !models.length}
            onChange={(e) => onChange(e.target.value)}>
            <option value="" disabled>请选择备用模型</option>
            {value && !models.some((m) => m.id === value) && (
              <option value={value}>{value}（当前配置，未出现在列表中）</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.name === m.id ? m.id : `${m.name} (${m.id})`}</option>
            ))}
          </select>
        </label>
        <button type="button" disabled={disabled || loading}
          onClick={() => setRevision((r) => r + 1)}>刷新模型列表</button>
      </div>
      {onEffortChange && <ReasoningEffortPicker model={value} models={models} value={effort ?? ''} onChange={onEffortChange} disabled={disabled || loading}/>}
      <small role="status">
        {loading ? '正在读取 Magpie 模型列表…' : (error ? `读取 Magpie 模型列表失败：${error}。当前配置已保留。` : models.length ? `已获取 ${models.length} 个模型；保存兜底设置后生效。` : 'Magpie 暂无可用模型，请检查网关后刷新。')}
      </small>
    </div>
  );
}
