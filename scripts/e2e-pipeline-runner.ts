import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { MILESTONES_BLOCK_END, MILESTONES_BLOCK_START } from '@shared/constants/markers';
import { AiRouter, MagpieProvider } from '@main/ai';
import { AppTrackerService } from '@main/collectors/app-tracker';
import { MacOSPlatform } from '@main/collectors/app-tracker/platform-macos';
import { WindowsPlatform } from '@main/collectors/app-tracker/platform-windows';
import { GitCollector } from '@main/collectors/git.collector';
import { NotesCollector } from '@main/collectors/notes.collector';
import { CollectorRegistry } from '@main/collectors/registry';
import { VaultManager, parseDualZoneMarkdown } from '@main/markdown';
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
  resolveSqlJsWasmPath
} from '@main/storage';
import { formatLocalDate } from '@main/storage/repositories/notes.repo';

const LIVE_AI_PROBE_TIMEOUT_MS = 12_000;
const LIVE_AI_CALL_TIMEOUT_MS = 30_000;

export type CheckStatus = 'PASS' | 'WARN' | 'SKIP' | 'FAIL';

export interface CheckRecord {
  status: CheckStatus;
  name: string;
  detail: string;
}

function getPreviousMonth(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function pickPreferredModel(models: Array<{ id: string }>): string | null {
  if (!models.length) return null;
  const exactOrder = ['group/smart-split', 'codex/gpt-5.6-luna', 'codex/gpt-6-luna'];
  for (const preferred of exactOrder) {
    if (models.some((m) => m.id === preferred)) {
      return preferred;
    }
  }
  const fastMatch = models.find((m) => /smart-split|luna|mini|fast|flash/i.test(m.id));
  return (fastMatch ?? models[0]).id;
}

export interface LivePipelineCheckOptions {
  strictLiveAi?: boolean;
}

function getUpstreamProbeCandidates(models: Array<{ id: string; ownedBy?: string }>): string[] {
  const picked: string[] = [];
  const seenGroups = new Set<string>();
  const ordered = [
    ...models.filter((m) => m.id === 'group/smart-split'),
    ...models.filter((m) => m.id !== 'group/smart-split' && m.id.startsWith('codex/')),
    ...models.filter((m) => m.id !== 'group/smart-split' && !m.id.startsWith('codex/'))
  ];
  for (const model of ordered) {
    const groupKey = model.ownedBy?.trim().toLowerCase() || model.id.split('/')[0] || model.id;
    if (seenGroups.has(groupKey)) continue;
    seenGroups.add(groupKey);
    picked.push(model.id);
    if (picked.length >= 2) break;
  }
  return picked;
}

async function startLoopbackMagpieServer(): Promise<{ url: string; close: () => Promise<void> }> {
  let dailyCall = 0;
  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? '/';
    if (req.method === 'GET' && reqUrl.startsWith('/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'loopback-verify-model',
              name: 'Loopback Verify Model',
              owned_by: 'dailypulse-loopback'
            }
          ]
        })
      );
      return;
    }

    if (req.method === 'POST' && reqUrl.startsWith('/v1/chat/completions')) {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        let promptText = '';
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            messages?: Array<{ role?: string; content?: string }>;
          };
          promptText = (parsed.messages ?? []).map((m) => m.content ?? '').join('\n');
        } catch {
          promptText = '';
        }

        const isMonthly = promptText.includes('月度') || promptText.includes('DAILYPULSE:MILESTONES');
        let content: string;
        if (isMonthly) {
          content = [
            '## 本月核心成果总览',
            '- 完成 DailyPulse 跨平台架构、采集中心、定时调度与桌面端 UI 闭环验证。',
            '- 完成双区无损 Markdown 保护与 SQLite WASM 磁盘持久化校验。',
            '',
            '## 时间与精力分布分析',
            '- 本月聚焦核心工程交付与端到端联调验收。',
            '',
            MILESTONES_BLOCK_START,
            JSON.stringify([
              {
                title: '完成 DailyPulse 跨平台端到端与打包闭环',
                category: 'delivery',
                description: '通过本地回环 Magpie 协议栈验证月报生成、里程碑提取与幂等归档。',
                evidence: 'E2E 沙箱验收记录'
              }
            ]),
            MILESTONES_BLOCK_END
          ].join('\n');
        } else {
          dailyCall += 1;
          content = [
            '## 今日核心成果',
            `- 完成 DailyPulse 端到端链路第 ${dailyCall} 次自动汇总（含特殊符号 $1/$& 安全校验）。`,
            '- 采集 Git 提交、随手记与 App 使用统计并写入双区保护 Markdown。',
            '',
            '## 明日建议行动项',
            '- [ ] 在 Windows 实机验证 NSIS / Portable 安装包与 --hidden 自启。'
          ].join('\n');
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `chatcmpl-loopback-${dailyCall}`,
            object: 'chat.completion',
            model: 'loopback-verify-model',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 }
          })
        );
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Not found' } }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind loopback verification HTTP server');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

export async function runLivePipelineChecks(
  _repoRoot: string,
  options: LivePipelineCheckOptions = {}
): Promise<CheckRecord[]> {
  const checks: CheckRecord[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dailypulse-e2e-'));
  const vaultDir = path.join(tmpDir, 'vault');
  const dbPath = path.join(tmpDir, 'dailypulse.sqlite');
  const sandboxRepo = path.join(tmpDir, 'sandbox-repo');

  const today = formatLocalDate(new Date());
  const currentMonth = today.slice(0, 7);
  const previousMonth = getPreviousMonth(currentMonth);
  const sampleDailyDate = `${currentMonth}-01`;

  let db: DailyPulseDatabase | null = null;
  let loopbackServer: { url: string; close: () => Promise<void> } | null = null;

  try {
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(sandboxRepo, { recursive: true });

    // 1. sql.js WASM resolution
    const wasmPath = resolveSqlJsWasmPath('sql-wasm.wasm');
    checks.push({
      status: 'PASS',
      name: 'sql.js WASM 路径定位',
      detail: wasmPath
    });

    db = await DailyPulseDatabase.open({ filePath: dbPath });
    const settingsRepo = new SettingsRepository(db);
    const notesRepo = new NotesRepository(db);
    const appUsageRepo = new AppUsageRepository(db);
    const collectorRepo = new CollectorRepository(db);
    const summaryRepo = new SummaryRepository(db);
    const growthRepo = new GrowthRepository(db);
    const secretStore = new SecretStore(
      db,
      {
        isEncryptionAvailable: () => false,
        encryptString: (v) => Buffer.from(v, 'utf8'),
        decryptString: (b) => b.toString('utf8')
      },
      { allowPlainFallbackForTests: true }
    );

    // 2. Magpie gateway detection & live models
    const magpie = new MagpieProvider(secretStore);
    const detected = await magpie.detect(DEFAULT_APP_SETTINGS['ai.config'].magpie);
    let selectedModel: string | null = null;
    if (detected.available) {
      selectedModel = pickPreferredModel(detected.models);
      checks.push({
        status: 'PASS',
        name: 'Magpie 网关探测与模型列表',
        detail: `${detected.gatewayUrl} (${detected.source}) · 共 ${detected.models.length} 个模型 · 选用 ${selectedModel}`
      });
    } else {
      checks.push({
        status: options.strictLiveAi ? 'FAIL' : 'SKIP',
        name: 'Magpie 网关探测与模型列表',
        detail: options.strictLiveAi
          ? `严格在线 AI 模式要求 Magpie 在线：${detected.error ?? '本机 Magpie 未启动'}`
          : (detected.error ?? '本机 Magpie 未启动，跳过在线 AI 总结实测')
      });
    }

    // 3. Platform App Tracker probe (macOS / Windows)
    if (process.platform === 'darwin') {
      const macPlatform = new MacOSPlatform();
      const perm = await macPlatform.checkPermission();
      if (perm.granted) {
        checks.push({
          status: 'PASS',
          name: 'macOS App 追踪权限探测',
          detail: '辅助功能权限可用'
        });
      } else {
        checks.push({
          status: 'WARN',
          name: 'macOS App 追踪权限探测',
          detail: perm.guide ?? '当前宿主未授予辅助功能权限'
        });
      }
      const scanned = await macPlatform.scanApps();
      if (scanned.length > 0) {
        checks.push({
          status: 'PASS',
          name: 'macOS 已安装/运行 App 扫描',
          detail: `发现 ${scanned.length} 个应用`
        });
      } else {
        checks.push({
          status: 'WARN',
          name: 'macOS 已安装/运行 App 扫描',
          detail: '未扫描到应用'
        });
      }
    } else if (process.platform === 'win32') {
      const winPlatform = new WindowsPlatform();
      const perm = await winPlatform.checkPermission();
      winPlatform.dispose();
      checks.push({
        status: perm.granted ? 'PASS' : 'WARN',
        name: 'Windows 前台窗口探测',
        detail: perm.granted ? 'PowerShell 采样可用' : '当前环境无法读取前台窗口'
      });
    }

    // 4. Sandbox git repo + optional real local repo (read-only) + quick notes + app usage
    execFileSync('git', ['init'], { cwd: sandboxRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'DailyPulse E2E'], {
      cwd: sandboxRepo,
      stdio: 'ignore'
    });
    execFileSync('git', ['config', 'user.email', 'e2e@dailypulse.local'], {
      cwd: sandboxRepo,
      stdio: 'ignore'
    });
    fs.writeFileSync(
      path.join(sandboxRepo, 'summary.md'),
      `# DailyPulse E2E\n\nVerified on ${today}.\n`,
      'utf8'
    );
    execFileSync('git', ['add', 'summary.md'], { cwd: sandboxRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: verify cross-platform packaging and e2e flow'], {
      cwd: sandboxRepo,
      stdio: 'ignore'
    });

    const extraRepoRaw = process.env.DAILYPULSE_E2E_EXTRA_REPO?.trim();
    const repoPaths = [sandboxRepo];
    let extraRepoName: string | null = null;
    if (extraRepoRaw) {
      const extraRepoPath = path.resolve(extraRepoRaw);
      if (fs.existsSync(path.join(extraRepoPath, '.git'))) {
        repoPaths.push(extraRepoPath);
        extraRepoName = path.basename(extraRepoPath);
      } else {
        checks.push({
          status: 'WARN',
          name: '显式附加 Git 仓库校验',
          detail: `DAILYPULSE_E2E_EXTRA_REPO 不是有效 Git 仓库，已忽略：${extraRepoPath}`
        });
      }
    }

    const createdNote = await notesRepo.create({
      noteDate: today,
      content: '完成 DailyPulse 跨平台打包与真实 Magpie 端到端联调测试',
      category: 'idea',
      tags: ['e2e', 'release']
    });
    await notesRepo.create({
      noteDate: today,
      content: 'Windows 开机自启需要追加 --hidden 参数并支持静默启动到托盘',
      category: 'pitfall',
      tags: ['windows']
    });

    await appUsageRepo.recordSample(
      today,
      9,
      'com.microsoft.vscode',
      'Visual Studio Code',
      'daily-pulse',
      5400
    );
    await appUsageRepo.recordSample(
      today,
      11,
      'com.apple.terminal',
      'Terminal',
      'e2e-verify',
      1800
    );
    await appUsageRepo.recordSample(
      `${previousMonth}-20`,
      14,
      'com.microsoft.vscode',
      'Visual Studio Code',
      'architecture-design',
      3600
    );

    const appTracker = new AppTrackerService(
      appUsageRepo,
      {
        sample: async () => {
          throw new Error('not called during e2e');
        },
        scanApps: async () => [],
        checkPermission: async () => ({ granted: true, needsAccessibility: false })
      },
      () => 0,
      { ...DEFAULT_APP_SETTINGS['collectors.config'].appTracker, enabled: true }
    );

    await settingsRepo.setSection('vault.config', {
      vaultPath: vaultDir,
      autoWatch: false,
      backupBeforeRepair: true
    });
    await settingsRepo.setSection('ai.config', {
      ...DEFAULT_APP_SETTINGS['ai.config'],
      activeProvider: 'magpie',
      magpie: {
        selectedModel: selectedModel ?? ''
      }
    });

    const collectorRegistry = new CollectorRegistry(collectorRepo, (id) => {
      if (id === 'git') {
        return {
          ...DEFAULT_APP_SETTINGS['collectors.config'].git,
          enabled: true,
          repoPaths,
          authorFilters: []
        };
      }
      if (id === 'quick_notes') {
        return { enabled: true };
      }
      if (id === 'app_tracker') {
        return { ...DEFAULT_APP_SETTINGS['collectors.config'].appTracker, enabled: true };
      }
      return { enabled: false };
    })
      .register(new GitCollector())
      .register(new NotesCollector(notesRepo))
      .register(appTracker);

    const collectResults = await collectorRegistry.runAll(today);
    const gitRes = collectResults.find((r) => r.collectorId === 'git');
    const noteRes = collectResults.find((r) => r.collectorId === 'quick_notes');
    const appRes = collectResults.find((r) => r.collectorId === 'app_tracker');
    const collectOk =
      gitRes?.status === 'success' &&
      (gitRes.items.length ?? 0) >= 1 &&
      noteRes?.status === 'success' &&
      (noteRes.items.length ?? 0) >= 2 &&
      appRes?.status === 'success' &&
      (appRes.items.length ?? 0) >= 2;
    checks.push({
      status: collectOk ? 'PASS' : 'FAIL',
      name: '本地多源采集（Git + 随手记 + App 统计）',
      detail: `git=${gitRes?.items.length ?? 0} (repos=${repoPaths.length}${extraRepoName ? `, 含显式附加仓库 ${extraRepoName}` : ', 仅临时沙箱仓库'}), notes=${noteRes?.items.length ?? 0}, apps=${appRes?.items.length ?? 0}`
    });

    const vaultManager = new VaultManager(() =>
      settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath
    );
    await vaultManager.ensureVaultStructure();

    const aiRouter = new AiRouter(settingsRepo, secretStore);
    const dailyPipeline = new DailyPipeline({
      collectorRegistry,
      aiRouter,
      vaultManager,
      settingsRepo,
      notesRepo,
      summaryRepo
    });
    const monthlyPipeline = new MonthlyPipeline({
      aiRouter,
      vaultManager,
      appUsageRepo,
      notesRepo,
      growthRepo,
      summaryRepo
    });

    if (detected.available) {
      // 5. Probe at most 1 model per distinct upstream behind live Magpie (bounded 12s each).
      const probeCandidates = getUpstreamProbeCandidates(detected.models);
      const probeErrors: string[] = [];
      let liveModelWorked: string | null = null;
      let dailyRes = null;

      for (const candidateModel of probeCandidates) {
        await settingsRepo.setSection('ai.config', {
          ...DEFAULT_APP_SETTINGS['ai.config'],
          activeProvider: 'magpie',
          magpie: { selectedModel: candidateModel }
        });
        try {
          dailyRes = await dailyPipeline.run({
            targetDate: today,
            skipCollect: true,
            pushExternal: false,
            signal: AbortSignal.timeout(LIVE_AI_PROBE_TIMEOUT_MS)
          });
          liveModelWorked = candidateModel;
          selectedModel = candidateModel;
          break;
        } catch (err) {
          probeErrors.push(`${candidateModel}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const usingLoopbackFallback = !liveModelWorked;
      const modeSuffix = usingLoopbackFallback ? '（本地回环 Magpie 协议栈兜底）' : '';

      if (usingLoopbackFallback) {
        checks.push({
          status: options.strictLiveAi ? 'FAIL' : 'WARN',
          name: '真实 Magpie 在线生成探测',
          detail: `本机 Magpie /v1/models 正常，但上游 /v1/chat/completions 均失败：${probeErrors.join(' | ')}`
        });

        loopbackServer = await startLoopbackMagpieServer();
        selectedModel = 'loopback-verify-model';
        await settingsRepo.setSection('ai.config', {
          ...DEFAULT_APP_SETTINGS['ai.config'],
          activeProvider: 'magpie',
          magpie: {
            gatewayUrlOverride: loopbackServer.url,
            selectedModel
          }
        });
        dailyRes = await dailyPipeline.run({
          targetDate: today,
          skipCollect: true,
          pushExternal: false,
          signal: AbortSignal.timeout(LIVE_AI_CALL_TIMEOUT_MS)
        });
      }

      if (!dailyRes) {
        throw new Error('DailyPipeline returned no result');
      }

      const firstDailyRaw = fs.readFileSync(dailyRes.filePath, 'utf8');
      const firstDailyParsed = parseDualZoneMarkdown(firstDailyRaw);
      const dailyOk =
        fs.existsSync(dailyRes.filePath) &&
        firstDailyParsed.hasAiMarkers &&
        firstDailyParsed.aiContent.trim().length > 20;
      checks.push({
        status: dailyOk ? 'PASS' : 'FAIL',
        name: `${usingLoopbackFallback ? '今日日报生成' : '真实 Magpie 今日日报生成'}${modeSuffix}`,
        detail: `${dailyRes.relativePath} · 模型 ${dailyRes.modelUsed} · AI区 ${firstDailyParsed.aiContent.length} 字符`
      });

      // 6. Dual-zone byte-for-byte preservation with Emoji + $1/$& + reflections/plans
      const trickyUserContent = [
        '## ✍️ 今日反思与感悟',
        '- 状态打卡：🚀✨🎯 跨平台打包 + 端到端实测',
        "- 替换符号校验：$1 | $& | $$ | $` | $' | \\1",
        '',
        '## 🗓️ 未来计划增补',
        '- [ ] 在 Windows 实机上执行 npm run package:win 验证 NSIS 安装包',
        '- [ ] 持续沉淀双区无损写作习惯'
      ].join('\n');
      await vaultManager.writeUserZone('daily', today, trickyUserContent);

      const beforeRerunRaw = fs.readFileSync(dailyRes.filePath, 'utf8');
      const beforeRerunParsed = parseDualZoneMarkdown(beforeRerunRaw);

      await dailyPipeline.run({
        targetDate: today,
        skipCollect: true,
        pushExternal: false,
        signal: AbortSignal.timeout(LIVE_AI_CALL_TIMEOUT_MS)
      });

      const afterRerunRaw = fs.readFileSync(dailyRes.filePath, 'utf8');
      const afterRerunParsed = parseDualZoneMarkdown(afterRerunRaw);
      const prefixEqual =
        Buffer.compare(
          Buffer.from(afterRerunParsed.prefixBeforeAi, 'utf8'),
          Buffer.from(beforeRerunParsed.prefixBeforeAi, 'utf8')
        ) === 0;
      const userEqual =
        Buffer.compare(
          Buffer.from(afterRerunParsed.userContent, 'utf8'),
          Buffer.from(beforeRerunParsed.userContent, 'utf8')
        ) === 0;
      const suffixEqual =
        Buffer.compare(
          Buffer.from(afterRerunParsed.suffixAfterAi, 'utf8'),
          Buffer.from(beforeRerunParsed.suffixAfterAi, 'utf8')
        ) === 0;
      checks.push({
        status: prefixEqual && userEqual && suffixEqual ? 'PASS' : 'FAIL',
        name: `双区保护重新生成逐字节校验（Emoji + $1/$&）${modeSuffix}`,
        detail: `prefix=${prefixEqual}, user=${userEqual}, suffix=${suffixEqual}`
      });

      // 7. Monthly growth summary + milestone adoption idempotency
      if (sampleDailyDate !== today) {
        await vaultManager.writeAiZone(
          'daily',
          sampleDailyDate,
          '## 今日核心成果\n- 搭建 DailyPulse 工程骨架、sql.js 存储层与双区 Markdown 引擎'
        );
        await vaultManager.writeUserZone(
          'daily',
          sampleDailyDate,
          '## 今日反思\n- 零原生依赖显著降低了跨平台构建风险'
        );
      }
      await vaultManager.writeAiZone(
        'monthly',
        previousMonth,
        `## ${previousMonth} 成果回顾\n- 完成需求梳理与架构设计`
      );
      await vaultManager.writeRawFile(
        'Plans/roadmap.md',
        '# 成长路线图\n- [x] 完成 Storage / Scheduler / Collectors / Pipeline / UI\n- [ ] 完成 Windows 实机安装包验证\n'
      );

      let monthlyRes = await monthlyPipeline.run({
        targetMonth: currentMonth,
        signal: AbortSignal.timeout(LIVE_AI_CALL_TIMEOUT_MS)
      });
      if (
        !usingLoopbackFallback &&
        monthlyRes.candidateMilestonesCount === 0 &&
        detected.models.some((m) => m.id === 'group/smart-split') &&
        selectedModel !== 'group/smart-split'
      ) {
        await settingsRepo.setSection('ai.config', {
          ...DEFAULT_APP_SETTINGS['ai.config'],
          activeProvider: 'magpie',
          magpie: { selectedModel: 'group/smart-split' }
        });
        monthlyRes = await monthlyPipeline.run({
          targetMonth: currentMonth,
          signal: AbortSignal.timeout(LIVE_AI_CALL_TIMEOUT_MS)
        });
      }

      const monthlyRaw = fs.readFileSync(monthlyRes.filePath, 'utf8');
      const monthlyParsed = parseDualZoneMarkdown(monthlyRaw);
      const noLeakedMarker = !monthlyParsed.aiContent.includes(MILESTONES_BLOCK_START);
      checks.push({
        status:
          fs.existsSync(monthlyRes.filePath) &&
          noLeakedMarker &&
          monthlyParsed.aiContent.trim().length > 20
            ? 'PASS'
            : 'FAIL',
        name: `${usingLoopbackFallback ? '月度成长大总结生成' : '真实 Magpie 月度成长大总结生成'}${modeSuffix}`,
        detail: `${monthlyRes.relativePath} · 模型 ${monthlyRes.modelUsed} · 覆盖日报 ${monthlyRes.dailyCountIncluded} 天 · 候选里程碑 ${monthlyRes.candidateMilestonesCount} 条 · 无标记泄漏=${noLeakedMarker}`
      });

      let candidates = growthRepo.list({ periodKey: currentMonth, status: 'pending' });
      if (candidates.length === 0) {
        checks.push({
          status: 'WARN',
          name: `候选里程碑采纳幂等性校验${modeSuffix}`,
          detail: '模型未返回候选里程碑数组，改用兜底候选验证归档幂等性'
        });
        const fallback = await growthRepo.create({
          periodKey: currentMonth,
          title: '完成 DailyPulse 全链路端到端验证',
          category: 'delivery',
          description: '通过 Magpie 协议栈与 Electron 冒烟测试',
          evidence: today
        });
        candidates = [fallback];
      }

      const firstCandidate = candidates[0];
      await monthlyPipeline.adoptMilestone(firstCandidate.id);
      const milestonesPath = path.join(vaultDir, 'Growth', 'milestones.md');
      const archived1 = fs.readFileSync(milestonesPath, 'utf8');
      await monthlyPipeline.adoptMilestone(firstCandidate.id);
      const archived2 = fs.readFileSync(milestonesPath, 'utf8');
      const marker = `<!-- milestone-id:${firstCandidate.id} -->`;
      const markerCount = archived2.split(marker).length - 1;
      const adoptOk =
        archived1 === archived2 && markerCount === 1 && archived2.includes(firstCandidate.title);
      checks.push({
        status: adoptOk ? 'PASS' : 'FAIL',
        name: `里程碑采纳写入 Growth/milestones.md 幂等性${modeSuffix}`,
        detail: `title="${firstCandidate.title}" · markerCount=${markerCount} · unchangedOnRerun=${archived1 === archived2}`
      });
    } else {
      checks.push({
        status: options.strictLiveAi ? 'FAIL' : 'SKIP',
        name: '真实 Magpie 日报 / 双区重生成 / 月报 / 里程碑验收',
        detail: options.strictLiveAi
          ? 'Magpie 离线，严格在线 AI 验收失败'
          : 'Magpie 离线，跳过在线 AI 阶段'
      });
    }

    // 8. SQLite disk persistence & reopen check
    await db.persist();
    await db.close();
    db = null;

    const reopened = await DailyPulseDatabase.open({ filePath: dbPath });
    try {
      const reopenedNotes = new NotesRepository(reopened).listByDate(today);
      const reopenedSummaries = new SummaryRepository(reopened).list();
      const reopenedApps = new AppUsageRepository(reopened).getDailyStats(today);
      const reopenedMilestones = new GrowthRepository(reopened).list({ status: 'accepted' });
      const reopenedSnapshots = new CollectorRepository(reopened).getSnapshots(today);
      const expectedSummaries = detected.available && selectedModel ? 2 : 0;
      const persistOk =
        reopenedNotes.some((n) => n.id === createdNote.id) &&
        reopenedApps.totalActiveSec >= 7200 &&
        reopenedSnapshots.length >= 3 &&
        reopenedSummaries.length >= expectedSummaries &&
        (expectedSummaries === 0 || reopenedMilestones.length >= 1);
      checks.push({
        status: persistOk ? 'PASS' : 'FAIL',
        name: 'SQLite 磁盘持久化与重启重开无损校验',
        detail: `notes=${reopenedNotes.length}, snapshots=${reopenedSnapshots.length}, summaries=${reopenedSummaries.length}, acceptedMilestones=${reopenedMilestones.length}, appActiveSec=${reopenedApps.totalActiveSec}`
      });
    } finally {
      await reopened.close();
    }
  } finally {
    if (loopbackServer) {
      await loopbackServer.close().catch(() => {});
    }
    if (db) {
      await db.close().catch(() => {});
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return checks;
}
