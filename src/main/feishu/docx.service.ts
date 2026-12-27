import {
  AI_ZONE_START,
  AI_ZONE_END,
  USER_ZONE_START,
  USER_ZONE_END
} from '@shared/constants/markers';
import {
  AppError,
  ERROR_CODES as E,
  isSecureLink,
  type FeishuDocMapping,
  type FeishuDualZoneDoc
} from '@shared/types';
import type { FeishuDocMappingsRepository } from '../storage';
import { assertSafeFeishuToken as id, FeishuApiClient, hash, SerialQueue } from './client';
import {
  canRewriteUserBlock,
  markerBlock,
  dividerBlock,
  plainText,
  markdownToFeishuBlocks,
  feishuBlocksToMarkdown,
  type FeishuDocxBlock as Block
} from './markdown-blocks';
type Kind = FeishuDocMapping['periodType'];
const base = '/open-apis/docx/v1/documents';
const path = (doc: string) => base + '/' + id(doc);
const markers = [AI_ZONE_START, AI_ZONE_END, USER_ZONE_START, USER_ZONE_END];
function broken(): never {
  throw new AppError(E.DUAL_ZONE_INTEGRITY_ERROR, '飞书云文档边界标记损坏或块不完整，已停止写入');
}
function scan(blocks: Block[]) {
  const indices = markers.map((m) => {
    const found = blocks
      .map((b, i) => {
        if (plainText(b).trim() !== m) return -1;
        if (b.block_type !== 2) broken();
        return i;
      })
      .filter((i) => i >= 0);
    if (found.length > 1) broken();
    return found[0] ?? -1;
  });
  const [a, b, u, v] = indices;
  const unmatched = (start: number, end: number) => (start === -1) !== (end === -1);
  if (unmatched(a, b) || unmatched(u, v) || a > b || u > v || (u >= 0 && b >= u)) broken();
  return { a, b, u, v };
}
function missing(e: unknown) {
  return e instanceof AppError && e.code === E.NOT_FOUND;
}
export class FeishuDocxService {
  constructor(
    private client: FeishuApiClient,
    private repo: FeishuDocMappingsRepository,
    private docLocks = new SerialQueue()
  ) {}
  matchesContainer(mapping: FeishuDocMapping) {
    const c = this.client.config;
    if (!mapping.containerToken || mapping.containerType !== c.docContainerMode) return false;
    return mapping.containerType === 'folder'
      ? mapping.containerToken === c.folderToken
      : mapping.containerToken === c.wikiSpaceId &&
        mapping.wikiParentNodeToken === (c.wikiParentNodeToken || '');
  }
  private async revision(doc: string) {
    const r = await this.client.request<{ document: { revision_id: number } }>('GET', path(doc));
    const rev = r?.document?.revision_id;
    if (!Number.isSafeInteger(rev) || rev < 1)
      throw new AppError(E.FEISHU_API_ERROR, '飞书未返回有效文档版本');
    return rev;
  }
  private async ensureDocument(periodType: Kind, periodKey: string, expected?: number | null) {
    const old = this.repo.getByPeriod(periodType, periodKey);
    if (old && this.matchesContainer(old)) {
      try {
        return { mapping: old, revisionId: await this.revision(old.documentId), created: false };
      } catch (e) {
        if (!missing(e)) throw e;
        console.warn('飞书文档已不存在', periodKey);
      }
    }
    if (expected != null)
      throw new AppError(E.FEISHU_DOC_CONFLICT, '原文档已不存在，请重新加载');
    const c = this.client.config;
    const title = [
      c.docTitlePrefix,
      periodKey,
      periodType === 'daily' ? '每日总结' : '月度成长大总结'
    ]
      .filter(Boolean)
      .join(' ');
    const wiki = c.docContainerMode === 'wiki';
    const containerToken = id(wiki ? c.wikiSpaceId : c.folderToken, '文档容器');
    let documentId: string,
      wikiNodeToken: string | null = null,
      revisionId = 1;
    if (wiki) {
      const { node } = await this.client.request<{
        node: { obj_token: string; node_token: string };
      }>('POST', '/open-apis/wiki/v2/spaces/' + containerToken + '/nodes', {
        body: {
          obj_type: 'docx',
          node_type: 'origin',
          title,
          ...(c.wikiParentNodeToken ? { parent_node_token: id(c.wikiParentNodeToken) } : {})
        }
      });
      documentId = id(node.obj_token);
      wikiNodeToken = id(node.node_token);
    } else {
      const { document } = await this.client.request<{
        document: { document_id: string; revision_id?: number };
      }>('POST', base, { body: { folder_token: containerToken, title } });
      documentId = id(document.document_id);
      revisionId =
        Number.isSafeInteger(document.revision_id) && document.revision_id! > 0
          ? document.revision_id!
          : 1;
    }
    let documentUrl =
      this.client.domain + (wikiNodeToken ? '/wiki/' + wikiNodeToken : '/docx/' + documentId);
    const meta = await this.client
      .request<{ metas?: { url?: string }[] }>('POST', '/open-apis/drive/v1/metas/batch_query', {
        body: { request_docs: [{ doc_token: documentId, doc_type: 'docx' }], with_url: true }
      })
      .catch(() => null);
    const url = meta?.metas?.[0]?.url;
    if (isSecureLink(url)) documentUrl = url;
    const mapping = await this.repo.upsert({
      periodType,
      periodKey,
      documentId,
      documentUrl,
      title,
      containerType: c.docContainerMode,
      containerToken,
      wikiNodeToken,
      wikiParentNodeToken: wiki ? c.wikiParentNodeToken || '' : null,
      lastRevisionId: revisionId,
      lastAiSha256: null,
      lastUserSha256: null
    });
    return { mapping, revisionId, created: true };
  }
  private async snapshot(doc: string) {
    const map = new Map<string, Block>();
    let cursor = '';
    for (let i = 0; i < 20; i++) {
      const data = await this.client.request<{
        items: Block[];
        has_more?: boolean;
        page_token?: string;
      }>('GET', path(doc) + '/blocks?page_size=500&document_revision_id=-1' + cursor);
      for (const b of data.items) if (b.block_id) map.set(b.block_id, b);
      if (!data.has_more) {
        const root = map.get(doc);
        if (!root) broken();
        const blocks = (root.children ?? []).map((k) => map.get(k) ?? broken());
        return { blocks, map, ...scan(blocks) };
      }
      if (!data.page_token) broken();
      cursor = '&page_token=' + encodeURIComponent(data.page_token);
    }
    return broken();
  }
  async readDoc(periodType: Kind, periodKey: string): Promise<FeishuDualZoneDoc> {
    const empty = {
      periodType,
      periodKey,
      exists: false,
      documentId: null,
      documentUrl: null,
      title: '',
      revisionId: null,
      hasAiMarkers: false,
      hasUserMarkers: false,
      aiContent: '',
      userContent: ''
    };
    const m = this.repo.getByPeriod(periodType, periodKey);
    if (!m || !this.matchesContainer(m)) return empty;
    try {
      const revisionId = await this.revision(m.documentId);
      const { blocks, map, a, b, u, v } = await this.snapshot(m.documentId);
      const outside = blocks.filter(
        (block, i) =>
          (i < a || i > b) &&
          (i < u || i > v) &&
          !(block.block_type === 22 && (i === b + 1 || i === u - 1))
      );
      const extra = feishuBlocksToMarkdown(outside, map);
      return {
        periodType,
        periodKey,
        exists: true,
        documentId: m.documentId,
        documentUrl: isSecureLink(m.documentUrl) ? m.documentUrl : null,
        title: m.title,
        revisionId,
        lastSyncedAt: m.lastSyncedAt,
        hasAiMarkers: a >= 0,
        hasUserMarkers: u >= 0,
        aiContent: a < 0 ? '' : feishuBlocksToMarkdown(blocks.slice(a + 1, b), map),
        userContent: u < 0 ? extra : feishuBlocksToMarkdown(blocks.slice(u + 1, v), map),
        extraUserContent: u < 0 ? '' : extra
      };
    } catch (e) {
      if (missing(e)) return empty;
      throw e;
    }
  }
  writeAiZone(kind: Kind, key: string, s: string, expected?: number | null, expectedDocumentId?: string | null) {
    return this.write(kind, key, s, false, expected, expectedDocumentId);
  }
  writeUserZone(kind: Kind, key: string, s: string, expected?: number | null) {
    return this.write(kind, key, s, true, expected);
  }
  private write(kind: Kind, key: string, s: string, user: boolean, expected?: number | null, expectedDocumentId?: string | null) {
    return this.docLocks.run(kind + ':' + key, async () => {
      const { mapping, created, revisionId } = await this.ensureDocument(kind, key, expected);
      const { documentId, documentUrl } = mapping;
      if ((expectedDocumentId !== undefined && expectedDocumentId !== (created ? null : documentId)) ||
          (expected === null ? !created : expected !== undefined && expected !== revisionId))
        throw new AppError(E.FEISHU_DOC_CONFLICT, '飞书文档已被修改，请刷新合并或覆盖保存', {
          currentRevisionId: revisionId,
          documentUrl
        });
      const { blocks, a, b, u, v } = await this.snapshot(documentId);
      const start = user ? u : a,
        end = user ? v : b;
      // Unsupported user blocks must never be replaced with lossy Markdown placeholders.
      if (
        user &&
        start >= 0 &&
        blocks
          .slice(start + 1, end)
          .some(block => !canRewriteUserBlock(block))
      )
        throw new AppError(
          E.DUAL_ZONE_INTEGRITY_ERROR,
          '手写区含无法无损回写的复杂块，请在飞书编辑'
        );
      let index = start + 1;
      let payload = markdownToFeishuBlocks(s);
      const childrenPath = path(documentId) + '/blocks/' + id(documentId) + '/children';
      // Pin each mutation to the snapshot version so concurrent edits cannot shift the deletion range.
      let version = revisionId;
      async function mutate(client: FeishuApiClient, method: string, body: unknown) {
        const data = await client.request<{ document_revision_id?: number }>(
          method,
          childrenPath +
            (method === 'DELETE' ? '/batch_delete' : '') +
            '?document_revision_id=' +
            version,
          { body }
        );
        const next = data?.document_revision_id ?? version + 1;
        if (!Number.isSafeInteger(next) || next <= version) {
          throw new AppError(E.FEISHU_DOC_CONFLICT, '飞书文档版本异常，请重新加载');
        }
        version = next;
      }
      if (!blocks.length) {
        payload = [
          markerBlock(AI_ZONE_START),
          ...(user ? [] : payload),
          markerBlock(AI_ZONE_END),
          dividerBlock(),
          markerBlock(USER_ZONE_START),
          ...(user
            ? payload
            : markdownToFeishuBlocks(kind === 'daily' ? '## 今日反思' : '## 月度反思')),
          markerBlock(USER_ZONE_END)
        ];
      } else if (start < 0) {
        if (user) index = blocks.length;
        payload = user
          ? [dividerBlock(), markerBlock(USER_ZONE_START), ...payload, markerBlock(USER_ZONE_END)]
          : [markerBlock(AI_ZONE_START), ...payload, markerBlock(AI_ZONE_END), dividerBlock()];
      }
      // Stage inside the zone after its old contents. Until the final version-pinned
      // delete, a failed batch or competing edit leaves every original block intact.
      const insertAt = start >= 0 ? end : index;
      for (let i = 0; i < payload.length; i += 50)
        await mutate(this.client, 'POST', { index: insertAt + i, children: payload.slice(i, i + 50) });
      if (start >= 0 && end > index) {
        const staged = await this.snapshot(documentId);
        if ((user ? staged.v : staged.b) !== end + payload.length ||
            payload.some((block, i) => {
              const actual = staged.blocks[end + i];
              return !actual || actual.block_type !== block.block_type || plainText(actual) !== plainText(block);
            }) || await this.revision(documentId) !== version) {
          throw new AppError(E.FEISHU_DOC_CONFLICT, '新内容校验失败，原内容已保留，请在飞书核对');
        }
        await mutate(this.client, 'DELETE', { start_index: index, end_index: end });
      }
      const latest = await this.revision(documentId);
      await this.repo.upsert({
        ...mapping,
        lastRevisionId: latest,
        lastSyncedAt: new Date().toISOString(),
        ...(user ? { lastUserSha256: hash(s) } : { lastAiSha256: hash(s) })
      });
      return { documentId, documentUrl, revisionId: latest, created };
    });
  }
}
