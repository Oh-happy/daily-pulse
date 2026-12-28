import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_WECHAT_CONFIG } from '@shared/constants/defaults';
import { dateRange } from '@main/collectors/registry';
import { WeChatCollector } from '@main/collectors/wechat';
import { DailyPulseDatabase, WeChatImportsRepository } from '@main/storage';

const tempDirs: string[] = [];

function createTempDir(prefix = 'dp-wechat-col-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('WeChatCollector', () => {
  it('scans export dirs recursively, skips all symlinks, skips oversized files, honors blacklist priority, and merges with DB quick imports without duplicates', async () => {
    const exportDir = createTempDir('dp-wx-export-');
    const outsideDir = createTempDir('dp-wx-outside-');
    const subDir = path.join(exportDir, 'nested');
    fs.mkdirSync(subDir, { recursive: true });

    const targetDate = '2026-12-27';

    // Valid exported file containing an allowed chat and a blacklisted chat.
    fs.writeFileSync(
      path.join(subDir, '研发群.txt'),
      [
        '「研发群的聊天记录」',
        '张三 2026-12-27 09:00:00',
        '完成接口开发，联系 13900001111',
        '李四 2026-12-27 09:05:00',
        '下午开始回归测试'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(exportDir, '私密群.txt'),
      '「私密群的聊天记录」\n家人 2026-12-27 08:00:00\n不应该被采集',
      'utf8'
    );

    // Oversized file (> 65536 bytes limit configured below).
    fs.writeFileSync(path.join(exportDir, 'huge.txt'), 'a'.repeat(80_000), 'utf8');

    // Symlink file & symlink directory pointing outside exportDir.
    const outsideSecret = path.join(outsideDir, 'escape.txt');
    fs.writeFileSync(
      outsideSecret,
      '「逃逸群的聊天记录」\n黑客 2026-12-27 12:00:00\n不应读取',
      'utf8'
    );
    fs.symlinkSync(outsideSecret, path.join(exportDir, 'escape-link.txt'));
    fs.symlinkSync(outsideDir, path.join(exportDir, 'escape-dir'));

    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const repo = new WeChatImportsRepository(db);
      // Duplicate message matching export + one unique quick-imported message.
      await repo.create({
        importDate: targetDate,
        sourceType: 'paste',
        chatName: '研发群',
        messageCount: 2,
        participants: ['张三', '王五'],
        messages: [
          {
            chatName: '研发群',
            sender: '张三',
            localDate: targetDate,
            localTime: '09:00:00',
            content: '完成接口开发，联系 13900001111',
            msgType: 'text'
          },
          {
            chatName: '研发群',
            sender: '王五',
            localDate: targetDate,
            localTime: '10:00:00',
            content: '已补充监控告警',
            msgType: 'text'
          }
        ],
        summaryPreview: '研发群',
        contentSha256: 'hash-quick-1'
      });

      const collector = new WeChatCollector(repo);
      const res = await collector.collect(
        dateRange(targetDate),
        {
          ...DEFAULT_WECHAT_CONFIG,
          enabled: true,
          exportDirs: [exportDir],
          allowedChats: ['研发群', '私密群', '逃逸群'],
          ignoredChats: ['私密群'],
          maxFileSizeBytes: 65_536,
          maxScanDepth: 3
        },
        new AbortController().signal
      );

      expect(res.status).toBe('partial'); // warning for huge.txt
      expect(res.warnings.some((w) => w.includes('huge.txt'))).toBe(true);
      expect(res.stats.skippedSymlinks).toBe(2);
      expect(res.stats.skippedOversized).toBe(1);
      // Total unique messages in 研发群: 张三 09:00 (deduped), 李四 09:05, 王五 10:00 = 3.
      expect(res.stats.messages).toBe(3);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].projectOrContext).toBe('研发群');
      expect(res.items[0].summary).toContain('[PHONE]');
      expect(res.items[0].summary).not.toContain('13900001111');
      expect(res.items[0].summary).not.toContain('不应该被采集');
      expect(res.items[0].summary).not.toContain('不应读取');
      expect(res.items[0].metrics?.messageCount).toBe(3);

      // testConnection with empty exportDirs succeeds cleanly in quick-import-only mode.
      const quickOnlyTest = await collector.testConnection({
        ...DEFAULT_WECHAT_CONFIG,
        enabled: true,
        exportDirs: []
      });
      expect(quickOnlyTest.ok).toBe(true);
      expect(quickOnlyTest.message).toContain('粘贴/拖入');
    } finally {
      await db.close();
    }
  });
});


it('keeps identical chat names and messages from different platforms separate',async()=>{
  const db=await DailyPulseDatabase.open({filePath:':memory:'});
  try {
    const repo=new WeChatImportsRepository(db), day='2026-12-27';
    for (const platform of ['wechat','feishu','unknown'] as const) {
      await repo.create({platform,importDate:day,sourceType:'paste',chatName:'同名会话',messageCount:1,participants:['未知'],
        messages:[{chatName:'同名会话',sender:'未知',localDate:day,content:'相同消息',msgType:'text'}],summaryPreview:'',contentSha256:'same'});
    }
    const out=await new WeChatCollector(repo).collect(dateRange(day),{...DEFAULT_WECHAT_CONFIG,enabled:true,exportDirs:[]},new AbortController().signal);
    expect(out.items).toHaveLength(3);
    expect(new Set(out.items.map(item=>item.id)).size).toBe(3);
    expect(out.stats).toMatchObject({messages:3,chats:3,messages_wechat:1,messages_feishu:1,messages_unknown:1});
    expect(out.items.find(item=>item.metrics?.platform==='feishu')).toMatchObject({title:expect.stringContaining('飞书会话'),summary:expect.stringContaining('用户手动选择，非自动识别')});
  } finally { await db.close(); }
});
