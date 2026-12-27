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
