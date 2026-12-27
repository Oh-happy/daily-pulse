import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import type { AppSettingsMap, SettingsSectionKey } from '@shared/types';
import type { DailyPulseDatabase } from '../database';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function mergeWithFallback<T>(fallback: T, stored: unknown): T {
  if (!isPlainObject(fallback) || !isPlainObject(stored)) {
    return (stored !== undefined ? deepClone(stored) : deepClone(fallback)) as T;
  }

  const merged: Record<string, unknown> = deepClone(fallback);
  for (const [key, val] of Object.entries(stored)) {
    if (isPlainObject(merged[key]) && isPlainObject(val)) {
      merged[key] = mergeWithFallback(merged[key], val);
    } else if (val !== undefined) {
      merged[key] = deepClone(val);
    }
  }
  return merged as T;
}

export class SettingsRepository {
  private readonly db: DailyPulseDatabase;

  constructor(db: DailyPulseDatabase) {
    this.db = db;
  }

  getSection<T>(key: string, fallback: T): T {
    const row = this.db.get<{ value_json: string }>(
      'SELECT value_json FROM app_settings WHERE key = ?',
      [key]
    );
    if (!row) {
      return deepClone(fallback);
    }
    try {
      const parsed: unknown = JSON.parse(row.value_json);
      return mergeWithFallback(fallback, parsed);
    } catch {
      return deepClone(fallback);
    }
  }

  async setSection<T>(key: string, value: T): Promise<T> {
    const now = new Date().toISOString();
    const serialized = JSON.stringify(value);
    this.db.run(
      `INSERT INTO app_settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
      [key, serialized, now]
    );
    await this.db.persist();
    return deepClone(value);
  }

  getAll(): AppSettingsMap {
    const result = {} as AppSettingsMap;
    const keys = Object.keys(DEFAULT_APP_SETTINGS) as SettingsSectionKey[];
    for (const key of keys) {
      (result as unknown as Record<string, unknown>)[key] = this.getSection(
        key,
        DEFAULT_APP_SETTINGS[key]
      );
    }
    return result;
  }
}
