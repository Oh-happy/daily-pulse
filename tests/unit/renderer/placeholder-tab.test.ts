import { describe, expect, it, vi } from 'vitest';
const modPath = '../../../src/renderer/lib/placeholder-tab';
const { acceptPlaceholderOnTab, extractPlaceholderSuggestion } = await import(modPath);

describe('placeholder-tab', () => {
  it('extracts example text from 例如 placeholders and ignores descriptive ones', () => {
    expect(extractPlaceholderSuggestion('例如：完成幻觉检测系统建设')).toBe('完成幻觉检测系统建设');
    expect(extractPlaceholderSuggestion('例如：一年内沉淀系统架构与 AI 工程化能力')).toBe('一年内沉淀系统架构与 AI 工程化能力');
    expect(extractPlaceholderSuggestion('可选，例如 2027-06-30 或 2027-Q2')).toBe('2027-06-30');
    expect(extractPlaceholderSuggestion('写下这个目标背后的动机、期望的能力跃迁或长期价值')).toBeNull();
    expect(extractPlaceholderSuggestion('原有步骤和完成状态会保留')).toBeNull();
    expect(extractPlaceholderSuggestion('')).toBeNull();
  });

  it('fills placeholder on plain Tab when input is empty', () => {
    const onAccept = vi.fn();
    const preventDefault = vi.fn();
    const handled = acceptPlaceholderOnTab(
      {
        key: 'Tab',
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: { placeholder: '例如：完成幻觉检测系统建设' },
        preventDefault,
      },
      '',
      onAccept,
    );
    expect(handled).toBe(true);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onAccept).toHaveBeenCalledWith('完成幻觉检测系统建设');
  });

  it('preserves normal Tab navigation when input has content, Shift+Tab, or IME composing', () => {
    const onAccept = vi.fn();
    const preventDefault = vi.fn();
    const base = {
      key: 'Tab',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      nativeEvent: { isComposing: false },
      currentTarget: { placeholder: '例如：完成幻觉检测系统建设' },
      preventDefault,
    };

    expect(acceptPlaceholderOnTab(base, '已有内容', onAccept)).toBe(false);
    expect(acceptPlaceholderOnTab({ ...base, shiftKey: true }, '', onAccept)).toBe(false);
    expect(acceptPlaceholderOnTab({ ...base, nativeEvent: { isComposing: true } }, '', onAccept)).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(onAccept).not.toHaveBeenCalled();
  });
});
