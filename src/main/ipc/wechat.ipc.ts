import crypto from 'node:crypto';
import path from 'node:path';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  isMessageImportPlatform,
  type ListWeChatImportsFilter,
  type ParsedWeChatMessage,
  type WeChatImportInput,
  type WeChatImportPreviewResult,
  type WeChatImportRecord,
  type WeChatImportSaveResult,
  type WeChatImportSourceType
} from '@shared/types';
import {
  WECHAT_SUPPORTED_EXTENSIONS,
} from '../collectors/wechat';
import { parseGenericTextFallback, parseWeChatFileContent, parseWeChatPastedText } from '../collectors/wechat/parsers';
import { redactWeChatText } from '../collectors/wechat/redactor';
import { isValidDailyPeriodKey } from '../markdown';
import { readConfig } from './collector.ipc';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

const MAX_PASTE_BYTES = 2 * 1024 * 1024;
const MAX_FILE_DROP_BYTES = 10 * 1024 * 1024;
const MAX_PREVIEW_SAMPLES = 20;
const ALLOWED_IMPORT_KEYS = new Set([
  'rawText',
  'sourceType',
  'platform',
  'fileName',
  'defaultDate',
  'chatName',
  'forceDate'
]);
const ALLOWED_FILTER_KEYS = new Set(['date', 'fromDate', 'toDate', 'limit']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value))
  );
}

function validateImportInput(raw: unknown): WeChatImportInput {
  if (!isPlainObject(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '消息导入参数必须为对象。');
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_IMPORT_KEYS.has(key)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `消息导入参数包含不支持的字段：${key}`);
    }
  }

  const sourceType = raw.sourceType;
  if (sourceType !== 'paste' && sourceType !== 'file_drop') {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'sourceType 仅支持 paste 或 file_drop。');
  }

  const platform = raw.platform === undefined ? 'wechat' : raw.platform;
  if (!isMessageImportPlatform(platform)) throw new AppError(ERROR_CODES.INVALID_INPUT, '不支持的消息来源平台。');

  if (typeof raw.rawText !== 'string' || raw.rawText.includes('\0') || raw.rawText.trim().length === 0) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '导入内容不能为空且不得包含空字节。');
  }

  const byteLen = Buffer.byteLength(raw.rawText, 'utf8');
  const maxBytes = sourceType === 'file_drop' ? MAX_FILE_DROP_BYTES : MAX_PASTE_BYTES;
  if (byteLen > maxBytes) {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      `导入内容过大（${Math.round(byteLen / 1024)} KiB，上限 ${Math.round(maxBytes / 1024 / 1024)} MiB）。`
    );
  }

  if (typeof raw.defaultDate !== 'string' || !isValidDailyPeriodKey(raw.defaultDate.trim())) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'defaultDate 必须为有效的 YYYY-MM-DD 日期。');
  }
  const defaultDate = raw.defaultDate.trim();

  let fileName: string | undefined;
  if (raw.fileName !== undefined) {
    if (typeof raw.fileName !== 'string' || raw.fileName.includes('\0')) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'fileName 格式无效。');
    }
    const trimmedName = raw.fileName.trim();
    if (trimmedName.length > 0) {
      if (
        trimmedName.length > 255 ||
        trimmedName.includes('/') ||
        trimmedName.includes('\\') ||
        trimmedName.includes('..')
      ) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, 'fileName 不得包含路径分隔符或上级目录引用。');
      }
      fileName = trimmedName;
    }
  }

  if (sourceType === 'file_drop') {
    if (!fileName) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '拖入文件导入必须提供文件名。');
    }
    const ext = path.extname(fileName).toLowerCase();
    if (!WECHAT_SUPPORTED_EXTENSIONS.has(ext)) {
      throw new AppError(
        ERROR_CODES.INVALID_INPUT,
        `不支持的消息导入文件格式：${ext || '无扩展名'}（仅支持 .txt/.md/.json/.csv/.html/.htm）`
      );
    }
  }

  let chatName: string | undefined;
  if (raw.chatName !== undefined) {
    if (typeof raw.chatName !== 'string' || raw.chatName.includes('\0') || raw.chatName.length > 128) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'chatName 必须为不超过 128 字符的有效字符串。');
    }
    const trimmedChat = raw.chatName.trim();
    if (trimmedChat) {
      chatName = trimmedChat;
    }
  }

  if (raw.forceDate !== undefined && typeof raw.forceDate !== 'boolean') {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'forceDate 必须为布尔值。');
  }

  return {
    rawText: raw.rawText,
    sourceType: sourceType as WeChatImportSourceType,
    platform,
    fileName,
    defaultDate,
    chatName,
    forceDate: Boolean(raw.forceDate)
  };
}

function validateListFilter(raw: unknown): ListWeChatImportsFilter | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '筛选参数必须为对象。');
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_FILTER_KEYS.has(key)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `筛选参数包含不支持的字段：${key}`);
    }
  }
  const out: ListWeChatImportsFilter = {};
  for (const key of ['date', 'fromDate', 'toDate'] as const) {
    const val = raw[key];
    if (val === undefined) continue;
    if (typeof val !== 'string' || !isValidDailyPeriodKey(val.trim())) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, `${key} 必须为有效的 YYYY-MM-DD 日期。`);
    }
    out[key] = val.trim();
  }
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== 'number' ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1 ||
      raw.limit > 500
    ) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'limit 必须为 1..500 之间的整数。');
    }
    out.limit = raw.limit;
  }
  return out;
}

function parseAndRedact(
  input: WeChatImportInput,
  deps: IpcDependencies
): { messages: ParsedWeChatMessage[]; warnings: string[] } {
  const wechatConfig = readConfig(deps.settingsRepo).wechat;
  const parseOpts = {
    defaultDate: input.defaultDate,
    defaultChatName: input.chatName,
    forceDate: input.forceDate,
    genericText: input.platform !== 'wechat'
  };
  // Redact common sensitive tokens before splitting generic raw text; per-message
  // redaction below still applies configured custom patterns and structured data.
  const rawText = parseOpts.genericText && !/\.(?:json|csv)$/i.test(input.fileName ?? '')
    ? redactWeChatText(input.rawText, wechatConfig)
    : input.rawText;
  let parsed =
    input.sourceType === 'file_drop'
      ? parseWeChatFileContent(rawText, input.fileName, parseOpts)
      : parseWeChatPastedText(rawText, parseOpts);

  if (parseOpts.genericText && !parsed.messages.length && input.rawText.trim()) {
    const fallback = parseGenericTextFallback(redactWeChatText(input.rawText, wechatConfig), parseOpts);
    parsed = { ...fallback, warnings: [...parsed.warnings.map(w => w.replace(/，已跳过该文件$/u, '，改用原文归档')), ...fallback.warnings] };
  }

  const sanitizedMessages: ParsedWeChatMessage[] = parsed.messages
    .map((msg) => {
      const chatName = redactWeChatText(input.chatName || msg.chatName || '未命名会话', wechatConfig);
      const sender = redactWeChatText(msg.sender || '未知', wechatConfig);
      const content = redactWeChatText(msg.content || '', wechatConfig);
      return {
        ...msg,
        chatName: chatName.trim().slice(0, 128) || '未命名会话',
        sender: sender.trim().slice(0, 64) || '未知',
        content
      };
    })
    .filter((msg) => msg.content.trim().length > 0);

  return { messages: sanitizedMessages, warnings: parsed.warnings };
}

function computeGroupSha256(
  date: string,
  chatName: string,
  messages: ParsedWeChatMessage[]
): string {
  const canonical = JSON.stringify({
    date,
    chatName,
    messages: messages.map((m) => ({
      t: m.localTime ?? '',
      s: m.sender,
      c: m.content
    }))
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function buildSummaryPreview(messages: ParsedWeChatMessage[]): string {
  return messages
    .slice(0, 3)
    .map((m) => `${m.sender}: ${m.content.replace(/\s+/g, ' ').slice(0, 120)}`)
    .join(' / ')
    .slice(0, 400);
}

export function registerWeChatIpcHandlers(deps: IpcDependencies): void {
  const repo = deps.wechatImportsRepo;
  if (!repo) {
    return;
  }

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.WECHAT_PREVIEW_IMPORT),
    (_event, rawInput: unknown): WeChatImportPreviewResult => {
      const input = validateImportInput(rawInput);
      const { messages, warnings } = parseAndRedact(input, deps);

      const dateDistribution: Record<string, number> = {};
      const chatsSet = new Set<string>();
      const participantsSet = new Set<string>();
      for (const msg of messages) {
        dateDistribution[msg.localDate] = (dateDistribution[msg.localDate] ?? 0) + 1;
        chatsSet.add(msg.chatName);
        participantsSet.add(msg.sender);
      }

      return {
        platform: input.platform,
        totalMessages: messages.length,
        dateDistribution,
        chats: [...chatsSet],
        participants: [...participantsSet],
        sampleMessages: messages.slice(0, MAX_PREVIEW_SAMPLES),
        warnings
      };
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.WECHAT_IMPORT_PASTED),
    async (_event, rawInput: unknown): Promise<WeChatImportSaveResult> => {
      const input = validateImportInput(rawInput);
      const { messages, warnings } = parseAndRedact(input, deps);

      const groups = new Map<string, { date: string; chatName: string; messages: ParsedWeChatMessage[] }>();
      for (const msg of messages) {
        const key = `${msg.localDate}\0${msg.chatName}`;
        const existing = groups.get(key);
        if (existing) {
          existing.messages.push(msg);
        } else {
          groups.set(key, {
            date: msg.localDate,
            chatName: msg.chatName,
            messages: [msg]
          });
        }
      }

      const imports: WeChatImportRecord[] = [];
      let skippedDuplicates = 0;
      let totalMessages = 0;

      for (const group of groups.values()) {
        const sha256 = computeGroupSha256(group.date, group.chatName, group.messages);
        if (repo.findByDateAndHash(group.date, sha256, input.platform)) {
          skippedDuplicates += 1;
          continue;
        }
        const participants = [...new Set(group.messages.map((m) => m.sender).filter(Boolean))];
        const created = await repo.create({
          importDate: group.date,
          sourceType: input.sourceType,
          platform: input.platform,
          sourceName: input.fileName ?? '',
          chatName: group.chatName,
          messageCount: group.messages.length,
          participants,
          messages: group.messages,
          summaryPreview: buildSummaryPreview(group.messages),
          contentSha256: sha256
        });
        imports.push(created);
        totalMessages += group.messages.length;
      }

      return {
        imports,
        skippedDuplicates,
        totalMessages,
        warnings
      };
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.WECHAT_LIST_IMPORTS),
    (_event, rawFilter?: unknown): WeChatImportRecord[] => {
      const filter = validateListFilter(rawFilter);
      return repo.list(filter);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.WECHAT_DELETE_IMPORT),
    async (_event, id: unknown): Promise<boolean> => {
      if (typeof id !== 'string' || !id.trim() || id.includes('\0') || id.length > 128) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '导入记录 ID 无效。');
      }
      return repo.delete(id.trim());
    }
  );
}
