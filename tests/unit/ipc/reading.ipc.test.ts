import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { expect, it, vi } from 'vitest';
import { summarizeArticle } from '@main/ipc/reading.ipc';
import type { AiRouter } from '@main/ai';
vi.mock('electron', () => ({ ipcMain: {} }));
const input = {
  url: 'https://example.com/?key=private',
  title: 'token=private',
  excerpt: 'token=private ' + '文'.repeat(13000),
  tags: ['token=private']
};
const generate = vi.fn();
const router = { generate } as unknown as AiRouter;
it.each(['file:///tmp/a', 'javascript:foo', 'ftp://site', 'https://', 'not a link'])(
  'rejects %s before generating',
  async (url) => {
    generate.mockClear();
    await expect(summarizeArticle(router, { ...input, url })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    });
    expect(generate).not.toHaveBeenCalled();
  }
);
it('scrubs all article fields, caps excerpts, and returns the routed provider and 3-5 points', async () => {
  generate.mockResolvedValueOnce({
    content:
      '```json\n' +
      JSON.stringify({ summaryPoints: ['1', '2', '3', '4', '5', '6'], suggestedTags: ['AI'] }) +
      '\n```',
    provider: 'cli',
    model: 'dsh'
  });
  expect(await summarizeArticle(router, input)).toEqual({
    summaryPoints: ['1', '2', '3', '4', '5'],
    suggestedTags: ['AI'],
    providerUsed: 'cli',
    modelUsed: 'dsh'
  });
  const { userPrompt } = generate.mock.calls.at(-1)![0];
  expect(JSON.parse(userPrompt).excerpt).toHaveLength(12000);
  expect(userPrompt).not.toContain('private');
});
it.each(['invalid', '{}', '{"summaryPoints":["1"],"suggestedTags":["AI"]}'])(
  'rejects unusable model output %s',
  async (content) => {
    generate.mockResolvedValueOnce({ content });
    await expect(summarizeArticle(router, input)).rejects.toMatchObject({
      code: 'AI_GENERATION_FAILED'
    });
  }
);

it('sanitizes individual fields before cutting and serializing', async () => {
  generate.mockResolvedValueOnce({ content: '{"summaryPoints":["1","2","3"],"suggestedTags":["AI"]}' });
  const secret = '-----BEGIN PRIVATE KEY-----\nprivate' + 'x'.repeat(13000) + '\n-----END PRIVATE KEY-----';
  await summarizeArticle(router, { ...input, excerpt: secret, tags: ['AKIA1234567890123456'] });
  expect(generate.mock.calls.at(-1)![0].userPrompt).not.toMatch(/private|AKIA|xxxxx/);
});

it('uses both edited reading prompts during long article processing while retaining JSON and no-tool guards', async () => {
  const call = vi.fn().mockResolvedValueOnce({ content: '首段要点' })
    .mockResolvedValueOnce({ content: '第二段要点' })
    .mockResolvedValueOnce({ content: '{"summaryPoints":["1","2","3"],"suggestedTags":["标签"]}' });
  const getPrompts = () => ({ ...DEFAULT_APP_SETTINGS['prompts.config'],
    overrides: { readingPart: 'CUSTOM_READING_PART', readingSummary: 'CUSTOM_READING_SUMMARY' } });
  const result = await summarizeArticle({ generate: call, getPrompts } as unknown as AiRouter, { ...input, excerpt: '文'.repeat(15000) });
  expect(result.summaryPoints).toHaveLength(3);
  expect(call.mock.calls[0][0].systemPrompt).toMatch(/CUSTOM_READING_PART.*禁止调用工具/s);
  expect(call.mock.calls[1][0].systemPrompt).toContain('CUSTOM_READING_PART');
  expect(call.mock.calls[2][0].systemPrompt).toMatch(/CUSTOM_READING_SUMMARY.*summaryPoints/s);
  expect(call.mock.calls[2][0].userPrompt).toContain('首段要点');
});
