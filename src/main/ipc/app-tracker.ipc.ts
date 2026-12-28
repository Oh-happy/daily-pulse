import { DEFAULT_APP_TRACKER_CONFIG } from '@shared/constants/defaults';
import { IPC_CHANNELS as C } from '@shared/ipc/channels';
import type {
  PreviewRedactionInput,
  TitleRedactionRule,
  WindowTitleMode
} from '@shared/types/app-tracker';
import type { AppTrackerService } from '../collectors/app-tracker';
import { sanitizeWindowTitle } from '../collectors/app-tracker/sanitizer';
import type { SettingsRepository } from '../storage';
import { dateRange } from '../collectors/registry';
import { bind, readConfig, requireInput, trackerConfig, validateCollectors } from './collector.ipc';

const ALLOWED_PREVIEW_KEYS = new Set(['title', 'rules', 'privacyMode']);
const ALLOWED_RULE_KEYS = new Set(['id', 'name', 'pattern', 'replacement', 'enabled']);
const ALLOWED_PRIVACY_MODES = new Set<WindowTitleMode>(['full', 'redacted', 'app_only']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value))
  );
}

export function previewRedaction(input: unknown): string {
  requireInput(isPlainObject(input), '脱敏预览参数无效');
  requireInput(
    Object.keys(input).every((key) => ALLOWED_PREVIEW_KEYS.has(key)),
    '脱敏预览参数包含不支持的字段'
  );

  const { title, rules, privacyMode } = input;
  requireInput(
    typeof title === 'string' && !title.includes('\0') && title.length <= 4096,
    '预览标题必须为不超过 4096 字符的有效字符串'
  );
  requireInput(
    privacyMode === undefined ||
      (typeof privacyMode === 'string' && ALLOWED_PRIVACY_MODES.has(privacyMode as WindowTitleMode)),
    '隐私模式无效'
  );
  requireInput(Array.isArray(rules) && rules.length <= 50, '脱敏规则数量超出限制（最多 50 条）');

  const normalizedRules: TitleRedactionRule[] = rules.map((rawRule, index) => {
    requireInput(isPlainObject(rawRule), '脱敏规则格式无效');
    requireInput(
      Object.keys(rawRule).every((key) => ALLOWED_RULE_KEYS.has(key)),
      '脱敏规则包含不支持的字段'
    );
    requireInput(typeof rawRule.enabled === 'boolean', '脱敏规则 enabled 必须为布尔值');
    requireInput(
      typeof rawRule.pattern === 'string' &&
        !rawRule.pattern.includes('\0') &&
        rawRule.pattern.length <= 512,
      '脱敏规则 pattern 必须为不超过 512 字符的有效字符串'
    );
    requireInput(
      rawRule.replacement === undefined ||
        (typeof rawRule.replacement === 'string' &&
          !rawRule.replacement.includes('\0') &&
          rawRule.replacement.length <= 128),
      '脱敏规则 replacement 必须为不超过 128 字符的有效字符串'
    );
    requireInput(
      rawRule.id === undefined ||
        (typeof rawRule.id === 'string' && !rawRule.id.includes('\0') && rawRule.id.length <= 256),
      '脱敏规则 id 无效'
    );
    requireInput(
      rawRule.name === undefined ||
        (typeof rawRule.name === 'string' &&
          !rawRule.name.includes('\0') &&
          rawRule.name.length <= 256),
      '脱敏规则 name 无效'
    );

    return {
      id: (rawRule.id as string | undefined) ?? `preview-${index}`,
      name: (rawRule.name as string | undefined) ?? '',
      pattern: rawRule.pattern,
      replacement: (rawRule.replacement as string | undefined) ?? '[REDACTED]',
      enabled: rawRule.enabled
    };
  });

  const mode = (privacyMode as WindowTitleMode | undefined) ?? 'redacted';
  return sanitizeWindowTitle(title, {
    ...DEFAULT_APP_TRACKER_CONFIG,
    windowTitleMode: mode,
    redactionRules: normalizedRules
  });
}

export async function saveCollectors(repo: SettingsRepository, tracker: AppTrackerService | undefined, patch: unknown) {
  const config = validateCollectors(patch, readConfig(repo));
  await repo.setSection('collectors.config', config);
  if (tracker) {
    const next = trackerConfig(repo);
    if ((patch as {appTracker?: {enabled?: boolean}}).appTracker?.enabled === true)
      tracker.setEnabled(true, next);
    else tracker.start(next);
  }
  return config;
}

import { validWeek } from '@shared/iso-week';

export function registerAppTrackerIpcHandlers(repo: SettingsRepository, tracker: AppTrackerService, refresh?: () => void) {
  bind(C.APP_TRACKER_GET_STATUS, () => tracker.getStatus());
  bind(C.APP_TRACKER_SET_ENABLED, async (enabled: boolean) => {
    requireInput(typeof enabled === 'boolean');
    await saveCollectors(repo, tracker, { appTracker: { enabled } });
    refresh?.();
    return tracker.getStatus();
  });
  bind(C.APP_TRACKER_SCAN_APPS, () => tracker.scanApps());
  bind(C.APP_TRACKER_GET_DAILY_STATS, (day: string) => tracker.report(dateRange(day).targetDate));
  bind(C.APP_TRACKER_GET_WEEKLY_STATS, (week: string) => {
    requireInput(validWeek(week));
    return tracker.report(week);
  });
  bind(C.APP_TRACKER_GET_MONTHLY_STATS, (month: string) => {
    requireInput(typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month));
    return tracker.report(month);
  });
  bind(C.APP_TRACKER_CHECK_PERMISSION, () => tracker.checkPermission());
  bind(C.APP_TRACKER_PREVIEW_REDACTION, (input: PreviewRedactionInput) => previewRedaction(input));
}
