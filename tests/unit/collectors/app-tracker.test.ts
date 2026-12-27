import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { DailyPulseDatabase } from '@main/storage';
import { AppUsageRepository } from '@main/storage/repositories/app-usage.repo';
import { AppTrackerService } from '@main/collectors/app-tracker';
import { MacOSPlatform } from '@main/collectors/app-tracker/platform-macos';
import { WindowsPlatform } from '@main/collectors/app-tracker/platform-windows';
import { shouldTrackApp, sanitizeWindowTitle, validPattern } from '@main/collectors/app-tracker/sanitizer';
import { DEFAULT_APP_TRACKER_CONFIG } from '@shared/constants/defaults';
import type { AppTrackerConfig } from '@shared/types/app-tracker';

const config: AppTrackerConfig = { ...DEFAULT_APP_TRACKER_CONFIG, enabled: true };

it('gives blacklist priority, handles title modes, invalid syntax, sensitive query and custom rules', () => {
  const allowed = { ...config, trackingMode: 'whitelist_only' as const, trackedApps: ['IDE','bitwarden'] };
  expect(shouldTrackApp('Bitwarden', allowed)).toBe(false);
  expect(shouldTrackApp('ide', allowed)).toBe(true);
  expect(shouldTrackApp('browser', allowed)).toBe(false);
  expect(shouldTrackApp('browser', config)).toBe(true);
  expect(sanitizeWindowTitle('secret', {...config,windowTitleMode:'app_only'})).toBe('');
  expect(sanitizeWindowTitle('x'.repeat(300), {...config,windowTitleMode:'full'})).toHaveLength(200);
  expect(validPattern('((a)+)+')).toBe(false);
  expect(sanitizeWindowTitle('敏感页面标题 - Google Chrome (Incognito)',config)).toBe('[PRIVATE_WINDOW]');
  expect(sanitizeWindowTitle('a'.repeat(40)+'.ts',config)).toBe('a'.repeat(40)+'.ts');
  expect(sanitizeWindowTitle('?code=abc&key=xyz abc@def.org project', {
    ...config, redactionRules: [...config.redactionRules,
      { id:'bad',name:'bad',enabled:true,pattern:'[',replacement:'' },
      { id:'test',name:'test',enabled:true,pattern:'project',replacement:'private' }]
  })).toEqual('?code=[REDACTED]&key=[REDACTED] [REDACTED] private');
  expect(validPattern('(a+)+$')).toBe(false);
});

it('upserts hourly samples, ranks titles and computes daily/monthly distributions', async () => {
  const db = await DailyPulseDatabase.open({filePath:':memory:'});
  try {
    const repo = new AppUsageRepository(db);
    for (let i=0; i<2; i++) await repo.recordSample('2025-01-01',12,'IDE','IDE','work',15);
    await repo.recordSample('2025-01-02',14,'ide','IDE','work',15);
    await repo.recordSample('2025-01-02',15,'browser','Browser','',15);
    await repo.recordSample('2025-02-01',14,'ide','IDE','work',30);
    expect(db.get('SELECT sample_count FROM app_activity_samples WHERE hour_bucket=12')).toEqual({sample_count:2});
    expect(repo.report('2025-01-02').apps.map(a => a.percentage)).toEqual([50,50]);
    const month = repo.report('2025-01');
    expect(month.totalActiveSec).toBe(60);
    expect(month.apps[0]).toMatchObject({ percentage:75,topWindowTitles:[{title:'work',durationSec:45}] });
    expect(month.apps[0].hourlyDistribution).toHaveLength(24);
    expect(month.apps[0].hourlyDistribution[12]).toBe(30);
  } finally { await db.close(); }
});

it('skips idle, replaces timers, keeps manual, lock and sleep pauses independent and discards pending samples', async () => {
  const db = await DailyPulseDatabase.open({filePath:':memory:'});
  const repo = new AppUsageRepository(db);
  const run = vi.fn().mockResolvedValue('IDE\tide\t?token=abc\n');
  const idle = vi.fn().mockReturnValue(180);
  const tracker = new AppTrackerService(repo,new MacOSPlatform(run),idle,config);
  vi.useFakeTimers();
  try {
    tracker.start();
    tracker.start({...config,samplingIntervalSec:5});
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    idle.mockReturnValue(0);
    const pending = tracker.sampleOnce();
    tracker.pause();
    tracker.pause('suspend');
    tracker.pause('lock-screen');
    await pending;
    tracker.resume('resume');
    tracker.resume('unlock-screen');
    expect(tracker.getStatus().running).toBe(false);
    expect(db.all('SELECT * FROM app_activity_samples')).toHaveLength(0);
    tracker.resume();
    await vi.advanceTimersByTimeAsync(5000);
    expect(db.all('SELECT window_title,duration_sec FROM app_activity_samples'))
      .toEqual([{window_title:'?token=[REDACTED]',duration_sec:5}]);
    tracker.start({...config,enabled:false});
    expect(vi.getTimerCount()).toBe(0);
  } finally { tracker.stop(); vi.useRealTimers(); await db.close(); }
});

it('parses macOS app-only output and reports accessibility guidance', async () => {
  const run = vi.fn().mockResolvedValueOnce('浏览器\tCom.Test\t窗口\n')
    .mockResolvedValueOnce('浏览器\tCom.Test\t\n').mockRejectedValue(new Error('not allowed assistive access -25211'));
  const mac = new MacOSPlatform(run);
  expect(await mac.sample()).toMatchObject({appId:'com.test',windowTitle:'窗口'});
  expect((await mac.sample()).windowTitle).toBe('');
  expect(await mac.checkPermission()).toMatchObject({granted:false,needsAccessibility:true});
  expect(run.mock.calls[2][1][1]).toContain('count of windows of p');
  expect(run.mock.calls[0][0]).toBe('osascript');
});

function fakeChild() {
  return Object.assign(new EventEmitter(), {stdin:new PassThrough(), stdout:new PassThrough(),
    stderr:new PassThrough(), kill:vi.fn()});
}

it('reuses hidden UTF-8 PowerShell, recovers after exit and timeout, and stops on dispose', async () => {
  const children: ReturnType<typeof fakeChild>[] = [];
  const launch = vi.fn((_cmd:string,_args:string[]) => {
    const child = fakeChild();
    children.push(child);
    return child as unknown as ChildProcessWithoutNullStreams;
  });
  const run = vi.fn().mockResolvedValue(JSON.stringify([{appId:'code',appName:'编辑器',source:'installed'},
    {appId:'Code',appName:'编辑器',source:'running'}]));
  const win = new WindowsPlatform(run,launch);
  vi.useFakeTimers();
  try {
    for (let i=0;i<2;i++) {
      const request = win.sample();
      children[0].stdout.write('{"appId":"Code","windowTitle":"你好"}\r\n');
      expect(await request).toMatchObject({appId:'code',windowTitle:'你好'});
    }
    expect(launch).toHaveBeenCalledOnce();
    const args = launch.mock.calls[0][1];
    expect(args.slice(0,5)).toEqual(['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command']);
    for (const term of ['GetForegroundWindow','UTF8','out int id','[IntPtr]::Zero','$processId -le 0'])
      expect(args[5]).toContain(term);
    children[0].emit('exit',1);
    const timed = expect(win.sample()).rejects.toThrow();
    vi.advanceTimersByTime(4001);
    await timed;
    expect(children[1].kill).toHaveBeenCalledOnce();
    const pending = expect(win.sample()).rejects.toThrow();
    const tracker = new AppTrackerService({} as AppUsageRepository,win,()=>0,config);
    tracker.stop();
    await pending;
    expect(children[2].kill).toHaveBeenCalledOnce();
    expect(await win.scanApps()).toEqual([{appId:'code',appName:'编辑器',source:'both'}]);
    expect(run.mock.calls[0][2]).toBe(12000);
  } finally { win.dispose(); vi.useRealTimers(); }
});

it('merges running macOS bundle IDs with installed plist metadata, retaining fallback names', async () => {
  const run = vi.fn().mockResolvedValueOnce('bad\n\tinvalid\nIDE\tcom.ide\n')
    .mockResolvedValueOnce(JSON.stringify({CFBundleIdentifier:'com.IDE',CFBundleDisplayName:'IDE'}))
    .mockRejectedValue(new Error('missing metadata'));
  const platform = new MacOSPlatform(run, async root => root === '/Applications' ? ['IDE.app','Other.app','file'] : []);
  expect(await platform.scanApps()).toEqual([
    {appId:'com.ide',appName:'IDE',source:'both',executablePath:expect.stringContaining('IDE.app')},
    {appId:'other',appName:'Other',source:'installed',executablePath:expect.stringContaining('Other.app')}
  ]);
});

it('backs off after three consecutive platform failures and retries after the cooldown', async () => {
  const db = await DailyPulseDatabase.open({filePath:':memory:'});
  const run = vi.fn().mockRejectedValue(new Error('timeout'));
  const tracker = new AppTrackerService(new AppUsageRepository(db),new MacOSPlatform(run),()=>0,config);
  vi.useFakeTimers();
  try {
    for (let i=0;i<4;i++) await tracker.sampleOnce();
    expect(run).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60000);
    await tracker.sampleOnce();
    expect(run).toHaveBeenCalledTimes(4);
    tracker.pause();
    tracker.setEnabled(true);
    expect(tracker.getStatus()).toMatchObject({manuallyPaused:false,failures:0,running:true});
    await tracker.sampleOnce();
    expect(run).toHaveBeenCalledTimes(5);
  } finally { tracker.stop(); vi.useRealTimers(); await db.close(); }
});

it('keeps previous redactions and applies following rules after a regex times out', () => {
  const rule = (pattern:string,replacement:string) => ({id:pattern,name:pattern,pattern,replacement,enabled:true});
  const value = sanitizeWindowTitle('start finish '+'a'.repeat(1000)+'!',{...config,
    redactionRules:[rule('start','first'),rule('a+a+a+a+a+b','bad'),rule('finish','last')]});
  expect(value.startsWith('first last ')).toBe(true);
});
