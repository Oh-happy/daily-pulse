import { resolveRuntimeSystemPrompt } from '../ai/runtime-prompts';
import { scrubSensitiveText } from '@shared/web-safety';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { AppError, ERROR_CODES } from '@shared/types';
import type { ArticleInput, ArticleResult } from '@shared/types/review-chat';
import type { AiRouter } from '../ai';
import { sanitizePersistedUrl } from '../browser/url-safety';
import { trackRegisteredChannel, wrapIpc } from './index';

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((s) => typeof s === 'string' && s.trim());
}

const SINGLE_PASS_LIMIT = 14000;
const CHUNK_SIZE = 8000;
const MAX_CHUNKS = 6;

function splitIntoChunks(text: string, chunkSize: number, maxChunks: number): string[] {
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length && chunks.length < maxChunks) {
    let end = Math.min(text.length, cursor + chunkSize);
    if (end < text.length) {
      const newlineBreak = text.lastIndexOf('\n', end);
      if (newlineBreak > cursor + Math.floor(chunkSize * 0.6)) {
        end = newlineBreak;
      }
    }
    const piece = text.slice(cursor, end).trim();
    if (piece) chunks.push(piece);
    cursor = end;
  }
  return chunks;
}

export async function summarizeArticle(
  router: AiRouter,
  input: ArticleInput
): Promise<ArticleResult> {
  const url = sanitizePersistedUrl(input?.url);
  if (
    typeof input.title !== 'string' ||
    typeof input.excerpt !== 'string' ||
    !input.excerpt.trim() ||
    (input.tags !== undefined && !strings(input.tags))
  ) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '请提供文章标题和正文，标签须为字符串数组。');
  }
  const safeUrl = scrubSensitiveText(url);
  const safeTitle = scrubSensitiveText(input.title).slice(0, 500);
  const safeExcerpt = scrubSensitiveText(input.excerpt);
  const safeTags = input.tags?.slice(0, 20).map((t) => scrubSensitiveText(t).slice(0, 80));

  const promptConfig = router.getPrompts?.();
  let payloadExcerpt = safeExcerpt.slice(0, 12000);
  if (safeExcerpt.length > SINGLE_PASS_LIMIT) {
    const partPrompt = resolveRuntimeSystemPrompt(promptConfig, 'readingPart');
    const chunks = splitIntoChunks(safeExcerpt, CHUNK_SIZE, MAX_CHUNKS);
    const notes: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const part = await router.generate({
        systemPrompt:
          partPrompt,
        userPrompt: JSON.stringify({
          title: safeTitle,
          part: `${i + 1}/${chunks.length}`,
          content: chunks[i]
        })
      });
      notes.push(`【第 ${i + 1}/${chunks.length} 部分】\n${scrubSensitiveText(part.content).trim()}`);
    }
    payloadExcerpt = notes.join('\n\n').slice(0, 12000);
  }

  const result = await router.generate({
    systemPrompt:
      resolveRuntimeSystemPrompt(promptConfig, 'readingSummary'),
    userPrompt: JSON.stringify({
      url: safeUrl,
      title: safeTitle,
      excerpt: payloadExcerpt,
      tags: safeTags
    })
  });
  const invalid = new AppError(ERROR_CODES.AI_GENERATION_FAILED, '摘要格式无效，请重试。');
  let data;
  try {
    data = JSON.parse(result.content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    throw invalid;
  }
  if (
    !strings(data?.summaryPoints) ||
    data.summaryPoints.length < 3 ||
    !strings(data.suggestedTags) ||
    !data.suggestedTags.length
  )
    throw invalid;
  return {
    summaryPoints: data.summaryPoints.slice(0, 5).map(scrubSensitiveText),
    suggestedTags: data.suggestedTags.slice(0, 5).map(scrubSensitiveText),
    providerUsed: result.providerUsed ?? result.provider,
    modelUsed: result.modelUsed ?? result.model
  };
}

export function registerReadingIpcHandlers(router: AiRouter) {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.READING_SUMMARIZE_ARTICLE),
    (_, input: ArticleInput) => summarizeArticle(router, input)
  );
}
