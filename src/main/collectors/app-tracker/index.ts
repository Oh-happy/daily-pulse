import type { AppTrackerConfig, ActiveWindowSample, DiscoveredApp } from '@shared/types/app-tracker';
import type { CollectorPlugin, CollectDateRange } from '@shared/types/collector';
import { formatLocalDate } from '../../storage/repositories/notes.repo';
import type { AppUsageRepository } from '../../storage/repositories/app-usage.repo';
import { result } from '../registry';
import { shouldTrackApp, sanitizeWindowTitle } from './sanitizer';

interface Platform {
  dispose?(): void;
  sample(signal?: AbortSignal): Promise<ActiveWindowSample>;
  scanApps(): Promise<DiscoveredApp[]>;
  checkPermission(): Promise<{granted: boolean; needsAccessibility: boolean; guide?: string}>;
}

export class AppTrackerService implements CollectorPlugin<AppTrackerConfig> {
  readonly id = 'app_tracker';
  readonly displayName = 'App 活动';
  readonly description = '按应用和小时汇总专注时长';
  readonly category = 'local';
  private timer?: ReturnType<typeof setInterval>;
  private pending?: AbortController;
  private pauses = new Set<'manual' | 'suspend' | 'lock-screen'>();
  private failures = 0;
  private retryAfter = 0;

  constructor(private repo: AppUsageRepository, private platform: Platform,
    private idleTime: () => number, private config: AppTrackerConfig) {}

  isEnabled(config: AppTrackerConfig) { return config.enabled; }
  getStatus() {
    return { enabled: this.config.enabled, paused: this.pauses.size > 0, running: !!this.timer,
      manuallyPaused: this.pauses.has('manual'), failures: this.failures };
  }

  setEnabled(enabled: boolean, config = this.config) {
    if (enabled) {
      this.pauses.delete('manual');
      this.failures = this.retryAfter = 0;
    }
    this.start({ ...config, enabled });
  }

  start(config = this.config) {
    this.stop();
    this.config = config;
    if (config.enabled && !this.pauses.size)
      this.timer = setInterval(() => void this.sampleOnce(), config.samplingIntervalSec * 1000);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.pending?.abort();
    this.pending = undefined;
    this.platform.dispose?.();
  }

  pause(reason: 'manual' | 'suspend' | 'lock-screen' = 'manual') {
    this.pauses.add(reason);
    this.stop();
  }

  resume(event: 'manual' | 'resume' | 'unlock-screen' = 'manual') {
    if (this.pauses.delete(event === 'resume' ? 'suspend' : event === 'unlock-screen' ? 'lock-screen' : 'manual'))
      this.start();
  }

  async sampleOnce() {
    const config = this.config;
    if (!config.enabled || this.pauses.size || this.pending || Date.now() < this.retryAfter) return;
    const controller = this.pending = new AbortController();
    try {
      if (this.idleTime() >= config.idleThresholdSec) return;
      const sample = await this.platform.sample(controller.signal);
      if (controller.signal.aborted) return;
      this.failures = 0;
      if (!shouldTrackApp(sample.appId, config) || !shouldTrackAppName(sample.appName, config)) return;
      const date = new Date(sample.sampledAt);
      await this.repo.recordSample(formatLocalDate(date), date.getHours(), sample.appId,
        sample.appName, sanitizeWindowTitle(sample.windowTitle, config), config.samplingIntervalSec);
    } catch {
      if (!controller.signal.aborted && ++this.failures >= 3) this.retryAfter = Date.now() + 60000;
    } finally {
      if (this.pending === controller) this.pending = undefined;
    }
  }

  scanApps() { return this.platform.scanApps(); }
  checkPermission() { return this.platform.checkPermission(); }
  report(period: string) { return this.repo.report(period); }
  async testConnection() {
    const permission = await this.checkPermission();
    return { ok: permission.granted, message: permission.guide ?? (permission.granted ? '前台采样可用' : '采样不可用') };
  }

  async collect(range: CollectDateRange) {
    const report = this.report(range.targetDate);
    return result(this.id, range, report.apps.map(app => ({
      id: app.appId, source: this.id, category: 'app_usage', title: app.appName,
      summary: app.totalDurationSec + ' 秒 ' + app.topWindowTitles.map(t => t.title).join(' · '),
      metrics: { totalDurationSec: app.totalDurationSec, percentage: app.percentage,
        hourlyDistribution: JSON.stringify(app.hourlyDistribution) }
    })), { totalActiveSec: report.totalActiveSec, count: report.apps.length });
  }
}

function shouldTrackAppName(name: string, config: AppTrackerConfig) {
  return !config.ignoredApps.some(id => id.trim().toLowerCase() === name.trim().toLowerCase());
}
