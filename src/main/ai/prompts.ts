import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_DAILY_PROMPT_TEMPLATE,
  DEFAULT_MONTHLY_PROMPT_TEMPLATE
} from '@shared/constants/defaults';
import {
  DEFAULT_PROMPT_OVERRIDES, MAX_PROMPT_CHARS, PROMPT_OVERRIDE_KEYS,
  isPromptOverrideKey, isValidPromptText
} from '@shared/constants/prompt-library';
import { AppError, ERROR_CODES, type PromptsConfig, type PromptsUpdate } from '@shared/types';
import type { SettingsRepository } from '../storage';

export function renderTemplate(
  template: string,
  variables: Record<string, string>
): string {
  // Single-pass replacement avoids double-interpolating user content containing {{...}}.
  return template.replace(/\{\{([a-z0-9_]+)\}\}/gi, (match, rawKey: string) => {
    if (Object.hasOwn(variables, rawKey)) {
      return variables[rawKey];
    }
    const lowerKey = rawKey.toLowerCase();
    for (const [k, v] of Object.entries(variables)) {
      if (k.toLowerCase() === lowerKey) {
        return v;
      }
    }
    return match;
  });
}

function promptObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function requirePrompt(value: unknown, key: string): string {
  if (!isValidPromptText(value)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT,
      `Prompt 模板 ${key} 不能为空、含空字符或超过 ${MAX_PROMPT_CHARS} 字符。`);
  }
  return value;
}

/** Validate sparse patches without silently replacing an omitted template. */
export function validatePromptUpdate(raw: unknown): PromptsUpdate {
  if (!promptObject(raw)) throw new AppError(ERROR_CODES.INVALID_INPUT, 'Prompt 模板配置必须为对象。');
  const patch: PromptsUpdate = {};
  for (const key of Object.keys(raw)) {
    if (key === 'dailyTemplate' || key === 'monthlyTemplate') {
      patch[key] = requirePrompt(raw[key], key);
    } else if (key === 'overrides') {
      const inputs = raw.overrides;
      if (!promptObject(inputs)) throw new AppError(ERROR_CODES.INVALID_INPUT, 'Prompt 覆盖配置必须为对象。');
      const overrides: NonNullable<PromptsConfig['overrides']> = {};
      for (const override of Object.keys(inputs)) {
        if (!isPromptOverrideKey(override)) throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的 Prompt 字段：${override}`);
        overrides[override] = requirePrompt(inputs[override], override);
      }
      patch.overrides = overrides;
    } else {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `不支持的 Prompt 字段：${key}`);
    }
  }
  return patch;
}

/** Generic settings replacement still requires complete legacy templates. */
export function validatePromptsConfig(raw: unknown): PromptsConfig {
  const patch = validatePromptUpdate(raw);
  if (patch.dailyTemplate === undefined || patch.monthlyTemplate === undefined) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'dailyTemplate 与 monthlyTemplate 必须为字符串。');
  }
  return { dailyTemplate: patch.dailyTemplate, monthlyTemplate: patch.monthlyTemplate, overrides: patch.overrides ?? {} };
}

function validStoredOverrides(raw: unknown): NonNullable<PromptsConfig['overrides']> {
  const overrides: NonNullable<PromptsConfig['overrides']> = {};
  if (!promptObject(raw)) return overrides;
  for (const key of PROMPT_OVERRIDE_KEYS) {
    const stored = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (isValidPromptText(stored) && stored !== DEFAULT_PROMPT_OVERRIDES[key]) overrides[key] = stored;
  }
  return overrides;
}

export class PromptManager {
  private writeTail = Promise.resolve();
  private readonly settingsRepo: SettingsRepository;

  constructor(settingsRepo: SettingsRepository) {
    this.settingsRepo = settingsRepo;
  }

  getPrompts(): PromptsConfig {
    const stored = this.settingsRepo.getSection(
      'prompts.config',
      DEFAULT_APP_SETTINGS['prompts.config']
    );
    return {
      dailyTemplate: isValidPromptText(stored?.dailyTemplate)
          ? stored.dailyTemplate
          : DEFAULT_DAILY_PROMPT_TEMPLATE,
      monthlyTemplate: isValidPromptText(stored?.monthlyTemplate)
          ? stored.monthlyTemplate
          : DEFAULT_MONTHLY_PROMPT_TEMPLATE,
      overrides: validStoredOverrides(stored?.overrides)
    };
  }

  private serializeWrite(write: () => Promise<PromptsConfig>): Promise<PromptsConfig> {
    const result = this.writeTail.then(write);
    // A rejected save cannot block future edits/resets.
    this.writeTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async savePrompts(input: PromptsUpdate): Promise<PromptsConfig> {
    const patch = validatePromptUpdate(input);
    return this.serializeWrite(async () => {
      const current = this.getPrompts();
      const next: PromptsConfig = {
        dailyTemplate: patch.dailyTemplate ?? current.dailyTemplate,
        monthlyTemplate: patch.monthlyTemplate ?? current.monthlyTemplate,
        overrides: validStoredOverrides({ ...current.overrides, ...patch.overrides })
      };
      return this.settingsRepo.setSection('prompts.config', next);
    });
  }

  async resetPrompts(): Promise<PromptsConfig> {
    return this.serializeWrite(() => this.settingsRepo.setSection('prompts.config', {
      dailyTemplate: DEFAULT_DAILY_PROMPT_TEMPLATE,
      monthlyTemplate: DEFAULT_MONTHLY_PROMPT_TEMPLATE,
      overrides: {}
    }));
  }
}
