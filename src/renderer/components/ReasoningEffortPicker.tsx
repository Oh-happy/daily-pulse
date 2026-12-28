import type { AiModelOption, ReasoningEffort } from '@shared/types';

const labels: Record<ReasoningEffort, string> = {
  none: '无推理 (none)', minimal: '最低 (minimal)', low: '低 (low)', medium: '中 (medium)',
  high: '高 (high)', xhigh: '超高 (xhigh)', max: '最大 (max)', ultra: '极高 (ultra)', persistent: '持续 (persistent)'
};

export function ReasoningEffortPicker({ model, models, value, onChange, disabled }: {
  model: string;
  models: AiModelOption[];
  value: ReasoningEffort | '';
  onChange: (effort: ReasoningEffort | '') => void;
  disabled?: boolean;
}) {
  const supported = models.find(m => m.id === model)?.reasoningEfforts ?? [];
  const stale = !!value && !supported.includes(value);
  return <label>
    推理强度
    <select value={value} disabled={disabled || (!value && !supported.length)}
      onChange={e => onChange(e.target.value as ReasoningEffort | '')}>
      <option value="">模型默认（不指定）</option>
      {stale && <option value={value}>{labels[value] || value}（当前目录未确认，建议重新选择）</option>}
      {supported.map(e => <option key={e} value={e}>{labels[e]}</option>)}
    </select>
    {!supported.length && <small>此模型未声明可选推理强度，留空使用默认。</small>}
  </label>;
}
