import type { KeyboardEvent } from 'react';

const EXAMPLE_PREFIX = /^(?:可选[，,\s]*)?例如[：:\s]+/;

/**
 * Extracts a directly insertable example string from an input/textarea placeholder.
 * Returns null for descriptive placeholders so normal Tab focus navigation is preserved.
 */
export function extractPlaceholderSuggestion(placeholder?: string | null): string | null {
  if (!placeholder) return null;
  const trimmed = placeholder.trim();
  if (!EXAMPLE_PREFIX.test(trimmed)) return null;
  const body = trimmed.replace(EXAMPLE_PREFIX, '').trim();
  if (!body) return null;
  const firstOption = body.split(/\s+或\s+/)[0]?.trim() ?? '';
  return firstOption || null;
}

/**
 * Accepts the example placeholder into an empty input/textarea when pressing Tab
 * (without modifier keys or active IME composition). Returns true if accepted.
 */
export function acceptPlaceholderOnTab(
  event: Pick<KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'preventDefault'> & {
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
    currentTarget?: { placeholder?: string };
  },
  currentValue: string,
  onAccept: (value: string) => void,
  customSuggestion?: string | null,
): boolean {
  if (
    event.key !== 'Tab'
    || event.shiftKey
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.nativeEvent?.isComposing
    || event.nativeEvent?.keyCode === 229
    || currentValue.trim() !== ''
  ) {
    return false;
  }
  const suggestion = (customSuggestion !== undefined
    ? customSuggestion
    : extractPlaceholderSuggestion(event.currentTarget?.placeholder))?.trim();
  if (!suggestion) return false;
  event.preventDefault();
  onAccept(suggestion);
  return true;
}
