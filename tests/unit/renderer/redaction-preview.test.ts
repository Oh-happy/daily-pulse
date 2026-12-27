import { expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/redaction-preview';
const { preview, validPattern } = await import(modulePath);
import {
  sanitizeWindowTitle,
  validPattern as serverValid
} from '@main/collectors/app-tracker/sanitizer';
import { DEFAULT_APP_TRACKER_CONFIG } from '@shared/constants/defaults';

it.each(['redacted', 'app_only', 'full'] as const)(
  'matches main process in %s',
  (windowTitleMode) => {
    const config = {
      ...DEFAULT_APP_TRACKER_CONFIG,
      windowTitleMode,
      redactionRules: [
        ...DEFAULT_APP_TRACKER_CONFIG.redactionRules,
        { id: 'x', name: 'invalid', pattern: '[', enabled: true, replacement: 'hidden' }
      ]
    };
    for (const s of ['x@y.com?a=2&token=test', 'Incognito · mail', '无痕浏览', 'x'.repeat(2500)])
      expect(preview(s, config)).toBe(sanitizeWindowTitle(s, config));
  }
);

it('skips disabled rules, enforces private window redaction in full mode, supports custom replacement and default fallback', () => {
  const base = {
    ...DEFAULT_APP_TRACKER_CONFIG,
    windowTitleMode: 'redacted' as const,
    redactionRules: [
      { id: 'off', name: 'disabled', pattern: 'secretword', replacement: '[NO]', enabled: false },
      { id: 'custom', name: 'project', pattern: 'PRJ-\\d+', replacement: '[PROJ]', enabled: true },
      {
        id: 'fallback',
        name: 'fallback',
        pattern: 'INTERNAL',
        replacement: undefined as unknown as string,
        enabled: true
      }
    ]
  };
  expect(preview('secretword PRJ-42 INTERNAL', base)).toBe('secretword [PROJ] [REDACTED]');
  expect(preview('a'.repeat(300), base)).toHaveLength(200);
  expect(
    preview('Secret Tab - InPrivate', { ...base, windowTitleMode: 'full' })
  ).toBe('[PRIVATE_WINDOW]');
});

it.each(['[', '(a+)+', '(a|b)*', '(a)\\1', '(?<x>a)\\k<x>', 'abc', ''])('validates %s like backend', (p) =>
  expect(validPattern(p)).toBe(serverValid(p))
);
