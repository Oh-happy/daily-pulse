import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AppError, ERROR_CODES, formatSafeError } from '@shared/types';
import type { CollectorId, CollectorPlugin, CollectorResult, CollectDateRange, CollectorTestResult } from '@shared/types/collector';
import { clean, type CollectorRepository } from '../storage/repositories/collector.repo';

const execute = promisify(execFile);
export async function runFile(file: string, args: string[], timeout: number, signal?: AbortSignal, cwd?: string) {
  return (await execute(file, args, { timeout, signal, cwd, shell: false, windowsHide: true,
    env: file === 'git' ? { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } : process.env, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' })).stdout;
}

export function dateRange(targetDate: string): CollectDateRange {
  const start = new Date(typeof targetDate === 'string' ? targetDate + 'T00:00:00' : NaN);
  if (typeof targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate) ||
      !Number.isFinite(+start) || start.getDate() !== Number(targetDate.slice(-2))) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '日期无效');
  }
  const end = new Date(start);
  end.setHours(23,59,59,999);
  return { targetDate, startIso: start.toISOString(), endIso: end.toISOString() };
}

export function result(collectorId: CollectorId, range: CollectDateRange,
  items: CollectorResult['items'] = [], stats: CollectorResult['stats'] = {}, warnings: string[] = []): CollectorResult {
  return clean({ collectorId, targetDate: range.targetDate, items, stats, warnings,
    status: warnings.length ? 'partial' : 'success', collectedAt: new Date().toISOString() });
}

export class CollectorRegistry {
  private plugins = new Map<CollectorId, CollectorPlugin>();
  constructor(private repo: CollectorRepository, private config: (id: CollectorId) => unknown,
    private timeoutMs = 30000, private materialWorkspace?: () => string) {}

  register(plugin: CollectorPlugin) {
    if (this.plugins.has(plugin.id)) throw new Error('重复的采集器');
    this.plugins.set(plugin.id, plugin);
    return this;
  }

  private get(id: CollectorId) {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new AppError(ERROR_CODES.INVALID_INPUT, '未知采集器');
    return plugin;
  }

  getCatalog() {
    return Array.from(this.plugins.values(), p => ({
      id: p.id, displayName: p.displayName, category: p.category, description: p.description,
      enabled: p.isEnabled(this.config(p.id))
    }));
  }

  private async timed<T>(
    task: (signal: AbortSignal) => Promise<T>,
    externalSignal?: AbortSignal
  ): Promise<T> {
    if (externalSignal?.aborted) {
      throw externalSignal.reason instanceof Error
        ? externalSignal.reason
        : new Error('采集已取消');
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onExternalAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('采集超时'));
        controller.abort();
      }, this.timeoutMs);
      if (externalSignal) {
        onExternalAbort = () => {
          reject(
            externalSignal.reason instanceof Error
              ? externalSignal.reason
              : new Error('采集已取消')
          );
          controller.abort(externalSignal.reason);
        };
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    });
    try {
      return await Promise.race([task(controller.signal), abortPromise]);
    } finally {
      clearTimeout(timer);
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async testConnection(id: CollectorId): Promise<CollectorTestResult> {
    const plugin = this.get(id);
    try { return clean(await this.timed(() => plugin.testConnection(this.config(id)))); }
    catch (e) { return clean({ ok: false, message: formatSafeError(e) }); }
  }

  async runOne(id: CollectorId, date: string, signal?: AbortSignal) {
    const plugin = this.get(id);
    const range = dateRange(date);
    const workspaceAtStart = this.materialWorkspace?.();
    let output = result(id, range);
    try {
      const config = this.config(id);
      if (!plugin.isEnabled(config)) output.status = 'skipped';
      else output = { ...await this.timed(innerSignal => plugin.collect(range, config, innerSignal), signal),
        collectorId: id, targetDate: date };
    } catch (e) {
      output.status = 'failed';
      output.errorMessage = formatSafeError(e);
    }
    if (workspaceAtStart !== undefined) {
      // Do not return the old workspace's content after a switch, or overwrite
      // another workspace's globally keyed collector/date slot.
      if (workspaceAtStart !== this.materialWorkspace?.())
        return { ...result(id, range), status: 'failed' as const, errorMessage: '采集期间工作区已切换，请重新采集' };
      output.materialWorkspaceId = workspaceAtStart;
    }
    return this.repo.save(output);
  }

  async runAll(date: string, signal?: AbortSignal, collectorIds?: CollectorId[]) {
    const range = dateRange(date);
    const ids = collectorIds?.length
      ? [...new Set(collectorIds.filter(id => this.plugins.has(id)))]
      : [...this.plugins.keys()];
    const settled = await Promise.allSettled(ids.map(id => this.runOne(id, date, signal)));
    return settled.map((entry, i): CollectorResult => entry.status === 'fulfilled' ? entry.value :
      { ...result(ids[i], range), status: 'failed', errorMessage: '快照保存失败' });
  }

  getSnapshots(date: string) {
    return this.repo.getSnapshots(dateRange(date).targetDate);
  }
}
