import type {
  AiSessionsCollectorConfig,
  CollectedItem,
  CollectDateRange
} from '@shared/types/collector';
import { CcSwitchReader } from '../../ai/cc-switch.reader';

export async function readCcSwitchUsage(
  config: AiSessionsCollectorConfig,
  range: CollectDateRange,
  signal: AbortSignal,
  warnings: string[],
  stats: Record<string, number | string>,
  items: Map<string, CollectedItem>,
  reader: CcSwitchReader = new CcSwitchReader()
): Promise<void> {
  signal.throwIfAborted();
  const usage = await reader.readDailyUsage(range.targetDate, config.ccSwitchDbPath);
  signal.throwIfAborted();

  if (usage.warning) {
    warnings.push(usage.warning);
  }
  if (!usage.rows.length) {
    return;
  }

  let totalRequests = 0;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCost = 0;
  const modelSet = new Set<string>(
    String(stats.models ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  for (const row of usage.rows) {
    totalRequests += row.requestCount;
    totalInput += row.inputTokens;
    totalOutput += row.outputTokens;
    totalCost += row.totalCostUsd;
    if (row.model.trim()) {
      modelSet.add(row.model.trim());
    }

    const id = `ccswitch:${range.targetDate}:${row.appType}:${row.providerId}:${row.model}`;
    items.set(id, {
      id,
      source: 'ai_sessions',
      category: 'ai_usage',
      title: `CC-Switch 用量：${row.model}（${row.providerName}）`,
      summary: `调用 ${row.requestCount} 次（成功 ${row.successCount}），输入 ${row.inputTokens} / 输出 ${row.outputTokens} Tokens，预估成本 $${row.totalCostUsd.toFixed(4)}`,
      projectOrContext: `cc-switch/${row.appType}`,
      metrics: {
        appType: row.appType,
        providerId: row.providerId,
        model: row.model,
        requests: row.requestCount,
        successes: row.successCount,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheCreationTokens: row.cacheCreationTokens,
        cost: Number(row.totalCostUsd.toFixed(4))
      }
    });
  }

  stats.ccSwitchRequests = totalRequests;
  stats.ccSwitchInputTokens = totalInput;
  stats.ccSwitchOutputTokens = totalOutput;
  stats.ccSwitchCost = totalCost.toFixed(4);
  if (modelSet.size > 0) {
    stats.models = [...modelSet].join(', ');
  }
  if (stats.cost === undefined && totalCost > 0) {
    stats.cost = Number(totalCost.toFixed(4));
  }
}
