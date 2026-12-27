import { AppError } from '@shared/types';
import { it, expect, vi, afterEach } from 'vitest';
import { DEFAULT_FEISHU_WORKSPACE_CONFIG as defaults } from '@shared/constants/defaults';
import { DailyPulseDatabase, FeishuDocMappingsRepository } from '@main/storage';
import {
  FeishuApiClient,
  FeishuDocxService,
  markdownToFeishuBlocks,
  plainText,
  type FeishuDocxBlock
} from '@main/feishu';
import { AI_ZONE_END, USER_ZONE_END } from '@shared/constants/markers';
const day = '2026-12-01';
const store = { getSecret: async () => 'fake' };
const dnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
const databases: DailyPulseDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});
async function fixture(wiki = false) {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  databases.push(db);
  const repo = new FeishuDocMappingsRepository(db);
  const client = new FeishuApiClient(
    {
      ...defaults,
      docContainerMode: wiki ? 'wiki' : 'folder',
      folderToken: 'folder',
      wikiSpaceId: 'space'
    },
    store
  );
  const blocks: FeishuDocxBlock[] = [];
  const deletes: unknown[] = [],
    sizes: number[] = [];
  let sequence = 0,
    revision = 1,
    deleted = false;
  const request = vi.fn(async (method: string, path: string, { body }: { body?: any } = {}) => {
    if (path.endsWith('/documents') || path.endsWith('/nodes')) {
      sequence++;
      deleted = false;
      blocks.length = 0;
      revision = 1;
      return {
        document: { document_id: 'doc' + sequence },
        node: { obj_token: 'doc' + sequence, node_token: 'wiki' }
      };
    }
    if (path.includes('batch_query')) return { metas: [{ url: 'file:///bad' }] };
    if (deleted) throw new AppError('NOT_FOUND', 'deleted');
    if (path.includes('/blocks?'))
      return {
        items: [
          { block_id: 'doc' + sequence, children: blocks.map((_, i) => String(i)) },
          ...blocks.map((b, i) => ({ ...b, block_id: String(i) }))
        ]
      };
    if (path.includes('/children')) {
      expect(path).toContain('document_revision_id=' + revision);
      if (method === 'DELETE') {
        deletes.push(body);
        blocks.splice(body.start_index, body.end_index - body.start_index);
      } else {
        sizes.push(body.children.length);
        blocks.splice(body.index, 0, ...body.children);
      }
      return { document_revision_id: ++revision };
    }
    return { document: { revision_id: revision } };
  });
  client.request = request as unknown as typeof client.request;
  const service = new FeishuDocxService(client, repo);
  return {
    client,
    service,
    blocks,
    deletes,
    sizes,
    repo,
    request,
    remove: () => {
      deleted = true;
    }
  };
}
it.each([true, false])(
  'creates a dual zone template and batches children (wiki %s)',
  async (wiki) => {
    const f = await fixture(wiki);
    const r = await f.service.writeAiZone('daily', day, 'text\n'.repeat(108));
    expect(r.documentUrl).toBe('https://feishu.cn/' + (wiki ? 'wiki/wiki' : 'docx/doc1'));
    expect(f.sizes).toEqual([50, 50, 14]);
    expect(f.blocks.map(plainText)).toContain(USER_ZONE_END);
    expect(f.repo.getByPeriod('daily', day)?.containerType).toBe(wiki ? 'wiki' : 'folder');
  }
);
it('only replaces AI children and includes all outside reflections in reads', async () => {
  const f = await fixture();
  const r = await f.service.writeAiZone('daily', day, 'a\nb');
  await f.service.writeUserZone('daily', day, 'private', r.revisionId);
  f.blocks.splice(-1, 0, { block_type: 27 }, { block_type: 999 });
  f.blocks.push(...markdownToFeishuBlocks('outside'));
  const tail = f.blocks.slice(3);
  await f.service.writeAiZone('daily', day, 'new');
  expect(f.deletes.at(-1)).toEqual({ start_index: 1, end_index: 3 });
  expect(f.blocks.slice(2)).toEqual(tail);
  expect(await f.service.readDoc('daily', day)).toMatchObject({
    aiContent: 'new',
    userContent: 'private\n[图片]\n[其他内容]',
    extraUserContent: 'outside'
  });
});
it.each(['missing', 'duplicate', 'reverse'])(
  'refuses %s boundaries without deleting',
  async (problem) => {
    const f = await fixture();
    await f.service.writeAiZone('daily', day, 'one');
    const i = f.blocks.findIndex((b) => plainText(b) === AI_ZONE_END);
    if (problem === 'missing') f.blocks.splice(i, 1);
    if (problem === 'duplicate') f.blocks.push(f.blocks[i]);
    if (problem === 'reverse') f.blocks.unshift(...f.blocks.splice(i, 1));
    await expect(f.service.writeAiZone('daily', day, 'two')).rejects.toMatchObject({
      code: 'DUAL_ZONE_INTEGRITY_ERROR'
    });
    expect(f.deletes).toEqual([]);
  }
);
it('serializes writes and rejects stale user changes', async () => {
  const f = await fixture();
  const a = await Promise.all(['a', 'b'].map((s) => f.service.writeAiZone('daily', day, s)));
  expect(a.map((x) => x.created)).toEqual([true, false]);
  await expect(
    f.service.writeUserZone('daily', day, 'user', a[0].revisionId)
  ).rejects.toMatchObject({ code: 'FEISHU_DOC_CONFLICT' });
  expect(f.deletes).toHaveLength(1);
});
it('rebuilds deleted documents and updates mapping', async () => {
  const f = await fixture();
  await f.service.writeAiZone('daily', day, 'text');
  f.remove();
  await f.service.writeAiZone('daily', day, 'text');
  expect(f.repo.getByPeriod('daily', day)?.documentId).toBe('doc2');
});
it('retries throttling and refreshes cached tenant token once on 401', async () => {
  const sleep = vi.fn(async () => {});
  const token = () => Response.json({ code: 0, tenant_access_token: 'mock', expire: 7200 });
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(token())
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'Retry-After': '9' } }))
    .mockResolvedValueOnce(Response.json({ code: 99991400 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(token())
    .mockResolvedValueOnce(Response.json({ code: 0, data: { ok: true } }));
  const client = new FeishuApiClient({ ...defaults, appId: 'app' }, store, {
    dnsLookup,
    fetchImpl,
    sleep
  });
  expect(await client.request('GET', '/open-apis/test')).toEqual({ ok: true });
  expect(sleep.mock.calls).toEqual([
    [5000, undefined],
    [1500, undefined]
  ]);
  expect(fetchImpl).toHaveBeenCalledTimes(6);
});
it('classifies forbidden scopes without reflecting the response body', async () => {
  const fetchImpl = vi.fn(async () =>
    Response.json(
      { msg: 'never disclose', error: { permission_violations: [{ subject: 'docx:document' }] } },
      { status: 403 }
    )
  );
  const client = new FeishuApiClient({ ...defaults, authMode: 'user_token' }, store, {
    dnsLookup,
    fetchImpl
  });
  await expect(client.request('GET', '/open-apis/test')).rejects.toMatchObject({
    code: 'FEISHU_PERMISSION_DENIED',
    details: { missingScopes: ['docx:document'] }
  });
});
it('does not forward credentials to a redirect or a private address', async () => {
  const fetchImpl = vi.fn(
    async () => new Response('', { status: 302, headers: { Location: 'https://example.org/' } })
  );
  const cfg = { ...defaults, authMode: 'user_token' as const };
  const client = new FeishuApiClient(cfg, store, { fetchImpl, dnsLookup });
  await expect(client.request('GET', '/open-apis/test')).rejects.toMatchObject({
    code: 'FEISHU_API_ERROR'
  });
  const blocked = new FeishuApiClient(cfg, store, {
    fetchImpl,
    dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }]
  });
  await expect(blocked.request('GET', '/open-apis/test')).rejects.toMatchObject({
    code: 'FEISHU_API_ERROR'
  });
  expect(fetchImpl).toHaveBeenCalledOnce();
});
it('never retries user credentials and aborts a throttled request', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 99991661 }))
    .mockResolvedValueOnce(Response.json({ code: 99991400 }));
  const controller = new AbortController();
  const client = new FeishuApiClient({ ...defaults, authMode: 'user_token' }, store, {
    fetchImpl,
    dnsLookup,
    sleep: async () => controller.abort()
  });
  await expect(client.request('GET', '/open-apis/test')).rejects.toMatchObject({
    code: 'FEISHU_AUTH_FAILED'
  });
  await expect(
    client.request('GET', '/open-apis/test', { signal: controller.signal })
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it('adds missing zones without deleting existing blocks and protects complex user content', async () => {
  const f = await fixture();
  await f.service.writeAiZone('daily', day, 'a');
  f.blocks.splice(0, f.blocks.length, { block_type: 27 });
  await f.service.writeAiZone('daily', day, 'b');
  await f.service.writeUserZone('daily', day, 'my notes');
  expect(f.blocks.some((x) => x.block_type === 27)).toBe(true);
  f.blocks.splice(-1, 0, { block_type: 31 });
  await expect(f.service.writeUserZone('daily', day, 'other')).rejects.toMatchObject({
    code: 'DUAL_ZONE_INTEGRITY_ERROR'
  });
  expect(f.deletes).toHaveLength(0);
});

it.each(['folder','wiki','parent','legacy'])('does not read or write an unrelated %s mapping', async change => {
  const f = await fixture(change !== 'folder');
  await f.service.writeAiZone('daily',day,'old');
  if (change === 'folder') f.client.config.folderToken = 'other';
  if (change === 'wiki') f.client.config.wikiSpaceId = 'other';
  if (change === 'parent') f.client.config.wikiParentNodeToken = 'other';
  if (change === 'legacy') {
    const mapping = f.repo.getByPeriod('daily', day)!;
    await f.repo.upsert({...mapping, wikiParentNodeToken: undefined});
  }
  f.request.mockClear();
  expect((await f.service.readDoc('daily',day)).exists).toBe(false);
  expect((await f.service.writeAiZone('daily',day,'new')).documentId).toBe('doc2');
  expect(f.request.mock.calls.some(([,path]) => path.includes('doc1'))).toBe(false);
});

it.each(['interrupt','conflict','missing'])('keeps original user blocks on %s during staging', async mode => {
  const f = await fixture();
  await f.service.writeUserZone('daily',day,'original');
  const original = f.request.getMockImplementation()!;
  let posted = 0;
  f.request.mockImplementation(async (method,path,options) => {
    if (method === 'POST' && ++posted === 2 && mode === 'interrupt') throw new Error('offline');
    if (posted && mode === 'conflict' && path.endsWith('/doc1')) return {document:{revision_id:99}};
    if (method === 'POST' && mode === 'missing') return {document_revision_id:3};
    return original(method,path,options);
  });
  await expect(f.service.writeUserZone('daily',day,'update\n'.repeat(mode==='missing'?1:80))).rejects.toThrow();
  expect(f.blocks.map(plainText)).toContain('original');
  expect(f.deletes).toHaveLength(0);
});

it.each(['mention_user','mention_doc','equation'])('protects inline %s in handwritten text', async key => {
  const f = await fixture();
  await f.service.writeAiZone('daily',day,'old');
  f.blocks.splice(-1,0,{block_type:2,text:{elements:[{[key]:{}}]}});
  await expect(f.service.writeUserZone('daily',day,'new')).rejects.toThrow(/飞书编辑/);
  expect(f.deletes).toHaveLength(0);
});

it('rejects a different document even with identical revision', async () => {
  const f = await fixture();
  const r = await f.service.writeAiZone('daily', day, 'original');
  await expect(f.service.writeAiZone('daily', day, 'wrong', r.revisionId, 'other'))
    .rejects.toMatchObject({ code: 'FEISHU_DOC_CONFLICT' });
  expect(f.deletes).toHaveLength(0);
});
