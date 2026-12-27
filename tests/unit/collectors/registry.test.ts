import { it, expect, vi } from 'vitest';
import { DailyPulseDatabase, NotesRepository, SettingsRepository } from '@main/storage';
import { clean, CollectorRepository } from '@main/storage/repositories/collector.repo';
import { AppUsageRepository } from '@main/storage/repositories/app-usage.repo';
import { CollectorRegistry, dateRange, result } from '@main/collectors/registry';
import { NotesCollector } from '@main/collectors/notes.collector';
import { AppTrackerService } from '@main/collectors/app-tracker';
import { WindowsPlatform } from '@main/collectors/app-tracker/platform-windows';
import { DEFAULT_APP_TRACKER_CONFIG } from '@shared/constants/defaults';
import { registerIpcHandlers, unregisterIpcHandlers, type IpcDependencies } from '@main/ipc';
import type { DailyPulseApi } from '@shared/ipc/contract';

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  expose: vi.fn()
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => mock.handlers.set(name,handler),
    removeHandler: (name: string) => mock.handlers.delete(name)
  },
  ipcRenderer: { invoke: (name: string, ...args: unknown[]) => mock.handlers.get(name)!({}, ...args) },
  contextBridge: { exposeInMainWorld: mock.expose }
}));

const date = '2026-12-27';
it('isolates timeout and failure, persists all states once and sanitizes snapshots without editing notes', async () => {
  const db = await DailyPulseDatabase.open({filePath:':memory:'});
  try {
    const notes = new NotesRepository(db);
    const content = 'token=privateValue key=privateValue secret="a privateValue"';
    await notes.create({ noteDate: date, category:'idea', pinned:true, tags:['tag'], content });
    await notes.create({ noteDate: '2026-12-28', content:'tomorrow' });
    const registry = new CollectorRegistry(new CollectorRepository(db), () => ({enabled:true}), 20);
    const aborted = vi.fn();
    const base = { displayName:'test', description:'test', category:'local' as const, isEnabled:() => true,
      testConnection: async () => ({ok:true,message:'ok'}) };
    registry.register(new NotesCollector(notes))
      .register({...base,id:'git',collect: async () => { throw new Error('secret=privateValue'); }})
      .register({...base,id:'ai_sessions',collect: (_,__,signal) => new Promise(() => signal.addEventListener('abort',aborted))})
      .register({...base,id:'app_tracker',isEnabled:()=>false,collect:async r=>result('app_tracker',r)})
      .register({...base,id:'todo',collect:async r=>result('todo',r,[],{apiKey:'privateValue'},['Bearer privateValue'])});
    const out = await registry.runAll(date);
    expect(out.map(r => r.status)).toEqual(['success','failed','failed','skipped','partial']);
    expect(aborted).toHaveBeenCalledOnce();
    expect(out[0].items).toHaveLength(1);
    expect(out[0].items[0]).toMatchObject({category:'idea',tags:['tag'],metrics:{pinned:1}});
    await registry.runOne('quick_notes',date);
    expect(registry.getSnapshots(date)).toHaveLength(5);
    expect(JSON.stringify(db.all('SELECT * FROM collector_snapshots'))).not.toContain('privateValue');
    expect(notes.listByDate(date)[0].content).toBe(content);
    expect(notes.listByRange(date,'2026-12-28')).toHaveLength(2);
    expect(() => dateRange('2025-02-29')).toThrow();
  } finally { await db.close(); }
});

it('exercises preload through main handlers, rejects invalid arguments and restarts on valid settings', async () => {
  const db = await DailyPulseDatabase.open({filePath:':memory:'});
  const settingsRepo = new SettingsRepository(db);
  const tracker = new AppTrackerService(new AppUsageRepository(db),new WindowsPlatform(vi.fn()),()=>0,
    DEFAULT_APP_TRACKER_CONFIG);
  try {
    const registry = new CollectorRegistry(new CollectorRepository(db),()=>({enabled:true}))
      .register(new NotesCollector(new NotesRepository(db)));
    const onCollectorsUpdated = vi.fn();
    const deps = {settingsRepo,appTracker:tracker,collectorRegistry:registry} as IpcDependencies;
    registerIpcHandlers({...deps,onCollectorsUpdated});
    await import('../../../src/preload');
    const api: DailyPulseApi = mock.expose.mock.calls[0][1];
    expect(await api.collectors.runOne('quick_notes',date)).toMatchObject({ok:true,data:{status:'success'}});
    expect(await api.collectors.getSnapshots(date)).toMatchObject({ok:true,data:[{collectorId:'quick_notes'}]});
    expect(await api.appTracker.setEnabled(true)).toMatchObject({ok:true,data:{running:true}});
    tracker.pause();
    expect(await api.appTracker.setEnabled(true)).toMatchObject({ok:true,data:{running:true,manuallyPaused:false}});
    expect(onCollectorsUpdated).toHaveBeenCalledTimes(2);
    const paths = (magpieBinaryPath?: string, orca?: string) => api.settings.updateSection('collectors.config',
      {aiSessions:{magpieBinaryPath,customLogPaths:{orca}}} as never);
    for (const clear of ['',undefined]) {
      expect(await paths('magpie',process.cwd())).toMatchObject({ok:true});
      expect(await paths(clear,clear)).toMatchObject({ok:true});
      const ai = settingsRepo.getAll()['collectors.config'].aiSessions;
      expect(ai.magpieBinaryPath).toBeUndefined();
      expect(ai.customLogPaths).toEqual({});
    }
    expect(onCollectorsUpdated).toHaveBeenCalledTimes(6);
    const invalid = {ok:false,error:{code:'INVALID_INPUT'}};
    for (const call of [
      api.collectors.runAll('2025-02-30'),api.collectors.testConnection('ics'),
      api.appTracker.getDailyStats('2025-13-01'),api.appTracker.getMonthlyStats('2025-00'),
      api.appTracker.setEnabled('false' as unknown as boolean),
      Reflect.apply(api.appTracker.getStatus,null,['extra']),
      ...[{samplingIntervalSec:4},{samplingIntervalSec:301},{unknown:true},{trackedApps:[1]},
        {redactionRules:[{name:'bad',id:'r',pattern:'[',enabled:true,replacement:''}]}].map(appTracker =>
          api.settings.updateSection('collectors.config',{appTracker} as never))
    ]) expect(await call).toMatchObject(invalid);
    expect(await api.settings.updateSection('collectors.config',
      {appTracker:{enabled:false,trackedApps:['ide']}} as never)).toMatchObject({ok:true});
    expect(tracker.getStatus().running).toBe(false);
    expect(await api.appTracker.getMonthlyStats('2026-12')).toMatchObject({ok:true,data:{totalActiveSec:0}});
  } finally {
    tracker.stop();
    unregisterIpcHandlers();
    expect(mock.handlers.size).toBe(0);
    await db.close();
  }
});

it('preserves business keys and removes credential assignments', () => {
  const safe = {periodKey:'2025-02',primaryKey:'id',hotkey:'Cmd+N',issueKey:'a',keyMetrics:1,
    text:'hotkey=Cmd+N primary_key: id monkey: test'};
  expect(clean({...safe,apiKey:'x',secretKey:'x',access_key:'x'})).toEqual({...safe,
    apiKey:'[REDACTED]',secretKey:'[REDACTED]',access_key:'[REDACTED]'});
  expect(clean('secretKey=x key=y')).toBe('secretKey=[REDACTED] key=[REDACTED]');
});
