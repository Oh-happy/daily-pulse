export type WeChatMessageType =
  | 'text'
  | 'image'
  | 'file'
  | 'link'
  | 'voice'
  | 'video'
  | 'system'
  | 'other';

export interface ParsedWeChatMessage {
  chatName: string;
  sender: string;
  /** 本地日期 'YYYY-MM-DD' */
  localDate: string;
  /** 本地时间 'HH:mm' 或 'HH:mm:ss'（可选） */
  localTime?: string;
  /** 若可构造完整时间则附带 ISO-8601 */
  timestamp?: string;
  content: string;
  msgType: WeChatMessageType;
}

export interface WeChatParseOptions {
  /** 当消息行不含日期时用于回退的本地日期 'YYYY-MM-DD' */
  defaultDate: string;
  /** 默认群聊/会话名（若文本/文件内未声明） */
  defaultChatName?: string;
  /** 是否忽略文本内自带日期，强制归属到 defaultDate（粘贴导入场景可选） */
  forceDate?: boolean;
  /** Generic manually imported text: no sender inferred from a bare colon line. */
  genericText?: boolean;
  /** 解析消息条数安全上限（默认 5000） */
  maxMessages?: number;
}

export interface WeChatParseOutput {
  messages: ParsedWeChatMessage[];
  detectedDates: string[];
  detectedChats: string[];
  warnings: string[];
}

export const MESSAGE_IMPORT_PLATFORMS = ['wechat','wecom','feishu','dingtalk','qq','slack','teams','email','other','unknown'] as const;
export type MessageImportPlatform = typeof MESSAGE_IMPORT_PLATFORMS[number];
export type WeChatImportPlatform = MessageImportPlatform;
export const MESSAGE_IMPORT_PLATFORM_LABELS: Readonly<Record<MessageImportPlatform, string>> = Object.freeze({
  wechat: '微信', wecom: '企业微信', feishu: '飞书', dingtalk: '钉钉', qq: 'QQ',
  slack: 'Slack', teams: 'Teams', email: '电子邮件', other: '其他', unknown: '未知来源'
});
export function isMessageImportPlatform(value: unknown): value is MessageImportPlatform {
  return typeof value === 'string' && Object.hasOwn(MESSAGE_IMPORT_PLATFORM_LABELS, value);
}

export type WeChatImportSourceType = 'paste' | 'file_drop';

export interface WeChatImportInput {
  rawText: string;
  sourceType: WeChatImportSourceType;
  /** Explicitly selected by the user; omitted legacy input means WeChat. */
  platform?: MessageImportPlatform;
  /** 拖拽文件时的文件名（仅作展示与扩展名格式识别，绝不作为磁盘路径读取） */
  fileName?: string;
  /** 当消息缺少日期或 forceDate=true 时归属的目标日期 'YYYY-MM-DD' */
  defaultDate: string;
  /** 用户指定的会话/群聊名（可选） */
  chatName?: string;
  /** 若为 true，忽略文本内解析出的日期，全部绑定到 defaultDate（默认 false） */
  forceDate?: boolean;
}

export interface WeChatImportPreviewResult {
  platform?: MessageImportPlatform;
  totalMessages: number;
  dateDistribution: Record<string, number>;
  chats: string[];
  participants: string[];
  /** 脱敏后的前 20 条预览样本 */
  sampleMessages: ParsedWeChatMessage[];
  warnings: string[];
}

export interface WeChatImportRecord {
  id: string;
  importDate: string;
  sourceType: WeChatImportSourceType;
  /** Explicitly selected by the user; omitted legacy input means WeChat. */
  platform?: MessageImportPlatform;
  sourceName: string;
  chatName: string;
  messageCount: number;
  participants: string[];
  messages: ParsedWeChatMessage[];
  summaryPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface WeChatImportSaveResult {
  imports: WeChatImportRecord[];
  skippedDuplicates: number;
  totalMessages: number;
  warnings: string[];
}

export interface ListWeChatImportsFilter {
  date?: string;
  fromDate?: string;
  toDate?: string;
  limit?: number;
}
