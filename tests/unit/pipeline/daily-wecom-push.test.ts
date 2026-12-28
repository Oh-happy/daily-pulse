import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS, DEFAULT_WECHAT_CONFIG, DEFAULT_WECOM_CONFIG } from '@shared/constants/defaults';
import {
  MILESTONES_BLOCK_END,
  MILESTONES_BLOCK_START
} from '@shared/constants/markers';
import type { AiRouter } from '@main/ai';
import { WeComCollector } from '@main/collectors/external';
import { CollectorRegistry } from '@main/collectors/registry';
import { WeChatCollector } from '@main/collectors/wechat';
import { VaultManager } from '@main/markdown';
import { DailyPipeline, MonthlyPipeline } from '@main/pipeline';
import {
  AppUsageRepository,
  CollectorRepository,
  DailyPulseDatabase,
  GrowthRepository,
  NotesRepository,
  SecretStore,
  SettingsRepository,
  SummaryRepository,
  WeChatImportsRepository
} from '@main/storage';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-wecom-pipe-'));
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

describe('DailyPipeline & MonthlyPipeline with WeChatCollector and WeComCollector', () => {
  it('feeds WeChat chat records into DailyPipeline and preserves local daily/monthly reports when WeCom push fails', async () => {
    const vaultDir = createTempDir();
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const settingsRepo = new SettingsRepository(db);
      const notesRepo = new NotesRepository(db);
      const wechatImportsRepo = new WeChatImportsRepository(db);
      const appUsageRepo = new AppUsageRepository(db);
      const growthRepo = new GrowthRepository(db);
      const summaryRepo = new SummaryRepository(db);
      const secretStore = new SecretStore(
        db,
        {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        },
        { allowPlainFallbackForTests: true }
      );
      await secretStore.setSecret('wecom.webhookUrl', 'wecom-test-key-123456');

      await settingsRepo.setSection('vault.config', {
        ...DEFAULT_APP_SETTINGS['vault.config'],
        vaultPath: vaultDir,
        autoWatch: false
      });
      await settingsRepo.setSection('collectors.config', {
        ...DEFAULT_APP_SETTINGS['collectors.config'],
        wechat: { ...DEFAULT_WECHAT_CONFIG, enabled: true },
        wecom: {
          ...DEFAULT_WECOM_CONFIG,
          enabled: true,
          webhookPushEnabled: true,
          pushMonthlyDigest: true
        }
      });

      const vaultManager = new VaultManager(() => vaultDir);
      await vaultManager.ensureVaultStructure();

      await wechatImportsRepo.create({
        importDate: '2026-12-27',
        sourceType: 'paste',
        chatName: '联调群',
        messageCount: 1,
        participants: ['架构师'],
        messages: [
          {
            chatName: '联调群',
            sender: '架构师',
            localDate: '2026-12-27',
            localTime: '14:00:00',
            content: 'WECHAT_UNIQUE_MARKER_8B 确认上线窗口',
            msgType: 'text'
          }
        ],
        summaryPreview: '架构师: WECHAT_UNIQUE_MARKER_8B 确认上线窗口',
        contentSha256: 'hash-pipe-1'
      });

      const registry = new CollectorRegistry(new CollectorRepository(db), () =>
        settingsRepo.getSection('collectors.config', DEFAULT_APP_SETTINGS['collectors.config']).wechat
      ).register(new WeChatCollector(wechatImportsRepo));

      let capturedDailyPrompt = '';
      const mockAiRouter = {
        getPrompts: () => DEFAULT_APP_SETTINGS['prompts.config'],
        generate: vi.fn(async (req: { userPrompt: string }) => {
          if (req.userPrompt.includes('WECHAT_UNIQUE_MARKER_8B')) {
            capturedDailyPrompt = req.userPrompt;
            return {
              content: '## 今日核心成果\n- 已确认上线窗口',
              provider: 'magpie' as const,
              model: 'test-model'
            };
          }
          return {
            content: `## 本月核心成果总览\n- 完成 8B\n${MILESTONES_BLOCK_START}\n[]\n${MILESTONES_BLOCK_END}`,
            provider: 'magpie' as const,
            model: 'test-model'
          };
        })
      } as unknown as AiRouter;

      // Simulate WeCom returning non-zero errcode on daily push, then throwing network error on monthly push.
      const failingFetch = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ errcode: 40003, errmsg: 'invalid key ?key=wecom-test-key-123456' }), {
            status: 200
          })
        )
        .mockRejectedValueOnce(new Error('network reset https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-test-key-123456'));

      const wecomCollector = new WeComCollector(secretStore, {
        fetch: failingFetch as unknown as typeof fetch,
        dnsLookup: async () => [{ address: '110.242.68.66', family: 4 }]
      });

      const dailyPipeline = new DailyPipeline({
        collectorRegistry: registry,
        aiRouter: mockAiRouter,
        vaultManager,
        settingsRepo,
        notesRepo,
        summaryRepo,
        wecomCollector
      });

      const dailyRes = await dailyPipeline.run({ targetDate: '2026-12-27' });
      expect(capturedDailyPrompt).toContain('消息记录（手动导入及微信导出）');
      expect(capturedDailyPrompt).toContain('WECHAT_UNIQUE_MARKER_8B');
      expect(fs.existsSync(dailyRes.filePath)).toBe(true);
      expect(summaryRepo.getByKey('daily', '2026-12-27')).not.toBeNull();
      expect(dailyRes.externalPushResults).toHaveLength(1);
      expect(dailyRes.externalPushResults[0].target).toBe('wecom');
      expect(dailyRes.externalPushResults[0].ok).toBe(false);
      expect(dailyRes.externalPushResults[0].message).not.toContain('wecom-test-key-123456');

      const monthlyPipeline = new MonthlyPipeline({
        aiRouter: mockAiRouter,
        vaultManager,
        appUsageRepo,
        notesRepo,
        growthRepo,
        summaryRepo,
        settingsRepo,
        wecomCollector
      });
      const monthlyRes = await monthlyPipeline.run({ targetMonth: '2026-12' });
      expect(fs.existsSync(monthlyRes.filePath)).toBe(true);
      expect(summaryRepo.getByKey('monthly', '2026-12')).not.toBeNull();
      expect(monthlyRes.externalPushResults).toHaveLength(1);
      expect(monthlyRes.externalPushResults![0].ok).toBe(false);
      expect(monthlyRes.externalPushResults![0].message).not.toContain('wecom-test-key-123456');
    } finally {
      await db.close();
    }
  });
});
