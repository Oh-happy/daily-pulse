export type AppTrackingMode = 'all_except_blacklist' | 'whitelist_only';
export type WindowTitleMode = 'full' | 'redacted' | 'app_only';

export interface TitleRedactionRule {
  id: string;
  name: string;
  pattern: string;          // 正则表达式字符串
  replacement: string;      // 默认 '[REDACTED]'
  enabled: boolean;
}

export type RedactionRule = TitleRedactionRule;

export interface PreviewRedactionInput {
  title: string;
  rules: TitleRedactionRule[];
  privacyMode?: WindowTitleMode;
}

export interface AppTrackerConfig {
  enabled: boolean;
  samplingIntervalSec: number;     // 默认 15，范围 5..300
  idleThresholdSec: number;        // 默认 180（超过 3 分钟无键鼠操作不计入专注时长）
  trackingMode: AppTrackingMode;   // 默认 'all_except_blacklist'
  trackedApps: string[];           // 白名单 appId 列表（whitelist_only 模式下仅记录这些）
  ignoredApps: string[];           // 隐私黑名单 appId 列表（任何模式下均忽略，内置密码管理器等默认黑名单）
  windowTitleMode: WindowTitleMode;// 默认 'redacted'
  redactionRules: TitleRedactionRule[];
}

export interface DiscoveredApp {
  appId: string;                   // 归一 ID：macOS bundleId 或小写进程名；Windows 小写进程名
  appName: string;                 // 人类可读展示名
  source: 'running' | 'installed' | 'both';
  executablePath?: string;
}

export interface ActiveWindowSample {
  appId: string;
  appName: string;
  windowTitle: string;
  sampledAt: string;
}

export interface AppUsageSummaryItem {
  appId: string;
  appName: string;
  totalDurationSec: number;
  percentage: number;              // 0..100
  topWindowTitles: Array<{ title: string; durationSec: number }>;
  hourlyDistribution: number[];    // 长度 24，每小时秒数
}

export interface AppUsageReport {
  periodKey: string;               // 'YYYY-MM-DD' 或 'YYYY-MM'
  totalActiveSec: number;
  apps: AppUsageSummaryItem[];
}

export interface TrackerPermission {
  granted: boolean;
  needsAccessibility: boolean;
  guide?: string;
}
export interface TrackerStatus {
  enabled: boolean;
  paused: boolean;
  manuallyPaused: boolean;
  running: boolean;
  failures: number;
}
