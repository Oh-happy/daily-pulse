import { describe, expect, it } from 'vitest';
import { initialReflection } from '@shared/initial-reflection';
import {
  extractReflectionPreview,
  hasSubstantiveReflection,
  parseReflectionMarkdown,
  serializeReflectionForm
} from '@shared/reflection-form';

describe('reflection form lossless parse and serialize', () => {
  it('treats blank default templates as non-substantive for daily, weekly and monthly', () => {
    expect(hasSubstantiveReflection(initialReflection.daily, 'daily')).toBe(false);
    expect(hasSubstantiveReflection(initialReflection.weekly, 'weekly')).toBe(false);
    expect(hasSubstantiveReflection(initialReflection.monthly, 'monthly')).toBe(false);
    expect(hasSubstantiveReflection('   \n\n  ', 'daily')).toBe(false);
    expect(hasSubstantiveReflection(null, 'daily')).toBe(false);
  });

  it('round-trips daily, weekly and monthly sections while preserving custom headings, extras and code fences', () => {
    const rawDaily = [
      '顶部引言备忘',
      '',
      '## ✍️ 今日反思与总结',
      '',
      '完成了双栏改造。',
      '',
      '```md',
      '## 伪标题不应切分',
      '内容保留',
      '```',
      '',
      '## 🎯 未来计划增补',
      '',
      '明天补齐验收。',
      '',
      '## 🌱 个人成长感悟',
      '',
      '先做减法更清爽。',
      '',
      '## 核心复盘',
      '',
      '自定义段落必须保留。',
      '',
      '## ✍️ 今日反思与总结',
      '',
      '重复标题段也不能丢。'
    ].join('\n');

    const parsed = parseReflectionMarkdown(rawDaily, 'daily');
    expect(parsed.leadingExtra).toBe('顶部引言备忘');
    expect(parsed.summary).toContain('完成了双栏改造。');
    expect(parsed.summary).toContain('## 伪标题不应切分');
    expect(parsed.plans).toBe('明天补齐验收。');
    expect(parsed.insights).toBe('先做减法更清爽。');
    expect(parsed.extraSections).toEqual([
      { headingLine: '## 核心复盘', body: '自定义段落必须保留。' },
      { headingLine: '## ✍️ 今日反思与总结', body: '重复标题段也不能丢。' }
    ]);

    const serialized = serializeReflectionForm(
      { summary: '更新后的总结', plans: parsed.plans, insights: parsed.insights },
      parsed,
      'daily'
    );
    expect(serialized).toContain('顶部引言备忘');
    expect(serialized).toContain('## ✍️ 今日反思与总结\n\n更新后的总结');
    expect(serialized).toContain('## 🎯 未来计划增补\n\n明天补齐验收。');
    expect(serialized).toContain('## 🌱 个人成长感悟\n\n先做减法更清爽。');
    expect(serialized).toContain('## 核心复盘\n\n自定义段落必须保留。');
    expect(serialized).toContain('## ✍️ 今日反思与总结\n\n重复标题段也不能丢。');
    expect(hasSubstantiveReflection(rawDaily, 'daily')).toBe(true);

    const weeklyParsed = parseReflectionMarkdown(
      '## ✍️ 本周反思与总结\n\n稳步交付\n\n## 🎯 下周行动与决策\n\n聚焦主线',
      'weekly'
    );
    expect(weeklyParsed.summary).toBe('稳步交付');
    expect(weeklyParsed.plans).toBe('聚焦主线');
    const weeklySerialized = serializeReflectionForm(
      { summary: '稳步交付', plans: '聚焦主线', insights: '保持节奏' },
      weeklyParsed,
      'weekly'
    );
    expect(weeklySerialized).toContain('## 🎯 下周行动与决策');
    expect(weeklySerialized).toContain('## 🌱 个人成长感悟\n\n保持节奏');

    const monthlyParsed = parseReflectionMarkdown(
      '## ✍️ 本月自评与复盘\n\n效率提升\n\n## 🗺️ 下月重点计划调整\n\n深化自动化',
      'monthly'
    );
    expect(monthlyParsed.summary).toBe('效率提升');
    expect(monthlyParsed.plans).toBe('深化自动化');
    expect(serializeReflectionForm(monthlyParsed, monthlyParsed, 'monthly')).toContain('## 🗺️ 下月重点计划调整');
  });

  it('maps legacy untitled reflection text into summary and builds structured previews', () => {
    const legacy = '这是一段没有标题的旧版个人手写反思。\n第二行内容。';
    const parsed = parseReflectionMarkdown(legacy, 'daily');
    expect(parsed.summary).toBe(legacy);
    expect(parsed.leadingExtra).toBe('');
    expect(hasSubstantiveReflection(legacy, 'daily')).toBe(true);

    const preview = extractReflectionPreview(
      '## ✍️ 今日反思与总结\n\n主线清晰\n\n## 🌱 个人成长感悟\n\n保持专注\n\n## 灵感碎片\n\n新想法',
      'daily'
    );
    expect(preview).toEqual({
      summary: '主线清晰',
      plans: '',
      insights: '保持专注',
      extraText: '灵感碎片：新想法',
      hasContent: true
    });
  });
});
