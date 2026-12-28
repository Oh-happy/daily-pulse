import { weekDates, weekStart, validWeek } from '@shared/iso-week';
import type { AppUsageReport, AppUsageSummaryItem } from '@shared/types/app-tracker';
import type { DailyPulseDatabase } from '../database';

export class AppUsageRepository {
  constructor(private db: DailyPulseDatabase) {}

  async recordSample(date: string, hour: number, appId: string, name: string, title: string, seconds: number) {
    const now = new Date().toISOString();
    this.db.run(`INSERT INTO app_activity_samples
      (activity_date,hour_bucket,app_id,app_name,window_title,duration_sec,sample_count,first_seen_at,last_seen_at)
      VALUES (?,?,?,?,?,?,1,?,?) ON CONFLICT(activity_date,hour_bucket,app_id,window_title)
      DO UPDATE SET duration_sec=duration_sec+excluded.duration_sec,
        sample_count=sample_count+1,last_seen_at=excluded.last_seen_at`,
      [date, hour, appId.toLowerCase(), name, title, seconds, now, now]);
    await this.db.persist();
  }

  report(periodKey: string): AppUsageReport {
    const dates = validWeek(periodKey) ? weekDates(weekStart(periodKey)) : null;
    const rows = this.db.all<{app_id: string; app_name: string; window_title: string;
      hour_bucket: number; duration: number}>(
      `SELECT app_id, MAX(app_name) app_name, window_title, hour_bucket, SUM(duration_sec) duration
       FROM app_activity_samples WHERE activity_date BETWEEN ? AND ?
       GROUP BY app_id, window_title, hour_bucket`,
      dates ? [dates[0], dates[6]] : periodKey.length === 7 ? [periodKey + '-01', periodKey + '-31'] : [periodKey, periodKey]);
    const apps = new Map<string, AppUsageSummaryItem>();
    const titles = new Map<string, Map<string, number>>();
    let totalActiveSec = 0;
    for (const row of rows) {
      const { app_id: appId, window_title: title, duration } = row;
      const app = apps.get(appId) ?? { appId, appName: row.app_name, totalDurationSec: 0,
        percentage: 0, topWindowTitles: [], hourlyDistribution: Array(24).fill(0) };
      app.totalDurationSec += duration;
      app.hourlyDistribution[row.hour_bucket] += duration;
      totalActiveSec += duration;
      apps.set(appId, app);
      const buckets = titles.get(appId) ?? new Map<string, number>();
      if (title) buckets.set(title, (buckets.get(title) ?? 0) + duration);
      titles.set(appId, buckets);
    }
    for (const app of apps.values()) {
      app.percentage = totalActiveSec ? 100 * app.totalDurationSec / totalActiveSec : 0;
      app.topWindowTitles = [...titles.get(app.appId)!].map(([title,durationSec]) => ({title,durationSec}))
        .sort((a,b) => b.durationSec - a.durationSec).slice(0,5);
    }
    return { periodKey, totalActiveSec, apps: [...apps.values()].sort((a,b) => b.totalDurationSec - a.totalDurationSec) };
  }

  getDailyStats(targetDate: string): AppUsageReport {
    return this.report(targetDate);
  }

  getMonthlyStats(targetMonth: string): AppUsageReport {
    return this.report(targetMonth);
  }
}
