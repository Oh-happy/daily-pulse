import type { AiSessionsCollectorConfig, CollectedItem, CollectDateRange, CollectorPlugin } from '@shared/types/collector';
import { CcSwitchReader } from '../../ai/cc-switch.reader';
import { formatLocalDate } from '../../storage/repositories/notes.repo';
import { dateRange, result } from '../registry';
import { readCcSwitchUsage } from './cc-switch-usage.source';
import { MagpieSource } from './magpie.source';
import { readLocal } from './local-logs.source';
import { AI_SESSION_DATE_EVIDENCE_VERSION } from './date-evidence';

export class AiSessionsCollector implements CollectorPlugin<AiSessionsCollectorConfig> {
  readonly id = 'ai_sessions';
  readonly displayName = 'AI 会话';
  readonly category = 'local';
  readonly description = 'Magpie、本地助手日志与 CC-Switch 用量';
  constructor(
    private magpie = new MagpieSource(),
    private ccSwitchReader = new CcSwitchReader()
  ) {}
  isEnabled(config: AiSessionsCollectorConfig) { return config.enabled; }

  async testConnection(config: AiSessionsCollectorConfig) {
    const output = await this.collect(dateRange(formatLocalDate()),
      { ...config, fetchTranscriptSnippets: false }, AbortSignal.timeout(25000));
    return {
      ok:
        output.items.length > 0 ||
        (!output.warnings.length && (config.useMagpie || Boolean(config.ccSwitchUsageEnabled))),
      message: output.warnings.join('；') || '发现记录 ' + output.items.length
    };
  }

  async collect(range: CollectDateRange, config: AiSessionsCollectorConfig, signal: AbortSignal) {
    const stats: Record<string, number | string> = {};
    const warnings: string[] = [];
    const items = new Map<string, CollectedItem>();
    if (config.useMagpie) {
      try {
        for (const item of await this.magpie.read(config, range, signal, warnings, stats))
          items.set(item.id, item);
      } catch {
        signal.throwIfAborted();
        warnings.push('Magpie 不可用或列表无效');
      }
    }
    if (config.enableLocalLogFallback) await readLocal(config, range, signal, warnings, items);
    if (config.ccSwitchUsageEnabled) {
      try {
        await readCcSwitchUsage(config, range, signal, warnings, stats, items, this.ccSwitchReader);
      } catch {
        signal.throwIfAborted();
        warnings.push('读取 CC-Switch 当日用量失败');
      }
    }
    return result(this.id, range, [...items.values()], { ...stats, count: items.size, dateEvidenceVersion: AI_SESSION_DATE_EVIDENCE_VERSION }, warnings);
  }
}
