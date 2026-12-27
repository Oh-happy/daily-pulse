import { AI_SERVICE_PRESETS } from '@shared/constants/ai-presets';
import type { AiModelProfile } from '@shared/types';

export function AiServicePresetPicker({ draft, onChange }: {
  draft: Extract<AiModelProfile, { provider: 'api' }>;
  onChange: (draft: Extract<AiModelProfile, { provider: 'api' }>) => void;
}) {
  const selected = AI_SERVICE_PRESETS.find((preset) =>
    preset.vendor === draft.api.vendor && preset.baseUrl === draft.api.baseUrl)?.id ?? '';
  return (
    <label>
      国内 / 主流服务商一键预设
      <select
        aria-label="国内 / 主流服务商一键预设"
        value={selected}
        onChange={(event) => {
          const preset = AI_SERVICE_PRESETS.find((item) => item.id === event.target.value);
          if (!preset) return;
          onChange({
            ...draft,
            api: {
              ...draft.api,
              vendor: preset.vendor,
              baseUrl: preset.baseUrl,
              model: preset.model,
            }
          });
        }}
      >
        <option value="">自定义服务商（保留当前配置）</option>
        {AI_SERVICE_PRESETS.map((preset) => <option value={preset.id} key={preset.id}>{preset.label}</option>)}
      </select>
      <small>选择后自动填入协议、Base URL 与推荐模型，仍可自由修改。</small>
    </label>
  );
}
