export type ReflectionPeriodKind = 'daily' | 'weekly' | 'monthly';

export interface ReflectionFormFields {
  summary: string;
  plans: string;
  insights: string;
}

export interface ExtraReflectionSection {
  headingLine: string;
  body: string;
}

export interface ParsedReflectionForm extends ReflectionFormFields {
  leadingExtra: string;
  extraSections: ExtraReflectionSection[];
  matchedHeadings: Partial<Record<keyof ReflectionFormFields, string>>;
}

export interface ReflectionFieldMeta {
  label: string;
  heading: string;
  placeholder: string;
}

export const REFLECTION_FIELD_META: Record<
  ReflectionPeriodKind,
  Record<keyof ReflectionFormFields, ReflectionFieldMeta>
> = {
  daily: {
    summary: {
      label: '今日反思与总结',
      heading: '## ✍️ 今日反思与总结',
      placeholder: '写下今天的收获、卡点、情绪波动或关键判断…'
    },
    plans: {
      label: '未来计划增补',
      heading: '## 🎯 未来计划增补',
      placeholder: '补充明天或接下来要推进的具体事项…'
    },
    insights: {
      label: '个人成长感悟',
      heading: '## 🌱 个人成长感悟',
      placeholder: '记录值得长期记住的经验、方法论或心态变化…'
    }
  },
  weekly: {
    summary: {
      label: '本周反思与总结',
      heading: '## ✍️ 本周反思与总结',
      placeholder: '回顾本周最关键的产出、卡点与需要调整的地方…'
    },
    plans: {
      label: '未来计划增补',
      heading: '## 🎯 下周行动与决策',
      placeholder: '写下下周最重要的目标与需要拍板的决策…'
    },
    insights: {
      label: '个人成长感悟',
      heading: '## 🌱 个人成长感悟',
      placeholder: '沉淀本周获得的认知升级、习惯或协作经验…'
    }
  },
  monthly: {
    summary: {
      label: '本月反思与总结',
      heading: '## ✍️ 本月自评与复盘',
      placeholder: '总结本月核心突破、得失与状态变化…'
    },
    plans: {
      label: '未来计划增补',
      heading: '## 🗺️ 下月重点计划调整',
      placeholder: '调整下月重点目标、资源投入与节奏安排…'
    },
    insights: {
      label: '个人成长感悟',
      heading: '## 🌱 个人成长感悟',
      placeholder: '沉淀本月最珍贵的成长感悟与长期原则…'
    }
  }
};

type FieldKey = keyof ReflectionFormFields;
type FenceState = { char: '`' | '~'; len: number } | null;

const FIELD_ORDER: readonly FieldKey[] = ['summary', 'plans', 'insights'];

const SUMMARY_HEADING_RE = /反思与总结|自评与复盘|个人反思|今日反思|本周反思|本月反思/;
const PLANS_HEADING_RE = /未来计划增补|下周行动与决策|下月重点计划调整|未来计划|下周计划|下月计划/;
const INSIGHTS_HEADING_RE = /个人成长感悟|成长感悟|成长收获/;

function nextFenceState(line: string, current: FenceState): { state: FenceState; isFenceLine: boolean } {
  if (current) {
    const closeMatch = line.match(/^\s*(`{3,}|~{3,})\s*$/);
    if (
      closeMatch &&
      closeMatch[1][0] === current.char &&
      closeMatch[1].length >= current.len
    ) {
      return { state: null, isFenceLine: true };
    }
    return { state: current, isFenceLine: false };
  }
  const openMatch = line.match(/^\s*(`{3,}|~{3,})/);
  if (openMatch) {
    return {
      state: { char: openMatch[1][0] as '`' | '~', len: openMatch[1].length },
      isFenceLine: true
    };
  }
  return { state: null, isFenceLine: false };
}

function trimEdgeBlankLines(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end).join('\n');
}

function classifyHeading(headingText: string): FieldKey | null {
  if (SUMMARY_HEADING_RE.test(headingText)) return 'summary';
  if (PLANS_HEADING_RE.test(headingText)) return 'plans';
  if (INSIGHTS_HEADING_RE.test(headingText)) return 'insights';
  return null;
}

export function parseReflectionMarkdown(
  markdown: string,
  _kind: ReflectionPeriodKind = 'daily'
): ParsedReflectionForm {
  const normalized = (markdown ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let fence: FenceState = null;

  const leadingLines: string[] = [];
  const rawSections: Array<{ headingLine: string; headingText: string; lines: string[] }> = [];
  let current: { headingLine: string; headingText: string; lines: string[] } | null = null;

  for (const line of lines) {
    const fenceStep = nextFenceState(line, fence);
    const inFence = Boolean(fence) || fenceStep.isFenceLine;
    fence = fenceStep.state;

    if (!inFence) {
      const headingMatch = line.match(/^##\s+(.+)$/);
      if (headingMatch) {
        current = {
          headingLine: line.trimEnd(),
          headingText: headingMatch[1].replace(/\s+#+\s*$/, '').trim(),
          lines: []
        };
        rawSections.push(current);
        continue;
      }
    }

    if (current) {
      current.lines.push(line);
    } else {
      leadingLines.push(line);
    }
  }

  const fields: ReflectionFormFields = { summary: '', plans: '', insights: '' };
  const matchedHeadings: Partial<Record<FieldKey, string>> = {};
  const extraSections: ExtraReflectionSection[] = [];
  let matchedAnyStandard = false;

  for (const section of rawSections) {
    const key = classifyHeading(section.headingText);
    const body = trimEdgeBlankLines(section.lines);
    if (key && !matchedHeadings[key]) {
      matchedAnyStandard = true;
      matchedHeadings[key] = section.headingLine;
      fields[key] = body;
    } else {
      extraSections.push({ headingLine: section.headingLine, body });
    }
  }

  const leading = trimEdgeBlankLines(leadingLines);
  if (!matchedAnyStandard && leading) {
    fields.summary = leading;
    return {
      ...fields,
      leadingExtra: '',
      extraSections,
      matchedHeadings
    };
  }

  return {
    ...fields,
    leadingExtra: leading,
    extraSections,
    matchedHeadings
  };
}

export function serializeReflectionForm(
  fields: ReflectionFormFields,
  parsed: ParsedReflectionForm,
  kind: ReflectionPeriodKind
): string {
  const blocks: string[] = [];
  const leading = parsed.leadingExtra.replace(/\r\n?/g, '\n').trim();
  if (leading) {
    blocks.push(leading);
  }

  for (const key of FIELD_ORDER) {
    const heading = parsed.matchedHeadings[key] ?? REFLECTION_FIELD_META[kind][key].heading;
    const body = fields[key].replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
    blocks.push(body.trim() ? `${heading}\n\n${body}` : `${heading}\n`);
  }

  for (const section of parsed.extraSections) {
    const body = section.body.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
    blocks.push(body.trim() ? `${section.headingLine}\n\n${body}` : `${section.headingLine}\n`);
  }

  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

export function hasSubstantiveReflection(
  markdown: string | null | undefined,
  kind: ReflectionPeriodKind = 'daily'
): boolean {
  if (!markdown || !markdown.trim()) return false;
  const parsed = parseReflectionMarkdown(markdown, kind);
  if (parsed.leadingExtra.trim()) return true;
  if (parsed.summary.trim() || parsed.plans.trim() || parsed.insights.trim()) return true;
  return parsed.extraSections.some((section) => section.body.trim().length > 0);
}

export function extractReflectionPreview(
  markdown: string,
  kind: ReflectionPeriodKind = 'daily'
): {
  summary: string;
  plans: string;
  insights: string;
  extraText: string;
  hasContent: boolean;
} {
  const parsed = parseReflectionMarkdown(markdown, kind);
  const extraParts: string[] = [];
  if (parsed.leadingExtra.trim()) extraParts.push(parsed.leadingExtra.trim());
  for (const section of parsed.extraSections) {
    if (!section.body.trim()) continue;
    const title = section.headingLine.replace(/^##\s+/, '').trim();
    extraParts.push(`${title}：${section.body.trim()}`);
  }
  const summary = parsed.summary.trim();
  const plans = parsed.plans.trim();
  const insights = parsed.insights.trim();
  const extraText = extraParts.join('\n\n');
  return {
    summary,
    plans,
    insights,
    extraText,
    hasContent: Boolean(summary || plans || insights || extraText)
  };
}
