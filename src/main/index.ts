import { MobileBridgeServer, safeRun } from './mobile-bridge';
import { InAppBrowserManager } from './browser';
import { readLocalDocument } from './browser/document-reader';
import { MobileDevicesRepository } from './storage';
import { FeishuWorkspaceService } from './feishu';
import { FeishuDocMappingsRepository } from './storage';
import { AiRouter } from './ai';
import { AppTrackerService } from './collectors/app-tracker';
import { MacOSPlatform } from './collectors/app-tracker/platform-macos';
import { WindowsPlatform } from './collectors/app-tracker/platform-windows';
import { AiSessionsCollector } from './collectors/ai-sessions';
import {
  FeishuCollector,
  IcsCollector,
  NotionCollector,
  TodoCollector,
  WeComCollector
} from './collectors/external';
import { WeChatCollector } from './collectors/wechat';
import { GitCollector } from './collectors/git.collector';
import { NotesCollector } from './collectors/notes.collector';
import { CollectorRegistry } from './collectors/registry';
import { WeeklyPipeline } from './pipeline/weekly.pipeline';
import { DailyPipeline, MonthlyPipeline } from './pipeline';
import { CollectorRepository } from './storage/repositories/collector.repo';
import { AppUsageRepository } from './storage/repositories/app-usage.repo';
import { trackerConfig, pluginConfig } from './ipc/collector.ipc';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, powerMonitor } from 'electron';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  type NotesChangedEvent
} from '@shared/types';
import { registerIpcHandlers, unregisterIpcHandlers } from './ipc';
import { summarizeArticle } from './ipc/reading.ipc';
import {
  VaultGitSyncService,
  VaultManager,
  VaultWatcher,
  ensureVaultGitIgnore,
  initializeDefaultVault
} from './markdown';
import { BUILTIN_DAILY_SUMMARY_JOB_ID, RunnerRegistry, SchedulerEngine } from './scheduler';
import { parseCustomPromptPayload, runCustomPromptJob } from './scheduler/custom-prompt.runner';
import {
  DailyPulseDatabase,
  DataLocationManager,
  GrowthRepository,
  NotesRepository,
  SchedulerRepository,
  SecretStore,
  SettingsRepository,
  SummaryRepository,
  WeChatImportsRepository,
  createElectronSafeStorageAdapter,
  resolveSqlJsWasmPath,
  resolveStartupDataLocation
} from './storage';
import {
  AutoStartManager,
  GlobalShortcutManager,
  PowerMonitorService,
  TrayManager,
  createDeepLinkCoordinator,
  isHiddenStartup,
  registerDefaultProtocolClient,
  resolveTrayIconPath,
  validateSmokeUserDataIsolation
} from './system';
import {
  createMainWindow,
  createQuickNoteWindow,
  installContentSecurityPolicy,
  positionQuickNoteWindow
} from './windows';

let mobileBridge: MobileBridgeServer | undefined;
let mainWindow: BrowserWindow | null = null;
let quickNoteWindow: BrowserWindow | null = null;
let database: DailyPulseDatabase | null = null;
let vaultWatcher: VaultWatcher | null = null;
let schedulerEngine: SchedulerEngine | null = null;
let shortcutManager: GlobalShortcutManager | null = null;
let powerMonitorService: PowerMonitorService | null = null;
let trayManager: TrayManager | null = null;
let isQuitting = false;
let cleanedUp = false;
let appTracker: AppTrackerService | null = null;
let browserManager: InAppBrowserManager | null = null;
let deepLinkCoordinator: ReturnType<typeof createDeepLinkCoordinator> | null = null;

function getMinimizeToTray(settingsRepo: SettingsRepository | null): boolean {
  if (!settingsRepo) {
    return DEFAULT_APP_SETTINGS['system.config'].minimizeToTray;
  }
  return settingsRepo.getSection('system.config', DEFAULT_APP_SETTINGS['system.config'])
    .minimizeToTray;
}

function ensureBrowserManager(): InAppBrowserManager | undefined {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return undefined;
  }
  browserManager ??= new InAppBrowserManager(() =>
    mainWindow?.isDestroyed() ? null : mainWindow
  );
  return browserManager;
}

function attachMainWindowHandlers(win: BrowserWindow, settingsRepo: SettingsRepository): void {
  ensureBrowserManager();
  const hideBrowser = () => browserManager?.setWindowVisible(false);
  const showBrowser = () => browserManager?.setWindowVisible(true);
  win.on('hide', hideBrowser);
  win.on('minimize', hideBrowser);
  win.on('blur', hideBrowser);
  win.on('show', showBrowser);
  win.on('restore', showBrowser);
  win.on('focus', showBrowser);
  win.on('resize', hideBrowser);
  win.on('close', (event) => {
    if (!isQuitting && getMinimizeToTray(settingsRepo)) {
      event.preventDefault();
      browserManager?.setWindowVisible(false);
      win.hide();
      return;
    }
    browserManager?.destroyAll();
    browserManager = null;
    if (isQuitting) {
      return;
    }
    if (process.platform !== 'darwin') {
      isQuitting = true;
    }
  });

  win.webContents.on('did-start-loading', () => {
    deepLinkCoordinator?.markRendererUnready();
  });
  win.on('closed', () => {
    deepLinkCoordinator?.markRendererUnready();
    browserManager?.destroyAll();
    browserManager = null;
    if (mainWindow === win) {
      mainWindow = null;
    }
    if (
      process.platform !== 'darwin' &&
      isQuitting &&
      quickNoteWindow &&
      !quickNoteWindow.isDestroyed()
    ) {
      quickNoteWindow.destroy();
      quickNoteWindow = null;
    }
  });
}

function ensureMainWindow(
  settingsRepo: SettingsRepository,
  options?: { showOnReady?: boolean }
): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }
  mainWindow = createMainWindow(options);
  attachMainWindowHandlers(mainWindow, settingsRepo);
  return mainWindow;
}

function showMainWindow(settingsRepo: SettingsRepository): void {
  const win = ensureMainWindow(settingsRepo);
  if (win.isMinimized()) {
    win.restore();
  }
  win.show();
  win.focus();
}

function ensureQuickNoteWindow(): BrowserWindow {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    return quickNoteWindow;
  }
  quickNoteWindow = createQuickNoteWindow();
  quickNoteWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      quickNoteWindow?.hide();
    }
  });
  quickNoteWindow.on('closed', () => {
    quickNoteWindow = null;
  });
  return quickNoteWindow;
}

function showQuickNoteWindow(): void {
  const win = ensureQuickNoteWindow();
  positionQuickNoteWindow(win);
  win.show();
  win.focus();
}

function hideQuickNoteWindow(): void {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    quickNoteWindow.hide();
  }
}

function toggleQuickNoteWindow(): void {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed() && quickNoteWindow.isVisible()) {
    hideQuickNoteWindow();
    return;
  }
  showQuickNoteWindow();
}

function broadcastNotesChanged(event: NotesChangedEvent): void {
  mobileBridge?.broadcast({ type: 'notes:changed', payload: event });
  const targets = new Set<BrowserWindow>();
  for (const win of BrowserWindow.getAllWindows()) {
    targets.add(win);
  }
  if (mainWindow) {
    targets.add(mainWindow);
  }
  if (quickNoteWindow) {
    targets.add(quickNoteWindow);
  }
  for (const win of targets) {
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.NOTES_CHANGED, event);
    }
  }
}

function cleanupResources(): void {
  if (cleanedUp) {
    return;
  }
  cleanedUp = true;
  isQuitting = true;
  browserManager?.destroyAll();
  browserManager = null;
  if (schedulerEngine) {
    void schedulerEngine.stop();
  }
  void mobileBridge?.stop();
  appTracker?.stop();
  powerMonitorService?.stop();
  shortcutManager?.unregisterAll();
  trayManager?.destroy();
  unregisterIpcHandlers();
  vaultWatcher?.stop();

  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    quickNoteWindow.destroy();
    quickNoteWindow = null;
  }

  try {
    database?.persistSync({ markExiting: true });
  } catch (persistError) {
    console.error(
      '[DailyPulse] Failed to persist database during shutdown:',
      formatSafeError(persistError)
    );
  }
}

function resolveOverrideUserDataDir(): string | null {
  const fromEnv = process.env.DAILYPULSE_USER_DATA_DIR?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  const arg = process.argv.find((item) => item.startsWith('--user-data-dir='));
  if (arg) {
    const raw = arg.slice('--user-data-dir='.length).trim();
    if (raw) {
      return path.resolve(raw);
    }
  }
  return null;
}

const isSmokeTest =
  process.argv.includes('--smoke-test') || process.env.DAILYPULSE_SMOKE_TEST === '1';
const smokeErrors: string[] = [];
const smokeConsoleErrors: string[] = [];
let smokeFinished = false;
let smokeWatchdog: ReturnType<typeof setTimeout> | null = null;

function finishSmokeTest(summary: {
  ok: boolean;
  isPackaged?: boolean;
  databasePath?: string;
  databaseExists?: boolean;
  wasmPath?: string | null;
  trayIconPath?: string | null;
  hasDailyPulseBridge?: boolean;
  systemInfoOk?: boolean;
  settingsOk?: boolean;
  schedulerJobCount?: number;
  rootRendered?: boolean;
  consoleErrors: string[];
  uncaughtErrors: string[];
}): void {
  if (smokeFinished) {
    return;
  }
  smokeFinished = true;
  if (smokeWatchdog) {
    clearTimeout(smokeWatchdog);
    smokeWatchdog = null;
  }
  console.log(`[DAILYPULSE_SMOKE_RESULT] ${JSON.stringify(summary)}`);
  cleanupResources();
  app.exit(summary.ok ? 0 : 1);
}

const defaultUserDataDir = path.resolve(app.getPath('userData'));
const overrideUserDataDir = resolveOverrideUserDataDir();
let startupAborted = false;

if (isSmokeTest) {
  process.on('uncaughtException', (error) => {
    smokeErrors.push(`uncaughtException: ${formatSafeError(error)}`);
  });
  process.on('unhandledRejection', (reason) => {
    smokeErrors.push(`unhandledRejection: ${formatSafeError(reason)}`);
  });
  smokeWatchdog = setTimeout(() => {
    finishSmokeTest({
      ok: false,
      isPackaged: app.isPackaged,
      consoleErrors: [...smokeConsoleErrors],
      uncaughtErrors: [...smokeErrors, 'Smoke test timed out after 20s']
    });
  }, 20_000);

  const isolation = validateSmokeUserDataIsolation(overrideUserDataDir, defaultUserDataDir);
  if (!isolation.ok) {
    startupAborted = true;
    finishSmokeTest({
      ok: false,
      isPackaged: app.isPackaged,
      consoleErrors: [...smokeConsoleErrors],
      uncaughtErrors: [
        ...smokeErrors,
        isolation.error ?? 'Smoke test requires an isolated userData directory'
      ]
    });
  }
}

if (!startupAborted && overrideUserDataDir) {
  try {
    fs.mkdirSync(overrideUserDataDir, { recursive: true });
    if (isSmokeTest) {
      const postMkdirIsolation = validateSmokeUserDataIsolation(
        overrideUserDataDir,
        defaultUserDataDir
      );
      if (!postMkdirIsolation.ok) {
        throw new Error(
          postMkdirIsolation.error ?? 'Smoke test requires an isolated userData directory'
        );
      }
    }
    app.setPath('userData', overrideUserDataDir);
  } catch (error) {
    startupAborted = true;
    if (isSmokeTest) {
      finishSmokeTest({
        ok: false,
        isPackaged: app.isPackaged,
        consoleErrors: [...smokeConsoleErrors],
        uncaughtErrors: [
          ...smokeErrors,
          `overrideUserDataDir setup failed: ${formatSafeError(error)}`
        ]
      });
    } else {
      console.error(
        '[DailyPulse] Failed to prepare override userData directory:',
        formatSafeError(error)
      );
      app.exit(1);
    }
  }
}

if (!startupAborted && !smokeFinished) {
  const singleInstanceLock = app.requestSingleInstanceLock();
  if (!singleInstanceLock) {
    if (isSmokeTest) {
      finishSmokeTest({
        ok: false,
        isPackaged: app.isPackaged,
        consoleErrors: [...smokeConsoleErrors],
        uncaughtErrors: [...smokeErrors, 'Failed to acquire single instance lock']
      });
    } else {
      app.quit();
    }
  } else {
    let cachedSettingsRepo: SettingsRepository | null = null;
    deepLinkCoordinator = createDeepLinkCoordinator({
      sendUiEvent: (event) => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          return false;
        }
        mainWindow.webContents.send(IPC_CHANNELS.SYSTEM_DEEP_LINK_EVENT, event);
        return true;
      }
    });

    app.on('open-url', (event, url) => {
      event.preventDefault();
      if (!isSmokeTest) {
        deepLinkCoordinator?.enqueueUrl(url);
      }
    });

    app.on('open-file', (event, filePath) => {
      event.preventDefault();
      if (!isSmokeTest) {
        deepLinkCoordinator?.enqueueFile(filePath);
      }
    });

    app.on('second-instance', (_event, commandLine) => {
      if (cachedSettingsRepo) {
        showMainWindow(cachedSettingsRepo);
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) {
          mainWindow.restore();
        }
        mainWindow.show();
        mainWindow.focus();
      }
      if (!isSmokeTest) {
        deepLinkCoordinator?.enqueueArgv(commandLine, { isPackaged: app.isPackaged });
      }
    });

    app
      .whenReady()
      .then(async () => {
        const startupLocation = resolveStartupDataLocation({
          defaultUserDataDir,
          overrideUserDataDir,
          isSmokeTest
        });
        const databasePath = startupLocation.databasePath;
        database = await DailyPulseDatabase.open({ filePath: databasePath });

        const settingsRepo = new SettingsRepository(database);
        cachedSettingsRepo = settingsRepo;
        const dataLocationManager = new DataLocationManager({
          startup: startupLocation,
          database,
          getVaultPath: () =>
            settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath,
          isVaultGitSyncEnabled: () =>
            Boolean(
              settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).gitSync
                ?.enabled
            ),
          ensureGitIgnore: ensureVaultGitIgnore
        });
        const notesRepo = new NotesRepository(database);
        const wechatImportsRepo = new WeChatImportsRepository(database);
        const schedulerRepo = new SchedulerRepository(database);
        const appUsageRepo = new AppUsageRepository(database);
        const summaryRepo = new SummaryRepository(database);
        const growthRepo = new GrowthRepository(database);
        const secretStore = new SecretStore(database, createElectronSafeStorageAdapter());

        const vaultGitSync = new VaultGitSyncService(settingsRepo, secretStore, {
          onStatusChanged(status) {
            mobileBridge?.broadcast({ type: 'vaultSync:statusChanged', payload: { state: status.state, lastSyncAt: status.lastSyncAt } });
            if (mainWindow && !mainWindow.isDestroyed())
              mainWindow.webContents.send(IPC_CHANNELS.VAULT_SYNC_STATUS_CHANGED, status);
          }
        });
        const watcher = new VaultWatcher((event) => {
          mobileBridge?.broadcast({ type: 'markdown:fileChanged', payload: event });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.MARKDOWN_FILE_CHANGED, event);
          }
        });
        vaultWatcher = watcher;

        const vaultManager = new VaultManager(
          () =>
            settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath,
          (relativePath, sha256) => watcher.recordSelfWrite(relativePath, sha256),
          (event) => {
            mobileBridge?.broadcast({ type: 'markdown:fileChanged', payload: event });
            if (mobileBridge?.status().running && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(IPC_CHANNELS.MARKDOWN_FILE_CHANGED, event);
            }
          }
        );

        let initialVaultConfig = settingsRepo.getSection(
          'vault.config',
          DEFAULT_APP_SETTINGS['vault.config']
        );
        if (!isSmokeTest && (initialVaultConfig.storageMode ?? 'local') === 'local' && !initialVaultConfig.vaultPath?.trim()) {
          try {
            const defaultVaultPath = await initializeDefaultVault();
            initialVaultConfig = {
              ...initialVaultConfig,
              vaultPath: defaultVaultPath
            };
            await settingsRepo.setSection('vault.config', initialVaultConfig);
          } catch (error) {
            console.warn(
              '[DailyPulse] Failed to initialize default Vault directory:',
              sanitizeSensitiveText(error instanceof Error ? error.message : String(error))
            );
          }
        }
        if (
          !isSmokeTest &&
          initialVaultConfig.storageMode !== 'feishu' &&
          initialVaultConfig.gitSync?.enabled &&
          initialVaultConfig.gitSync.autoPullOnStart &&
          vaultManager.getVaultStatus().exists
        ) {
          void vaultGitSync.syncNow({ direction: 'pull', reason: 'startup' }).catch(() => {});
        }
        if (!isSmokeTest && initialVaultConfig.storageMode !== 'feishu' && initialVaultConfig.autoWatch && initialVaultConfig.vaultPath) {
          if (vaultManager.getVaultStatus().exists) {
            await vaultManager.ensureVaultStructure();
            watcher.start(initialVaultConfig.vaultPath);
          }
        }

        const runnerRegistry = new RunnerRegistry();
        const engine = new SchedulerEngine(schedulerRepo, runnerRegistry, {
          onRunUpdated: (run) => {
            mobileBridge?.broadcast({ type: 'scheduler:runUpdated', payload: safeRun(run) });
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(IPC_CHANNELS.SCHEDULER_RUN_UPDATED, run);
            }
          }
        });
        schedulerEngine = engine;

        const autoStart = new AutoStartManager(settingsRepo);

        const shortcuts = new GlobalShortcutManager();
        shortcutManager = shortcuts;

        const initialSystemConfig = settingsRepo.getSection(
          'system.config',
          DEFAULT_APP_SETTINGS['system.config']
        );
        if (!isSmokeTest) {
          const shortcutResult = shortcuts.registerQuickNoteShortcut(
            initialSystemConfig.quickNoteShortcut,
            () => toggleQuickNoteWindow()
          );
          if (!shortcutResult.registered) {
            console.warn(
              '[DailyPulse] QuickNote shortcut not registered:',
              sanitizeSensitiveText(shortcutResult.error ?? 'Unknown error')
            );
          }
        }

        const tracker = new AppTrackerService(
          appUsageRepo,
          process.platform === 'win32' ? new WindowsPlatform() : new MacOSPlatform(),
          () => powerMonitor.getSystemIdleTime(),
          trackerConfig(settingsRepo)
        );
        appTracker = tracker;

        const feishuCollector = new FeishuCollector(secretStore);
        const notionCollector = new NotionCollector(secretStore);
        const wecomCollector = new WeComCollector(secretStore);
        const icsCollector = new IcsCollector();
        const todoCollector = new TodoCollector(secretStore);

        const collectorRegistry = new CollectorRegistry(new CollectorRepository(database), (id) =>
          pluginConfig(settingsRepo, id)
        )
          .register(new GitCollector())
          .register(new AiSessionsCollector())
          .register(tracker)
          .register(new NotesCollector(notesRepo))
          .register(new WeChatCollector(wechatImportsRepo))
          .register(wecomCollector)
          .register(feishuCollector)
          .register(notionCollector)
          .register(icsCollector)
          .register(todoCollector);

        const aiRouter = new AiRouter(settingsRepo, secretStore);
        const emitPipelineProgress = (event: import('@shared/types').PipelineProgressEvent) => {
          const { kind, periodKey, stage, progress, message } = event;
          mobileBridge?.broadcast({ type: 'pipeline:progress', payload: { kind, periodKey, stage, progress, percent: progress, message } });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(IPC_CHANNELS.PIPELINE_PROGRESS, event);
          }
        };

        function summarySuffix(
          res:
            | import('@shared/types').DailyPipelineResult
            | import('@shared/types').MonthlyPipelineResult
        ) {
          const fallbackLabel = res.profileNameUsed
            ? `${res.profileNameUsed} (${res.providerUsed}/${res.modelUsed})`
            : `${res.providerUsed}/${res.modelUsed}`;
          return (
            (res.feishuDoc ? '（飞书云文档 ' + res.feishuDoc.documentUrl + '）' : '') +
            (res.feishuSyncWarning ? '（双写异常 ' + res.feishuSyncWarning + '）' : '') +
            (res.fallbackUsed
              ? '（主引擎失败，已兜底切换至 ' + fallbackLabel + '）'
              : '') +
            (res.vaultSyncResult && !res.vaultSyncResult.ok
              ? '（同步异常：' + res.vaultSyncResult.message + '）'
              : '')
          );
        }
        const feishuWorkspace = new FeishuWorkspaceService(
          settingsRepo, secretStore, new FeishuDocMappingsRepository(database), vaultManager
        );
        const dailyPipeline = new DailyPipeline({
          feishuWorkspace,
          vaultGitSync,
          collectorRegistry,
          aiRouter,
          vaultManager,
          settingsRepo,
          notesRepo,
          summaryRepo,
          feishuCollector,
          notionCollector,
          wecomCollector,
          onProgress: emitPipelineProgress
        });

        const monthlyPipeline = new MonthlyPipeline({
          feishuWorkspace,
          vaultGitSync,
          aiRouter,
          vaultManager,
          appUsageRepo,
          notesRepo,
          growthRepo,
          summaryRepo,
          settingsRepo,
          wecomCollector,
          onProgress: emitPipelineProgress
        });

        runnerRegistry.register('daily_summary', async (ctx) => {
          if (parseCustomPromptPayload(ctx.job.payload)) {
            return runCustomPromptJob(
              {
                aiRouter,
                notesRepo,
                collectorRegistry,
                vaultManager,
                onNotesChanged: (event) => {
                  mobileBridge?.broadcast({ type: 'notes:changed', payload: event });
                  for (const win of BrowserWindow.getAllWindows()) {
                    if (!win.isDestroyed()) {
                      win.webContents.send(IPC_CHANNELS.NOTES_CHANGED, event);
                    }
                  }
                }
              },
              { job: ctx.job, periodKey: ctx.periodKey, signal: ctx.signal }
            );
          }
          const res = await dailyPipeline.run({
            targetDate: ctx.periodKey,
            signal: ctx.signal
          });
          const pushFailures = res.externalPushResults.filter((item) => !item.ok);
          const summaryText =
            pushFailures.length > 0
              ? `已生成日报 ${res.relativePath}（部分外部推送失败：${pushFailures.map((p) => p.message).join('；')}）`
              : `已生成日报 ${res.relativePath}`;
          return {
            summaryText: summaryText + summarySuffix(res),
            detail: { ...res }
          };
        });

        runnerRegistry.register('monthly_summary', async (ctx) => {
          const res = await monthlyPipeline.run({
            targetMonth: ctx.periodKey,
            signal: ctx.signal
          });
          const pushFailures = (res.externalPushResults ?? []).filter((item) => !item.ok);
          const pushSuffix =
            pushFailures.length > 0
              ? `（部分外部推送失败：${pushFailures.map((p) => p.message).join('；')}）`
              : '';
          return {
            summaryText:
              `已生成月度成长总结 ${res.relativePath}（涵盖 ${res.dailyCountIncluded} 天，候选里程碑 ${res.candidateMilestonesCount} 条）` +
              pushSuffix +
              summarySuffix(res),
            detail: { ...res }
          };
        });

        runnerRegistry.register('collect_only', async (ctx) => {
          const results = await collectorRegistry.runAll(ctx.periodKey, ctx.signal);
          const totalItems = results.reduce((sum, item) => sum + item.items.length, 0);
          const failed = results
            .filter((item) => item.status === 'failed')
            .map((item) => item.collectorId);
          return {
            summaryText:
              failed.length > 0
                ? `已采集 ${ctx.periodKey} 共 ${totalItems} 条（失败：${failed.join(', ')}）`
                : `已采集 ${ctx.periodKey} 共 ${totalItems} 条记录`,
            detail: {
              targetDate: ctx.periodKey,
              totalItems,
              collectors: Object.fromEntries(
                results.map((item) => [
                  item.collectorId,
                  { status: item.status, itemCount: item.items.length, warnings: item.warnings }
                ])
              )
            }
          };
        });

        const tray = new TrayManager({
          onOpenMainWindow: () => showMainWindow(settingsRepo),
          onOpenQuickNote: () => showQuickNoteWindow(),
          onRunDailySummaryNow: async () => {
            await engine.runNow(BUILTIN_DAILY_SUMMARY_JOB_ID);
          },
          isAppTrackerEnabled: () => tracker.getStatus().enabled,
          isAppTrackerPaused: () => tracker.getStatus().manuallyPaused,
          onToggleAppTrackerPaused: () => {
            if (tracker.getStatus().manuallyPaused) tracker.resume();
            else tracker.pause();
          },
          getAutoStartStatus: () => autoStart.getStatus(),
          onSetAutoStart: async (enabled) => {
            await autoStart.setEnabled(enabled);
          },
          onQuit: () => {
            isQuitting = true;
            app.quit();
          }
        });
        trayManager = tray;
        tray.init();

        const powerMonitorSvc = new PowerMonitorService({
          onSuspendOrLock: (event) => tracker.pause(event),
          onResumeOrUnlock: (event) => tracker.resume(event),
          resumeDelayMs: 5_000,
          onResumeCatchUp: async () => {
            await engine.checkAndRunCatchUps();
          }
        });
        powerMonitorService = powerMonitorSvc;
        if (!isSmokeTest) {
          powerMonitorSvc.start();
          tracker.start();
        }

        mobileBridge = new MobileBridgeServer(new MobileDevicesRepository(database), {
          notesRepo, growthRepo, summaryRepo, appUsageRepo, schedulerEngine: engine,
          dailyPipeline, monthlyPipeline, vaultManager, vaultGitSync, collectorRegistry,
          cloud: () => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).storageMode === 'feishu'
            ? feishuWorkspace : undefined,
          onNotesChanged: broadcastNotesChanged
        }, app.getVersion());
        if (!isSmokeTest) {
          await mobileBridge.configure(settingsRepo.getSection('mobileBridge.config', DEFAULT_APP_SETTINGS['mobileBridge.config']))
            .catch(error => console.warn('[DailyPulse] Mobile bridge:', formatSafeError(error)));
        }

        registerIpcHandlers({
          getBrowserManager: () => ensureBrowserManager(),
          mobileBridge,
          feishuWorkspaceService: feishuWorkspace,
          collectorRegistry,
          appTracker: tracker,
          aiRouter,
          dailyPipeline,
          monthlyPipeline,
          weeklyPipeline: new WeeklyPipeline({ aiRouter, vaultManager, appUsageRepo, notesRepo, settingsRepo, onProgress: emitPipelineProgress }),
          summaryRepo,
          growthRepo,
          databasePath,
          dataLocationManager,
          relaunchApp: () => {
            if (isSmokeTest) {
              throw new AppError(ERROR_CODES.INVALID_INPUT, '冒烟测试模式下禁止重启应用。');
            }
            setImmediate(() => {
              cleanupResources();
              app.relaunch();
              app.exit(0);
            });
          },
          consumePendingDeepLinks: () => deepLinkCoordinator?.consumePendingUiEvents() ?? [],
          settingsRepo,
          notesRepo,
          wechatImportsRepo,
          secretStore,
          vaultGitSync,
          vaultManager,
          vaultWatcher: watcher,
          getMainWindow: () => mainWindow,
          schedulerEngine: engine,
          autoStartManager: autoStart,
          openQuickNoteWindow: () => showQuickNoteWindow(),
          hideQuickNoteWindow: () => hideQuickNoteWindow(),
          getQuickNoteShortcutStatus: () => shortcuts.getStatus(),
          setQuickNoteShortcut: (shortcut) =>
            shortcuts.registerQuickNoteShortcut(shortcut, () => toggleQuickNoteWindow()),
          onCollectorsUpdated: () => tray.refreshMenu(),
          onAutoStartChanged: () => tray.refreshMenu(),
          onNotesChanged: broadcastNotesChanged,
          onSystemConfigUpdated: (next, prev) => {
            if (next.autoStart !== prev.autoStart) {
              autoStart.applyOsSetting(next.autoStart);
              tray.refreshMenu();
            }
          }
        });

        installContentSecurityPolicy();
        if (!isSmokeTest) {
          registerDefaultProtocolClient(app);
        }
        const startHidden = isHiddenStartup() && initialSystemConfig.minimizeToTray;
        const win = ensureMainWindow(settingsRepo, { showOnReady: !startHidden && !isSmokeTest });

        deepLinkCoordinator?.attachServices({
          notesRepo,
          showMainWindow: () => showMainWindow(settingsRepo),
          broadcastNotesChanged,
          readDocument: readLocalDocument,
          summarizeDocument: (input) => summarizeArticle(aiRouter, input)
        });
        if (!isSmokeTest) {
          deepLinkCoordinator?.enqueueArgv(process.argv, { isPackaged: app.isPackaged });
        }

        app.on('activate', () => {
          showMainWindow(settingsRepo);
        });

        if (isSmokeTest) {
          let wasmPath: string | null = null;
          try {
            wasmPath = resolveSqlJsWasmPath('sql-wasm.wasm');
          } catch (error) {
            smokeErrors.push(`resolveSqlJsWasmPath: ${formatSafeError(error)}`);
          }
          const trayIconPath = resolveTrayIconPath(process.platform);

          win.webContents.on(
            'did-fail-load',
            (_event, errorCode, errorDescription, validatedURL) => {
              smokeErrors.push(
                `did-fail-load (${errorCode}): ${errorDescription} [${validatedURL}]`
              );
            }
          );
          win.webContents.on('render-process-gone', (_event, details) => {
            smokeErrors.push(
              `render-process-gone: ${details.reason} (exitCode=${details.exitCode})`
            );
          });
          win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
            if (level >= 3) {
              smokeConsoleErrors.push(`${sanitizeSensitiveText(message)} (${sourceId}:${line})`);
            }
          });

          try {
            await engine.start({ skipCatchUp: true, skipCronTimers: true });
          } catch (error) {
            smokeErrors.push(`scheduler.start: ${formatSafeError(error)}`);
          }

          try {
            database.persistSync();
          } catch (error) {
            smokeErrors.push(`database.persistSync: ${formatSafeError(error)}`);
          }

          if (win.webContents.isLoadingMainFrame()) {
            await new Promise<void>((resolve) => {
              const onDone = () => resolve();
              win.webContents.once('did-finish-load', onDone);
              win.webContents.once('did-fail-load', onDone);
            });
          }

          let probe = {
            hasDailyPulseBridge: false,
            systemInfoOk: false,
            settingsOk: false,
            schedulerJobCount: 0,
            rootRendered: false
          };
          const deadline = Date.now() + 6_000;
          while (Date.now() < deadline && !win.isDestroyed()) {
            try {
              probe = (await win.webContents.executeJavaScript(`(async () => {
              const hasBridge = typeof window.dailyPulse === 'object' && window.dailyPulse !== null;
              let systemInfoOk = false;
              let settingsOk = false;
              let schedulerJobCount = 0;
              if (hasBridge) {
                const sys = await window.dailyPulse.system.getInfo();
                systemInfoOk = Boolean(sys && sys.ok);
                const sets = await window.dailyPulse.settings.getAll();
                settingsOk = Boolean(sets && sets.ok);
                const jobs = await window.dailyPulse.scheduler.listJobs();
                schedulerJobCount = jobs && jobs.ok && Array.isArray(jobs.data) ? jobs.data.length : 0;
              }
              const rootText = (document.getElementById('root')?.innerText || '').trim();
              const rootRendered = rootText.includes('DailyPulse') && !rootText.includes('暂时无法显示此视图');
              return { hasDailyPulseBridge: hasBridge, systemInfoOk, settingsOk, schedulerJobCount, rootRendered };
            })()`)) as typeof probe;
              if (
                probe.hasDailyPulseBridge &&
                probe.systemInfoOk &&
                probe.settingsOk &&
                probe.schedulerJobCount >= 2 &&
                probe.rootRendered
              ) {
                break;
              }
            } catch (error) {
              if (Date.now() + 200 >= deadline) {
                smokeErrors.push(`executeJavaScript: ${formatSafeError(error)}`);
              }
            }
            await new Promise((resolve) => setTimeout(resolve, 150));
          }

          const databaseExists = fs.existsSync(databasePath);
          const ok =
            smokeErrors.length === 0 &&
            smokeConsoleErrors.length === 0 &&
            databaseExists &&
            Boolean(wasmPath) &&
            Boolean(trayIconPath) &&
            probe.hasDailyPulseBridge &&
            probe.systemInfoOk &&
            probe.settingsOk &&
            probe.schedulerJobCount >= 2 &&
            probe.rootRendered;

          finishSmokeTest({
            ok,
            isPackaged: app.isPackaged,
            databasePath,
            databaseExists,
            wasmPath,
            trayIconPath,
            ...probe,
            consoleErrors: [...smokeConsoleErrors],
            uncaughtErrors: [...smokeErrors]
          });
        } else {
          void engine.start().catch((error) => {
            console.error('[DailyPulse] SchedulerEngine failed to start:', formatSafeError(error));
          });
        }
      })
      .catch((error) => {
        console.error('[DailyPulse] Fatal startup error:', formatSafeError(error));
        if (isSmokeTest) {
          smokeErrors.push(`startup: ${formatSafeError(error)}`);
          finishSmokeTest({
            ok: false,
            isPackaged: app.isPackaged,
            consoleErrors: [...smokeConsoleErrors],
            uncaughtErrors: [...smokeErrors]
          });
        } else {
          cleanupResources();
          app.quit();
        }
      });

    app.on('before-quit', () => {
      cleanupResources();
    });

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin' && isQuitting) {
        app.quit();
      }
    });
  }
}
