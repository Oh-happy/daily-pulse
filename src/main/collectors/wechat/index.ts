import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatSafeError,
  isMessageImportPlatform,
  MESSAGE_IMPORT_PLATFORM_LABELS,
  sanitizeSensitiveText,
  type CollectDateRange,
  type CollectedItem,
  type CollectorPlugin,
  type CollectorResult,
  type CollectorTestResult,
  type ParsedWeChatMessage,
  type MessageImportPlatform,
  type WeChatCollectorConfig
} from '@shared/types';
import { formatLocalDate, type WeChatImportsRepository } from '../../storage';
import { result } from '../registry';
import { parseWeChatFileContent } from './parsers';
import { redactWeChatText, shouldIncludeChat } from './redactor';

export const WECHAT_SUPPORTED_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.html',
  '.htm'
]);

const MAX_FILES_PER_RUN = 500;
const MAX_SUMMARY_CHARS = 1500;
const MAX_MESSAGES_PER_GROUP = 40;

interface TaggedMessage extends ParsedWeChatMessage {
  origin: 'export' | 'quick_import';
  platform: MessageImportPlatform;
}

function inferFallbackDate(fileName: string, mtime: Date): string {
  const match = fileName.match(/(\d{4})[-_]?(\d{2})[-_]?(\d{2})/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const dt = new Date(year, month - 1, day, 12, 0, 0);
    if (dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
  }
  return formatLocalDate(mtime);
}

function computeMessageDedupKey(msg: TaggedMessage): string {
  return crypto
    .createHash('sha256')
    .update(`${msg.platform}\0${msg.chatName}\0${msg.localTime ?? ''}\0${msg.sender}\0${msg.content}`, 'utf8')
    .digest('hex');
}

function buildGroupSummary(messages: TaggedMessage[]): string {
  const participants = [...new Set(messages.map((m) => m.sender).filter(Boolean))];
  const header = `参与者：${participants.join('、') || '未知'}`;
  const lines = [header];
  let totalLen = header.length;

  for (const msg of messages) {
    const timePrefix = msg.localTime ? `[${msg.localTime}] ` : '';
    const snippet = msg.content.replace(/\s+/g, ' ').slice(0, 160);
    const line = `${timePrefix}${msg.sender}: ${snippet}`;
    if (totalLen + line.length + 1 > MAX_SUMMARY_CHARS) {
      lines.push(`...（其余消息已按长度预算省略）`);
      break;
    }
    lines.push(line);
    totalLen += line.length + 1;
  }

  return lines.join('\n').slice(0, MAX_SUMMARY_CHARS);
}

interface ScanCounters {
  filesScanned: number;
  skippedSymlinks: number;
  skippedOversized: number;
}

async function collectExportFiles(
  rootDir: string,
  maxDepth: number,
  maxFileSizeBytes: number,
  counters: ScanCounters,
  warnings: string[],
  signal: AbortSignal
): Promise<Array<{ filePath: string; fileName: string; size: number; mtime: Date }>> {
  const discovered: Array<{ filePath: string; fileName: string; size: number; mtime: Date }> = [];

  if (!path.isAbsolute(rootDir)) {
    warnings.push(`已跳过非绝对导出目录路径：${sanitizeSensitiveText(rootDir)}`);
    return discovered;
  }

  let rootStat: fs.Stats;
  try {
    rootStat = await fs.promises.lstat(rootDir);
  } catch (error) {
    warnings.push(`无法访问微信导出目录（${path.basename(rootDir)}）：${formatSafeError(error)}`);
    return discovered;
  }

  if (rootStat.isSymbolicLink()) {
    counters.skippedSymlinks += 1;
    warnings.push(`已跳过符号链接导出目录：${path.basename(rootDir)}`);
    return discovered;
  }
  if (!rootStat.isDirectory()) {
    warnings.push(`微信导出路径不是目录：${path.basename(rootDir)}`);
    return discovered;
  }

  async function walk(dirPath: string, depth: number): Promise<void> {
    signal.throwIfAborted();
    if (counters.filesScanned >= MAX_FILES_PER_RUN) {
      return;
    }

    let entries: string[];
    try {
      entries = await fs.promises.readdir(dirPath);
    } catch (error) {
      warnings.push(`无法读取目录（${path.basename(dirPath)}）：${formatSafeError(error)}`);
      return;
    }

    for (const entryName of entries.sort()) {
      signal.throwIfAborted();
      if (counters.filesScanned >= MAX_FILES_PER_RUN) {
        warnings.push(`导出文件数量达到单次上限（${MAX_FILES_PER_RUN} 个），其余已跳过`);
        return;
      }

      const fullPath = path.join(dirPath, entryName);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.lstat(fullPath);
      } catch {
        continue;
      }

      // Strictly skip all symlinks to prevent directory escape and symlink loops.
      if (stat.isSymbolicLink()) {
        counters.skippedSymlinks += 1;
        continue;
      }

      if (stat.isDirectory()) {
        if (depth < maxDepth) {
          await walk(fullPath, depth + 1);
        }
        continue;
      }

      if (!stat.isFile()) {
        continue;
      }

      const ext = path.extname(entryName).toLowerCase();
      if (!WECHAT_SUPPORTED_EXTENSIONS.has(ext)) {
        continue;
      }

      counters.filesScanned += 1;
      if (stat.size > maxFileSizeBytes) {
        counters.skippedOversized += 1;
        warnings.push(
          `已跳过超大微信导出文件（${entryName}，${Math.round(stat.size / 1024)} KiB，上限 ${Math.round(maxFileSizeBytes / 1024)} KiB）`
        );
        continue;
      }

      discovered.push({ filePath: fullPath, fileName: entryName, size: stat.size, mtime: stat.mtime });
    }
  }

  await walk(rootDir, 1);
  return discovered;
}

export class WeChatCollector implements CollectorPlugin<WeChatCollectorConfig> {
  readonly id = 'wechat' as const;
  readonly displayName = '消息记录';
  readonly description = '仅合规读取指定微信导出目录及用户手动选择平台导入的消息；不自动识别平台、不读取应用私有数据库';
  readonly category = 'local' as const;

  private readonly importsRepo: WeChatImportsRepository;

  constructor(importsRepo: WeChatImportsRepository) {
    this.importsRepo = importsRepo;
  }

  isEnabled(config: WeChatCollectorConfig): boolean {
    return Boolean(config?.enabled);
  }

  async collect(
    range: CollectDateRange,
    config: WeChatCollectorConfig,
    signal: AbortSignal
  ): Promise<CollectorResult> {
    const warnings: string[] = [];
    const maxItems = Math.max(10, Math.min(1000, config.maxItemsPerDay || 200));
    const maxFileSizeBytes = Math.max(65_536, Math.min(52_428_800, config.maxFileSizeBytes || 10 * 1024 * 1024));
    const maxScanDepth = Math.max(1, Math.min(5, config.maxScanDepth || 3));

    const counters: ScanCounters = {
      filesScanned: 0,
      skippedSymlinks: 0,
      skippedOversized: 0
    };

    const dedupSeen = new Set<string>();
    const keptMessages: TaggedMessage[] = [];
    let fromExport = 0;
    let fromQuickImport = 0;

    const addMessage = (rawMsg: ParsedWeChatMessage, origin: 'export' | 'quick_import', platform: MessageImportPlatform) => {
      if (rawMsg.localDate !== range.targetDate) {
        return;
      }
      const chatName = (rawMsg.chatName || '未命名会话').trim();
      if (!shouldIncludeChat(chatName, config)) {
        return;
      }
      const sender = redactWeChatText(rawMsg.sender || '未知', config);
      const content = redactWeChatText(rawMsg.content || '', config);
      if (!content.trim()) {
        return;
      }

      const normalized: TaggedMessage = {
        ...rawMsg,
        chatName: redactWeChatText(chatName, config),
        sender,
        content,
        origin,
        platform
      };
      const key = computeMessageDedupKey(normalized);
      if (dedupSeen.has(key)) {
        return;
      }
      dedupSeen.add(key);
      keptMessages.push(normalized);
      if (origin === 'export') fromExport += 1;
      else fromQuickImport += 1;
    };

    // 1. Load quick-imported records stored inside SQLite wechat_imports table.
    const dbImports = this.importsRepo.listByDate(range.targetDate);
    for (const record of dbImports) {
      signal.throwIfAborted();
      for (const msg of record.messages) {
        addMessage(
          {
            ...msg,
            chatName: msg.chatName || record.chatName,
            localDate: msg.localDate || record.importDate
          },
          'quick_import',
          record.platform === undefined ? 'wechat' : isMessageImportPlatform(record.platform) ? record.platform : 'unknown'
        );
      }
    }

    // 2. Scan configured local export directories.
    for (const dir of config.exportDirs ?? []) {
      const trimmedDir = dir.trim();
      if (!trimmedDir) continue;
      signal.throwIfAborted();
      const files = await collectExportFiles(
        trimmedDir,
        maxScanDepth,
        maxFileSizeBytes,
        counters,
        warnings,
        signal
      );

      for (const file of files) {
        signal.throwIfAborted();
        try {
          const rawText = await fs.promises.readFile(file.filePath, 'utf8');
          const fallbackDate = inferFallbackDate(file.fileName, file.mtime);
          const parsed = parseWeChatFileContent(rawText, file.fileName, {
            defaultDate: fallbackDate
          });
          for (const warn of parsed.warnings) {
            warnings.push(`${file.fileName}: ${sanitizeSensitiveText(warn)}`);
          }
          for (const msg of parsed.messages) {
            addMessage(msg, 'export', 'wechat');
          }
        } catch (error) {
          signal.throwIfAborted();
          warnings.push(`读取导出文件失败（${file.fileName}）：${formatSafeError(error)}`);
        }
      }
    }

    // Same-titled chats in different apps are separate conversations.
    const byChat = new Map<string, TaggedMessage[]>();
    const platformMessageCounts = new Map<MessageImportPlatform, number>();
    const platformChatCounts = new Map<MessageImportPlatform, number>();
    for (const msg of keptMessages) {
      const key = JSON.stringify([msg.platform, msg.chatName]);
      const list = byChat.get(key) ?? [];
      if (!list.length) platformChatCounts.set(msg.platform, (platformChatCounts.get(msg.platform) ?? 0) + 1);
      list.push(msg);
      byChat.set(key, list);
      platformMessageCounts.set(msg.platform, (platformMessageCounts.get(msg.platform) ?? 0) + 1);
    }

    const items: CollectedItem[] = [];
    for (const msgs of byChat.values()) {
      const { chatName, platform } = msgs[0];
      msgs.sort((a, b) => (a.localTime ?? '').localeCompare(b.localTime ?? ''));
      const totalChunks = Math.ceil(msgs.length / MAX_MESSAGES_PER_GROUP);

      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        if (items.length >= maxItems) {
          warnings.push(`消息会话汇总条目超过每日上限（${maxItems}），已截断`);
          break;
        }
        const chunk = msgs.slice(
          chunkIdx * MAX_MESSAGES_PER_GROUP,
          (chunkIdx + 1) * MAX_MESSAGES_PER_GROUP
        );
        const participants = [...new Set(chunk.map((m) => m.sender).filter(Boolean))];
        const chunkFromExport = chunk.filter((m) => m.origin === 'export').length;
        const chunkFromQuick = chunk.length - chunkFromExport;
        const partLabel = totalChunks > 1 ? `（第 ${chunkIdx + 1}/${totalChunks} 段，${chunk.length} 条消息）` : `（${chunk.length} 条消息）`;
        const idHash = crypto
          .createHash('sha256')
          .update(platform === 'wechat' ? `${range.targetDate}\0${chatName}\0${chunkIdx}` : `${platform}\0${range.targetDate}\0${chatName}\0${chunkIdx}`, 'utf8')
          .digest('hex')
          .slice(0, 12);

        items.push({
          id: `wechat-${idHash}`,
          source: this.id,
          category: 'wechat_chat',
          title: `${MESSAGE_IMPORT_PLATFORM_LABELS[platform]}会话：${chatName}${partLabel}`,
          summary: ((platform === 'wechat'
            ? '来源：微信导出目录或手动导入（来源未独立验证）。\n'
            : `来源：${MESSAGE_IMPORT_PLATFORM_LABELS[platform]}（用户手动选择，非自动识别）。\n`) + buildGroupSummary(chunk)).slice(0, MAX_SUMMARY_CHARS),
          timestamp: chunk.find((m) => m.timestamp)?.timestamp ?? range.startIso,
          projectOrContext: chatName,
          metrics: {
            platform,
            platformLabel: MESSAGE_IMPORT_PLATFORM_LABELS[platform],
            messageCount: chunk.length,
            participantCount: participants.length,
            fromExport: chunkFromExport,
            fromQuickImport: chunkFromQuick
          }
        });
      }
      if (items.length >= maxItems) {
        break;
      }
    }

    const stats: Record<string, number | string> = {
      chats: byChat.size,
      messages: keptMessages.length,
      fromExport,
      fromQuickImport,
      quickImportRecords: dbImports.length,
      filesScanned: counters.filesScanned,
      skippedSymlinks: counters.skippedSymlinks,
      skippedOversized: counters.skippedOversized,
      ...Object.fromEntries([...platformMessageCounts].map(([platform, count]) => [`messages_${platform}`, count])),
      ...Object.fromEntries([...platformChatCounts].map(([platform, count]) => [`chats_${platform}`, count]))
    };

    return result(this.id, range, items, stats, warnings);
  }

  async testConnection(config: WeChatCollectorConfig): Promise<CollectorTestResult> {
    const dirs = (config.exportDirs ?? []).map((d) => d.trim()).filter(Boolean);
    const recentImports = this.importsRepo.list({ limit: 500 }).length;

    if (dirs.length === 0) {
      return {
        ok: true,
        message: '未配置导出目录，当前仅通过软件内粘贴/拖入采集',
        details: { exportDirCount: 0, fileCount: 0, quickImportRecords: recentImports }
      };
    }

    const warnings: string[] = [];
    const counters: ScanCounters = {
      filesScanned: 0,
      skippedSymlinks: 0,
      skippedOversized: 0
    };
    const maxFileSizeBytes = Math.max(65_536, Math.min(52_428_800, config.maxFileSizeBytes || 10 * 1024 * 1024));
    const maxScanDepth = Math.max(1, Math.min(5, config.maxScanDepth || 3));
    let validDirs = 0;
    let totalFiles = 0;

    for (const dir of dirs) {
      if (!path.isAbsolute(dir)) {
        warnings.push(`非绝对路径：${sanitizeSensitiveText(dir)}`);
        continue;
      }
      let stat: fs.Stats;
      try {
        stat = await fs.promises.lstat(dir);
      } catch (error) {
        warnings.push(`目录不可访问：${path.basename(dir)} (${formatSafeError(error)})`);
        continue;
      }
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        warnings.push(`目录不是有效实体文件夹：${path.basename(dir)}`);
        continue;
      }
      validDirs += 1;
      const files = await collectExportFiles(
        dir,
        maxScanDepth,
        maxFileSizeBytes,
        counters,
        warnings,
        AbortSignal.timeout(15_000)
      );
      totalFiles += files.length;
    }

    const ok = validDirs > 0;
    return {
      ok,
      message: ok
        ? `导出目录可用（${validDirs}/${dirs.length} 个），发现 ${totalFiles} 个支持文件，已导入记录 ${recentImports} 条${warnings.length > 0 ? `；提示：${warnings.join('；')}` : ''}`
        : `导出目录校验未通过：${warnings.join('；')}`,
      details: {
        validDirs,
        exportDirCount: dirs.length,
        fileCount: totalFiles,
        skippedSymlinks: counters.skippedSymlinks,
        skippedOversized: counters.skippedOversized,
        quickImportRecords: recentImports,
        warnings
      }
    };
  }
}
