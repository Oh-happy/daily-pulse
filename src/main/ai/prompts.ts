import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_DAILY_PROMPT_TEMPLATE,
  DEFAULT_MONTHLY_PROMPT_TEMPLATE
} from '@shared/constants/defaults';
import type { PromptsConfig } from '@shared/types';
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

export class PromptManager {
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
      dailyTemplate:
        stored.dailyTemplate && stored.dailyTemplate.trim().length > 0
          ? stored.dailyTemplate
          : DEFAULT_DAILY_PROMPT_TEMPLATE,
      monthlyTemplate:
        stored.monthlyTemplate && stored.monthlyTemplate.trim().length > 0
          ? stored.monthlyTemplate
          : DEFAULT_MONTHLY_PROMPT_TEMPLATE
    };
  }

  async savePrompts(input: PromptsConfig): Promise<PromptsConfig> {
    const next: PromptsConfig = {
      dailyTemplate: input.dailyTemplate,
      monthlyTemplate: input.monthlyTemplate
    };
    return this.settingsRepo.setSection('prompts.config', next);
  }

  async resetPrompts(): Promise<PromptsConfig> {
    const defaults: PromptsConfig = {
      dailyTemplate: DEFAULT_DAILY_PROMPT_TEMPLATE,
      monthlyTemplate: DEFAULT_MONTHLY_PROMPT_TEMPLATE
    };
    return this.settingsRepo.setSection('prompts.config', defaults);
  }
}
