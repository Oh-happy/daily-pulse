import { WorkdeskTaskService } from './workdesk/tasks';
import { assertWorkdeskDatabaseOutsideVault, assertWorkdeskVaultShareable } from './workdesk/share-policy';
import { resolveWorkdeskWorkspace } from './workdesk/workspace';
import {
  completedTaskEvidence, isPrivateMaterialOrigin, materialSourceId, personalMiscEvidence,
  projectReportMaterialEvidence, readReportSnapshots, scopedNoteEvidence, scopedSnapshotEvidence,
  type ReportSnapshotRow, type ReportNoteRow, type ReportMaterialEvidence
} from './workdesk/report-candidates';
import { captureCounts, AiWorkSummaryCache, SqlMaterialOrganizationCache, collectAiReportEvidence } from './workdesk/ai-report-evidence';
import { MaterialPolicyRepository } from './storage/repositories/material-policy.repo';
import { createMaterialPermissionResolver } from '@shared/material-policy';
import { materialContentFingerprint } from './workdesk/material-freshness';
import { parseReadingMarkdown, READING_PATH } from '@shared/reading';
import { parseGoalsMarkdown } from '../renderer/lib/goals';
import { tasks as roadmapTasks } from '../renderer/lib/roadmap';
import { formatMaterialsPreview, previewWorkdeskMaterials, readRoadmapForModel } from './workdesk/materials';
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
import { DailyPipeline, MonthlyPipeline, YearlyPipeline } from './pipeline';
import { CollectorRepository } from './storage/repositories/collector.repo';
import { AppUsageRepository } from './storage/repositories/app-usage.repo';
import { trackerConfig, pluginConfig } from './ipc/collector.ipc';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, clipboard, Notification, powerMonitor } from 'electron';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { evaluateScheduleGuard } from '@shared/scheduler-rules';
import { isoWeek } from '@shared/iso-week';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  type NotesChangedEvent,
  type ShortcutRegistrationResult,
  type WorkdeskChange,
  type WorkdeskMaterialsInput
} from '@shared/types';
import { registerIpcHandlers, unregisterIpcHandlers } from './ipc';
import { normalizeQuickNotePasteShortcut, QuickNotePasteQueue, sameQuickNoteShortcut } from './system/quick-note-paste';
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
  WorkdeskRepository,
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
let workdeskTaskService: WorkdeskTaskService | null = null;
let shortcutManager: GlobalShortcutManager | null = null;
const quickNotePaste = new QuickNotePasteQueue();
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
  workdeskTaskService?.stop();
  workdeskTaskService = null;
  void mobileBridge?.stop();
  appTracker?.stop();
  powerMonitorService?.stop();
  shortcutManager?.unregisterAll();
  quickNotePaste.clear();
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
        database = await DailyPulseDatabase.open({
          filePath: databasePath,
          engine: isSmokeTest && !process.argv.includes('--native-sqlite') ? 'wasm' : 'native'
        });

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
        const workdeskRepo = new WorkdeskRepository(database);
        const wechatImportsRepo = new WeChatImportsRepository(database);
        const schedulerRepo = new SchedulerRepository(database);
        const appUsageRepo = new AppUsageRepository(database);
        const summaryRepo = new SummaryRepository(database);
        const growthRepo = new GrowthRepository(database);
        const secretStore = new SecretStore(database, createElectronSafeStorageAdapter());

        const assertVaultShareable = (vaultPath: string | null, mode: 'git' | 'cloud' | 'mobile') => {
          assertWorkdeskVaultShareable(workdeskRepo, vaultPath, mode !== 'mobile');
          if (mode === 'git') assertWorkdeskDatabaseOutsideVault(databasePath, vaultPath);
        };
        const vaultGitSync = new VaultGitSyncService(settingsRepo, secretStore, {
          assertVaultShareable: vaultPath => assertVaultShareable(vaultPath, 'git'),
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

        const emitWorkdeskChange = (change: WorkdeskChange) => {
          for (const win of new Set([mainWindow, quickNoteWindow])) {
            if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
              win.webContents.send(IPC_CHANNELS.WORKDESK_CHANGED, change);
            }
          }
        };
        const workdeskWorkspace = () => resolveWorkdeskWorkspace(settingsRepo, vaultManager);
        const workdeskTasks = new WorkdeskTaskService(workdeskRepo, {
          settingsRepo, vaultManager,
          onChange: () => emitWorkdeskChange({ kind: 'tasks' }),
          onReminder: (notices) => {
            let inAppDelivered = false;
            const win = mainWindow;
            if (win && !win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isLoading()) {
              try {
                win.webContents.send(IPC_CHANNELS.WORKDESK_REMINDER, notices);
                inAppDelivered = true;
              } catch { /* fall back to the OS notification */ }
            }
            if (!Notification.isSupported()) return inAppDelivered;
            const scopeAtNotify = workdeskWorkspace().id;
            // Lock-screen OS banners must not contain private task titles, contacts or meeting contents.
            const eventCount = notices.filter(notice => 'eventId' in notice).length;
            const taskCount = notices.length - eventCount;
            const counts = [taskCount ? `${taskCount} 项待办` : '', eventCount ? `${eventCount} 场会议` : ''].filter(Boolean).join('、');
            const notification = new Notification({ title: 'DailyPulse · 提醒', body: `有 ${counts} 需要关注。打开 DailyPulse 查看。` });
            notification.on('click', () => {
              if (workdeskWorkspace().id !== scopeAtNotify) return;
              showMainWindow(settingsRepo);
              const target = mainWindow;
              if (notices.length === 1 && target && !target.isDestroyed()) {
                const notice = notices[0];
                const send = () => {
                  if (!target.isDestroyed() && workdeskWorkspace().id === scopeAtNotify) {
                    if ('eventId' in notice) target.webContents.send(IPC_CHANNELS.WORKDESK_OPEN_EVENT, notice.eventId);
                    else target.webContents.send(IPC_CHANNELS.WORKDESK_OPEN_TASK, notice.planId);
                  }
                };
                if (target.webContents.isLoading()) target.webContents.once('did-finish-load', send);
                else send();
              }
            });
            if (inAppDelivered) {
              try { notification.show(); } catch { /* in-app accepted */ }
              return true;
            }
            return new Promise<boolean>(resolve => {
              const timeout = setTimeout(() => resolve(false), 5000);
              const finish = (shown: boolean) => { clearTimeout(timeout); resolve(shown); };
              notification.once('show', () => finish(true));
              notification.once('failed', () => finish(false));
              try { notification.show(); } catch { finish(false); }
            });
          }
        });
        workdeskTaskService = workdeskTasks;
        const reportDb = database;
        const materialPolicies = new MaterialPolicyRepository(reportDb);
        const currentMaterialContentRevision = () => {
          const scope = workdeskWorkspace();
          const config = settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
          return materialContentFingerprint({ epoch: reportDb.materialContentRevision, workspaceId: scope.id,
            vaultPath: scope.vaultPath ?? null, mode: config.storageMode ?? 'local',
            gitEnabled: config.gitSync?.enabled, aiConfig: aiRouter.getAiConfig() });
        };

        const workdeskMaterials = async (input: WorkdeskMaterialsInput) => {
          const scope = workdeskWorkspace();
          const mode = settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).storageMode ?? 'local';
          const policy = materialPolicies.get(scope.id);
          const contentRevision = currentMaterialContentRevision();
          const audience = input.audience;
          const data = await previewWorkdeskMaterials(
            workdeskRepo, scope.canWriteTasks ? vaultManager : undefined, scope.id, input
          );
          const warnings: string[] = [];
          const readSnapshots = (local: boolean) => {
            const rows = reportDb.all<ReportSnapshotRow>(
              "SELECT target_date,collector_id,payload_json FROM collector_snapshots WHERE target_date BETWEEN ? AND ?" +
              (local ? '' : " AND collector_id IN ('git','ics','feishu','wecom','app_tracker','ai_sessions')") +
              " ORDER BY target_date DESC,collector_id", [input.fromDate, input.toDate]);
            const snapshots = readReportSnapshots(rows, scope.id);
            if (snapshots.length < rows.length)
              warnings.push('其他工作区、旧版无工作区标记或不可读的采集快照未使用；可在当前工作区重新采集。');
            return snapshots;
          };
          if (audience === 'local') {
            data.captures = captureCounts(readSnapshots(true));
            data.warnings = warnings;
          } else {
            const evidence: ReportMaterialEvidence[] = [];
            const allow = createMaterialPermissionResolver(policy);
            if (input.suggestions && mode !== 'feishu' && vaultManager.getVaultStatus().exists) {
              const snapshots = readSnapshots(false);
              const internal = captureCounts(snapshots).reduce((sum, row) => sum + row.internal, 0);
              if (internal) warnings.push('已过滤 ' + internal + ' 条 DailyPulse 智能拆分会话。');
              evidence.push(...scopedSnapshotEvidence(snapshots, []));
              const aiCache = new AiWorkSummaryCache(reportDb, scope.id);
              evidence.push(...collectAiReportEvidence(snapshots, audience, aiCache, (source, identity, projectIdentity) =>
                allow({ source, audience, sourceId: materialSourceId(source, identity),
                  projectSourceId: projectIdentity ? materialSourceId(source, projectIdentity, 'project') : undefined }) !== 'deny'));
              if (scope.canWriteTasks) {
                // Unknown original records, private messages and source tags should not
                // leak via a derived title. Only scoped notes with an explicit material tag
                // can enter the report as notes; no global legacy quick_notes are read.
                const origins = reportDb.all<Pick<ReportNoteRow, 'id' | 'source' | 'tags_json'> & { state: string }>(
                  'SELECT id,source,tags_json,state FROM workdesk_records WHERE workspace_id=?', [scope.id]);
                const originById = new Map(origins.map(row => [row.id, row]));
                const events = workdeskRepo.listEvents(scope.id);
                const metadata = workdeskRepo.listTaskMeta(scope.id);
                const unsafeOrigins = new Set<string>();
                for (const row of [...events, ...metadata]) {
                  if (!row.sourceRecordId) continue;
                  const origin = originById.get(row.sourceRecordId);
                  if (!origin || origin.state === 'trash' || isPrivateMaterialOrigin(origin.source, origin.tags_json))
                    unsafeOrigins.add(row.sourceRecordId);
                }
                evidence.push(...scopedSnapshotEvidence([], events.filter(event =>
                  !event.sourceRecordId || !unsafeOrigins.has(event.sourceRecordId))));
                const notes = reportDb.all<ReportNoteRow>(
                  "SELECT id,note_date,content,source,tags_json FROM workdesk_records WHERE workspace_id=? AND note_date BETWEEN ? AND ? AND state<>'trash' AND category='memo'",
                  [scope.id, input.fromDate, input.toDate]);
                evidence.push(...scopedNoteEvidence(notes, audience));
                const [roadmap, goals, reading] = await Promise.all([
                  vaultManager.readRawFile('Plans/roadmap.md'), vaultManager.readRawFile('Plans/goals.md'),
                  policy.sources.reading[audience] !== 'deny' ? vaultManager.readRawFile(READING_PATH) : undefined
                ]);
                evidence.push(...completedTaskEvidence(roadmapTasks(roadmap?.content ?? ''), metadata,
                  parseGoalsMarkdown(goals?.content ?? ''), unsafeOrigins, policy, audience, input.fromDate, input.toDate));
                // Existing habit scores are global settings, not evidence belonging to a vault.
                // Do not silently attribute one workspace's old history to another.
                if (policy.sources.reading[audience] !== 'deny') {
                  evidence.push(...personalMiscEvidence(parseReadingMarkdown(reading?.content ?? ''), undefined));
                }
                if (policy.sources.habit[audience] !== 'deny') {
                  if (Object.keys(settingsRepo.getSection('habits.config', DEFAULT_APP_SETTINGS['habits.config']).scores ?? {}).length)
                    warnings.push('旧版每日状态评分未绑定工作区，暂不用于复盘。');
                }
                warnings.push('随手记需要「工作素材」或「个人复盘」标签；不读取聊天原文、原始附件或未归属此工作区的旧随手记。');
              } else {
                warnings.push('当前工作区不是独立本地工作区，私有待办、目标、会议和随手记未纳入。');
              }
            }
            const projection = projectReportMaterialEvidence(data.items, evidence, audience, policy, input);
            data.items = input.suggestions ? projection.items : projection.items.filter(row => row.permission === 'auto_select');
            if (input.suggestions) data.candidates = projection.candidates;
            // Do not expose blocked entries from a source that has already been denied.
            data.blocked = data.blocked?.filter(row => allow({ source: 'outcome', audience,
              sourceId: materialSourceId('outcome', row.id) }) !== 'deny');
            data.excludedByPolicy = projection.excludedByPolicy;
            data.warnings = warnings;
            Object.assign(data, formatMaterialsPreview(input, data.items));
            assertMaterialPolicy(scope.id, policy.revision, contentRevision);
          }
          const currentScope = workdeskWorkspace();
          const currentMode = settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).storageMode ?? 'local';
          if (currentScope.id !== scope.id || currentScope.canWriteTasks !== scope.canWriteTasks || currentMode !== mode) {
            throw new AppError(ERROR_CODES.INVALID_INPUT, '工作区已切换，请刷新后重试。');
          }
          return { ...data, workspaceId: scope.id, ...(audience === 'local' ? {} : { policyRevision: policy.revision, contentRevision }) };
        };
        const assertMaterialPolicy = (workspaceId: string, revision: number, contentRevision?: string) => {
          if (workdeskWorkspace().id !== workspaceId || materialPolicies.get(workspaceId).revision !== revision ||
              !contentRevision || currentMaterialContentRevision() !== contentRevision)
            throw new AppError(ERROR_CODES.INVALID_INPUT, '素材、授权、模型配置或工作区已变化，请重新选择。');
        };
        const workdeskPrivatePlanIds = () => new Set(workdeskRepo.listPrivateTaskIds());
        const workdeskPrivatePlanSnapshot = () => {
          const { id } = workdeskWorkspace();
          return {
            workspaceId: id,
            planIds: workdeskPrivatePlanIds(),
            expectedPlanIds: new Set(workdeskRepo.listTaskMeta(id).map(meta => meta.planId))
          };
        };
        const modelRoadmap = () => readRoadmapForModel(
          () => vaultManager.readRawFile('Plans/roadmap.md').then(file => file?.content ?? null),
          workdeskPrivatePlanSnapshot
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
        const pasteShortcuts = new GlobalShortcutManager();
        const pasteAndOpen = () => {
          // This callback is only called by a user-triggered OS shortcut or tray menu.
          quickNotePaste.enqueue(workdeskWorkspace().id, () => clipboard.readText());
          showQuickNoteWindow();
          const win = quickNoteWindow;
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
            // Notify only the target window; the payload is delivered once through guarded IPC.
            win.webContents.send(IPC_CHANNELS.SYSTEM_QUICK_NOTE_PASTE_AVAILABLE);
          }
        };
        const registerPasteShortcut = (shortcut: string): ShortcutRegistrationResult => {
          const normalized = normalizeQuickNotePasteShortcut(shortcut);
          const fallback = '也可用托盘「粘贴并新建随手记」。';
          if (normalized === null) return { shortcut, registered: false, error: '请选择带修饰键的有效组合键。' + fallback };
          if (!normalized) {
            quickNotePaste.clear();
            return pasteShortcuts.clearRegistration();
          }
          const quickNote = shortcuts.getCurrentShortcut();
          if (quickNote && sameQuickNoteShortcut(quickNote, normalized, process.platform)) {
            return { shortcut: normalized, registered: false, error: '与随手记快捷键冲突。' + fallback };
          }
          const status = pasteShortcuts.registerQuickNoteShortcut(normalized, pasteAndOpen);
          return status.registered ? status : { ...status, error: (status.error ?? '快捷键注册失败。') + ' ' + fallback };
        };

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
          if (initialSystemConfig.quickNotePasteShortcut) registerPasteShortcut(initialSystemConfig.quickNotePasteShortcut);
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
          pluginConfig(settingsRepo, id), 30_000, () => workdeskWorkspace().id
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
          workdeskMaterials, assertMaterialPolicy, workdeskPrivatePlanSnapshot,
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
          workdeskMaterials, assertMaterialPolicy, workdeskPrivatePlanSnapshot,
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

        const weeklyPipeline = new WeeklyPipeline({ aiRouter, vaultManager, appUsageRepo, notesRepo, settingsRepo, workdeskMaterials, assertMaterialPolicy, workdeskPrivatePlanSnapshot, onProgress: emitPipelineProgress });

        runnerRegistry.register('daily_summary', async (ctx) => {
          if (ctx.triggerType === 'scheduled') {
            const guard = evaluateScheduleGuard(ctx.job.payload, ctx.periodKey);
            if (!guard.allow) {
              return { summaryText: guard.reason ?? '未满足执行日期条件，已跳过', detail: { skippedByScheduleRule: true } };
            }
          }
          if (ctx.job.payload?.summaryKind === 'weekly') {
            const res = await weeklyPipeline.run({
              targetWeek: isoWeek(ctx.periodKey)
            });
            return {
              summaryText: `已生成每周复盘 ${res.relativePath}`,
              detail: { ...res }
            };
          }
          if (parseCustomPromptPayload(ctx.job.payload)) {
            return runCustomPromptJob(
              {
                aiRouter,
                notesRepo,
                collectorRegistry,
                vaultManager, settingsRepo,
                workdeskMaterials, assertMaterialPolicy, workdeskPrivatePlanSnapshot,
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
          if (ctx.triggerType === 'scheduled') {
            const guard = evaluateScheduleGuard(ctx.job.payload, ctx.periodKey);
            if (!guard.allow) {
              return { summaryText: guard.reason ?? '未满足执行日期条件，已跳过', detail: { skippedByScheduleRule: true } };
            }
          }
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
          onPasteQuickNote: pasteAndOpen,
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
            await workdeskTasks.checkReminders().catch(() => undefined);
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
          assertRoadmapShareable: () => {
            const scope = workdeskWorkspace();
            assertVaultShareable(scope.vaultPath, 'mobile');
            return scope.id;
          },
          cloud: () => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).storageMode === 'feishu'
            ? feishuWorkspace : undefined,
          onNotesChanged: broadcastNotesChanged
        }, app.getVersion());
        if (!isSmokeTest) {
          await mobileBridge.configure(settingsRepo.getSection('mobileBridge.config', DEFAULT_APP_SETTINGS['mobileBridge.config']))
            .catch(error => console.warn('[DailyPulse] Mobile bridge:', formatSafeError(error)));
        }

        registerIpcHandlers({
          workdesk: {
            repo: workdeskRepo, tasks: workdeskTasks, materialPolicies, previewMaterials: workdeskMaterials, privatePlanIds: workdeskPrivatePlanIds, assertVaultShareable, modelRoadmap, onChange: emitWorkdeskChange,
            isTrustedSender: sender => [mainWindow, quickNoteWindow].some(win => win && !win.isDestroyed() && win.webContents === sender)
          },
          getBrowserManager: () => ensureBrowserManager(),
          mobileBridge,
          feishuWorkspaceService: feishuWorkspace,
          collectorRegistry,
          appTracker: tracker,
          aiRouter,
          dailyPipeline,
          monthlyPipeline,
          weeklyPipeline,
          yearlyPipeline: new YearlyPipeline({ aiRouter, vaultManager, settingsRepo, workdeskMaterials, assertMaterialPolicy, organizationCache: new SqlMaterialOrganizationCache(database), onProgress: emitPipelineProgress }),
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
          setQuickNoteShortcut: (shortcut) => {
            const pasteShortcut = pasteShortcuts.getCurrentShortcut();
            if (pasteShortcut && sameQuickNoteShortcut(pasteShortcut, shortcut, process.platform)) {
              return { shortcut, registered: false, error: '与粘贴并新建快捷键冲突。' };
            }
            return shortcuts.registerQuickNoteShortcut(shortcut, () => toggleQuickNoteWindow());
          },
          getQuickNotePasteShortcutStatus: () => pasteShortcuts.getStatus(),
          setQuickNotePasteShortcut: registerPasteShortcut,
          takeQuickNotePaste: (event) => {
            const win = quickNoteWindow;
            if (!win || win.isDestroyed() || event.sender !== win.webContents ||
                !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) return null;
            return quickNotePaste.take(workdeskWorkspace().id);
          },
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
        if (!isSmokeTest) {
          workdeskTasks.start();
          void workdeskRepo.purgeExpired(workdeskWorkspace().id).catch(() => undefined);
        }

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
              const rootRendered = Boolean(document.querySelector('#root main header .header-search-btn')) &&
                Boolean(document.querySelector('#root main .content')?.textContent?.trim()) &&
                !rootText.includes('暂时无法显示此视图');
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
