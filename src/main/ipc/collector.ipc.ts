import path from 'node:path';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS as C } from '@shared/ipc/channels';
import { AppError, ERROR_CODES, type CollectorsConfig } from '@shared/types';
import type { CollectorId } from '@shared/types/collector';
import type { AppTrackerConfig } from '@shared/types/app-tracker';
import type { SettingsRepository } from '../storage';
import { detectLocalAiPaths } from '../collectors/ai-sessions/local-logs.source';
import { validPattern } from '../collectors/app-tracker/sanitizer';
import type { CollectorRegistry } from '../collectors/registry';
import { trackRegisteredChannel, wrapIpc } from './index';

const defaults = DEFAULT_APP_SETTINGS['collectors.config'];
const sections: Record<CollectorId, keyof CollectorsConfig> = {
  git: 'git', ai_sessions: 'aiSessions', quick_notes: 'quickNotes', app_tracker: 'appTracker',
  wechat: 'wechat', wecom: 'wecom', feishu: 'feishu', notion: 'notion', ics: 'ics', todo: 'todo'
};

export function requireInput(ok: unknown, message = '采集配置或参数无效'): asserts ok {
  if (!ok) throw new AppError(ERROR_CODES.INVALID_INPUT, message);
}

function object(value: unknown): asserts value is Record<string, unknown> {
  requireInput(value && typeof value === 'object' && !Array.isArray(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)));
}

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0') && value.length <= 4096;
}

function optionalText(value: unknown, maxLen = 4096): value is string {
  return typeof value === 'string' && !value.includes('\0') && value.length <= maxLen;
}

const SECRET_REF_RE = /^[a-zA-Z0-9._-]{1,128}$/;

function isValidUrlString(raw: string, allowedProtocols: string[]): boolean {
  if (!raw.trim()) return true;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) {
      return false;
    }
    if (parsed.protocol === 'webcal:' && !parsed.hostname) return false;
    return allowedProtocols.includes(parsed.protocol);
  } catch {
    return false;
  }
}

function integer(value: unknown, min: number, max: number) {
  requireInput(typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max);
}

export function validateCollectors(raw: unknown, previous = defaults): CollectorsConfig {
  object(raw);
  requireInput(Object.keys(raw).length);
  const config = structuredClone(previous);
  for (const [name, patch] of Object.entries(raw)) {
    requireInput(Object.hasOwn(defaults, name));
    object(patch);
    requireInput(Object.keys(patch).length);
    const key = name as keyof CollectorsConfig;
    const section = config[key] as unknown as Record<string, unknown>;
    const defaultSection = defaults[key] as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(patch)) {
      if (key === 'aiSessions' && field === 'magpieBinaryPath') {
        if (value === '' || value === undefined) { delete section[field]; continue; }
        requireInput(text(value) && (value === 'magpie' || (path.isAbsolute(value) &&
          /^magpie(?:\.exe)?$/i.test(path.basename(value)))));
      } else if (key === 'aiSessions' && field === 'ccSwitchDbPath') {
        if (value === '' || value === undefined) { delete section[field]; continue; }
        requireInput(text(value) && path.isAbsolute(value), 'CC-Switch 数据库路径必须为绝对路径');
      } else if (key === 'aiSessions' && (field === 'customLogPaths' || field === 'localSources')) {
        object(value);
        for (const [source, option] of Object.entries(value)) {
          requireInput(Object.hasOwn(defaults.aiSessions.localSources, source));
          requireInput(field === 'localSources' ? typeof option === 'boolean' :
            option === '' || option === undefined || (text(option) && path.isAbsolute(option)));
        }
        const merged = { ...section[field] as object, ...value };
        if (field === 'customLogPaths') {
          for (const source of Object.keys(merged)) if (!merged[source]) delete merged[source];
        }
        section[field] = merged;
        continue;
      } else if (key === 'ics' && field === 'feeds') {
        requireInput(Array.isArray(value) && value.length <= 50, 'ICS 订阅源数量超出限制');
        for (const feed of value) {
          object(feed);
          requireInput(Object.keys(feed).every((k) => ['id', 'name', 'url', 'enabled'].includes(k)));
          requireInput(text(feed.id) && text(feed.name) && typeof feed.enabled === 'boolean');
          requireInput(
            text(feed.url) && isValidUrlString(feed.url, ['https:', 'http:', 'file:', 'webcal:']),
            'ICS 订阅源 URL 必须为 https://、http://、webcal:// 或 file://'
          );
        }
      } else {
        requireInput(Object.hasOwn(defaultSection, field));
        const expected = defaultSection[field];
        requireInput(typeof expected === typeof value);
        if (Array.isArray(expected)) {
          requireInput(Array.isArray(value) && value.length <= 2048);
          if (key === 'feishu' && field === 'localExportDirs') {
            requireInput(value.length <= 20, '飞书导出目录最多 20 个');
            for (const dir of value) requireInput(text(dir) && path.isAbsolute(dir));
          } else if (key === 'feishu' && field === 'extraWebhookUrls') {
            requireInput(value.length <= 10, '额外群机器人最多 10 个');
            for (const url of value) {
              requireInput(
                text(url) && /^https:\/\//i.test(url.trim()) && isValidUrlString(url, ['https:']),
                '飞书额外群机器人 Webhook URL 必须为 https:// 且不含用户名或密码'
              );
            }
          } else if (field === 'redactionRules') {
            requireInput(value.length <= 50);
            for (const rule of value) {
              object(rule);
              requireInput(Object.keys(rule).every(k => ['id','name','pattern','replacement','enabled'].includes(k)));
              requireInput(text(rule.id) && text(rule.name) && typeof rule.enabled === 'boolean' &&
                typeof rule.replacement === 'string' && rule.replacement.length <= 128);
              requireInput(text(rule.pattern) && validPattern(rule.pattern), '脱敏正则无效或存在回溯风险');
            }
          } else if (key === 'todo' && field === 'markdownFiles') {
            for (const entry of value) {
              requireInput(text(entry) && path.isAbsolute(entry), 'Markdown TODO 文件必须为绝对路径');
            }
          } else if (key === 'wechat' && field === 'exportDirs') {
            requireInput(value.length <= 50, '微信导出目录数量不得超过 50 个');
            for (const entry of value) {
              requireInput(text(entry) && path.isAbsolute(entry), '微信导出目录必须为绝对路径');
            }
          } else if (key === 'wechat' && (field === 'allowedChats' || field === 'ignoredChats')) {
            requireInput(value.length <= 500, '微信会话名单数量不得超过 500 项');
            for (const entry of value) {
              requireInput(text(entry) && entry.length <= 256, '微信会话名称无效或过长');
            }
          } else if (key === 'wechat' && field === 'redactPatterns') {
            requireInput(value.length <= 30, '自定义脱敏规则不得超过 30 条');
            for (const entry of value) {
              requireInput(
                text(entry) && entry.length <= 256 && validPattern(entry),
                '微信自定义脱敏正则无效或存在回溯风险'
              );
            }
          } else {
            for (const entry of value) requireInput(text(entry) && (!field.endsWith('Paths') || path.isAbsolute(entry)));
          }
        } else if (typeof value === 'string') {
          if (field.endsWith('Ref')) {
            const mustBeNonEmpty = key === 'wecom' && field === 'webhookSecretRef';
            requireInput(
              mustBeNonEmpty ? SECRET_REF_RE.test(value) : value === '' || SECRET_REF_RE.test(value),
              `secretRef 格式无效：${field}`
            );
          } else if (key === 'feishu' && (field === 'baseUrl' || field === 'caldavServerUrl')) {
            requireInput(text(value) && isValidUrlString(value, ['https:']), '飞书服务器地址必须为 https://');
          } else if (key === 'feishu' && field === 'webhookUrl') {
            requireInput(optionalText(value) && isValidUrlString(value, ['https:']), '飞书 Webhook URL 必须为 https://');
          } else if (key === 'wecom' && field === 'feedWebhookUrl') {
            requireInput(
              optionalText(value) && isValidUrlString(value, ['https:']),
              '企业微信摘要拉取 URL 必须为 https:// 且不含用户名或密码'
            );
          } else if (key === 'todo' && field === 'webhookUrl') {
            requireInput(optionalText(value) && isValidUrlString(value, ['https:', 'http:']), 'Todo Webhook URL 格式无效');
          } else {
            requireInput(optionalText(value));
          }
        }
      }
      section[field] = value;
    }
    requireInput(typeof section.enabled === 'boolean');
  }
  integer(config.git.maxScanDepth, 1, 3);
  integer(config.aiSessions.maxSnippetSessions, 0, 100);
  integer(config.aiSessions.maxSnippetChars, 1, 100000);
  const app = config.appTracker;
  integer(app.samplingIntervalSec, 5, 300);
  integer(app.idleThresholdSec, 1, 86400);
  requireInput(app.trackingMode === 'whitelist_only' || app.trackingMode === 'all_except_blacklist');
  requireInput(['redacted','full','app_only'].includes(app.windowTitleMode as string));
  const feishu = config.feishu;
  requireInput(['app_credentials', 'user_token', 'webhook_only', 'no_app'].includes(feishu.authMode as string));
  integer(config.wechat.maxItemsPerDay, 10, 1000);
  integer(config.wechat.maxFileSizeBytes, 65_536, 52_428_800);
  integer(config.wechat.maxScanDepth, 1, 5);
  requireInput(
    config.wecom.pushFormat === 'markdown' || config.wecom.pushFormat === 'text',
    '企业微信推送格式仅支持 markdown 或 text'
  );
  integer(config.wecom.timeoutMs, 1_000, 60_000);
  integer(config.ics.timeoutMs, 1000, 120_000);
  return config;
}

export function readConfig(repo: SettingsRepository) {
  const stored = repo.getSection('collectors.config', defaults);
  // Legacy partial settings should never prevent startup or enable unvalidated tracking.
  let config = structuredClone(defaults);
  for (const name of Object.keys(defaults) as (keyof CollectorsConfig)[]) {
    try { config = validateCollectors({ [name]: stored[name] }, config); }
    catch { config[name].enabled = false; }
  }
  return config;
}

export function pluginConfig(repo: SettingsRepository, id: CollectorId) {
  return readConfig(repo)[sections[id]];
}

export function trackerConfig(repo: SettingsRepository): AppTrackerConfig {
  return readConfig(repo).appTracker;
}

export function bind<T extends unknown[], R>(channel: string, handler: (...args: T) => R) {
  wrapIpc(trackRegisteredChannel(channel), (_event, ...args: T) => {
    requireInput(args.length === handler.length, '参数数量错误');
    return handler(...args);
  });
}

export function registerCollectorIpcHandlers(registry: CollectorRegistry) {
  bind(C.COLLECTORS_DETECT_AI_LOCAL_PATHS, detectLocalAiPaths);
  bind(C.COLLECTORS_GET_CATALOG, () => registry.getCatalog());
  bind(C.COLLECTORS_RUN_ONE, (id: CollectorId, day: string) => registry.runOne(id, day));
  bind(C.COLLECTORS_RUN_ALL, (day: string) => registry.runAll(day));
  bind(C.COLLECTORS_GET_SNAPSHOTS, (day: string) => registry.getSnapshots(day));
  bind(C.COLLECTORS_TEST_CONNECTION, (id: CollectorId) => registry.testConnection(id));
}
