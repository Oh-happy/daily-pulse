import { registerWorkdeskIpcHandlers, type WorkdeskIpcServices } from './workdesk.ipc';
import { registerMobileBridgeIpcHandlers } from './mobile-bridge.ipc';
import { registerBrowserIpcHandlers } from './browser.ipc';
import { registerFeishuWorkspaceIpcHandlers } from './feishu-workspace.ipc';
import { registerVaultSyncIpcHandlers } from './vault-sync.ipc';
import type { CollectorRegistry } from '../collectors/registry';
import type { AppTrackerService } from '../collectors/app-tracker';
import type { AiRouter } from '../ai';
import type { DailyPipeline, MonthlyPipeline, YearlyPipeline } from '../pipeline';
import { registerReadingIpcHandlers } from './reading.ipc';
import { registerReviewChatIpcHandlers } from './review-chat.ipc';
import { registerAiIpcHandlers } from './ai.ipc';
import { registerCollectorIpcHandlers } from './collector.ipc';
import { registerAppTrackerIpcHandlers } from './app-tracker.ipc';
import { registerPipelineIpcHandlers } from './pipeline.ipc';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import {
  AppError,
  ERROR_CODES,
  isKnownErrorCode,
  sanitizeJsonValue,
  sanitizeSensitiveText,
  type DeepLinkUiEvent,
  type IpcError,
  type IpcResult,
  type NotesChangedEvent,
  type QuickNotePastePayload,
  type ShortcutRegistrationResult,
  type SystemConfig
} from '@shared/types';
import { DualZoneIntegrityError, type VaultManager, type VaultWatcher } from '../markdown';
import type { SchedulerEngine } from '../scheduler';
import type {
  DataLocationManager,
  GrowthRepository,
  NotesRepository,
  SecretStore,
  SettingsRepository,
  SummaryRepository,
  WeChatImportsRepository
} from '../storage';
import type { AutoStartManager } from '../system';
import { registerWikiIpcHandlers } from './wiki.ipc';
import { registerKnowledgeIpcHandlers } from './knowledge.ipc';
import { registerMarkdownIpcHandlers } from './markdown.ipc';
import { registerNotesIpcHandlers } from './notes.ipc';
import { registerSchedulerIpcHandlers } from './scheduler.ipc';
import { registerSettingsIpcHandlers } from './settings.ipc';
import { registerSystemIpcHandlers } from './system.ipc';
import { registerWeChatIpcHandlers } from './wechat.ipc';

export { AppError, sanitizeJsonValue, sanitizeSensitiveText };

export function toIpcError(error: unknown): IpcError {
  if (error instanceof DualZoneIntegrityError) {
    return {
      code: ERROR_CODES.DUAL_ZONE_INTEGRITY_ERROR,
      message: sanitizeSensitiveText(error.message),
      details: sanitizeJsonValue({
        reason: error.code,
        backupPath: error.backupPath
      })
    };
  }

  if (error instanceof AppError) {
    return {
      code: error.code,
      message: sanitizeSensitiveText(error.message),
      details: error.details !== undefined ? sanitizeJsonValue(error.details) : undefined
    };
  }

  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown; details?: unknown };
    return {
      code: isKnownErrorCode(candidate.code) ? candidate.code : ERROR_CODES.INTERNAL_ERROR,
      message: sanitizeSensitiveText(error.message),
      details: candidate.details !== undefined ? sanitizeJsonValue(candidate.details) : undefined
    };
  }

  return {
    code: ERROR_CODES.INTERNAL_ERROR,
    message: sanitizeSensitiveText(String(error))
  };
}

export function wrapIpc<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult
): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<TResult>> => {
    try {
      const data = await handler(event, ...(args as TArgs));
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: toIpcError(error) };
    }
  });
}

export interface IpcDependencies {
  workdesk?: WorkdeskIpcServices;
  browserManager?: import('../browser').InAppBrowserManager;
  getBrowserManager?: () => import('../browser').InAppBrowserManager | undefined;
  mobileBridge?: import('../mobile-bridge').MobileBridgeServer;
  feishuWorkspaceService?: import('../feishu').FeishuWorkspaceService;
  collectorRegistry?: CollectorRegistry;
  onCollectorsUpdated?: () => void;
  appTracker?: AppTrackerService;
  aiRouter?: AiRouter;
  dailyPipeline?: DailyPipeline;
  weeklyPipeline?: import('../pipeline/weekly.pipeline').WeeklyPipeline;
  monthlyPipeline?: MonthlyPipeline;
  yearlyPipeline?: YearlyPipeline;
  summaryRepo?: SummaryRepository;
  growthRepo?: GrowthRepository;
  databasePath: string;
  dataLocationManager?: DataLocationManager;
  relaunchApp?: () => void;
  consumePendingDeepLinks?: () => DeepLinkUiEvent[];
  settingsRepo: SettingsRepository;
  notesRepo: NotesRepository;
  wechatImportsRepo?: WeChatImportsRepository;
  secretStore: SecretStore;
  vaultGitSync?: import('../markdown').VaultGitSyncService;
  vaultManager: VaultManager;
  vaultWatcher: VaultWatcher;
  getMainWindow: () => BrowserWindow | null;
  schedulerEngine?: SchedulerEngine;
  autoStartManager?: AutoStartManager;
  openQuickNoteWindow?: () => void;
  hideQuickNoteWindow?: () => void;
  getQuickNoteShortcutStatus?: () => ShortcutRegistrationResult;
  setQuickNoteShortcut?: (shortcut: string) => ShortcutRegistrationResult;
  getQuickNotePasteShortcutStatus?: () => ShortcutRegistrationResult;
  setQuickNotePasteShortcut?: (shortcut: string) => ShortcutRegistrationResult;
  takeQuickNotePaste?: (event: IpcMainInvokeEvent) => QuickNotePastePayload | null;
  onAutoStartChanged?: () => void;
  onSystemConfigUpdated?: (next: SystemConfig, prev: SystemConfig) => Promise<void> | void;
  onNotesChanged?: (event: NotesChangedEvent) => void;
}

let registeredChannels: string[] = [];

export function trackRegisteredChannel(channel: string): string {
  if (!registeredChannels.includes(channel)) {
    registeredChannels.push(channel);
  }
  return channel;
}

export function registerIpcHandlers(deps: IpcDependencies): void {
  unregisterIpcHandlers();
  const getBrowserManager = deps.getBrowserManager ?? (() => deps.browserManager);
  if (deps.getBrowserManager || deps.browserManager) registerBrowserIpcHandlers(getBrowserManager);
  if (deps.vaultGitSync) registerVaultSyncIpcHandlers(deps);
  if (deps.collectorRegistry) registerCollectorIpcHandlers(deps.collectorRegistry);
  if (deps.appTracker) registerAppTrackerIpcHandlers(deps.settingsRepo, deps.appTracker, deps.onCollectorsUpdated);
  if (deps.mobileBridge) registerMobileBridgeIpcHandlers(deps);
  registerSystemIpcHandlers(deps);
  registerSettingsIpcHandlers(deps);
  registerNotesIpcHandlers(deps);
  if (deps.workdesk) registerWorkdeskIpcHandlers(deps, deps.workdesk);
  if (deps.wechatImportsRepo) {
    registerWeChatIpcHandlers(deps);
  }
  registerMarkdownIpcHandlers(deps);
  registerWikiIpcHandlers(deps);
  registerKnowledgeIpcHandlers(deps);
  if (deps.feishuWorkspaceService) registerFeishuWorkspaceIpcHandlers(deps.feishuWorkspaceService, (plan) => {
    if (plan.sourceId && deps.workdesk?.privatePlanIds().has(plan.sourceId.toLowerCase())) {
      throw new AppError(ERROR_CODES.WORKDESK_PRIVATE_VAULT, '该任务仅限本地，不能同步到飞书。');
    }
    deps.workdesk?.assertVaultShareable?.(deps.vaultManager.getVaultStatus().vaultPath, 'cloud');
  });
  if (deps.schedulerEngine) {
    registerSchedulerIpcHandlers(deps);
  }
  if (deps.aiRouter) {
    registerAiIpcHandlers(deps);
    registerReadingIpcHandlers(deps.aiRouter);
    registerReviewChatIpcHandlers(deps, deps.aiRouter);
  }
  if (deps.weeklyPipeline || deps.dailyPipeline || deps.monthlyPipeline || deps.yearlyPipeline || deps.summaryRepo || deps.growthRepo) {
    registerPipelineIpcHandlers(deps);
  }
}

export function unregisterIpcHandlers(): void {
  for (const channel of registeredChannels) {
    ipcMain.removeHandler(channel);
  }
  registeredChannels = [];
}
