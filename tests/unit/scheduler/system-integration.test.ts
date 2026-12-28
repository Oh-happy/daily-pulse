import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { ERROR_CODES, type IpcResult, type ScheduledJob } from '@shared/types';

type IpcHandlerFn = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>;

const electronMock = vi.hoisted(() => {
  const { EventEmitter: HoistedEventEmitter } = require('node:events') as typeof import('node:events');
  const powerEmitter = new HoistedEventEmitter();
  const handlers = new Map<string, IpcHandlerFn>();
  const shortcuts = new Map<string, () => void>();
  const conflictAccelerators = new Set<string>();
  let registerShouldFail = false;
  let loginItemState = { openAtLogin: false };
  const trayInstances: Array<{
    tooltip: string;
    menuTemplate: Electron.MenuItemConstructorOptions[];
    events: EventEmitter;
    destroyed: boolean;
  }> = [];

  class MockTray {
    readonly events = new HoistedEventEmitter();
    tooltip = '';
    menuTemplate: Electron.MenuItemConstructorOptions[] = [];
    destroyed = false;

    constructor(_icon: unknown) {
      trayInstances.push(this);
    }
    setToolTip(text: string) {
      this.tooltip = text;
    }
    setContextMenu(menu: { template: Electron.MenuItemConstructorOptions[] }) {
      this.menuTemplate = menu.template;
    }
    on(event: string, listener: (...args: unknown[]) => void) {
      this.events.on(event, listener);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
  }

  return {
    state: {
      isPackaged: false,
      userDataPath: '/tmp/daily-pulse-test',
      get registerShouldFail() {
        return registerShouldFail;
      },
      set registerShouldFail(v: boolean) {
        registerShouldFail = v;
      },
      get loginItemState() {
        return loginItemState;
      },
      set loginItemState(v: { openAtLogin: boolean }) {
        loginItemState = v;
      }
    },
    powerEmitter,
    handlers,
    shortcuts,
    conflictAccelerators,
    trayInstances,
    setLoginItemSettings: vi.fn((opts: { openAtLogin: boolean }) => {
      loginItemState = { openAtLogin: opts.openAtLogin };
    }),
    getLoginItemSettings: vi.fn(() => loginItemState),
    registerShortcut: vi.fn((accel: string, cb: () => void) => {
      if (registerShouldFail || conflictAccelerators.has(accel)) {
        return false;
      }
      shortcuts.set(accel, cb);
      return true;
    }),
    unregisterShortcut: vi.fn((accel: string) => {
      shortcuts.delete(accel);
    }),
    unregisterAllShortcuts: vi.fn(() => {
      shortcuts.clear();
    }),
    buildMenu: vi.fn((template: Electron.MenuItemConstructorOptions[]) => ({ template })),
    createFromPath: vi.fn(() => ({
      isEmpty: () => false,
      setTemplateImage: vi.fn()
    })),
    createFromDataURL: vi.fn(() => ({
      isEmpty: () => false,
      setTemplateImage: vi.fn()
    })),
    MockTray
  };
});

vi.mock('electron', () => ({
  app: {
    getName: () => 'DailyPulse',
    getVersion: () => '0.1.0',
    getPath: () => electronMock.state.userDataPath,
    get isPackaged() {
      return electronMock.state.isPackaged;
    },
    getLoginItemSettings: electronMock.getLoginItemSettings,
    setLoginItemSettings: electronMock.setLoginItemSettings
  },
  globalShortcut: {
    register: electronMock.registerShortcut,
    unregister: electronMock.unregisterShortcut,
    unregisterAll: electronMock.unregisterAllShortcuts
  },
  powerMonitor: electronMock.powerEmitter,
  Menu: {
    buildFromTemplate: electronMock.buildMenu
  },
  nativeImage: {
    createFromPath: electronMock.createFromPath,
    createFromDataURL: electronMock.createFromDataURL
  },
  Tray: electronMock.MockTray,
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] }))
  },
  shell: {
    openPath: vi.fn(async () => ''),
    openExternal: vi.fn(async () => undefined)
  },
  ipcMain: {
    removeHandler: (channel: string) => electronMock.handlers.delete(channel),
    handle: (channel: string, handler: IpcHandlerFn) => electronMock.handlers.set(channel, handler)
  },
  BrowserWindow: class MockBrowserWindow {}
}));

import { registerIpcHandlers, unregisterIpcHandlers } from '@main/ipc';
import { VaultManager, VaultWatcher } from '@main/markdown';
import { BUILTIN_DAILY_SUMMARY_JOB_ID, RunnerRegistry, SchedulerEngine } from '@main/scheduler';
import {
  DailyPulseDatabase,
  NotesRepository,
  SchedulerRepository,
  SecretStore,
  SettingsRepository
} from '@main/storage';
import {
  AutoStartManager,
  GlobalShortcutManager,
  PowerMonitorService,
  TrayManager
} from '@main/system';

async function invokeHandler<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  const handler = electronMock.handlers.get(channel);
  if (!handler) {
    throw new Error(`No handler for ${channel}`);
  }
  return (await handler({}, ...args)) as IpcResult<T>;
}

beforeEach(() => {
  electronMock.state.isPackaged = false;
  electronMock.state.registerShouldFail = false;
  electronMock.state.loginItemState = { openAtLogin: false };
  electronMock.shortcuts.clear();
  electronMock.conflictAccelerators.clear();
  electronMock.trayInstances.length = 0;
  electronMock.powerEmitter.removeAllListeners();
  vi.clearAllMocks();
});

afterEach(() => {
  unregisterIpcHandlers();
  vi.useRealTimers();
});

describe('System integration (AutoStart, Shortcuts, PowerMonitor, Tray) and Scheduler IPC', () => {
  it('protects dev mode from modifying OS login items and applies settings when packaged', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const settingsRepo = new SettingsRepository(db);
    const manager = new AutoStartManager(settingsRepo);

    try {
      const devStatus = await manager.setEnabled(true);
      expect(devStatus).toMatchObject({
        enabled: true,
        isPackaged: false,
        appliedToOs: false
      });
      expect(electronMock.setLoginItemSettings).not.toHaveBeenCalled();

      electronMock.state.isPackaged = true;
      const prodStatus = await manager.setEnabled(true);
      expect(prodStatus).toMatchObject({
        enabled: true,
        isPackaged: true,
        appliedToOs: true
      });
      expect(electronMock.setLoginItemSettings).toHaveBeenCalledWith({
        openAtLogin: true,
        openAsHidden: true
      });

      electronMock.setLoginItemSettings.mockImplementationOnce(() => {
        throw new Error('OS denied token=secret123');
      });
      const writeErrStatus = await manager.setEnabled(false);
      expect(writeErrStatus).toMatchObject({
        enabled: false,
        supported: true,
        isPackaged: true,
        appliedToOs: false
      });
      expect(writeErrStatus.reason).toContain('[REDACTED]');
      expect(writeErrStatus.reason).not.toContain('secret123');

      electronMock.getLoginItemSettings.mockImplementationOnce(() => {
        throw new Error('read failed');
      });
      const readErrStatus = manager.getStatus();
      expect(readErrStatus).toMatchObject({
        enabled: false,
        supported: true,
        isPackaged: true,
        appliedToOs: false
      });
      expect(readErrStatus.reason).toContain('read failed');
    } finally {
      await db.close();
    }
  });

  it('registers, replaces, rolls back on conflict, and unregisters global shortcuts', () => {
    const manager = new GlobalShortcutManager();
    const cb1 = vi.fn();
    const cb2 = vi.fn();

    const first = manager.registerQuickNoteShortcut('CommandOrControl+Shift+N', cb1);
    expect(first).toEqual({ shortcut: 'CommandOrControl+Shift+N', registered: true });
    electronMock.shortcuts.get('CommandOrControl+Shift+N')?.();
    expect(cb1).toHaveBeenCalledTimes(1);

    const second = manager.registerQuickNoteShortcut('CommandOrControl+Alt+N', cb2);
    expect(second).toEqual({ shortcut: 'CommandOrControl+Alt+N', registered: true });
    expect(electronMock.unregisterShortcut).toHaveBeenCalledWith('CommandOrControl+Shift+N');

    electronMock.conflictAccelerators.add('CommandOrControl+Shift+X');
    const conflict = manager.registerQuickNoteShortcut('CommandOrControl+Shift+X', cb2);
    expect(conflict.registered).toBe(false);
    expect(conflict.error).toContain('冲突');
    expect(conflict.error).toContain('已恢复');
    expect(manager.getCurrentShortcut()).toBe('CommandOrControl+Alt+N');
    expect(manager.getStatus()).toEqual({
      shortcut: 'CommandOrControl+Alt+N',
      registered: true
    });
    electronMock.shortcuts.get('CommandOrControl+Alt+N')?.();
    expect(cb2).toHaveBeenCalledTimes(1);

    // Blank shortcut does not unregister active shortcut.
    const blank = manager.registerQuickNoteShortcut('   ', cb2);
    expect(blank.registered).toBe(false);
    expect(manager.getCurrentShortcut()).toBe('CommandOrControl+Alt+N');

    manager.unregisterAll();
    expect(electronMock.unregisterAllShortcuts).toHaveBeenCalledTimes(1);
    expect(manager.getCurrentShortcut()).toBeNull();
    expect(manager.getStatus()).toEqual({ shortcut: '', registered: false });
  });

  it('debounces resume catch-up by 5s, cancels pending timer on suspend, and cleans up listeners', async () => {
    vi.useFakeTimers();
    const onResumeCatchUp = vi.fn(async () => undefined);
    const onSuspendOrLock = vi.fn();
    const onResumeOrUnlock = vi.fn();

    const svc = new PowerMonitorService({
      resumeDelayMs: 5_000,
      onResumeCatchUp,
      onSuspendOrLock,
      onResumeOrUnlock
    });
    svc.start();

    electronMock.powerEmitter.emit('resume');
    expect(onResumeOrUnlock).toHaveBeenCalledWith('resume');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(onResumeCatchUp).not.toHaveBeenCalled();

    // Suspend cancels pending catch-up
    electronMock.powerEmitter.emit('suspend');
    expect(onSuspendOrLock).toHaveBeenCalledWith('suspend');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onResumeCatchUp).not.toHaveBeenCalled();

    // Unlock schedules catch-up and fires after 5s
    electronMock.powerEmitter.emit('unlock-screen');
    expect(onResumeOrUnlock).toHaveBeenCalledWith('unlock-screen');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onResumeCatchUp).toHaveBeenCalledTimes(1);

    svc.stop();
    expect(electronMock.powerEmitter.listenerCount('resume')).toBe(0);
    expect(electronMock.powerEmitter.listenerCount('suspend')).toBe(0);
  });

  it('builds complete tray menu, toggles tracker label, syncs autoStart checkbox, and destroys cleanly', async () => {
    let paused = false;
    let autoStartEnabled = false;
    const onOpenMainWindow = vi.fn();
    const onOpenQuickNote = vi.fn();
    const onPasteQuickNote = vi.fn();
    const onRunDailySummaryNow = vi.fn(async () => undefined);
    const onQuit = vi.fn();

    const trayManager = new TrayManager({
      onOpenMainWindow,
      onOpenQuickNote,
      onPasteQuickNote,
      onRunDailySummaryNow,
      isAppTrackerPaused: () => paused,
      onToggleAppTrackerPaused: () => {
        paused = !paused;
      },
      getAutoStartStatus: () => ({
        enabled: autoStartEnabled,
        supported: true,
        isPackaged: false,
        appliedToOs: false
      }),
      onSetAutoStart: (enabled) => {
        autoStartEnabled = enabled;
      },
      onQuit
    });

    trayManager.init();
    const instance = electronMock.trayInstances[0];
    expect(instance).toBeDefined();

    const findItem = (label: string) =>
      instance.menuTemplate.find((item) => item.label === label);

    expect(findItem('打开 DailyPulse 主界面')).toBeDefined();
    expect(findItem('随手记（快速记录）')).toBeDefined();
    expect(onPasteQuickNote).not.toHaveBeenCalled();
    findItem('粘贴并新建随手记')?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    expect(onPasteQuickNote).toHaveBeenCalledTimes(1);
    expect(onOpenQuickNote).not.toHaveBeenCalled();
    expect(findItem('立即生成今日日报')).toBeDefined();
    expect(findItem('暂停 App 活动追踪')).toBeDefined();
    expect(findItem('开机自启')).toMatchObject({ type: 'checkbox', checked: false });
    expect(findItem('退出 DailyPulse')).toBeDefined();

    // Toggle App tracker paused state and confirm menu label flips.
    findItem('暂停 App 活动追踪')?.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
    await Promise.resolve();
    expect(findItem('恢复 App 活动追踪')).toBeDefined();

    // Toggle autoStart checkbox.
    findItem('开机自启')?.click?.(
      { checked: true } as Electron.MenuItem,
      undefined,
      {} as Electron.KeyboardEvent
    );
    await Promise.resolve();
    expect(autoStartEnabled).toBe(true);
    expect(findItem('开机自启')).toMatchObject({ checked: true });

    trayManager.destroy();
    expect(instance.destroyed).toBe(true);
  });

  it('registers and validates scheduler:* and new system:* IPC handlers', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    const settingsRepo = new SettingsRepository(db);
    const schedulerRepo = new SchedulerRepository(db);
    const registry = new RunnerRegistry();
    registry.register('daily_summary', async (ctx) => ({
      summaryText: `ok:${ctx.periodKey}`,
      detail: {}
    }));
    const engine = new SchedulerEngine(schedulerRepo, registry, {
      now: () => new Date('2026-12-27T02:00:00.000Z')
    });
    const autoStartManager = new AutoStartManager(settingsRepo);
    const shortcutManager = new GlobalShortcutManager();
    const shortcutTrigger = vi.fn();
    shortcutManager.registerQuickNoteShortcut('CommandOrControl+Shift+N', shortcutTrigger);
    const pasteManager = new GlobalShortcutManager();
    const pasteTrigger = vi.fn();
    const watcher = new VaultWatcher(() => {});
    const onAutoStartChanged = vi.fn();
    const openQuickNoteWindow = vi.fn();
    const hideQuickNoteWindow = vi.fn();

    try {
      await engine.start();
      registerIpcHandlers({
        databasePath: ':memory:',
        settingsRepo,
        notesRepo: new NotesRepository(db),
        secretStore: new SecretStore(db, {
          isEncryptionAvailable: () => false,
          encryptString: (v) => Buffer.from(v),
          decryptString: (b) => b.toString('utf8')
        }),
        vaultManager: new VaultManager(() => null),
        vaultWatcher: watcher,
        getMainWindow: () => null,
        schedulerEngine: engine,
        autoStartManager,
        openQuickNoteWindow,
        hideQuickNoteWindow,
        getQuickNoteShortcutStatus: () => shortcutManager.getStatus(),
        setQuickNoteShortcut: (shortcut) =>
          shortcutManager.registerQuickNoteShortcut(shortcut, shortcutTrigger),
        getQuickNotePasteShortcutStatus: () => pasteManager.getStatus(),
        setQuickNotePasteShortcut: (shortcut) => shortcut.trim()
          ? pasteManager.registerQuickNoteShortcut(shortcut, pasteTrigger) : pasteManager.clearRegistration(),
        takeQuickNotePaste: () => null,
        onAutoStartChanged
      });

      const jobsRes = await invokeHandler<ScheduledJob[]>(IPC_CHANNELS.SCHEDULER_LIST_JOBS);
      expect(jobsRes.ok).toBe(true);
      if (jobsRes.ok) {
        expect(jobsRes.data).toHaveLength(2);
      }

      const deleteBuiltinRes = await invokeHandler<boolean>(
        IPC_CHANNELS.SCHEDULER_DELETE_JOB,
        BUILTIN_DAILY_SUMMARY_JOB_ID
      );
      expect(deleteBuiltinRes.ok).toBe(false);
      if (!deleteBuiltinRes.ok) {
        expect(deleteBuiltinRes.error.code).toBe(ERROR_CODES.CANNOT_DELETE_BUILTIN_JOB);
      }

      const badToggleRes = await invokeHandler(
        IPC_CHANNELS.SCHEDULER_TOGGLE_JOB,
        BUILTIN_DAILY_SUMMARY_JOB_ID,
        'yes'
      );
      expect(badToggleRes.ok).toBe(false);
      if (!badToggleRes.ok) {
        expect(badToggleRes.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      const runNowRes = await invokeHandler<{ id: string; status: string }>(
        IPC_CHANNELS.SCHEDULER_RUN_NOW,
        BUILTIN_DAILY_SUMMARY_JOB_ID
      );
      expect(runNowRes.ok).toBe(true);
      if (runNowRes.ok) {
        expect(runNowRes.data.status).toBe('success');
        const detailRes = await invokeHandler<{ id: string }>(
          IPC_CHANNELS.SCHEDULER_GET_RUN_DETAIL,
          runNowRes.data.id
        );
        expect(detailRes.ok).toBe(true);
      }

      const autoStartRes = await invokeHandler<{ enabled: boolean }>(
        IPC_CHANNELS.SYSTEM_SET_AUTO_START,
        true
      );
      expect(autoStartRes.ok).toBe(true);
      expect(onAutoStartChanged).toHaveBeenCalledTimes(1);

      const getAutoStartRes = await invokeHandler<{ enabled: boolean }>(
        IPC_CHANNELS.SYSTEM_GET_AUTO_START
      );
      expect(getAutoStartRes.ok).toBe(true);
      if (getAutoStartRes.ok) {
        expect(getAutoStartRes.data.enabled).toBe(true);
      }

      await invokeHandler(IPC_CHANNELS.SYSTEM_OPEN_QUICK_NOTE_WINDOW);
      await invokeHandler(IPC_CHANNELS.SYSTEM_HIDE_QUICK_NOTE_WINDOW);
      expect(openQuickNoteWindow).toHaveBeenCalledTimes(1);
      expect(hideQuickNoteWindow).toHaveBeenCalledTimes(1);

      // Shortcut status + set + conflict rollback without overwriting persisted value
      const initialShortcutStatus = await invokeHandler<{ shortcut: string; registered: boolean }>(
        IPC_CHANNELS.SYSTEM_GET_QUICK_NOTE_SHORTCUT_STATUS
      );
      expect(initialShortcutStatus).toEqual({
        ok: true,
        data: { shortcut: 'CommandOrControl+Shift+N', registered: true }
      });

      const setShortcutOk = await invokeHandler<{ shortcut: string; registered: boolean }>(
        IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_SHORTCUT,
        'CommandOrControl+Alt+Q'
      );
      expect(setShortcutOk).toEqual({
        ok: true,
        data: { shortcut: 'CommandOrControl+Alt+Q', registered: true }
      });

      electronMock.conflictAccelerators.add('CommandOrControl+Shift+Z');
      const setShortcutConflict = await invokeHandler<{
        shortcut: string;
        registered: boolean;
        error?: string;
      }>(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_SHORTCUT, 'CommandOrControl+Shift+Z');
      expect(setShortcutConflict.ok).toBe(true);
      if (setShortcutConflict.ok) {
        expect(setShortcutConflict.data.registered).toBe(false);
        expect(setShortcutConflict.data.error).toContain('已恢复');
      }

      const pasteShortcut = 'CommandOrControl+Alt+Shift+N';
      expect(await invokeHandler(IPC_CHANNELS.SYSTEM_TAKE_QUICK_NOTE_PASTE)).toEqual({ ok: true, data: null });
      expect(pasteTrigger).not.toHaveBeenCalled();
      expect(await invokeHandler(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_PASTE_SHORTCUT, pasteShortcut)).toEqual({
        ok: true, data: { shortcut: pasteShortcut, registered: true }
      });
      expect(pasteTrigger).not.toHaveBeenCalled();
      electronMock.shortcuts.get(pasteShortcut)?.();
      expect(pasteTrigger).toHaveBeenCalledTimes(1);
      const busyPasteShortcut = 'CommandOrControl+Shift+Z';
      const rejectedPaste = await invokeHandler<{ registered: boolean }>(
        IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_PASTE_SHORTCUT, busyPasteShortcut
      );
      expect(rejectedPaste).toMatchObject({ ok: true, data: { registered: false } });
      expect((await settingsRepo.getAll())['system.config'].quickNotePasteShortcut).toBe(pasteShortcut);
      expect(await invokeHandler(IPC_CHANNELS.SYSTEM_SET_QUICK_NOTE_PASTE_SHORTCUT, '')).toEqual({
        ok: true, data: { shortcut: '', registered: false }
      });
      expect(electronMock.shortcuts.has(pasteShortcut)).toBe(false);
      expect(electronMock.shortcuts.has('CommandOrControl+Alt+Q')).toBe(true);
      expect((await settingsRepo.getAll())['system.config'].quickNotePasteShortcut).toBe('');

      // Partial system.config update merges cleanly and preserves quickNoteShortcut
      const partialUpdate = await invokeHandler<{
        minimizeToTray: boolean;
        quickNoteShortcut: string;
        theme: string;
      }>(IPC_CHANNELS.SETTINGS_UPDATE_SECTION, 'system.config', {
        minimizeToTray: false,
        theme: 'dark'
      });
      expect(partialUpdate.ok).toBe(true);
      if (partialUpdate.ok) {
        expect(partialUpdate.data.minimizeToTray).toBe(false);
        expect(partialUpdate.data.theme).toBe('dark');
        expect(partialUpdate.data.quickNoteShortcut).toBe('CommandOrControl+Alt+Q');
      }

      const invalidSystemField = await invokeHandler(
        IPC_CHANNELS.SETTINGS_UPDATE_SECTION,
        'system.config',
        { minimizeToTray: 'no' }
      );
      expect(invalidSystemField.ok).toBe(false);
      if (!invalidSystemField.ok) {
        expect(invalidSystemField.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      const unknownSystemField = await invokeHandler(
        IPC_CHANNELS.SETTINGS_UPDATE_SECTION,
        'system.config',
        { foo: 'bar' }
      );
      expect(unknownSystemField.ok).toBe(false);
      if (!unknownSystemField.ok) {
        expect(unknownSystemField.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      // scheduler:validateCron and runtime parameter validation via IPC
      const validCron = await invokeHandler<{ valid: boolean; nextRuns: string[] }>(
        IPC_CHANNELS.SCHEDULER_VALIDATE_CRON,
        '0 21 * * *',
        'Asia/Shanghai'
      );
      expect(validCron.ok).toBe(true);
      if (validCron.ok) {
        expect(validCron.data.valid).toBe(true);
        expect(validCron.data.nextRuns).toHaveLength(3);
      }

      const badCronInput = await invokeHandler(IPC_CHANNELS.SCHEDULER_VALIDATE_CRON, 123);
      expect(badCronInput.ok).toBe(false);
      if (!badCronInput.ok) {
        expect(badCronInput.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      const badUpsert = await invokeHandler(IPC_CHANNELS.SCHEDULER_UPSERT_JOB, {
        name: 'bad',
        jobType: 'collect_only',
        cronExpr: '0 12 * * *',
        timezone: 42,
        enabled: 'yes'
      });
      expect(badUpsert.ok).toBe(false);
      if (!badUpsert.ok) {
        expect(badUpsert.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }

      const badPeriod = await invokeHandler(
        IPC_CHANNELS.SCHEDULER_RUN_NOW,
        BUILTIN_DAILY_SUMMARY_JOB_ID,
        { periodKey: 20261227 }
      );
      expect(badPeriod.ok).toBe(false);
      if (!badPeriod.ok) {
        expect(badPeriod.error.code).toBe(ERROR_CODES.INVALID_PERIOD_KEY);
      }

      const badListFilter = await invokeHandler(IPC_CHANNELS.SCHEDULER_LIST_RUNS, {
        jobId: 999
      });
      expect(badListFilter.ok).toBe(false);
      if (!badListFilter.ok) {
        expect(badListFilter.error.code).toBe(ERROR_CODES.INVALID_INPUT);
      }
    } finally {
      shortcutManager.unregisterAll();
      await engine.stop();
      watcher.stop();
      await db.close();
    }
  });
});
