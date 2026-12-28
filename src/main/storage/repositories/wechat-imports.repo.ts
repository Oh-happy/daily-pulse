import crypto from 'node:crypto';
import { isMessageImportPlatform } from '@shared/types';
import type {
  ListWeChatImportsFilter,
  LocalDateString,
  MessageImportPlatform,
  ParsedWeChatMessage,
  WeChatImportRecord,
  WeChatImportSourceType
} from '@shared/types';
import type { DailyPulseDatabase } from '../database';

interface WeChatImportRow {
  id: string;
  import_date: string;
  source_type: string;
  platform: string;
  source_name: string;
  chat_name: string;
  message_count: number;
  participants_json: string;
  messages_json: string;
  summary_preview: string;
  content_sha256: string;
  created_at: string;
  updated_at: string;
}

export interface CreateWeChatImportInput {
  importDate: LocalDateString;
  sourceType: WeChatImportSourceType;
  platform?: MessageImportPlatform;
  sourceName?: string;
  chatName?: string;
  messageCount: number;
  participants: string[];
  messages: ParsedWeChatMessage[];
  summaryPreview: string;
  contentSha256: string;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const SELECT_COLS =
  'id, import_date, source_type, platform, source_name, chat_name, message_count, participants_json, messages_json, summary_preview, content_sha256, created_at, updated_at';

function parseParticipants(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
    return [];
  } catch {
    return [];
  }
}

function parseMessages(raw: string): ParsedWeChatMessage[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is ParsedWeChatMessage =>
          Boolean(item) && typeof item === 'object' && typeof (item as ParsedWeChatMessage).content === 'string'
      );
    }
    return [];
  } catch {
    return [];
  }
}

function normalizeSourceType(raw: string): WeChatImportSourceType {
  return raw === 'file_drop' ? 'file_drop' : 'paste';
}

function toRecord(row: WeChatImportRow): WeChatImportRecord {
  return {
    id: row.id,
    importDate: row.import_date,
    sourceType: normalizeSourceType(row.source_type),
    platform: isMessageImportPlatform(row.platform) ? row.platform : 'unknown',
    sourceName: row.source_name,
    chatName: row.chat_name,
    messageCount: Number(row.message_count) || 0,
    participants: parseParticipants(row.participants_json),
    messages: parseMessages(row.messages_json),
    summaryPreview: row.summary_preview,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class WeChatImportsRepository {
  private readonly db: DailyPulseDatabase;

  constructor(db: DailyPulseDatabase) {
    this.db = db;
  }

  async create(input: CreateWeChatImportInput): Promise<WeChatImportRecord> {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const sourceType: WeChatImportSourceType = input.sourceType === 'file_drop' ? 'file_drop' : 'paste';
    const platform = input.platform === undefined ? 'wechat' : input.platform;
    if (!isMessageImportPlatform(platform)) throw new Error('无效的消息来源平台');
    const sourceName = (input.sourceName ?? '').trim().slice(0, 255);
    const chatName = (input.chatName ?? '').trim().slice(0, 128) || '未命名会话';
    const participants = Array.isArray(input.participants)
      ? [...new Set(input.participants.map((p) => p.trim()).filter(Boolean))]
      : [];
    const messages = Array.isArray(input.messages) ? input.messages : [];
    const messageCount = Number.isInteger(input.messageCount) && input.messageCount >= 0
      ? input.messageCount
      : messages.length;
    const summaryPreview = (input.summaryPreview ?? '').slice(0, 1000);

    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO wechat_imports (
          id, import_date, source_type, platform, source_name, chat_name, message_count,
          participants_json, messages_json, summary_preview, content_sha256, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.importDate,
          sourceType,
          platform,
          sourceName,
          chatName,
          messageCount,
          JSON.stringify(participants),
          JSON.stringify(messages),
          summaryPreview,
          input.contentSha256,
          now,
          now
        ]
      );
    });
    await this.db.persist();

    return {
      id,
      importDate: input.importDate,
      sourceType,
      platform,
      sourceName,
      chatName,
      messageCount,
      participants,
      messages,
      summaryPreview,
      createdAt: now,
      updatedAt: now
    };
  }

  findByDateAndHash(importDate: LocalDateString, sha256: string, platform: MessageImportPlatform = 'wechat'): WeChatImportRecord | null {
    const row = this.db.get<WeChatImportRow>(
      `SELECT ${SELECT_COLS}
       FROM wechat_imports
       WHERE import_date = ? AND content_sha256 = ? AND platform = ?
       LIMIT 1`,
      [importDate, sha256, platform]
    );
    return row ? toRecord(row) : null;
  }

  listByDate(importDate: LocalDateString): WeChatImportRecord[] {
    const rows = this.db.all<WeChatImportRow>(
      `SELECT ${SELECT_COLS}
       FROM wechat_imports
       WHERE import_date = ?
       ORDER BY created_at DESC`,
      [importDate]
    );
    return rows.map(toRecord);
  }

  list(filter?: ListWeChatImportsFilter): WeChatImportRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter?.date) {
      clauses.push('import_date = ?');
      params.push(filter.date);
    }
    if (filter?.fromDate) {
      clauses.push('import_date >= ?');
      params.push(filter.fromDate);
    }
    if (filter?.toDate) {
      clauses.push('import_date <= ?');
      params.push(filter.toDate);
    }

    const rawLimit = filter?.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit)))
        : DEFAULT_LIMIT;

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.all<WeChatImportRow>(
      `SELECT ${SELECT_COLS}
       FROM wechat_imports
       ${whereSql}
       ORDER BY import_date DESC, created_at DESC
       LIMIT ?`,
      [...params, limit]
    );
    return rows.map(toRecord);
  }

  getById(id: string): WeChatImportRecord | null {
    const row = this.db.get<WeChatImportRow>(
      `SELECT ${SELECT_COLS}
       FROM wechat_imports
       WHERE id = ?`,
      [id]
    );
    return row ? toRecord(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const existing = this.getById(id);
    if (!existing) {
      return false;
    }
    this.db.run('DELETE FROM wechat_imports WHERE id = ?', [id]);
    await this.db.persist();
    return true;
  }
}
