import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { DailyPulseDatabase, SettingsRepository, WorkdeskRepository } from '@main/storage';
import { computeSha256, VaultManager } from '@main/markdown';
import { WorkdeskTaskService } from '@main/workdesk/tasks';
import { deadlineInstant, ROADMAP } from '@main/workdesk/task-rules';
import { resolveWorkdeskWorkspace } from '@main/workdesk/workspace';
import { editTask, tasks } from '../../../src/renderer/lib/roadmap';

const EMPTY = computeSha256('');
const BASE = '2026-12-28T08:00:00.000Z';
const PLAN_ID = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const scratch: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const clean of scratch.splice(0).reverse()) await clean();
  vi.restoreAllMocks();
});

async function setup(disk = false) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dp-workdesk-tasks-'));
  const vaultPath = path.join(base, 'vault');
  await fs.mkdir(vaultPath);
  const filePath = disk ? path.join(base, 'db.sqlite3') : ':memory:';
  let now = new Date(BASE);
  let db = await DailyPulseDatabase.open({ filePath });
  let settings = new SettingsRepository(db);
  const nowFn = () => now;
  let repo = new WorkdeskRepository(db, nowFn);
  const defaultConfig = DEFAULT_APP_SETTINGS['vault.config'];
  await settings.setSection('vault.config', { ...defaultConfig, storageMode: 'local', vaultPath });
  const manager = new VaultManager(() => settings.getSection('vault.config', defaultConfig).vaultPath);
  const onReminder = vi.fn<() => boolean | Promise<boolean>>(() => true);
  let service = new WorkdeskTaskService(repo, { vaultManager: manager, settingsRepo: settings, now: nowFn, onReminder });
  scratch.push(async () => { service.stop(); await db.close(); await fs.rm(base, { recursive: true, force: true }); });
  const scope = () => resolveWorkdeskWorkspace(settings, manager).id;
  return {
    get repo() { return repo; },
    get service() { return service; },
    get settings() { return settings; },
    get db() { return db; },
    manager, scope, onReminder, base, vaultPath,
    time: (value: string) => { now = new Date(value); },
    get raw() { return manager.readRawFile(ROADMAP); },
    restart: async () => {
      service.stop();
      if (disk) {
        await db.close();
        db = await DailyPulseDatabase.open({ filePath });
        settings = new SettingsRepository(db);
        repo = new WorkdeskRepository(db, nowFn);
      }
      service = new WorkdeskTaskService(repo, { vaultManager: manager, settingsRepo: settings, now: nowFn, onReminder });
    }
  };
}

describe('local Workdesk task integration (real Vault and SQLite)', () => {
  it('derives from explicit title, persists a stable id, archives once and allows two separate derived tasks', async () => {
    const f = await setup();
    const source = await f.repo.capture(f.scope(), {
      requestId: 'source-01', content: '私聊原文和联系人 ABC123', source: '群消息'
    });
    const input = {
      requestId: 'derive-01', sourceRecordId: source.id, sourceRevision: source.revision,
      title: '确认上线名单', group: '上线保障', dueDate: '2026-12-29', dueTime: '14:30',
      timezone: 'Asia/Shanghai', waitingFor: '小林', followUpAt: '2026-12-29T02:00:00.000Z'
    };
    const [first, repeat] = await Promise.all([f.service.deriveTask(input), f.service.deriveTask(input)]);
    expect(first.planId).toBe(repeat.planId);
    const archived = f.repo.getRecord(f.scope(), source.id)!;
    expect(archived.state).toBe('archived');
    expect(archived.linkedPlanIds).toEqual([first.planId]);
    const raw = (await f.raw)!;
    expect(raw.content).not.toContain('ABC123');
    expect(raw.content).not.toContain('小林');
    expect(tasks(raw.content)).toEqual([
      expect.objectContaining({ planId: first.planId, group: '上线保障', dueDate: '2026-12-29', done: false })
    ]);
    const another = await f.service.deriveTask({ ...input, requestId: 'derive-02', sourceRevision: archived.revision, title: '核对工单' });
    expect(another.planId).not.toBe(first.planId);
    expect(f.repo.getRecord(f.scope(), source.id)?.linkedPlanIds).toEqual(expect.arrayContaining([first.planId, another.planId]));
    await expect(f.service.deriveTask({ ...input, title: '不应入库' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(tasks((await f.raw)!.content)).toHaveLength(2);
  });

  it('recovers after file commit and before relation persistence, even after external reordering and rename', async () => {
    const f = await setup(true);
    const note = await f.repo.capture(f.scope(), { requestId: 'write-source', content: '私密原文' });
    const write = f.manager.writeRawFile.bind(f.manager);
    vi.spyOn(f.manager, 'writeRawFile').mockImplementationOnce(async (...args) => {
      await write(...args);
      throw new Error('模拟进程在文件提交之后中断');
    });
    const input = { requestId: 'recover-derive', sourceRecordId: note.id, sourceRevision: note.revision, title: '跟进评审' };
    await expect(f.service.deriveTask(input)).rejects.toThrow('模拟进程');
    expect(f.repo.getRecord(f.scope(), note.id)?.state).toBe('inbox');
    const planId = tasks((await f.raw)!.content)[0].planId;
    const before = (await f.raw)!;
    await write(ROADMAP, '## 新标题\n' + before.content.replace('跟进评审', '已改任务标题'), before.sha256);
    await f.restart();
    await f.service.checkReminders();
    expect(f.repo.getRecord(f.scope(), note.id)?.linkedPlanIds).toEqual([planId]);
    expect(f.repo.getRecord(f.scope(), note.id)?.state).toBe('archived');
    expect((await f.service.deriveTask(input)).planId).toBe(planId);
    expect(tasks((await f.raw)!.content)).toHaveLength(1);
  });

  it('leaves the source inbox on a CAS conflict, preserving external writes and the original pending id', async () => {
    const f = await setup(true);
    await f.manager.writeRawFile(ROADMAP, '## 原有任务\r\n- [ ] 不动这行\r\n');
    const before = (await f.raw)!;
    const note = await f.repo.capture(f.scope(), { requestId: 'source-cas', content: '不要拷贝' });
    const write = f.manager.writeRawFile.bind(f.manager);
    vi.spyOn(f.manager, 'writeRawFile').mockImplementationOnce(async (...args) => {
      await write(ROADMAP, before.content + '外部改动\r\n', before.sha256);
      return write(...args);
    });
    const input = { requestId: 'derive-cas', sourceRecordId: note.id, title: '新待办' };
    await expect(f.service.deriveTask(input)).rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
    const prepared = f.repo.getOperation(f.scope(), input.requestId);
    expect(prepared?.stage).toBe('pending');
    expect((await f.raw)?.content).toBe(before.content + '外部改动\r\n');
    expect(f.repo.getRecord(f.scope(), note.id)?.state).toBe('inbox');
    await f.restart();
    await f.service.checkReminders();
    expect(f.repo.getRecord(f.scope(), note.id)?.state).toBe('inbox');
    expect((await f.service.deriveTask(input)).planId).toBe(prepared?.planId);
    expect((await f.raw)?.content).toContain('外部改动\r\n');
  });

  it('compares again immediately before atomic rename, protecting external edits during temp write', async () => {
    const f = await setup();
    await f.manager.writeRawFile(ROADMAP, '旧路线图');
    const before = (await f.raw)!;
    const write = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args) => {
      await write(...args);
      await write(path.join(f.vaultPath, ROADMAP), '外部保存没有被覆盖', 'utf8');
    });
    await expect(f.manager.writeRawFile(ROADMAP, '竞争写入', before.sha256))
      .rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
    expect((await f.raw)?.content).toBe('外部保存没有被覆盖');
  });

  it('keeps checked legacy completion unknown until a user specifies a timestamp', async () => {
    const f = await setup();
    await f.manager.writeRawFile(ROADMAP, '## 历史\n- [x] 已完成\n');
    const file = (await f.raw)!;
    const initial = await f.service.updateTask({
      requestId: 'legacy-historic', index: 1, expectedSha256: file.sha256, state: 'done'
    });
    expect(initial.meta.completedAt).toBeNull();
    const edited = await f.service.updateTask({
      requestId: 'backfill-historic', planId: initial.planId, expectedSha256: initial.sha256,
      completedAt: '2026-12-12T09:00:00.000Z'
    });
    expect(edited.meta.completedAt).toBe('2026-12-12T09:00:00.000Z');
    expect(edited.sha256).toBe(initial.sha256);
  });

  it('requires a fresh SHA for unnamed legacy rows, stores completion times, and does not repair duplicate IDs by guessing', async () => {
    const f = await setup();
    await f.manager.writeRawFile(ROADMAP, '## 工作\r\n- [ ] 同名\r\n- [ ] 同名\r\n');
    const legacy = (await f.raw)!;
    await expect(f.service.updateTask({
      requestId: 'legacy-stale', index: 2, expectedSha256: EMPTY, state: 'done'
    })).rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
    const result = await f.service.updateTask({
      requestId: 'legacy-done', index: 2, expectedSha256: legacy.sha256, state: 'done'
    });
    expect(result.meta.completedAt).toBe(BASE);
    const current = (await f.raw)!;
    expect(current.content).toBe(legacy.content.replace(/- \[ \] 同名\r\n$/, '- [x] 同名 <!-- plan-id:' + result.planId + ' -->\r\n'));
    await f.manager.writeRawFile(ROADMAP, current.content + '- [ ] 重复 <!-- plan-id:' + result.planId + ' -->\r\n');
    const dup = (await f.raw)!;
    await expect(f.service.updateTask({
      requestId: 'legacy-dup', planId: result.planId, expectedSha256: dup.sha256, state: 'pending'
    })).rejects.toMatchObject({ code: 'MARKDOWN_CONFLICT' });
    expect((await f.raw)!.sha256).toBe(dup.sha256);
  });

  it('snoozes follow-up independent of deadline, claims atomically across restart, combines missed reminders, and cancels on done', async () => {
    const f = await setup(true);
    const next = await f.service.deriveTask({
      requestId: 'derive-reminders', title: '交付', dueDate: '2026-12-29', dueTime: '14:30', timezone: 'Asia/Shanghai',
      waitingFor: '保密联系人', followUpAt: '2026-12-29T02:00:00.000Z'
    });
    f.time('2026-12-29T01:59:59.000Z');
    expect(await f.service.checkReminders()).toEqual([]);
    f.time('2026-12-29T02:00:00.000Z');
    expect(await f.service.checkReminders()).toEqual([{ planId: next.planId, kinds: ['follow_up'], triggerAt: '2026-12-29T02:00:00.000Z' }]);
    expect(JSON.stringify(f.onReminder.mock.calls)).not.toContain('保密联系人');
    const snoozed = await f.service.updateTask({
      requestId: 'snooze-reminders', planId: next.planId, expectedSha256: next.sha256,
      revision: next.meta.revision, followUpAt: '2026-12-29T02:15:00.000Z'
    });
    expect(snoozed.meta.dueTime).toBe('14:30');
    expect(snoozed.sha256).toBe(next.sha256);
    await f.restart();
    expect(await f.service.checkReminders()).toEqual([]);
    f.time('2026-12-29T07:00:00.000Z');
    expect(await f.service.checkReminders()).toEqual([{ planId: next.planId, kinds: ['due', 'follow_up'], triggerAt: '2026-12-29T06:30:00.000Z' }]);
    const done = await f.service.updateTask({
      requestId: 'done-reminders', planId: next.planId, expectedSha256: next.sha256,
      revision: snoozed.meta.revision, state: 'done'
    });
    expect(done.meta.followUpAt).toBeNull();
    expect(done.meta.completedAt).toBe('2026-12-29T07:00:00.000Z');
    expect(await f.service.checkReminders()).toEqual([]);
    const undo = await f.service.updateTask({
      requestId: 'undo-reminders', planId: next.planId, expectedSha256: done.sha256, state: 'pending'
    });
    expect(undo.meta).toMatchObject({ completedAt: null, lastCompletedAt: done.meta.completedAt, dueReminderPaused: true });
    expect(await f.service.checkReminders()).toEqual([]);
  });

  it('stores a second-level deadline, does not fire early, and avoids duplicated minute-equivalent claims', async () => {
    const f = await setup(true);
    const first = await f.service.deriveTask({
      requestId: 'seconds', title: '秒级截止', dueDate: '2026-12-28', dueTime: '16:01:07', timezone: 'Asia/Shanghai'
    });
    expect(first.meta.dueTime).toBe('16:01:07');
    expect((await f.raw)?.content).not.toContain('16:01:07');
    f.time('2026-12-28T08:01:06.999Z');
    expect(await f.service.checkReminders()).toEqual([]);
    f.time('2026-12-28T08:01:07.000Z');
    expect(await f.service.checkReminders()).toEqual([{planId:first.planId,kinds:['due'],triggerAt:'2026-12-28T08:01:07.000Z'}]);
    await f.restart();
    expect(await f.service.checkReminders()).toEqual([]);
    const minute = await f.service.updateTask({requestId:'seconds-to-minute',planId:first.planId,expectedSha256:first.sha256,dueTime:'16:02'});
    f.time('2026-12-28T08:02:00.000Z');
    expect(await f.service.checkReminders()).toHaveLength(1);
    await f.service.updateTask({requestId:'minute-to-seconds',planId:first.planId,expectedSha256:minute.sha256,dueTime:'16:02:00'});
    expect(await f.service.checkReminders()).toEqual([]);
    await expect(f.service.deriveTask({requestId:'bad-time',title:'没有日期',dueTime:'16:01:07'}))
      .rejects.toMatchObject({code:'INVALID_INPUT'});
    await expect(f.service.deriveTask({requestId:'bad-seconds',title:'非法时间',dueDate:'2026-12-28',dueTime:'16:01:60'}))
      .rejects.toMatchObject({code:'INVALID_INPUT'});
  });

  it('sends private meeting lead reminders once across restart independently of task deadlines', async () => {
    const f = await setup(true);
    const event = await f.repo.saveEvent(f.scope(), {
      requestId:'meeting-01', title:'私密会议', startAt:'2026-12-28T08:15:07.000Z',
      endAt:'2026-12-28T09:00:00.000Z', timezone:'Asia/Shanghai', reminderMinutes:5,
      location:'私人地址', link:'https://example.com/meeting'
    });
    const task = await f.service.deriveTask({requestId:'meeting-task',title:'任务',dueDate:'2026-12-28',
      dueTime:'16:10:07',timezone:'Asia/Shanghai'});
    f.time('2026-12-28T08:10:06.999Z');
    expect(await f.service.checkReminders()).toEqual([]);
    f.time('2026-12-28T08:10:07.000Z');
    f.onReminder.mockReturnValueOnce(false);
    // Rejected event delivery must not suppress an independent task reminder.
    expect(await f.service.checkReminders()).toEqual([{planId:task.planId,kinds:['due'],triggerAt:'2026-12-28T08:10:07.000Z'}]);
    expect(f.repo.hasEventReminder(f.scope(),event.id,'2026-12-28T08:10:07.000Z')).toBe(false);
    await f.restart();
    f.time('2026-12-28T08:16:00.000Z');
    expect(await f.service.checkReminders()).toEqual([{eventId:event.id,kinds:['event'],triggerAt:'2026-12-28T08:10:07.000Z'}]);
    expect(f.repo.getEvent(f.scope(),event.id)?.state).toBe('scheduled');
    const serialized = JSON.stringify(f.onReminder.mock.calls);
    expect(serialized).not.toContain('私密会议');
    expect(serialized).not.toContain('私人地址');
    expect(serialized).not.toContain('example.com');
    expect((await f.raw)?.content).not.toContain('私密会议');
    await f.restart();
    expect(await f.service.checkReminders()).toEqual([]);
  });

  it('skips disabled, ended and cancelled meetings, and can deliver a rescheduled start reminder', async () => {
    const f = await setup();
    const base = {title:'会议',startAt:'2026-12-28T08:10:00.000Z',endAt:'2026-12-28T08:25:00.000Z',
      timezone:'Asia/Shanghai',reminderMinutes:0};
    const scheduled = await f.repo.saveEvent(f.scope(),{...base,requestId:'ev-start'});
    await f.repo.saveEvent(f.scope(),{...base,requestId:'ev-disabled',reminderMinutes:null});
    await f.repo.saveEvent(f.scope(),{...base,requestId:'ev-expired',endAt:'2026-12-28T08:11:00.000Z'});
    const cancelled = await f.repo.saveEvent(f.scope(),{...base,requestId:'ev-cancelled'});
    await f.repo.cancelEvent(f.scope(),{requestId:'cancel-ev',id:cancelled.id,revision:cancelled.revision});
    f.time('2026-12-28T08:12:00.000Z');
    expect(await f.service.checkReminders()).toEqual([{eventId:scheduled.id,kinds:['event'],triggerAt:'2026-12-28T08:10:00.000Z'}]);
    const updated = await f.repo.saveEvent(f.scope(),{...base,requestId:'ev-moved',id:scheduled.id,revision:scheduled.revision,
      startAt:'2026-12-28T08:20:49.000Z',endAt:'2026-12-28T08:35:00.000Z'});
    f.time('2026-12-28T08:20:48.000Z');
    expect(await f.service.checkReminders()).toEqual([]);
    f.time('2026-12-28T08:20:49.000Z');
    expect(await f.service.checkReminders()).toEqual([{eventId:updated.id,kinds:['event'],triggerAt:'2026-12-28T08:20:49.000Z'}]);
  });

  it('delivers event reminders even if roadmap read fails and coalesces simultaneous ticks', async () => {
    const f = await setup();
    const event = await f.repo.saveEvent(f.scope(),{requestId:'ev-broken-roadmap',title:'会议',
      startAt:BASE,endAt:'2026-12-28T08:10:00.000Z',timezone:'Asia/Shanghai',reminderMinutes:0});
    vi.spyOn(f.manager,'readRawFile').mockRejectedValueOnce(new Error('模拟路线图读取失败'));
    const [one,two] = await Promise.all([f.service.checkReminders(),f.service.checkReminders()]);
    expect(one).toEqual([{eventId:event.id,kinds:['event'],triggerAt:BASE}]);
    expect(two).toEqual(one);
    expect(f.onReminder).toHaveBeenCalledTimes(1);
    expect(await f.service.checkReminders()).toEqual([]);
  });

  it('keeps local meeting reminders available in hybrid mode and does not claim across a scope switch', async () => {
    const f = await setup(true);
    const cfg = f.settings.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
    await f.settings.setSection('vault.config', {...cfg,storageMode:'hybrid'});
    const scope = f.scope();
    const event = await f.repo.saveEvent(scope,{requestId:'ev-hybrid',title:'隐私会议',timezone:'Asia/Shanghai',
      startAt:'2026-12-28T08:10:00.000Z',endAt:'2026-12-28T08:15:00.000Z',reminderMinutes:10});
    const other=path.join(f.base,'another-vault');
    await fs.mkdir(other);
    f.onReminder.mockImplementationOnce(async () => {
      await f.settings.setSection('vault.config',{...cfg,storageMode:'hybrid',vaultPath:other});
      return true;
    });
    expect(await f.service.checkReminders()).toEqual([]);
    expect(f.repo.hasEventReminder(scope,event.id,'2026-12-28T08:00:00.000Z')).toBe(false);
    expect(await f.service.checkReminders()).toEqual([]);
    await f.settings.setSection('vault.config',{...cfg,storageMode:'hybrid'});
    expect(await f.service.checkReminders()).toEqual([{eventId:event.id,kinds:['event'],triggerAt:'2026-12-28T08:00:00.000Z'}]);
    expect(await f.raw).toBeNull();
  });

  it('retries a notification rejected by all surfaces after restart instead of consuming its claim', async () => {
    const f = await setup(true);
    const created = await f.service.deriveTask({requestId:'remind-failure',title:'提醒',dueDate:'2026-12-28',dueTime:'16:01',timezone:'Asia/Shanghai'});
    f.time('2026-12-28T08:01:00.000Z');
    f.onReminder.mockReturnValueOnce(false);
    expect(await f.service.checkReminders()).toEqual([]);
    expect(f.repo.hasTaskReminder(f.scope(),created.planId,'due','2026-12-28T08:01:00.000Z')).toBe(false);
    await f.restart();
    expect(await f.service.checkReminders()).toEqual([{planId:created.planId,kinds:['due'],triggerAt:'2026-12-28T08:01:00.000Z'}]);
    expect(f.repo.hasTaskReminder(f.scope(),created.planId,'due','2026-12-28T08:01:00.000Z')).toBe(true);
    await f.restart();
    expect(await f.service.checkReminders()).toEqual([]);
  });

  it('does not consume a reminder when its delivery scope changes while the callback is pending', async () => {
    const f = await setup(true);
    const created = await f.service.deriveTask({requestId:'remind-scope',title:'提醒',dueDate:'2026-12-28',dueTime:'16:02',timezone:'Asia/Shanghai'});
    f.time('2026-12-28T08:02:00.000Z');
    const a = f.scope();
    const bPath = path.join(f.base,'other');
    await fs.mkdir(bPath);
    const config = f.settings.getSection('vault.config',DEFAULT_APP_SETTINGS['vault.config']);
    f.onReminder.mockImplementationOnce(async () => {
      await f.settings.setSection('vault.config',{...config,vaultPath:bPath});
      return true;
    });
    expect(await f.service.checkReminders()).toEqual([]);
    expect(f.repo.hasTaskReminder(a,created.planId,'due','2026-12-28T08:02:00.000Z')).toBe(false);
    await f.settings.setSection('vault.config',config);
    expect(await f.service.checkReminders()).toEqual([{planId:created.planId,kinds:['due'],triggerAt:'2026-12-28T08:02:00.000Z'}]);
  });

  it('rejects when the same path becomes hybrid during an atomic write and preserves the old roadmap', async () => {
    const f = await setup();
    await f.manager.writeRawFile(ROADMAP,'## 任务\n');
    const before = (await f.raw)!;
    const config = f.settings.getSection('vault.config',DEFAULT_APP_SETTINGS['vault.config']);
    const orig = fs.writeFile.bind(fs);
    vi.spyOn(fs,'writeFile').mockImplementationOnce(async (...args) => {
      await orig(...args);
      await f.settings.setSection('vault.config',{...config,storageMode:'hybrid'});
    });
    await expect(f.service.deriveTask({requestId:'midwrite',title:'不要写入',expectedSha256:before.sha256})).rejects.toMatchObject({code:'MARKDOWN_CONFLICT'});
    expect((await f.raw)!.content).toBe(before.content);
  });

  it('rejects trash for indented annotations, nested subitems and nested tasks without changing content', async () => {
    const f = await setup();
    const text='## 任务\n- [ ] 父项 <!-- plan-id:'+PLAN_ID+' -->\n\n  私密附注不能遗留\n  - [ ] 子项\n- [ ] 另一个\n';
    await f.manager.writeRawFile(ROADMAP,text);
    const file=(await f.raw)!;
    await expect(f.service.trashTask({requestId:'parent-trash',planId:PLAN_ID,expectedSha256:file.sha256})).rejects.toMatchObject({code:'INVALID_INPUT'});
    await expect(f.service.trashTask({requestId:'child-trash',index:4,expectedSha256:file.sha256})).rejects.toMatchObject({code:'INVALID_INPUT'});
    expect((await f.raw)!.content).toBe(text);
    expect(f.repo.listTaskMeta(f.scope())).toEqual([]);
    expect(f.repo.listTaskTrash(f.scope())).toEqual([]);
  });

  it('observes stable app checkbox writes but leaves external completion time unknown and clears obsolete times', async () => {
    const f = await setup();
    const next = await f.service.deriveTask({
      requestId: 'external-task', title: '日期', dueDate: '2026-12-29', dueTime: '09:00', timezone: 'Asia/Shanghai'
    });
    f.service.start();
    await f.service.checkReminders();
    const before = (await f.raw)!;
    const row = tasks(before.content)[0];
    f.time('2026-12-29T00:11:00.000Z');
    await f.manager.writeRawFile(ROADMAP, editTask(before.content, row.index, true), before.sha256);
    await f.service.checkReminders();
    expect(f.repo.getTaskMeta(f.scope(), next.planId)).toMatchObject({ state: 'done', completedAt: '2026-12-29T00:11:00.000Z' });
    const managed = (await f.raw)!;
    await fs.writeFile(path.join(f.vaultPath, ROADMAP), managed.content.replace('[x]', '[ ]').replace('2026-12-29', '2026-12-30'));
    await f.service.checkReminders();
    expect(f.repo.getTaskMeta(f.scope(), next.planId)).toMatchObject({ state: 'pending', dueTime: null, dueReminderPaused: true });
    const external = (await f.raw)!;
    await fs.writeFile(path.join(f.vaultPath, ROADMAP), external.content.replace('[ ]', '[x]'));
    await f.service.checkReminders();
    expect(f.repo.getTaskMeta(f.scope(), next.planId)).toMatchObject({ state: 'done', completedAt: null });
    expect(await f.service.checkReminders()).toEqual([]);
  });

  it('soft deletes, restores after 29 days with links and stable id, and expires at day 30', async () => {
    const f = await setup();
    const n = await f.repo.capture(f.scope(), { requestId: 'trash-source', content: '不要写入路线图' });
    const next = await f.service.deriveTask({
      requestId: 'trash-derive', sourceRecordId: n.id, title: '可恢复', group: '项目', dueDate: '2026-12-29', dueTime: '10:00',
      waitingFor: '联系人', followUpAt: '2026-12-29T02:00:00.000Z'
    });
    const removed = await f.service.trashTask({
      requestId: 'trash-plan', planId: next.planId, expectedSha256: next.sha256
    });
    expect(tasks((await f.raw)!.content)).toHaveLength(0);
    expect(f.repo.getTaskTrash(f.scope(), next.planId)).toMatchObject({ group: '项目', title: '可恢复', planId: next.planId });
    f.time('2027-01-26T08:00:00.000Z');
    const restored = await f.service.restoreTask({
      requestId: 'restore-plan', planId: next.planId, expectedSha256: removed.sha256
    });
    expect(tasks((await f.raw)!.content)[0]).toMatchObject({ group: '项目', planId: next.planId, dueDate: '2026-12-29' });
    expect(restored.meta).toMatchObject({ followUpAt: null, dueReminderPaused: true, sourceRecordId: n.id });
    expect(await f.service.checkReminders()).toEqual([]);
    const removeAgain = await f.service.trashTask({
      requestId: 'trash-again', planId: next.planId, expectedSha256: restored.sha256
    });
    f.time('2027-02-25T08:00:00.000Z');
    expect(f.repo.getTaskTrash(f.scope(), next.planId)).toBeNull();
    await expect(f.service.restoreTask({
      requestId: 'too-late', planId: next.planId, expectedSha256: removeAgain.sha256
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('recovers a task trash snapshot after interruption once the deleted markdown is confirmed', async () => {
    const f = await setup(true);
    const original = await f.service.deriveTask({ requestId: 'create-trash-recovery', title: '旧任务' });
    const write = f.manager.writeRawFile.bind(f.manager);
    vi.spyOn(f.manager, 'writeRawFile').mockImplementationOnce(async (...args) => {
      await write(...args);
      throw new Error('模拟回收文件写完后中断');
    });
    const input = { requestId: 'delete-trash-recovery', expectedSha256: original.sha256, planId: original.planId };
    await expect(f.service.trashTask(input)).rejects.toThrow('模拟回收');
    expect(f.repo.getTaskTrash(f.scope(), original.planId)).toBeNull();
    await f.restart();
    await f.service.checkReminders();
    expect(f.repo.getTaskTrash(f.scope(), original.planId)).toMatchObject({ title: '旧任务', planId: original.planId });
    expect((await f.service.trashTask(input)).planId).toBe(original.planId);
    expect(tasks((await f.raw)!.content)).toHaveLength(0);
  });

  it('refuses writes in remote/hybrid/Git modes, isolates workspaces, and prevents secret data in task titles', async () => {
    const f = await setup();
    const note = await f.repo.capture(f.scope(), { requestId: 'isolation', content: '私密来源' });
    const firstScope = f.scope();
    const other = path.join(f.base, 'other');
    await fs.mkdir(other);
    const defaults = DEFAULT_APP_SETTINGS['vault.config'];
    await f.settings.setSection('vault.config', { ...defaults, storageMode: 'local', vaultPath: other });
    expect(f.scope()).not.toBe(firstScope);
    await expect(f.service.deriveTask({
      requestId: 'cross-workspace', sourceRecordId: note.id, title: '不应访问'
    })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const mode of ['feishu', 'hybrid'] as const) {
      await f.settings.setSection('vault.config', { ...defaults, storageMode: mode, vaultPath: other });
      await expect(f.service.deriveTask({ requestId: 'remote-' + mode, title: '不应写飞书' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await f.settings.setSection('vault.config', { ...defaults, storageMode: 'local', vaultPath: other, gitSync: { ...defaults.gitSync!, enabled: true } });
    await expect(f.service.deriveTask({ requestId: 'git-blocked', title: '不应写同步库' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await f.settings.setSection('vault.config', { ...defaults, storageMode: 'local', vaultPath: other });
    for (const title of ['Bearer abcdefg', '测试 http://build.internal/x', '联系 alpha@example.com', '13800138000', '注入 <!-- plan-id:' + PLAN_ID + ' -->']) {
      await expect(f.service.deriveTask({ requestId: 'sensitive', title })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    expect(await f.raw).toBeNull();
  });
});

describe('local deadlines', () => {
  it('uses next local midnight for date-only and computes the selected local times across DST', () => {
    expect(deadlineInstant('2026-12-29', null, 'Asia/Shanghai')).toBe('2026-12-29T16:00:00.000Z');
    expect(deadlineInstant('2026-12-29', '14:30', 'Asia/Shanghai')).toBe('2026-12-29T06:30:00.000Z');
    expect(deadlineInstant('2026-03-08', '02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    expect(deadlineInstant('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(deadlineInstant('2026-03-08', '02:30:42', 'America/New_York')).toBe('2026-03-08T07:30:42.000Z');
    expect(deadlineInstant('2026-11-01', '01:30:59', 'America/New_York')).toBe('2026-11-01T05:30:59.000Z');
    expect(deadlineInstant('2026-12-29', '00:00:01', 'Asia/Shanghai')).toBe('2026-12-28T16:00:01.000Z');
    expect(deadlineInstant('2026-12-29', '16:30:00', 'Asia/Shanghai')).toBe(deadlineInstant('2026-12-29', '16:30', 'Asia/Shanghai'));
    expect(deadlineInstant('2026-03-08', null, 'America/New_York')).toBe('2026-03-09T04:00:00.000Z');
    expect(deadlineInstant('2026-11-01', null, 'America/New_York')).toBe('2026-11-02T05:00:00.000Z');
  });
});
