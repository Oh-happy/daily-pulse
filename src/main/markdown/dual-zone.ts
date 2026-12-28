import crypto from 'node:crypto';
import {
  AI_ZONE_END,
  AI_ZONE_START,
  USER_ZONE_END,
  USER_ZONE_START
} from '@shared/constants/markers';
import type {
  DualZoneIntegrityErrorCode,
  DualZoneReplaceResult,
  ParsedDualZoneDocument
} from '@shared/types';
import { buildDailyTemplate, buildMonthlyTemplate, buildWeeklyTemplate } from './templates';

const ALL_ZONE_MARKERS = [
  AI_ZONE_START,
  AI_ZONE_END,
  USER_ZONE_START,
  USER_ZONE_END
] as const;

export class DualZoneIntegrityError extends Error {
  readonly code: DualZoneIntegrityErrorCode;
  backupPath?: string;

  constructor(code: DualZoneIntegrityErrorCode, message: string) {
    super(message);
    this.name = 'DualZoneIntegrityError';
    this.code = code;
  }
}

export function computeSha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function findAllOccurrences(text: string, marker: string): number[] {
  const indices: number[] = [];
  let fromIndex = 0;
  while (fromIndex <= text.length) {
    const idx = text.indexOf(marker, fromIndex);
    if (idx === -1) {
      break;
    }
    indices.push(idx);
    fromIndex = idx + marker.length;
  }
  return indices;
}

interface FrontmatterRange {
  start: number;
  end: number;
  raw: string;
}

function findFrontmatterRange(raw: string): FrontmatterRange | null {
  const bomOffset = raw.startsWith('\uFEFF') ? 1 : 0;
  const start = bomOffset;

  let openingLen = 0;
  if (raw.startsWith('---\r\n', start)) {
    openingLen = 5;
  } else if (raw.startsWith('---\n', start)) {
    openingLen = 4;
  } else {
    return null;
  }

  let cursor = start + openingLen;
  while (cursor <= raw.length) {
    const nextLf = raw.indexOf('\n', cursor);
    const lineEnd = nextLf === -1 ? raw.length : nextLf;
    const rawLine = raw.slice(cursor, lineEnd);
    const lineWithoutCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (lineWithoutCr === '---') {
      const end = nextLf === -1 ? raw.length : nextLf + 1;
      return {
        start,
        end,
        raw: raw.slice(start, end)
      };
    }

    if (nextLf === -1) {
      break;
    }
    cursor = nextLf + 1;
  }

  return null;
}

function validateMarkerPair(
  starts: number[],
  ends: number[],
  label: string
): { hasMarkers: boolean; startIdx: number; endIdx: number } {
  if (starts.length > 1 || ends.length > 1) {
    throw new DualZoneIntegrityError(
      'DUPLICATE_MARKERS',
      `Detected duplicate ${label} zone markers (starts=${starts.length}, ends=${ends.length}).`
    );
  }
  if (starts.length === 1 && ends.length === 0) {
    throw new DualZoneIntegrityError(
      'UNMATCHED_START',
      `Detected ${label} start marker without matching end marker.`
    );
  }
  if (starts.length === 0 && ends.length === 1) {
    throw new DualZoneIntegrityError(
      'UNMATCHED_END',
      `Detected ${label} end marker without matching start marker.`
    );
  }
  if (starts.length === 1 && ends.length === 1) {
    if (ends[0] < starts[0]) {
      throw new DualZoneIntegrityError(
        'REVERSED_MARKERS',
        `Detected ${label} end marker appearing before start marker.`
      );
    }
    return { hasMarkers: true, startIdx: starts[0], endIdx: ends[0] };
  }
  return { hasMarkers: false, startIdx: -1, endIdx: -1 };
}

function stripOuterSingleNewlines(text: string): string {
  let result = text;
  if (result.startsWith('\r\n')) {
    result = result.slice(2);
  } else if (result.startsWith('\n')) {
    result = result.slice(1);
  }
  if (result.endsWith('\r\n')) {
    result = result.slice(0, -2);
  } else if (result.endsWith('\n')) {
    result = result.slice(0, -1);
  }
  return result;
}

function neutralizeMarkers(content: string, markers: readonly string[]): string {
  let result = content;
  for (const marker of markers) {
    if (result.includes(marker)) {
      const inner = marker.slice(4, -3).trim();
      result = result.split(marker).join(`<!-- ESCAPED:${inner} -->`);
    }
  }
  return result;
}

function formatBlockWithEol(text: string, eol: '\n' | '\r\n'): string {
  if (eol === '\r\n') {
    return text.replace(/\r?\n/g, '\r\n');
  }
  return text.replace(/\r\n/g, '\n');
}

/** 解析现有 Markdown 文本，校验标记完整性；若标记损坏抛出 DualZoneIntegrityError */
export function parseDualZoneMarkdown(raw: string): ParsedDualZoneDocument {
  const aiStarts = findAllOccurrences(raw, AI_ZONE_START);
  const aiEnds = findAllOccurrences(raw, AI_ZONE_END);
  const userStarts = findAllOccurrences(raw, USER_ZONE_START);
  const userEnds = findAllOccurrences(raw, USER_ZONE_END);

  const aiPair = validateMarkerPair(aiStarts, aiEnds, 'AI');
  const userPair = validateMarkerPair(userStarts, userEnds, 'USER');

  if (aiPair.hasMarkers && userPair.hasMarkers) {
    const aiRangeEnd = aiPair.endIdx + AI_ZONE_END.length;
    const userRangeEnd = userPair.endIdx + USER_ZONE_END.length;
    const overlaps = aiPair.startIdx < userRangeEnd && userPair.startIdx < aiRangeEnd;
    if (overlaps) {
      throw new DualZoneIntegrityError(
        'REVERSED_MARKERS',
        'AI zone and USER zone markers overlap or are improperly nested.'
      );
    }
  }

  const frontmatterRange = findFrontmatterRange(raw);
  const sha256 = computeSha256(raw);

  const prefixBeforeAi = aiPair.hasMarkers ? raw.slice(0, aiPair.startIdx) : '';
  const suffixAfterAi = aiPair.hasMarkers
    ? raw.slice(aiPair.endIdx + AI_ZONE_END.length)
    : raw;

  const aiContent = aiPair.hasMarkers
    ? stripOuterSingleNewlines(raw.slice(aiPair.startIdx + AI_ZONE_START.length, aiPair.endIdx))
    : '';

  let userContent = '';
  if (userPair.hasMarkers) {
    userContent = stripOuterSingleNewlines(
      raw.slice(userPair.startIdx + USER_ZONE_START.length, userPair.endIdx)
    );
  } else if (aiPair.hasMarkers) {
    userContent = suffixAfterAi;
  } else {
    userContent = frontmatterRange ? raw.slice(frontmatterRange.end) : raw;
  }

  return {
    raw,
    frontmatter: frontmatterRange ? frontmatterRange.raw : null,
    hasAiMarkers: aiPair.hasMarkers,
    hasUserMarkers: userPair.hasMarkers,
    aiContent,
    userContent,
    prefixBeforeAi,
    suffixAfterAi,
    sha256
  };
}

/**
 * 仅替换 AI 区块，逐字节保留 AI 区块之外的全部内容。
 * - 若 raw 为 null/undefined，则使用模板创建完整文档。
 * - 若 raw 无 AI 标记，保留全部原文并在 Frontmatter 后（或顶部）插入 AI 区块。
 * - 若 raw 标记损坏/重复，抛出 DualZoneIntegrityError（调用方负责备份后报错）。
 */
export function replaceAiZone(
  raw: string | null,
  newAiMarkdown: string,
  options: { kind: 'daily' | 'weekly' | 'monthly'; periodKey: string; title?: string }
): DualZoneReplaceResult {
  const safeAiMarkdown = neutralizeMarkers(newAiMarkdown, ALL_ZONE_MARKERS);

  if (raw === null || raw === undefined) {
    const normalizedForTemplate = formatBlockWithEol(safeAiMarkdown, '\n');
    const content =
      options.kind === 'daily'
        ? buildDailyTemplate(options.periodKey, normalizedForTemplate, options.title)
        : options.kind === 'weekly' ? buildWeeklyTemplate(options.periodKey, normalizedForTemplate, options.title)
        : buildMonthlyTemplate(options.periodKey, normalizedForTemplate, options.title);
    return {
      content,
      strategy: 'created_from_template',
      preservedUserBytes: true
    };
  }

  const parsed = parseDualZoneMarkdown(raw);
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n';
  const normalizedAiBody = formatBlockWithEol(safeAiMarkdown, eol);
  const wrappedAiBlock = `${AI_ZONE_START}${eol}${normalizedAiBody}${eol}${AI_ZONE_END}`;

  if (parsed.hasAiMarkers) {
    const content = parsed.prefixBeforeAi + wrappedAiBlock + parsed.suffixAfterAi;
    return {
      content,
      strategy: 'replaced_existing_zone',
      preservedUserBytes: true
    };
  }

  const frontmatterRange = findFrontmatterRange(raw);
  if (frontmatterRange) {
    const before = raw.slice(0, frontmatterRange.end);
    const after = raw.slice(frontmatterRange.end);
    const separator = after.length === 0 ? eol : `${eol}${eol}`;
    const content = `${before}${eol}${wrappedAiBlock}${separator}${after}`;
    return {
      content,
      strategy: 'inserted_after_frontmatter',
      preservedUserBytes: true
    };
  }

  const bomOffset = raw.startsWith('\uFEFF') ? 1 : 0;
  const bom = raw.slice(0, bomOffset);
  const rest = raw.slice(bomOffset);
  const separator = rest.length === 0 ? eol : `${eol}${eol}`;
  const content = `${bom}${wrappedAiBlock}${separator}${rest}`;
  return {
    content,
    strategy: 'inserted_at_top',
    preservedUserBytes: true
  };
}

/**
 * 仅更新用户手写区，逐字节保留 AI 区块及 Frontmatter。
 * - 存在 USER_ZONE 标记时替换其内部内容。
 * - 不存在 USER_ZONE 标记但存在 AI_ZONE 标记时，替换 AI_ZONE_END 之后的用户区内容并包裹 USER_ZONE 标记（不触碰 AI 区）。
 */
export function replaceUserZone(raw: string, newUserMarkdown: string): string {
  const parsed = parseDualZoneMarkdown(raw);
  const safeUserMarkdown = neutralizeMarkers(newUserMarkdown, ALL_ZONE_MARKERS);
  const eol: '\n' | '\r\n' = raw.includes('\r\n') ? '\r\n' : '\n';
  const normalizedUserBody = formatBlockWithEol(safeUserMarkdown, eol);
  const wrappedUserBlock = `${USER_ZONE_START}${eol}${normalizedUserBody}${eol}${USER_ZONE_END}`;

  if (parsed.hasUserMarkers) {
    const userStartIdx = raw.indexOf(USER_ZONE_START);
    const userEndIdx = raw.indexOf(USER_ZONE_END);
    return (
      raw.slice(0, userStartIdx) +
      wrappedUserBlock +
      raw.slice(userEndIdx + USER_ZONE_END.length)
    );
  }

  if (parsed.hasAiMarkers) {
    const aiEndIdx = raw.indexOf(AI_ZONE_END);
    const preservedThroughAi = raw.slice(0, aiEndIdx + AI_ZONE_END.length);
    return `${preservedThroughAi}${eol}${eol}---${eol}${eol}${wrappedUserBlock}${eol}`;
  }

  const frontmatterRange = findFrontmatterRange(raw);
  if (frontmatterRange) {
    return `${raw.slice(0, frontmatterRange.end)}${eol}${wrappedUserBlock}${eol}`;
  }

  const bomOffset = raw.startsWith('\uFEFF') ? 1 : 0;
  return `${raw.slice(0, bomOffset)}${wrappedUserBlock}${eol}`;
}
