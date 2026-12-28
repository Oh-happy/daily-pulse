import { stripGoalPlanMetadata } from '@shared/goal-plan-privacy';
import { scrubSensitiveText as scrubContextText } from '@shared/web-safety';
import { hasSubstantiveReflection, type ReflectionPeriodKind } from '@shared/reflection-form';
import { parseReadingMarkdown } from '@shared/reading';
import { MILESTONES_BLOCK_END, MILESTONES_BLOCK_START } from '@shared/constants/markers';
import { detectAiProduct } from '@shared/constants/ai-products';
import { AI_SESSION_DATE_EVIDENCE_VERSION, parseAiEventTime } from '../collectors/ai-sessions/date-evidence';
import { dateRange } from '../collectors/registry';
import { evidenceSummary } from '../collectors/ai-sessions/conversation-evidence';
import {
  type AppUsageReport,
  type CollectorId,
  type CollectorResult,
  type GrowthMilestone,
  type GrowthMilestoneCategory,
  type QuickNote
} from '@shared/types';

export const DEFAULT_CONTEXT_BUDGET_CHARS = 48_000;

const VALID_MILESTONE_CATEGORIES = new Set<GrowthMilestoneCategory>([
  'skill',
  'delivery',
  'breakthrough',
  'habit',
  'leadership'
]);

const COLLECTOR_LABELS: Record<CollectorId, string> = {
  git: 'Git 代码提交',
  ai_sessions: 'AI 编程助手会话',
  app_tracker: '电脑前台 App 专注时长',
  quick_notes: '每日随手记',
  wechat: '消息记录（手动导入及微信导出）',
  wecom: '企业微信摘要',
  feishu: '飞书日程/任务/文档',
  notion: 'Notion 页面与待办',
  ics: 'ICS 日历订阅',
  todo: '待办清单'
};

export function getPreviousMonth(targetMonth: string): string {
  const match = targetMonth.match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    throw new Error(`Invalid month key: ${targetMonth}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month === 1) {
    return `${String(year - 1).padStart(4, '0')}-12`;
  }
  return `${String(year).padStart(4, '0')}-${String(month - 1).padStart(2, '0')}`;
}

export function getWeekdayLabel(targetDate: string): string {
  const date = new Date(`${targetDate}T12:00:00`);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const labels = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return labels[date.getDay()] ?? '';
}

export { scrubContextText };

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  const suffix = `\n...（已按预算裁剪，省略 ${text.length - maxChars} 字符）`;
  if (maxChars <= suffix.length) return text.slice(0, maxChars - 1) + "…";
  const keep = maxChars - suffix.length;
  return `${text.slice(0, keep)}${suffix}`;
}

function formatRoadmapAndGoals(
  roadmap: string | null,
  goals: string | null | undefined,
  budget: number,
  scope: 'daily' | 'monthly'
): string {
  const cleanRoadmap = roadmap?.trim() ? scrubContextText(roadmap.trim().replace(/ <!-- plan-id:[a-f0-9-]{36} -->/gi, '')) : '';
  const hasContent = goals?.split(/\r?\n/).some(line => {
    const value = line.trim();
    return value && !/^(?:# 未来目标与长期计划|## (?:长期愿景|季度目标|本月重点)|> 本文件由 DailyPulse 与 Obsidian 双向同步，并自动纳入每日总结与月度成长的 AI 上下文。|> 目标与计划使用 Markdown 保存。工作汇报只使用为当前汇报确认的工作素材。)$/.test(value);
  });
  const cleanGoals = goals && hasContent ? scrubContextText(stripGoalPlanMetadata(goals).trim()) : '';

  if (!cleanGoals) {
    return cleanRoadmap
      ? truncateText(cleanRoadmap, budget)
      : truncateText('暂无 Plans/roadmap.md 路线图。', budget);
  }

  const guidance =
    scope === 'daily'
      ? '> 请对照以下长期目标与待办路线图，点评今日工作是否真正推进了长期目标，指出推进度、关键进展与潜在偏差。'
      : '> 请对照以下长期目标与待办路线图，复盘本月工作对长期目标的实际推进度、成长贡献与偏差原因，并据此给出下月聚焦建议。';
  const goalsHeader = '### 长期目标与计划（Plans/goals.md）';
  const roadmapHeader = '### 待办与路线图（Plans/roadmap.md）';

  if (!cleanRoadmap) {
    const overhead = guidance.length + goalsHeader.length + 3;
    const goalsBody = truncateText(cleanGoals, Math.max(0, budget - overhead));
    return truncateText(`${guidance}\n\n${goalsHeader}\n${goalsBody}`, budget);
  }

  const overhead = guidance.length + goalsHeader.length + roadmapHeader.length + 6;
  const contentBudget = Math.max(0, budget - overhead);
  let goalsBudget = Math.floor(contentBudget * 0.55);
  let roadmapBodyBudget = contentBudget - goalsBudget;

  if (cleanGoals.length < goalsBudget) {
    roadmapBodyBudget += goalsBudget - cleanGoals.length;
    goalsBudget = cleanGoals.length;
  } else if (cleanRoadmap.length < roadmapBodyBudget) {
    goalsBudget += roadmapBodyBudget - cleanRoadmap.length;
    roadmapBodyBudget = cleanRoadmap.length;
  }

  const goalsSection = `${goalsHeader}\n${truncateText(cleanGoals, goalsBudget)}`;
  const roadmapSection = `${roadmapHeader}\n${truncateText(cleanRoadmap, roadmapBodyBudget)}`;
  return truncateText(`${guidance}\n\n${goalsSection}\n\n${roadmapSection}`, budget);
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`;
  const hours = Math.floor(seconds / 3600);
  const mins = Math.round((seconds % 3600) / 60);
  return hours > 0 ? `${hours}小时${mins}分钟` : `${mins}分钟`;
}

function reportFromAppSnapshot(snapshot: CollectorResult): AppUsageReport {
  const apps = snapshot.items
    .filter((item) => item.category === 'app_usage')
    .map((item) => ({
      appId: item.id,
      appName: item.title,
      totalDurationSec: Number(item.metrics?.totalDurationSec ?? 0),
      percentage: Number(item.metrics?.percentage ?? 0),
      // CollectedItem does not carry window titles: do not recover them from summaries.
      topWindowTitles: [],
      hourlyDistribution: []
    }));
  return {
    periodKey: snapshot.targetDate,
    totalActiveSec: Number(snapshot.stats.totalActiveSec ?? 0),
    apps
  };
}

function formatCollectorSection(snapshot: CollectorResult, perSourceBudget: number): string {
  const label = COLLECTOR_LABELS[snapshot.collectorId] ?? snapshot.collectorId;
  const aiCollaboration = snapshot.collectorId === 'app_tracker'
    ? formatAiCollaboration(reportFromAppSnapshot(snapshot))
    : '';
  if (snapshot.status === 'skipped') {
    return '';
  }
  if (snapshot.status === 'failed') {
    return `#### ${label}\n- 状态：采集失败（${scrubContextText(snapshot.errorMessage ?? '未知错误')}）`;
  }
  if (snapshot.items.length === 0) {
    const warnLine =
      snapshot.warnings.length > 0
        ? `\n- 提示：${scrubContextText(snapshot.warnings.join('；'))}`
        : '';
    return `#### ${label}\n- 当日无记录${warnLine}${aiCollaboration ? `\n${aiCollaboration}` : ''}`;
  }

  const lines: string[] = [`#### ${label}（共 ${snapshot.items.length} 条，状态：${snapshot.status}）`];
  if (aiCollaboration) lines.push(aiCollaboration);
  if (snapshot.collectorId === 'ai_sessions')
    lines.push('- 会话按角色标注：当日请求仅表示当天询问/指派/跟进；当日助手回复只是当日文本，未独立核实；工具记录只证明出现调用或错误，不代表交付完成。对历史事项的讨论、回顾、只读审查、计划、失败和中间尝试，不得写成今日完成；只有另有当天直接交付证据才可归入核心成果，其他一律作为待核实的活动或进展。');
  if (snapshot.warnings.length > 0) {
    lines.push(`- 警告：${scrubContextText(snapshot.warnings.join('；'))}`);
  }

  let usedChars = lines.join('\n').length;
  let includedCount = 0;

  for (const item of snapshot.items) {
    const metadataOnly = snapshot.collectorId === 'ai_sessions' && item.metrics?.dateEvidence === 'metadata';
    const title = metadataOnly ? String(item.metrics?.agent ?? 'AI') + ' 当日会话活动（仅时间，具体事项未知）' : item.title;
    const isDialogue = snapshot.collectorId === 'ai_sessions' && item.metrics?.dateEvidence === 'event';
    const units: string[] = [];
    if (isDialogue) {
      for (const [key, label] of [['requests', '请求'], ['replies', '助手回复'], ['toolCalls', '工具发起记录'], ['toolResults', '工具返回记录'], ['errors', '明确协议错误']] as const) {
        const count = item.metrics?.[key];
        if (typeof count === 'number' && count > 0) units.push(label + ' ' + count);
      }
    }
    const titleLabel = isDialogue ? '当日会话主题（非交付证据）' : item.category;
    const parts: string[] = [`- **[${titleLabel}] ${scrubContextText(title)}**`];
    if (units.length) parts.push('【协议计数：' + units.join('，') + '】');
    if (!metadataOnly && item.projectOrContext) {
      parts.push(`（${scrubContextText(item.projectOrContext)}）`);
    }
    if (!metadataOnly && item.summary && item.summary !== item.title) {
      const compactSummary = isDialogue
        ? evidenceSummary(
            [scrubContextText(String(item.metrics?.requestExcerpt ?? ''))],
            [scrubContextText(String(item.metrics?.replyExcerpt ?? ''))], 280).replace(/\s+/g, ' ')
        : scrubContextText(item.summary).replace(/\s+/g, ' ').slice(0, 280);
      // New AI dialogue records are rendered only from the independently
      // bounded request/reply excerpts, never a free-form aggregate summary.
      if (compactSummary) parts.push(`：${compactSummary}`);
    }
    const line = parts.join('');
    if (usedChars + line.length + 1 > perSourceBudget) {
      lines.push(`- ...（其余 ${snapshot.items.length - includedCount} 条已按预算省略）`);
      break;
    }
    lines.push(line);
    usedChars += line.length + 1;
    includedCount += 1;
  }

  return lines.join('\n');
}

export interface BuildDailyContextInput {
  targetDate: string;
  snapshots: CollectorResult[];
  quickNotes: QuickNote[];
  roadmap: string | null;
  goals?: string | null;
  personalReflection?: string | null;
  budgetChars?: number;
}

export interface DailyContextOutput {
  weekday: string;
  collectedContext: string;
  userNotes: string;
  existingRoadmap: string;
  personalReflection: string;
  totalItems: number;
}

export function formatPersonalReflectionContext(
  reflection: string | null | undefined,
  kind: ReflectionPeriodKind,
  budget = 4_000
): string {
  if (!hasSubstantiveReflection(reflection, kind)) return '';
  const periodLabel = kind === 'daily' ? '当日' : kind === 'weekly' ? '本周' : '本月';
  const header = `### 用户已写${periodLabel}个人反思（仅供参考，严禁覆盖用户手写区）`;
  const body = truncateText(
    scrubContextText((reflection ?? '').trim()),
    Math.max(0, budget - header.length - 1)
  );
  return body ? `${header}\n${body}` : '';
}

export function buildDailyContext(input: BuildDailyContextInput): DailyContextOutput {
  const budget = input.budgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS;
  const roadmapBudget = Math.floor(budget * 0.15);
  const notesBudget = Math.floor(budget * 0.2);
  const collectorsBudget = Math.max(2_000, budget - roadmapBudget - notesBudget);

  const range = dateRange(input.targetDate);
  const activeSnapshots = input.snapshots.filter((s) => s.status !== 'skipped').map(s => {
    if (s.collectorId !== 'ai_sessions') return s;
    if (s.targetDate !== input.targetDate || s.stats.dateEvidenceVersion !== AI_SESSION_DATE_EVIDENCE_VERSION) {
      // Preserve the historical snapshot in storage, but never silently reuse
      // unverified whole-session snippets in the prompt of a new daily review.
      return { ...s, items: [], stats: {}, status: s.status === 'failed' ? 'failed' as const : 'partial' as const,
        warnings: ['AI 会话旧缓存未通过当日归属校验；请重新采集后生成，不用于本次总结。'] };
    }
    const items = s.items.filter(item => {
      if (item.category === 'ai_usage') return item.id.startsWith('ccswitch:' + input.targetDate + ':');
      if (!['event', 'metadata'].includes(String(item.metrics?.dateEvidence))) return false;
      const time = parseAiEventTime(item.timestamp);
      return time >= Date.parse(range.startIso) && time <= Date.parse(range.endIso);
    });
    return items.length === s.items.length ? s : { ...s, items, status: 'partial' as const,
      warnings: [...s.warnings, '无可靠当日时间或日期不符的 AI 会话内容已排除。'] };
  });
  const totalItems = activeSnapshots.reduce((sum, s) => sum + s.items.length, 0);

  let collectedContext: string;
  if (activeSnapshots.length === 0 || (totalItems === 0 && activeSnapshots.every((s) => s.status !== 'failed' && !s.warnings.length))) {
    collectedContext = '当日无自动采集记录（请在生成总结中如实说明，并引导用户在手写区补充）。';
  } else {
    const perSourceBudget = Math.max(
      1_200,
      Math.floor(collectorsBudget / Math.max(1, activeSnapshots.length))
    );
    const sections = activeSnapshots
      .map((snapshot) => formatCollectorSection(snapshot, perSourceBudget))
      .filter(Boolean);
    collectedContext = truncateText(
      sections.join('\n\n') || '当日无自动采集记录。',
      collectorsBudget
    );
  }

  const userNotes =
    input.quickNotes.length > 0
      ? truncateText(
          // Handwritten notes get first claim on the budget, regardless of capture order.
          [...input.quickNotes]
            .sort((a, b) => Number(a.tags.includes('网页摘录')) - Number(b.tags.includes('网页摘录')))
            .map((note) => {
              const tags = note.tags.length > 0 ? ` [${note.tags.map((t) => `#${scrubContextText(t)}`).join(' ')}]` : '';
              const pin = note.pinned ? '📌 ' : '';
              return `- ${pin}[${note.category}]${tags} ${scrubContextText(note.content)}`;
            })
            .join('\n'),
          notesBudget
        )
      : '当日暂无随手记。';

  const existingRoadmap = formatRoadmapAndGoals(
    input.roadmap,
    input.goals,
    roadmapBudget,
    'daily'
  );

  const personalReflection = formatPersonalReflectionContext(
    input.personalReflection,
    'daily',
    Math.min(4_000, Math.max(800, Math.floor(budget * 0.15)))
  );

  return {
    weekday: getWeekdayLabel(input.targetDate),
    collectedContext,
    userNotes,
    existingRoadmap,
    personalReflection,
    totalItems
  };
}

export interface DailyEntryForMonthly {
  date: string;
  aiSummary: string;
  userReflection: string;
}

export interface BuildMonthlyContextInput {
  readingMarkdown?: string;
  targetMonth: string;
  dailyEntries: DailyEntryForMonthly[];
  currentMonthReflection?: string | null;
  previousMonthSummary: string | null;
  monthlyAppStats: AppUsageReport;
  previousMonthAppStats: AppUsageReport | null;
  roadmap: string | null;
  goals?: string | null;
  existingMilestones: GrowthMilestone[];
  existingMilestonesMarkdown: string | null;
  quickNotesCount: number;
  budgetChars?: number;
}

export interface MonthlyContextOutput {
  dailySummaries: string;
  userReflections: string;
  previousMonthSummary: string;
  monthlyAppStats: string;
  roadmap: string;
  existingMilestones: string;
}

export function formatAiCollaboration(report: AppUsageReport): string {
  const products = new Map<string, { label: string; seconds: number }>();
  for (const app of report.apps) {
    // Stored titles have already passed the AppTracker sanitizer; never write them back out.
    const product = detectAiProduct(app.appName, app.topWindowTitles?.[0]?.title);
    if (!product) continue;
    const current = products.get(product.id) ?? { label: product.label, seconds: 0 };
    current.seconds += app.totalDurationSec;
    products.set(product.id, current);
  }
  const summary = [...products.values()]
    .sort((a, b) => b.seconds - a.seconds || a.label.localeCompare(b.label))
    .map((product) => `${product.label} ${formatDuration(product.seconds)}`)
    .join('、');
  return summary ? `- AI 工具协作：${summary}` : '';
}

function formatAppStatsComparison(
  current: AppUsageReport,
  previous: AppUsageReport | null
): string {
  if (current.totalActiveSec <= 0 || current.apps.length === 0) {
    return '本月暂无电脑 App 活动时长记录。';
  }

  const lines: string[] = [`- 本月总专注时长：${formatDuration(current.totalActiveSec)}`];
  const aiCollaboration = formatAiCollaboration(current);
  if (aiCollaboration) lines.push(aiCollaboration);
  if (previous && previous.totalActiveSec > 0) {
    const diffSec = current.totalActiveSec - previous.totalActiveSec;
    const pct = ((diffSec / previous.totalActiveSec) * 100).toFixed(1);
    const sign = diffSec >= 0 ? '+' : '';
    lines.push(
      `- 较上月（${formatDuration(previous.totalActiveSec)}）变化：${sign}${formatDuration(Math.abs(diffSec))}（${sign}${pct}%）`
    );
  }

  lines.push('| 应用 | 总时长 | 占比 |');
  lines.push('| --- | --- | --- |');
  for (const app of current.apps.slice(0, 12)) {
    lines.push(
      `| ${scrubContextText(app.appName)} | ${formatDuration(app.totalDurationSec)} | ${app.percentage.toFixed(1)}% |`
    );
  }
  return lines.join('\n');
}

function formatEntriesWithFairBudget(
  blocks: string[],
  budget: number,
  footer = ''
): string {
  const separator = '\n\n';
  if (blocks.length === 0) {
    return footer;
  }

  const reserveFooter = footer ? footer.length + separator.length : 0;
  const usableTotal = Math.max(0, budget - reserveFooter);
  const sepBudget = separator.length * Math.max(0, blocks.length - 1);
  const contentBudget = Math.max(0, usableTotal - sepBudget);
  const totalLen = blocks.reduce((sum, b) => sum + b.length, 0);

  let allocations: number[];
  if (totalLen <= contentBudget) {
    allocations = blocks.map((b) => b.length);
  } else {
    allocations = new Array<number>(blocks.length).fill(0);
    const remainingIndices = blocks
      .map((_, i) => i)
      .sort((a, b) => blocks[a].length - blocks[b].length);
    let remainingBudget = contentBudget;
    let remainingCount = remainingIndices.length;

    for (const idx of remainingIndices) {
      const share = Math.floor(remainingBudget / remainingCount);
      const granted = Math.min(blocks[idx].length, share);
      allocations[idx] = granted;
      remainingBudget -= granted;
      remainingCount -= 1;
    }
  }

  const formatted = blocks.map((block, i) => {
    const limit = allocations[i];
    if (block.length <= limit) return block;
    const nlIdx = block.indexOf('\n');
    const heading = nlIdx !== -1 ? block.slice(0, nlIdx) : '';
    const ellipsis = '…';
    if (heading && limit >= heading.length + 2) {
      const bodyLimit = limit - heading.length - 2;
      const body = block.slice(nlIdx + 1);
      return `${heading}\n${body.slice(0, bodyLimit)}${ellipsis}`;
    }
    if (heading) {
      return heading;
    }
    if (limit <= 0) {
      return block.slice(0, 1);
    }
    return `${block.slice(0, Math.max(0, limit - 1))}${ellipsis}`;
  });

  const joined = formatted.join(separator);
  return footer ? `${joined}${separator}${footer}` : joined;
}

export function buildMonthlyContext(input: BuildMonthlyContextInput): MonthlyContextOutput {
  const budget = input.budgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS;

  // Give user reflections high priority so personal insights are never starved out.
  const reflectionsBudget = Math.floor(budget * 0.25);
  const articles = parseReadingMarkdown(input.readingMarkdown ?? '')
    .filter(item => item.date.startsWith(input.targetMonth + '-'))
    .map(item => '- ' + [item.title, ...item.summaryPoints].map(scrubContextText).join(' · '));
  const reading = articles.length ? truncateText(
    '\n\n### 本月好文精读\n' + articles.join('\n'), Math.floor(budget * 0.05)
  ) : '';
  const dailyBudget = Math.floor(budget * 0.35) - reading.length;
  const prevBudget = Math.floor(budget * 0.14);
  const roadmapBudget = Math.floor(budget * 0.1);
  const milestonesBudget = Math.floor(budget * 0.08);
  const appStatsBudget = Math.max(1_500, budget - reflectionsBudget - dailyBudget - reading.length - prevBudget - roadmapBudget - milestonesBudget);

  const sortedEntries = [...input.dailyEntries].sort((a, b) => a.date.localeCompare(b.date));
  const quickNotesFooter = `（本月随手记总数：${input.quickNotesCount} 条）`;

  const aiBlocks = sortedEntries
    .filter((entry) => entry.aiSummary.trim().length > 0)
    .map((entry) => `#### ${entry.date}\n${scrubContextText(entry.aiSummary.trim())}`);
  const dailySummaries =
    aiBlocks.length > 0
      ? formatEntriesWithFairBudget(aiBlocks, dailyBudget, quickNotesFooter)
      : `本月暂无 Daily AI 日报文档${quickNotesFooter}。`;

  const reflectionBlocks = sortedEntries
    .filter((entry) => hasSubstantiveReflection(entry.userReflection, 'daily'))
    .map((entry) => `#### ${entry.date} 手写反思\n${scrubContextText(entry.userReflection.trim())}`);
  if (hasSubstantiveReflection(input.currentMonthReflection, 'monthly')) {
    reflectionBlocks.unshift(
      `#### ${input.targetMonth} 本月手写自评与感悟（仅供参考，严禁覆盖用户手写区）\n${scrubContextText(input.currentMonthReflection!.trim())}`
    );
  }
  const userReflections =
    reflectionBlocks.length > 0
      ? formatEntriesWithFairBudget(reflectionBlocks, reflectionsBudget)
      : '本月暂无用户手写反思内容。';

  const previousMonthSummary = input.previousMonthSummary?.trim()
    ? truncateText(scrubContextText(input.previousMonthSummary.trim()), prevBudget)
    : '暂无上月月度总结，跳过环比文本对比。';

  const monthlyAppStats = truncateText(
    formatAppStatsComparison(input.monthlyAppStats, input.previousMonthAppStats),
    appStatsBudget
  );

  const roadmap = formatRoadmapAndGoals(
    input.roadmap,
    input.goals,
    roadmapBudget,
    'monthly'
  );

  const milestoneLines: string[] = [];
  for (const m of input.existingMilestones.filter((item) => item.status === 'accepted')) {
    milestoneLines.push(`- [${m.periodKey}][${m.category}] ${scrubContextText(m.title)}：${scrubContextText(m.description)}`);
  }
  const existingMilestones =
    milestoneLines.length > 0
      ? truncateText(milestoneLines.join('\n'), milestonesBudget)
      : input.existingMilestonesMarkdown?.trim()
        ? truncateText(scrubContextText(input.existingMilestonesMarkdown.trim()), milestonesBudget)
        : '暂无已采纳的成长里程碑。';

  return {
    dailySummaries: dailySummaries + reading,
    userReflections,
    previousMonthSummary,
    monthlyAppStats,
    roadmap,
    existingMilestones
  };
}

export interface ParsedCandidateMilestone {
  title: string;
  category: GrowthMilestoneCategory;
  description: string;
  evidence: string;
}

export interface ExtractedMilestonesResult {
  cleanMarkdown: string;
  milestones: ParsedCandidateMilestone[];
  parseWarning?: string;
}

function normalizeMilestoneCategory(raw: unknown): GrowthMilestoneCategory {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase() as GrowthMilestoneCategory;
    if (VALID_MILESTONE_CATEGORIES.has(lower)) {
      return lower;
    }
  }
  return 'delivery';
}

export function extractMilestonesFromOutput(rawOutput: string): ExtractedMilestonesResult {
  const startIdx = rawOutput.indexOf(MILESTONES_BLOCK_START);
  const endIdx = rawOutput.indexOf(MILESTONES_BLOCK_END);

  if (startIdx !== -1 && (endIdx === -1 || endIdx <= startIdx)) {
    const cleanMarkdown = rawOutput
      .slice(0, startIdx)
      .split(MILESTONES_BLOCK_END)
      .join('')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return {
      cleanMarkdown,
      milestones: [],
      parseWarning: '里程碑标记不完整，已剥离尾部未闭合内容并降级为 0 条候选里程碑'
    };
  }

  if (startIdx === -1 && endIdx !== -1) {
    const cleanMarkdown = rawOutput
      .split(MILESTONES_BLOCK_END)
      .join('')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return {
      cleanMarkdown,
      milestones: [],
      parseWarning: '里程碑标记不完整，已降级为 0 条候选里程碑'
    };
  }

  if (startIdx === -1) {
    return {
      cleanMarkdown: rawOutput.trim(),
      milestones: []
    };
  }

  const before = rawOutput.slice(0, startIdx);
  const after = rawOutput.slice(endIdx + MILESTONES_BLOCK_END.length);
  const cleanMarkdown = `${before}\n${after}`.replace(/\n{3,}/g, '\n\n').trim();
  const blockInner = rawOutput
    .slice(startIdx + MILESTONES_BLOCK_START.length, endIdx)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!blockInner) {
    return { cleanMarkdown, milestones: [] };
  }

  try {
    const parsed: unknown = JSON.parse(blockInner);
    if (!Array.isArray(parsed)) {
      return {
        cleanMarkdown,
        milestones: [],
        parseWarning: '里程碑 JSON 不是数组，已降级为 0 条候选'
      };
    }

    const milestones: ParsedCandidateMilestone[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const title = typeof obj.title === 'string' ? scrubContextText(obj.title.trim()) : '';
      const description =
        typeof obj.description === 'string' ? scrubContextText(obj.description.trim()) : '';
      const evidence =
        typeof obj.evidence === 'string' ? scrubContextText(obj.evidence.trim()) : '';
      if (!title || !description) continue;
      milestones.push({
        title: title.slice(0, 120),
        category: normalizeMilestoneCategory(obj.category),
        description: description.slice(0, 1000),
        evidence: evidence.slice(0, 500)
      });
    }

    return { cleanMarkdown, milestones };
  } catch {
    return {
      cleanMarkdown,
      milestones: [],
      parseWarning: '里程碑 JSON 解析失败，已降级为 0 条候选里程碑'
    };
  }
}
