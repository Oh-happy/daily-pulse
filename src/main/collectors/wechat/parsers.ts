import path from 'node:path';
import type {
  ParsedWeChatMessage,
  WeChatMessageType,
  WeChatParseOptions,
  WeChatParseOutput
} from '@shared/types';

const DEFAULT_MAX_MESSAGES = 5000;
const MAX_CONTENT_CHARS = 2000;
const DEFAULT_CHAT_NAME = '未命名会话';

const CHAT_TITLE_HASH_RE = /^#{1,2}\s+(.{1,120}?)\s*$/;
const CHAT_TITLE_CORNER_RE = /^「(.{1,100}?)的聊天记录」\s*$/;
const CHAT_TITLE_DASH_RE = /^[—–-]{2,}\s*(.{1,100}?)\s*的聊天记录\s*[—–-]{2,}\s*$/;

const DATE_SEP_DECORATED_RE =
  /^[=\-_—–\s]{2,}(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?[=\-_—–\s]{2,}$/;
const DATE_SEP_ZH_RE = /^(\d{4})年(\d{1,2})月(\d{1,2})日\s*$/;
const DATE_SEP_PLAIN_RE = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s*$/;

// Format A: 张三 2026-12-27 14:30:05 (optional inline colon content)
const FORMAT_A_RE =
  /^(.{1,64}?)\s+(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?\s+(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*[:：]\s*(.*))?$/;
// Format B: [2026-12-27 14:30:05] 张三: 内容  or  2026-12-27 14:30:05 张三
const FORMAT_B_COLON_RE =
  /^\[?(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+([^:：]{1,64}?)\s*[:：]\s*(.*)$/;
const FORMAT_B_PLAIN_RE =
  /^\[?(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+(.{1,64}?)\s*$/;
// Format C: 张三 14:30(:05)
const FORMAT_C_RE = /^(.{1,64}?)\s+(\d{1,2}:\d{2}(?::\d{2})?)\s*$/;
// Format D: 张三: 内容 (only used when document has zero timestamped headers)
const FORMAT_D_RE = /^([^\s:：][^:：]{0,48}?)\s*[:：]\s+(.+)$/;

const NON_SENDER_PREFIX_RE = /^(?:https?|ftp|mailto|file|note|tips|warning|error|http)$/i;
const BULLET_PREFIX_RE = /^[-*+•]\s+/;

function normalizeNewlines(raw: string): string {
  return raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeDateParts(yStr: string, mStr: string, dStr: string): string | null {
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const dt = new Date(year, month - 1, day, 12, 0, 0);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function normalizeTimeString(rawTime: string): string | null {
  const match = rawTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = match[3] !== undefined ? Number(match[3]) : undefined;
  if (h < 0 || h > 23 || m < 0 || m > 59 || (s !== undefined && (s < 0 || s > 59))) {
    return null;
  }
  return s !== undefined ? `${pad2(h)}:${pad2(m)}:${pad2(s)}` : `${pad2(h)}:${pad2(m)}`;
}

function buildLocalTimestamp(localDate: string, localTime?: string): string | undefined {
  if (!localTime) return undefined;
  const timeNorm = localTime.length === 5 ? `${localTime}:00` : localTime;
  const dt = new Date(`${localDate}T${timeNorm}`);
  if (Number.isNaN(dt.getTime())) return undefined;
  return dt.toISOString();
}

function parseFlexibleTime(
  raw: unknown,
  fallbackDate: string
): { localDate: string; localTime?: string; timestamp?: string } {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e11 ? raw : raw > 1e9 ? raw * 1000 : NaN;
    if (Number.isFinite(ms)) {
      const dt = new Date(ms);
      if (!Number.isNaN(dt.getTime())) {
        return {
          localDate: `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`,
          localTime: `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`,
          timestamp: dt.toISOString()
        };
      }
    }
  }

  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      return parseFlexibleTime(Number(trimmed), fallbackDate);
    }

    // Local date-time without timezone suffix: avoid UTC shifting.
    const localDtMatch = trimmed.match(
      /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[T\s]+(\d{1,2}:\d{2}(?::\d{2})?))?$/
    );
    if (localDtMatch) {
      const dateStr = normalizeDateParts(localDtMatch[1], localDtMatch[2], localDtMatch[3]);
      if (dateStr) {
        const timeStr = localDtMatch[4] ? normalizeTimeString(localDtMatch[4]) ?? undefined : undefined;
        return {
          localDate: dateStr,
          localTime: timeStr,
          timestamp: buildLocalTimestamp(dateStr, timeStr)
        };
      }
    }

    // Full ISO-8601 string with timezone indicator.
    const parsedMs = Date.parse(trimmed);
    if (Number.isFinite(parsedMs)) {
      const dt = new Date(parsedMs);
      return {
        localDate: `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`,
        localTime: `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`,
        timestamp: dt.toISOString()
      };
    }

    const timeOnly = normalizeTimeString(trimmed);
    if (timeOnly) {
      return {
        localDate: fallbackDate,
        localTime: timeOnly,
        timestamp: buildLocalTimestamp(fallbackDate, timeOnly)
      };
    }
  }

  return { localDate: fallbackDate };
}

export function detectWeChatMessageType(content: string): WeChatMessageType {
  const trimmed = content.trim();
  if (!trimmed) return 'other';
  if (/\[(?:图片|动画表情|表情)\]/.test(trimmed)) return 'image';
  if (/\[文件(?:\s*[:：]|])/.test(trimmed)) return 'file';
  if (/\[(?:链接|小程序|卡片)\]/.test(trimmed)) return 'link';
  if (/\[语音\]/.test(trimmed)) return 'voice';
  if (/\[视频(?:号)?\]/.test(trimmed)) return 'video';
  if (/^(?:你撤回了一条消息|.+撤回了一条消息|以上是打招呼的内容|.+邀请.+加入了群聊|.+拍了拍.+)/.test(trimmed)) {
    return 'system';
  }
  return 'text';
}

function finalizeMessages(
  messages: ParsedWeChatMessage[],
  warnings: string[],
  options: WeChatParseOptions
): WeChatParseOutput {
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_MESSAGES;
  const trimmedList = messages.slice(0, maxMessages);
  if (messages.length > maxMessages) {
    warnings.push(`消息数量超过单次上限（${maxMessages} 条），已截断`);
  }

  const normalized = trimmedList.map((msg) => {
    const content = msg.content.trim().slice(0, MAX_CONTENT_CHARS);
    const localDate = options.forceDate ? options.defaultDate : msg.localDate;
    const timestamp =
      options.forceDate && msg.localTime
        ? buildLocalTimestamp(localDate, msg.localTime)
        : msg.timestamp ?? buildLocalTimestamp(localDate, msg.localTime);
    return {
      ...msg,
      chatName: (msg.chatName || options.defaultChatName || DEFAULT_CHAT_NAME).trim().slice(0, 128),
      sender: (msg.sender || '未知').trim().slice(0, 64),
      localDate,
      timestamp,
      content,
      msgType: msg.msgType && msg.msgType !== 'text' ? msg.msgType : detectWeChatMessageType(content)
    };
  });

  const detectedDates = [...new Set(normalized.map((m) => m.localDate))].sort();
  const detectedChats = [...new Set(normalized.map((m) => m.chatName))];
  return {
    messages: normalized,
    detectedDates,
    detectedChats,
    warnings
  };
}

function matchDateSeparator(line: string): string | null {
  const decorated = line.match(DATE_SEP_DECORATED_RE);
  if (decorated) return normalizeDateParts(decorated[1], decorated[2], decorated[3]);
  const zh = line.match(DATE_SEP_ZH_RE);
  if (zh) return normalizeDateParts(zh[1], zh[2], zh[3]);
  const plain = line.match(DATE_SEP_PLAIN_RE);
  if (plain) return normalizeDateParts(plain[1], plain[2], plain[3]);
  return null;
}

function matchChatTitle(line: string): string | null {
  const corner = line.match(CHAT_TITLE_CORNER_RE);
  if (corner) return corner[1].trim();
  const dash = line.match(CHAT_TITLE_DASH_RE);
  if (dash) return dash[1].trim();
  const hash = line.match(CHAT_TITLE_HASH_RE);
  if (hash) {
    const title = hash[1].trim();
    if (!matchDateSeparator(title)) return title;
  }
  return null;
}

interface MatchedHeader {
  sender: string;
  localDate?: string;
  localTime?: string;
  inlineContent?: string;
}

function matchTimestampHeader(line: string): MatchedHeader | null {
  const mA = line.match(FORMAT_A_RE);
  if (mA) {
    const dateStr = normalizeDateParts(mA[2], mA[3], mA[4]);
    const timeStr = normalizeTimeString(mA[5]);
    const sender = mA[1].trim();
    if (dateStr && timeStr && sender && !/^https?:\/\//i.test(sender)) {
      return {
        sender,
        localDate: dateStr,
        localTime: timeStr,
        inlineContent: mA[6] !== undefined ? mA[6] : undefined
      };
    }
  }

  const mBC = line.match(FORMAT_B_COLON_RE);
  if (mBC) {
    const dateStr = normalizeDateParts(mBC[1], mBC[2], mBC[3]);
    const timeStr = normalizeTimeString(mBC[4]);
    const sender = mBC[5].trim();
    if (dateStr && timeStr && sender) {
      return {
        sender,
        localDate: dateStr,
        localTime: timeStr,
        inlineContent: mBC[6]
      };
    }
  }

  const mBP = line.match(FORMAT_B_PLAIN_RE);
  if (mBP) {
    const dateStr = normalizeDateParts(mBP[1], mBP[2], mBP[3]);
    const timeStr = normalizeTimeString(mBP[4]);
    const sender = mBP[5].trim();
    if (dateStr && timeStr && sender) {
      return {
        sender,
        localDate: dateStr,
        localTime: timeStr
      };
    }
  }

  const mC = line.match(FORMAT_C_RE);
  if (mC) {
    const timeStr = normalizeTimeString(mC[2]);
    const sender = mC[1].trim();
    if (timeStr && sender && !/^https?:\/\//i.test(sender) && !BULLET_PREFIX_RE.test(sender)) {
      return {
        sender,
        localTime: timeStr
      };
    }
  }

  return null;
}

function matchColonHeader(line: string): MatchedHeader | null {
  if (BULLET_PREFIX_RE.test(line)) return null;
  const mD = line.match(FORMAT_D_RE);
  if (!mD) return null;
  const sender = mD[1].trim();
  const inlineContent = mD[2].trim();
  if (!sender || !inlineContent) return null;
  if (NON_SENDER_PREFIX_RE.test(sender) || /^https?:\/\//i.test(sender)) return null;
  if (/^\d{4}[-/年]/.test(sender) || /^\/\/\//.test(inlineContent)) return null;
  return { sender, inlineContent };
}

/** Preserve unstructured manually imported content without inventing sender, timestamps or source. */
export function parseGenericTextFallback(rawText: string, options: WeChatParseOptions): WeChatParseOutput {
  const body = normalizeNewlines(rawText).trim();
  if (!body) return { messages: [], detectedDates: [], detectedChats: [], warnings: [] };
  const warnings = ['未识别到受支持的消息结构，按手动选择日期归档原文；发送者未知。'];
  const messages: ParsedWeChatMessage[] = [];
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_MESSAGES;
  for (let offset = 0; offset < body.length && messages.length < maxMessages;) {
    let end = Math.min(body.length, offset + MAX_CONTENT_CHARS);
    // Avoid splitting a UTF-16 surrogate pair at the content safety boundary.
    if (end < body.length && /[\uD800-\uDBFF]/u.test(body[end - 1])) --end;
    const content = body.slice(offset, end);
    offset = end;
    if (content.trim()) messages.push({
      chatName: options.defaultChatName?.trim() || DEFAULT_CHAT_NAME,
      sender: '未知', localDate: options.defaultDate, content, msgType: 'text'
    });
    if (offset < body.length && messages.length === maxMessages) warnings.push('消息数量超过单次上限，已截断。');
  }
  if (messages.length > 1) warnings.push('原文较长，已分段归档。');
  return finalizeMessages(messages, warnings, options);
}

export function parseWeChatPastedText(
  rawText: string,
  options: WeChatParseOptions
): WeChatParseOutput {
  const warnings: string[] = [];
  const normalizedText = normalizeNewlines(rawText);
  if (!normalizedText.trim()) {
    return { messages: [], detectedDates: [], detectedChats: [], warnings };
  }

  const lines = normalizedText.split('\n');
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_MESSAGES;
  const hasTimestampedHeader = lines.some((line) => {
    const trimmed = line.trim();
    return Boolean(trimmed) && matchTimestampHeader(trimmed) !== null;
  });

  if (options.genericText && !lines.some(line => !!matchTimestampHeader(line.trim())?.localDate)) {
    return parseGenericTextFallback(normalizedText, options);
  }

  let currentChatName = (options.defaultChatName ?? '').trim() || DEFAULT_CHAT_NAME;
  let currentDate = options.defaultDate;
  const messages: ParsedWeChatMessage[] = [];
  let activeMessage: ParsedWeChatMessage | null = null;
  const nonMetaLines: string[] = [];

  const flushActive = () => {
    if (!activeMessage) return;
    if (activeMessage.content.trim().length > 0) {
      messages.push({
        ...activeMessage,
        content: activeMessage.content.trim().slice(0, MAX_CONTENT_CHARS),
        msgType: detectWeChatMessageType(activeMessage.content)
      });
    }
    activeMessage = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (activeMessage && activeMessage.content.length > 0 && activeMessage.content.length < MAX_CONTENT_CHARS) {
        activeMessage.content += '\n';
      }
      continue;
    }

    const titleCandidate = matchChatTitle(trimmed);
    if (titleCandidate && (messages.length === 0 || trimmed.startsWith('#') || trimmed.includes('的聊天记录'))) {
      flushActive();
      currentChatName = titleCandidate;
      continue;
    }

    const dateSep = matchDateSeparator(trimmed);
    if (dateSep) {
      flushActive();
      currentDate = dateSep;
      continue;
    }

    const header = hasTimestampedHeader
      ? matchTimestampHeader(trimmed)
      : matchColonHeader(trimmed);

    if (header) {
      flushActive();
      if (messages.length >= maxMessages) {
        warnings.push(`消息数量超过单次上限（${maxMessages} 条），已截断`);
        break;
      }
      if (header.localDate) {
        currentDate = header.localDate;
      }
      activeMessage = {
        chatName: currentChatName,
        sender: header.sender,
        localDate: header.localDate ?? currentDate,
        localTime: header.localTime,
        timestamp: buildLocalTimestamp(header.localDate ?? currentDate, header.localTime),
        content: header.inlineContent ?? '',
        msgType: 'text'
      };
      continue;
    }

    if (activeMessage) {
      if (activeMessage.content.length < MAX_CONTENT_CHARS) {
        const sep = activeMessage.content && !activeMessage.content.endsWith('\n') ? '\n' : '';
        activeMessage.content = `${activeMessage.content}${sep}${trimmed}`.slice(0, MAX_CONTENT_CHARS);
      }
    } else {
      nonMetaLines.push(trimmed);
    }
  }

  flushActive();

  if (messages.length === 0) {
    const fallbackBody = nonMetaLines.join('\n').trim() || normalizedText.trim();
    warnings.push('未识别到标准消息时间头，已按整段内容归档');
    messages.push({
      chatName: currentChatName,
      sender: '未知',
      localDate: options.defaultDate,
      content: fallbackBody.slice(0, MAX_CONTENT_CHARS),
      msgType: detectWeChatMessageType(fallbackBody)
    });
  }

  return finalizeMessages(messages, warnings, options);
}

function pickFirstString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return undefined;
}

export function parseWeChatJson(
  rawText: string,
  options: WeChatParseOptions
): WeChatParseOutput {
  const warnings: string[] = [];
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { messages: [], detectedDates: [], detectedChats: [], warnings };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return {
      messages: [],
      detectedDates: [],
      detectedChats: [],
      warnings: ['JSON 解析失败，已跳过该文件']
    };
  }

  const baseChatName = (options.defaultChatName ?? '').trim() || DEFAULT_CHAT_NAME;
  const collectedEntries: Array<{ record: Record<string, unknown>; fallbackChat: string }> = [];

  const pushArray = (arr: unknown[], fallbackChat: string) => {
    for (const item of arr) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      // Handle nested chat objects inside `chats: [{ name, messages: [...] }]`
      if (Array.isArray(obj.messages)) {
        const nestedChat =
          pickFirstString(obj, ['chatName', 'roomName', 'sessionName', 'talkerName', 'talker', 'name', 'conversation']) ??
          fallbackChat;
        pushArray(obj.messages, nestedChat);
        continue;
      }
      collectedEntries.push({ record: obj, fallbackChat });
    }
  };

  if (Array.isArray(parsed)) {
    pushArray(parsed, baseChatName);
  } else if (parsed && typeof parsed === 'object') {
    const root = parsed as Record<string, unknown>;
    const rootChat =
      pickFirstString(root, ['chatName', 'roomName', 'sessionName', 'talkerName', 'talker', 'conversation', 'name']) ??
      baseChatName;
    const arrayKey = ['messages', 'records', 'data', 'list', 'chats'].find((k) => Array.isArray(root[k]));
    if (arrayKey) {
      pushArray(root[arrayKey] as unknown[], rootChat);
    } else {
      warnings.push('JSON 中未找到消息数组字段（messages / records / data / list / chats）');
    }
  } else {
    warnings.push('JSON 根节点必须为数组或对象');
  }

  const messages: ParsedWeChatMessage[] = [];
  for (const { record, fallbackChat } of collectedEntries) {
    const content = pickFirstString(record, ['content', 'StrContent', 'text', 'message', 'msg']);
    if (!content) continue;
    const sender =
      pickFirstString(record, ['sender', 'senderName', 'nickName', 'NickName', 'from', 'user', 'author']) ??
      '未知';
    const chatName =
      pickFirstString(record, ['chatName', 'roomName', 'sessionName', 'talkerName', 'talker', 'conversation']) ??
      fallbackChat;
    const rawTime =
      record.timestamp ??
      record.createTime ??
      record.CreateTime ??
      record.strTime ??
      record.StrTime ??
      record.time ??
      record.date;
    const parsedTime = parseFlexibleTime(rawTime, options.defaultDate);

    messages.push({
      chatName,
      sender,
      localDate: parsedTime.localDate,
      localTime: parsedTime.localTime,
      timestamp: parsedTime.timestamp,
      content,
      msgType: detectWeChatMessageType(content)
    });
  }

  return finalizeMessages(messages, warnings, options);
}

function parseRfc4180Rows(rawText: string): string[][] {
  const text = normalizeNewlines(rawText);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

function findColumnIndex(headers: string[], aliases: string[]): number {
  for (const alias of aliases) {
    const idx = headers.indexOf(alias);
    if (idx !== -1) return idx;
  }
  return -1;
}

export function parseWeChatCsv(
  rawText: string,
  options: WeChatParseOptions
): WeChatParseOutput {
  const warnings: string[] = [];
  if (!rawText.replace(/^\uFEFF/, '').trim()) {
    return { messages: [], detectedDates: [], detectedChats: [], warnings };
  }

  const rows = parseRfc4180Rows(rawText);
  if (rows.length < 2) {
    return {
      messages: [],
      detectedDates: [],
      detectedChats: [],
      warnings: ['CSV 缺少表头或数据行']
    };
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const timeIdx = findColumnIndex(headers, ['strtime', 'time', 'timestamp', 'createtime', 'date', '时间', '日期']);
  const senderIdx = findColumnIndex(headers, ['nickname', 'sender', 'sendername', 'from', 'issender', '发送人', '发言人', '昵称']);
  const contentIdx = findColumnIndex(headers, ['strcontent', 'content', 'message', 'msg', 'text', '内容', '消息']);
  const chatIdx = findColumnIndex(headers, ['talker', 'chatname', 'roomname', 'session', '群聊', '会话', '联系人']);

  if (contentIdx === -1) {
    return {
      messages: [],
      detectedDates: [],
      detectedChats: [],
      warnings: ['CSV 表头缺少消息内容列（strcontent / content / message / 内容）']
    };
  }

  const fallbackChat = (options.defaultChatName ?? '').trim() || DEFAULT_CHAT_NAME;
  const messages: ParsedWeChatMessage[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const content = (row[contentIdx] ?? '').trim();
    if (!content) continue;
    const sender = senderIdx !== -1 ? (row[senderIdx] ?? '').trim() || '未知' : '未知';
    const chatName = chatIdx !== -1 ? (row[chatIdx] ?? '').trim() || fallbackChat : fallbackChat;
    const rawTime = timeIdx !== -1 ? row[timeIdx] : undefined;
    const parsedTime = parseFlexibleTime(rawTime, options.defaultDate);
    messages.push({
      chatName,
      sender,
      localDate: parsedTime.localDate,
      localTime: parsedTime.localTime,
      timestamp: parsedTime.timestamp,
      content,
      msgType: detectWeChatMessageType(content)
    });
  }

  return finalizeMessages(messages, warnings, options);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_match, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    // Decode &amp; last to prevent double-unescaping sequences like &amp;lt;.
    .replace(/&amp;/gi, '&');
}

export function parseWeChatHtml(
  rawText: string,
  options: WeChatParseOptions
): WeChatParseOutput {
  const cleaned = normalizeNewlines(rawText);
  if (!cleaned.trim()) {
    return { messages: [], detectedDates: [], detectedChats: [], warnings: [] };
  }

  const titleMatch = cleaned.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const extractedTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const textBody = cleaned
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, '');

  const plainText = decodeHtmlEntities(textBody)
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n');

  const mergedOptions: WeChatParseOptions = {
    ...options,
    defaultChatName: (options.defaultChatName ?? '').trim() || extractedTitle || DEFAULT_CHAT_NAME
  };
  return parseWeChatPastedText(plainText, mergedOptions);
}

export function parseWeChatFileContent(
  rawText: string,
  fileName: string | undefined,
  options: WeChatParseOptions
): WeChatParseOutput {
  const ext = fileName ? path.extname(fileName).toLowerCase() : '';
  const fallbackChatName =
    (options.defaultChatName ?? '').trim() ||
    (fileName ? path.basename(fileName, ext).trim() : '') ||
    DEFAULT_CHAT_NAME;
  const opts: WeChatParseOptions = { ...options, defaultChatName: fallbackChatName };

  switch (ext) {
    case '.json':
      return parseWeChatJson(rawText, opts);
    case '.csv':
      return parseWeChatCsv(rawText, opts);
    case '.html':
    case '.htm':
      return parseWeChatHtml(rawText, opts);
    default:
      return parseWeChatPastedText(rawText, opts);
  }
}
