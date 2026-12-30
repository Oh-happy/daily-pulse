import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { markLocalWorkdeskReport } from '@shared/work-report';
import type { IpcResult, RawMarkdownFile, VaultConfig } from '@shared/types';

type Handler = (event: unknown, ...args: unknown[]) => Promise<IpcResult<unknown>>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  ipcMain: { removeHandler: (key: string) => handlers.delete(key), handle: (key: string, fn: Handler) => handlers.set(key, fn) },
  BrowserWindow: class {},
  dialog: {}, shell: {}, session: {}
}));
import { registerWorkdeskIpcHandlers } from '@main/ipc/workdesk.ipc';
import type { IpcDependencies } from '@main/ipc';
import { VaultManager } from '@main/markdown';
import { DailyPulseDatabase, SettingsRepository, WorkdeskRepository } from '@main/storage';
import { WorkdeskTaskService } from '@main/workdesk/tasks';
import { previewWorkdeskMaterials } from '@main/workdesk/materials';
import { resolveWorkdeskWorkspace } from '@main/workdesk/workspace';
import { assertWorkdeskVaultShareable, assertWorkdeskDatabaseOutsideVault } from '@main/workdesk/share-policy';
import { registerSettingsIpcHandlers } from '@main/ipc/settings.ipc';
import { registerMarkdownIpcHandlers } from '@main/ipc/markdown.ipc';
import { computeLinkedGoalProgress, taskPlanLink } from '../../../src/renderer/lib/goal-task-links';
import { applyGoalChanges, parseGoalsMarkdown, serializeGoalsMarkdown } from '../../../src/renderer/lib/goals';
import { tasks as roadmapTasks } from '../../../src/renderer/lib/roadmap';
import { saveTodoPlanLink, todoGoalsPath, todoRoadmapPath } from '../../../src/renderer/lib/todo-plan-write';
import { registerFeishuWorkspaceIpcHandlers } from '@main/ipc/feishu-workspace.ipc';
import { MobileRoutes, type MobileServices } from '@main/mobile-bridge/routes';
import { VaultGitSyncService } from '@main/markdown/git-sync';
import type { FeishuWorkspaceService } from '@main/feishu';

const dirs: string[] = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-workdesk-ipc-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  handlers.clear();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function setup(filePath = ':memory:') {
  const db = await DailyPulseDatabase.open({ filePath });
  const repo = new WorkdeskRepository(db);
  const settingsRepo = new SettingsRepository(db);
  const vaultManager = new VaultManager(() => settingsRepo.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']).vaultPath);
  const tasks = new WorkdeskTaskService(repo, { settingsRepo, vaultManager });
  const mainFrame = {};
  const sender = { mainFrame };
  const scopes = () => resolveWorkdeskWorkspace(settingsRepo, vaultManager);
  const onChange = vi.fn();
  registerWorkdeskIpcHandlers({ settingsRepo, vaultManager } as IpcDependencies, {
    repo, tasks, onChange, modelRoadmap: async () => null,
    isTrustedSender: (candidate) => candidate === sender,
    privatePlanIds: () => new Set(repo.listPrivateTaskIds(scopes().id)),
    previewMaterials: (input) => previewWorkdeskMaterials(repo, vaultManager, scopes().id, input)
  });
  const invoke = <T>(channel: string, input?: unknown, event: unknown = { sender, senderFrame: mainFrame }) =>
    handlers.get(channel)!(event, input) as Promise<IpcResult<T>>;
  const loadVault = (vaultPath: string, mode: VaultConfig['storageMode'] = 'local') => settingsRepo.setSection('vault.config', {
    ...DEFAULT_APP_SETTINGS['vault.config'], vaultPath, storageMode: mode
  });
  return { db, invoke, loadVault, mainFrame, sender, onChange, scopes, repo, settingsRepo, vaultManager, tasks };
}

describe('Workdesk IPC boundary', () => {
  it('isolates clarification IPC and broadcasts a confirmed question with a real linked task', async () => {
    const { db, invoke, loadVault, onChange, vaultManager } = await setup();
    try {
      const draft = { goalId: 'g', planId: 'p', title: '确认限制', status: 'open' };
      const vault = tmp();
      await loadVault(vault);
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_QUESTION, { ...draft, workspaceId: 'invalid' })).resolves.toMatchObject({ ok: false });
      const added = await invoke<{ id: string }>(IPC_CHANNELS.WORKDESK_SAVE_QUESTION, draft);
      if (!added.ok) throw new Error(added.error.message);
      const id = added.data.id;
      const note = { questionId: id, requestId: 'note', content: '首次沟通' };
      const first = await invoke(IPC_CHANNELS.WORKDESK_ADD_QUESTION_NOTE, note);
      expect(first.ok).toBe(true);
      expect(await invoke(IPC_CHANNELS.WORKDESK_ADD_QUESTION_NOTE, note)).toEqual(first);
      const input = { id, revision: 1, requestId: 'save', resolution: '50 条', createDecision: true, createTask: { title: '限制数量' } };
      const saved = await invoke(IPC_CHANNELS.WORKDESK_CONFIRM_QUESTION, input);
      expect(saved).toMatchObject({ ok: true, data: { taskPlanId: expect.any(String), question: { status: 'confirmed' } } });
      expect(await invoke(IPC_CHANNELS.WORKDESK_CONFIRM_QUESTION, input)).toEqual(saved);
      expect(roadmapTasks((await vaultManager.readRawFile(todoRoadmapPath))!.content)).toHaveLength(1);
      expect(onChange).toHaveBeenCalledWith({ kind: 'clarify' });
      await loadVault(tmp());
      expect(await invoke(IPC_CHANNELS.WORKDESK_LIST_QUESTIONS)).toEqual({ ok: true, data: [] });
      expect(await invoke(IPC_CHANNELS.WORKDESK_LIST_DECISIONS)).toEqual({ ok: true, data: [] });
      await loadVault(vault);
      expect(await invoke(IPC_CHANNELS.WORKDESK_GET_QUESTION, id)).toMatchObject({ data: { notes: [{ content: note.content }] } });
    } finally { await db.close(); }
  });

  it('rejects untrusted frames and arbitrary workspace IDs; isolates checked-out vaults', async () => {
    const { db, invoke, loadVault, mainFrame, sender } = await setup();
    try {
      const [a, b] = [tmp(), tmp()];
      await loadVault(a);
      const attempt = { requestId: 'note1', content: '本地测试原文' };
      await expect(invoke(IPC_CHANNELS.WORKDESK_CAPTURE, attempt, { sender: { mainFrame }, senderFrame: mainFrame })).resolves.toMatchObject({ ok: false });
      await expect(invoke(IPC_CHANNELS.WORKDESK_CAPTURE, attempt, { sender, senderFrame: {} })).resolves.toMatchObject({ ok: false });
      await expect(invoke(IPC_CHANNELS.WORKDESK_CAPTURE, { ...attempt, workspaceId: 'untrusted' })).resolves.toMatchObject({ ok: false });
      const first = await invoke<{ id: string }>(IPC_CHANNELS.WORKDESK_CAPTURE, attempt);
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error('capture did not succeed');
      const id = first.data.id;
      await loadVault(b);
      await expect(invoke(IPC_CHANNELS.WORKDESK_GET_RECORD, id)).resolves.toEqual({ ok: true, data: null });
      await expect(invoke(IPC_CHANNELS.WORKDESK_LIST_RECORDS)).resolves.toEqual({ ok: true, data: [] });
      await loadVault(a);
      await expect(invoke(IPC_CHANNELS.WORKDESK_GET_RECORD, id)).resolves.toMatchObject({ ok: true, data: { id, content: attempt.content } });
    } finally { await db.close(); }
  });

  it('rejects a stale vault path before adding legacy task identity, even when both roadmap hashes match', async () => {
    const { db, invoke, loadVault, vaultManager } = await setup();
    try {
      const [a, b] = [tmp(), tmp()];
      const text = '## 今日待办\n- [x] 旧待办\n';
      await loadVault(a);
      await vaultManager.writeRawFile('Plans/roadmap.md', text);
      const expectedVaultPath = vaultManager.getVaultStatus().vaultPath;
      await loadVault(b);
      const { sha256: expectedSha256 } = await vaultManager.writeRawFile('Plans/roadmap.md', text);
      const input = { requestId: 'identify-legacy', index: 1, expectedSha256 };
      await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_TASK, { ...input, expectedVaultPath }))
        .resolves.toMatchObject({ ok: false, error: { code: 'MARKDOWN_CONFLICT' } });
      expect((await vaultManager.readRawFile('Plans/roadmap.md'))?.content).toBe(text);
      await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_TASK, {
        ...input, expectedVaultPath: vaultManager.getVaultStatus().vaultPath
      })).resolves.toMatchObject({ ok: true, data: { meta: { state: 'done' } } });
      expect((await vaultManager.readRawFile('Plans/roadmap.md'))?.content)
        .toMatch(/^- \[x\] 旧待办 <!-- plan-id:[a-f0-9-]+ -->$/m);
      await loadVault(a);
      expect((await vaultManager.readRawFile('Plans/roadmap.md'))?.content).toBe(text);
    } finally { await db.close(); }
  });

  it('links through real Markdown and task IPC, updates progress after reopen, then deletes only the plan', async () => {
    const { db, invoke, loadVault, vaultManager, settingsRepo, sender, mainFrame } = await setup();
    const vault = tmp();
    try {
      await loadVault(vault);
      registerMarkdownIpcHandlers({ settingsRepo, vaultManager } as IpcDependencies);
      const vaultPath = vaultManager.getVaultStatus().vaultPath!;
      const example = {
        id: 'goal-agent', title: '提升 AI 工程化能力', horizon: 'long_term' as const, status: 'active' as const, steps: [],
        plans: [{ id: 'plan-mcp', title: '完成 MCP 接口', taskIds: [] }]
      };
      await vaultManager.writeRawFile(todoGoalsPath, serializeGoalsMarkdown([example]) + '\n> 原来手写的目标备注\n');
      await vaultManager.writeRawFile(todoRoadmapPath, '## 今日待办\n- [x] 查看 MCP 结果\n- [x] 无关待办\n');
      const read = async (filename: string) => {
        const res = await invoke<RawMarkdownFile | null>(IPC_CHANNELS.MARKDOWN_READ_RAW_FILE, filename);
        if (!res.ok) throw new Error(res.error.message);
        return res.data;
      };
      const readRoadmap = async () => roadmapTasks((await read(todoRoadmapPath))!.content);
      const firstRoadmap = (await read(todoRoadmapPath))!;
      const firstGoal = (await read(todoGoalsPath))!;
      const destination = { goalId: example.id, planId: example.plans[0].id };
      const post = (...args: unknown[]) =>
        handlers.get(IPC_CHANNELS.MARKDOWN_SAVE_RAW_FILE)!(
          { sender, senderFrame: mainFrame }, ...args
        );
      await saveTodoPlanLink({
        task: roadmapTasks(firstRoadmap.content)[0], roadmapSha: firstRoadmap.sha256, goalSnapshot: firstGoal,
        destination, vaultPath
      }, {
        assertScope: async () => { expect(vaultManager.getVaultStatus().vaultPath).toBe(vaultPath); },
        read,
        identify: async (index, expectedSha256, expectedVaultPath) => {
          const res = await invoke<{ planId: string }>(IPC_CHANNELS.WORKDESK_UPDATE_TASK, {
            requestId: 'assign-link-id', index, expectedSha256, expectedVaultPath
          });
          if (!res.ok) throw new Error(res.error.message);
          return res.data.planId;
        },
        save: async (content, expectedSha256, expectedVaultPath) => {
          const res = await post(todoGoalsPath, content, expectedSha256, { expectedVaultPath });
          if (!res.ok) throw new Error(res.error.message);
        }
      });
      const saved = (await read(todoGoalsPath))!;
      expect(saved.content).toContain('> 原来手写的目标备注');
      const goals = parseGoalsMarkdown(saved.content);
      const [linked, unrelated] = await readRoadmap();
      expect(taskPlanLink(goals, linked.planId!)).toEqual(destination);
      expect(unrelated.planId).toBeUndefined();
      expect(computeLinkedGoalProgress(goals[0], [linked, unrelated])).toBe(100);

      await expect(invoke(IPC_CHANNELS.WORKDESK_UPDATE_TASK, { requestId: 'reopen', planId: linked.planId,
        expectedSha256: (await read(todoRoadmapPath))!.sha256, state: 'pending' })).resolves.toMatchObject({ ok: true });
      expect(computeLinkedGoalProgress(goals[0], await readRoadmap())).toBe(0);

      const beforeDelete = (await read(todoRoadmapPath))!.content;
      const updated = applyGoalChanges(saved.content, goals, [{ ...goals[0], plans: [] }]);
      await expect(post(todoGoalsPath, updated, saved.sha256, { expectedVaultPath: vaultPath }))
        .resolves.toMatchObject({ ok: true });
      expect(taskPlanLink(parseGoalsMarkdown((await read(todoGoalsPath))!.content), linked.planId!)).toBeUndefined();
      expect((await read(todoRoadmapPath))!.content).toBe(beforeDelete);
    } finally { await db.close(); }
  });

  it('rejects queued requests when workspace changes even with absent or matching empty SHA', async () => {
    const { db, invoke, loadVault, vaultManager, repo, scopes } = await setup();
    try {
      const [a,b] = [tmp(), tmp()];
      await loadVault(a);
      const aId = scopes().id;
      let started!: () => void;
      let release!: () => void;
      const began = new Promise<void>(resolve => { started = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      const original = vaultManager.readRawFile.bind(vaultManager);
      vi.spyOn(vaultManager,'readRawFile').mockImplementationOnce(async (...args) => {
        const snapshot = await original(...args);
        started(); await gate; return snapshot;
      });
      const blocker = invoke(IPC_CHANNELS.WORKDESK_DERIVE_TASK,{requestId:'block',title:'第一条'});
      await began;
      const withoutSha = invoke(IPC_CHANNELS.WORKDESK_DERIVE_TASK,{requestId:'queued1',title:'不应写入'});
      const withSha = invoke(IPC_CHANNELS.WORKDESK_DERIVE_TASK,{requestId:'queued2',title:'不应写入',expectedSha256:'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'});
      await loadVault(b);
      const bId = scopes().id;
      release();
      for (const result of [blocker,withoutSha,withSha]) {
        await expect(result).resolves.toMatchObject({ok:false,error:{code:'MARKDOWN_CONFLICT'}});
      }
      expect(fs.existsSync(path.join(a,'Plans','roadmap.md'))).toBe(false);
      expect(fs.existsSync(path.join(b,'Plans','roadmap.md'))).toBe(false);
      expect(repo.listTaskMeta(aId)).toEqual([]);
      expect(repo.listTaskMeta(bId)).toEqual([]);
    } finally { await db.close(); }
  });

  it('validates stable completed roadmap before writing an outcome, preserving existing historic outcomes', async () => {
    const { db,invoke,loadVault,repo,scopes,tasks:taskService } = await setup();
    try {
      const vault=tmp();
      await loadVault(vault);
      const task = await invoke<{planId:string;sha256:string}>(IPC_CHANNELS.WORKDESK_DERIVE_TASK,{requestId:'task',title:'历史任务'});
      if (!task.ok) throw new Error('create failed');
      const done = await invoke(IPC_CHANNELS.WORKDESK_UPDATE_TASK,{requestId:'done',planId:task.data.planId,expectedSha256:task.data.sha256,state:'done'});
      expect(done.ok).toBe(true);
      const form = {requestId:'outcome1',planId:task.data.planId,title:'历史任务',contribution:'贡献',result:'结果'};
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME,form)).resolves.toMatchObject({ok:true});
      const roadmap = path.join(vault,'Plans','roadmap.md');
      const completed = fs.readFileSync(roadmap,'utf8');
      fs.writeFileSync(roadmap,completed.replace('[x]','[ ]'));
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME,{...form,requestId:'outcome2'})).resolves.toMatchObject({ok:false});
      fs.writeFileSync(roadmap,'## 任务\n');
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME,{...form,requestId:'outcome3'})).resolves.toMatchObject({ok:false});
      await taskService.checkReminders();
      expect(repo.getTaskMeta(scopes().id,task.data.planId)).toMatchObject({state:'pending',completedAt:null,dueReminderPaused:true});
      expect(repo.listOutcomes(scopes().id)).toHaveLength(1);
    } finally { await db.close(); }
  });

  it('requires current workspace and real goal/phase for standalone outcome writes and deletes', async () => {
    const { db, invoke, loadVault, vaultManager, repo, onChange, scopes } = await setup();
    try {
      const a = tmp(), b = tmp();
      await loadVault(a);
      const expectedWorkspaceId = scopes().id;
      const goalText = serializeGoalsMarkdown([{
        id: 'g1', title: '提升工程质量', horizon: 'long_term', status: 'active', steps: [],
        plans: [{ id: 'phase1', title: '固化回归覆盖', taskIds: [] }]
      }]);
      await vaultManager.writeRawFile('Plans/goals.md', goalText);
      const form = { requestId: 'standalone', title: '交付校验', contribution: '补齐测试', result: '',
        occurredAt: '2026-12-21', goalId: 'g1', linkedPlanId: 'phase1' };
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME, form)).resolves.toMatchObject({ ok: false });
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME, { ...form, expectedWorkspaceId, linkedPlanId: 'wrong' }))
        .resolves.toMatchObject({ ok: false });
      const saved = await invoke<{ id: string; revision: number }>(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME, { ...form, expectedWorkspaceId });
      expect(saved).toMatchObject({ ok: true, data: { title: form.title, linkedPlanId: 'phase1', visibility: 'local' } });
      if (!saved.ok) throw new Error('save failed');
      const ref = { id: saved.data.id, revision: saved.data.revision, expectedWorkspaceId };
      await loadVault(b);
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME, { ...form, expectedWorkspaceId, requestId: 'wrong-vault' }))
        .resolves.toMatchObject({ ok: false });
      await expect(invoke(IPC_CHANNELS.WORKDESK_DELETE_OUTCOME, ref)).resolves.toMatchObject({ ok: false });
      expect(repo.listOutcomes(scopes().id)).toEqual([]);
      await loadVault(a);
      await expect(invoke(IPC_CHANNELS.WORKDESK_DELETE_OUTCOME, ref)).resolves.toMatchObject({ ok: true });
      expect(repo.listOutcomes(expectedWorkspaceId)).toEqual([]);
      expect((await vaultManager.readRawFile('Plans/goals.md'))?.content).toBe(goalText);
      expect(onChange).toHaveBeenCalledWith({ kind: 'outcomes' });
    } finally { await db.close(); }
  });

  it('allows offline capture under hybrid mode but blocks direct Markdown mutation', async () => {
    const { db, invoke, loadVault } = await setup();
    try {
      const vault = tmp();
      await loadVault(vault, 'hybrid');
      await expect(invoke(IPC_CHANNELS.WORKDESK_STATUS)).resolves.toMatchObject({ ok: true, data: { canWriteTasks: false, workspaceId: expect.stringMatching(/^desk-/) } });
      await expect(invoke(IPC_CHANNELS.WORKDESK_CAPTURE, { requestId: 'note', content: '仅本地保留' })).resolves.toMatchObject({ ok: true });
      await expect(invoke(IPC_CHANNELS.WORKDESK_DERIVE_TASK, { requestId: 'derive', title: '不允许写入' })).resolves.toMatchObject({ ok: false });
      expect(fs.existsSync(path.join(vault, 'Plans', 'roadmap.md'))).toBe(false);
    } finally { await db.close(); }
  });

  it('uses actual capture -> derive -> archive/linked task with no source content in Markdown', async () => {
    const { db, invoke, loadVault, onChange } = await setup();
    try {
      const vault = tmp();
      await loadVault(vault);
      const saved = await invoke<{ id: string; revision: number }>(IPC_CHANNELS.WORKDESK_CAPTURE,
        { requestId: 'original', content: '保密正文_PRIVATE_IN_WORKDESK', source: '源' });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const derive = {
        requestId: 'derive', sourceRecordId: saved.data.id, sourceRevision: saved.data.revision,
        title: '已确认标题', dueDate: '2026-12-29', dueTime: '14:30', timezone: 'Asia/Shanghai'
      };
      const task = await invoke<{ planId: string; sha256: string }>(IPC_CHANNELS.WORKDESK_DERIVE_TASK, derive);
      expect(task.ok).toBe(true);
      if (!task.ok) return;
      await expect(invoke(IPC_CHANNELS.WORKDESK_DERIVE_TASK, derive)).resolves.toEqual(task);
      await expect(invoke(IPC_CHANNELS.WORKDESK_GET_RECORD, saved.data.id)).resolves.toMatchObject({
        ok: true, data: { state: 'archived', linkedPlanIds: [task.data.planId] }
      });
      const expectSource = (sourceRecordId: string | null) =>
        expect(invoke(IPC_CHANNELS.WORKDESK_LIST_TASK_META)).resolves.toMatchObject({
          ok: true, data: [{ planId: task.data.planId, sourceRecordId }]
        });
      await expectSource(saved.data.id);
      const ref = { id: saved.data.id, revision: saved.data.revision + 1 };
      await expect(invoke(IPC_CHANNELS.WORKDESK_TRASH_RECORD, ref)).resolves.toMatchObject({ ok: true });
      await expectSource(null);
      await expect(invoke(IPC_CHANNELS.WORKDESK_RESTORE_TRASH, {
        kind: 'record', id: ref.id, revision: ref.revision + 1
      })).resolves.toMatchObject({ ok: true });
      await expectSource(saved.data.id);
      const markdown = fs.readFileSync(path.join(vault, 'Plans', 'roadmap.md'), 'utf8');
      expect(markdown.match(/已确认标题/g)).toHaveLength(1);
      expect(markdown).toContain(task.data.planId);
      expect(markdown).not.toContain('PRIVATE_IN_WORKDESK');
      expect(onChange).toHaveBeenCalledWith({ kind: 'tasks' });
    } finally { await db.close(); }
  });

  it('blocks mobile, Git override, Feishu mirror and settings changes for a private task without sending its marker', async () => {
    const { db, repo, invoke, loadVault, scopes, settingsRepo, vaultManager } = await setup();
    try {
      const vault = tmp(), privateMarker = 'ONLY_LOCAL_WORKDESK_SECRET_FIXTURE';
      await loadVault(vault);
      const created = await invoke<{ planId: string }>(IPC_CHANNELS.WORKDESK_DERIVE_TASK, {
        requestId: 'private-task', title: privateMarker
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(fs.readFileSync(path.join(vault,'Plans','roadmap.md'),'utf8')).toContain(privateMarker);

      const guard = (candidate: string | null) => assertWorkdeskVaultShareable(repo, candidate);
      const mobileRead = vi.fn(vaultManager.readRawFile.bind(vaultManager));
      const write = vi.fn();
      const mobile = new MobileRoutes({
        vaultManager: { readRawFile: mobileRead, writeRawFile: write },
        assertRoadmapShareable: () => guard(vault),
        cloud: () => undefined
      } as unknown as MobileServices, () => undefined);
      await expect(mobile.handle('GET','/roadmap',new URLSearchParams(),{})).rejects.toMatchObject({
        status: 403, message: 'WORKDESK_PRIVATE_VAULT'
      });
      await expect(mobile.handle('PUT','/roadmap',new URLSearchParams(),{
        expectedSha256: '0'.repeat(64), content: ''
      })).rejects.toMatchObject({ status: 403, message: 'WORKDESK_PRIVATE_VAULT' });
      expect(mobileRead).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();

      const git = new VaultGitSyncService(settingsRepo, {} as never, { assertVaultShareable: guard });
      await expect(git.initOrConnect({ config: { enabled: true, remoteUrl: 'https://example.com/repo' } }))
        .rejects.toMatchObject({ code: 'WORKDESK_PRIVATE_VAULT' });
      expect(fs.existsSync(path.join(vault,'.git'))).toBe(false);
      expect(settingsRepo.getSection('vault.config',DEFAULT_APP_SETTINGS['vault.config']).gitSync?.enabled).toBe(false);

      const nextVault = settingsRepo.getSection('vault.config',DEFAULT_APP_SETTINGS['vault.config']);
      registerSettingsIpcHandlers({
        settingsRepo, vaultManager, vaultWatcher: { stop: vi.fn(), restart: vi.fn() },
        workdesk: { assertVaultShareable: guard }
      } as unknown as IpcDependencies);
      const update = handlers.get(IPC_CHANNELS.SETTINGS_UPDATE_SECTION)! as unknown as
        (event: unknown, key: string, value: unknown) => Promise<IpcResult<unknown>>;
      await expect(update({}, 'vault.config', { ...nextVault, storageMode:'hybrid' }))
        .resolves.toMatchObject({ ok:false,error:{ code:'WORKDESK_PRIVATE_VAULT' } });
      expect(scopes().canWriteTasks).toBe(true);

      const upsertPlan = vi.fn(), tables = vi.fn(() => ({ upsertPlan }));
      registerFeishuWorkspaceIpcHandlers({ tables } as unknown as FeishuWorkspaceService, () => guard(vault));
      await expect(invoke(IPC_CHANNELS.FEISHU_WORKSPACE_UPSERT_PLAN, {
        title: privateMarker, status:'待开始', group:'本地'
      })).resolves.toMatchObject({ ok:false,error:{ code:'WORKDESK_PRIVATE_VAULT' } });
      expect(tables).not.toHaveBeenCalled();
      expect(upsertPlan).not.toHaveBeenCalled();

      const moved = tmp(), unrelated = tmp();
      fs.mkdirSync(path.join(moved,'Plans'));
      fs.copyFileSync(path.join(vault,'Plans','roadmap.md'),path.join(moved,'Plans','roadmap.md'));
      expect(() => guard(moved)).toThrow('仅本地');
      expect(() => guard(unrelated)).not.toThrow();
      expect(() => assertWorkdeskDatabaseOutsideVault(path.join(unrelated,'.dailypulse-data','db.sqlite'),unrelated))
        .toThrow('数据库位于 Git');
    } finally { await db.close(); }
  });

  it('never returns an old roadmap when the mobile request crosses a workspace change', async () => {
    let scope = 'alpha';
    const marker = 'PRIVATE_STALE_WORKSPACE';
    const mobile = new MobileRoutes({
      cloud: () => undefined,
      assertRoadmapShareable: () => scope,
      vaultManager: { readRawFile: async () => {
        scope = 'beta';
        return {content:marker,sha256:'0'.repeat(64)};
      } }
    } as unknown as MobileServices, () => undefined);
    await expect(mobile.handle('GET','/roadmap',new URLSearchParams(),{}))
      .rejects.toMatchObject({ status:403,message:'WORKDESK_PRIVATE_VAULT' });
  });

  it('blocks a marked local work report after copying it to a different Vault and renaming it', async () => {
    const {db,repo} = await setup();
    try {
      const anotherVault = tmp();
      fs.mkdirSync(path.join(anotherVault,'重新归类'));
      fs.writeFileSync(path.join(anotherVault,'重新归类','任意文件名.txt'), markLocalWorkdeskReport('LOCAL_MARKER_TEST'));
      expect(repo.listPrivateTaskIds()).toEqual([]);
      expect(() => assertWorkdeskVaultShareable(repo, anotherVault, true)).toThrow('仅本地');
      // Mobile roadmap traffic does not read or serve work report files.
      expect(() => assertWorkdeskVaultShareable(repo, anotherVault, false)).not.toThrow();
    } finally { await db.close(); }
  });

  it('stores one manual original and independent pending candidates, accepts only explicit items and preserves source links', async () => {
    const {db,invoke,loadVault,repo,scopes}=await setup();
    try {
      await loadVault(tmp());
      const input={
        requestId:'manual-split',content:'FIXTURE_ORIGINAL_ONLY_ONCE',noteDate:'2027-01-04',
        candidates:[
          {localId:'line-1',kind:'task',title:'第一任务',dueDate:'2027-01-04',dueTime:'15:03:21'},
          {localId:'line-2',kind:'event',link:'https://meeting.tencent.com/dm/example',title:'会面',startAt:'2027-01-04T08:00:01Z',endAt:'2027-01-04T08:45:02Z',timezone:'UTC'}
        ]
      };
      const first=await invoke<import('@shared/types').WorkdeskRecord>(IPC_CHANNELS.WORKDESK_CAPTURE,input);
      if(!first.ok)throw new Error(first.error.message);
      expect(first.data.linkedCandidateIds).toHaveLength(2);
      await expect(invoke(IPC_CHANNELS.WORKDESK_CAPTURE,input)).resolves.toEqual(first);
      const list=await invoke<import('@shared/types').WorkdeskCandidate[]>(IPC_CHANNELS.WORKDESK_LIST_CANDIDATES,'2027-01-04');
      if(!list.ok)throw new Error(list.error.message);
      expect(list.data).toHaveLength(2);
      expect(repo.listTaskMeta(scopes().id)).toHaveLength(0);
      expect(repo.listEvents(scopes().id)).toHaveLength(0);
      const task=list.data.find(x=>x.kind==='task')!, meeting=list.data.find(x=>x.kind==='event')!;
      expect(meeting.link).toBe('https://meeting.tencent.com/dm/example');
      const acceptTask={candidateId:task.id,revision:task.revision,kind:'task',
        task:{requestId:'confirm1',title:task.title,dueDate:task.dueDate,dueTime:task.dueTime}};
      const taskResult=await invoke<import('@shared/types').WorkdeskCandidateResult>(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,acceptTask);
      if(!taskResult.ok)throw new Error(taskResult.error.message);
      expect(taskResult.data).toMatchObject({kind:'task',result:{meta:{sourceRecordId:first.data.id,dueTime:'15:03:21'}}});
      await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,acceptTask)).resolves.toEqual(taskResult);
      await expect(invoke(IPC_CHANNELS.WORKDESK_LIST_CANDIDATES,'2027-01-04')).resolves.toMatchObject({ok:true,data:[{id:meeting.id}]});
      await expect(invoke(IPC_CHANNELS.WORKDESK_GET_CANDIDATE_SOURCE,{id:meeting.id,revision:meeting.revision})).resolves.toMatchObject({ok:true,data:{kind:'record',record:{state:'archived',id:first.data.id}}});
      const acceptEvent={candidateId:meeting.id,revision:meeting.revision,kind:'event',event:{
        requestId:'confirm2',title:meeting.title,startAt:meeting.startAt,endAt:meeting.endAt,timezone:meeting.timezone,reminderMinutes:5}};
      const eventResult=await invoke<import('@shared/types').WorkdeskCandidateResult>(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,acceptEvent);
      if(!eventResult.ok)throw new Error(eventResult.error.message);
      expect(eventResult.data).toMatchObject({kind:'event',result:{sourceRecordId:first.data.id,state:'scheduled'}});
      await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,acceptEvent)).resolves.toEqual(eventResult);
      expect(repo.listRecords(scopes().id)).toHaveLength(1);
      expect(repo.getRecord(scopes().id,first.data.id)).toMatchObject({state:'archived',linkedEventIds:[(eventResult.data as {kind:'event';result:import('@shared/types').WorkdeskEvent}).result.id]});
      expect(repo.listEvents(scopes().id)).toHaveLength(1);
      expect(repo.listTaskMeta(scopes().id)).toHaveLength(1);
      expect(repo.listCandidates(scopes().id,'2027-01-04')).toHaveLength(0);
    } finally {await db.close();}
  });

  it('releases pre-journal candidate reservations after a SHA failure; allows editing and idempotent dismiss', async () => {
    const {db,invoke,loadVault,repo,scopes}=await setup(path.join(tmp(),'fixture.sqlite'));
    try {
      const vault=tmp();await loadVault(vault);
      const saved=await invoke<import('@shared/types').WorkdeskRecord>(IPC_CHANNELS.WORKDESK_CAPTURE,{
        requestId:'sha-candidate',content:'fixture',candidates:[
          {localId:'edit',kind:'task',title:'旧标题'},
          {localId:'dismiss',kind:'task',title:'不保存'}
        ]
      });
      if(!saved.ok)throw new Error(saved.error.message);
      const w=scopes().id;
      const [edit,dismiss]=saved.data.linkedCandidateIds!.map(id=>repo.getCandidate(w,id)!);
      const accept=(candidate:typeof edit,title=candidate.title,sha='0'.repeat(64))=>({
        candidateId:candidate.id,revision:candidate.revision,kind:'task',
        task:{requestId:'attempt',title,expectedSha256:sha}
      });
      for(const item of [edit,dismiss]){
        await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,accept(item))).resolves.toMatchObject({ok:false,error:{code:'MARKDOWN_CONFLICT'}});
        expect(repo.getOperation(w,repo.candidateRequestId(w,item.id))).toBeNull();
        expect(repo.candidateRow(w,item.id)).toMatchObject({state:'pending',acceptance_digest:null,acceptance_source_revision:null});
      }
      const changed=accept(edit,'更新过的标题','e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
      await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,changed)).resolves.toMatchObject({ok:true});
      const ref={id:dismiss.id,revision:dismiss.revision};
      const ignored=await invoke(IPC_CHANNELS.WORKDESK_DISMISS_CANDIDATE,ref);
      expect(ignored).toMatchObject({ok:true,data:{state:'dismissed',revision:dismiss.revision+1}});
      await expect(invoke(IPC_CHANNELS.WORKDESK_DISMISS_CANDIDATE,ref)).resolves.toEqual(ignored);
      const content=fs.readFileSync(path.join(vault,'Plans','roadmap.md'),'utf8');
      expect(content.match(/更新过的标题/g)).toHaveLength(1);
      expect(content).not.toContain('旧标题');
      expect(content).not.toContain('不保存');
    }finally{await db.close();}
  });

  it('retains an owned candidate journal when a real file write is interrupted before finalization; recovers the one task',async()=>{
    const {db,invoke,loadVault,repo,scopes,vaultManager}=await setup(path.join(tmp(),'fixture.sqlite'));
    try{
      const vault=tmp();await loadVault(vault);
      const saved=await invoke<import('@shared/types').WorkdeskRecord>(IPC_CHANNELS.WORKDESK_CAPTURE,{
        requestId:'interrupted-candidate',content:'fixture',candidates:[{localId:'one',kind:'task',title:'唯一已写入任务'}]
      });
      if(!saved.ok)throw new Error(saved.error.message);
      const w=scopes().id,id=saved.data.linkedCandidateIds![0],ref={id,revision:1};
      const input={candidateId:id,revision:1,kind:'task',task:{requestId:'first',title:'唯一已写入任务'}};
      let started!:()=>void,release!:()=>void;
      const began=new Promise<void>(resolve=>{started=resolve;});
      const gate=new Promise<void>(resolve=>{release=resolve;});
      const original=vaultManager.writeRawFile.bind(vaultManager);
      const spy=vi.spyOn(vaultManager,'writeRawFile').mockImplementationOnce(async(...args)=>{
        await original(...args);
        started();await gate;throw new Error('fixture interruption after file commit');
      });
      const first=invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,input);
      await began;
      const digest=repo.candidateRow(w,id)?.acceptance_digest;
      expect(digest).toBeTruthy();
      await expect(invoke(IPC_CHANNELS.WORKDESK_DISMISS_CANDIDATE,ref)).resolves.toMatchObject({ok:false});
      await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,input)).resolves.toMatchObject({ok:false});
      release();
      await expect(first).resolves.toMatchObject({ok:false});
      spy.mockRestore();
      expect(repo.getOperation(w,repo.candidateRequestId(w,id))).toMatchObject({stage:'pending'});
      expect(repo.candidateRow(w,id)).toMatchObject({state:'pending',acceptance_digest:digest});
      await expect(invoke(IPC_CHANNELS.WORKDESK_DISMISS_CANDIDATE,ref)).resolves.toMatchObject({ok:false});
      await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,{...input,task:{...input.task,title:'不能修改已写入任务'}})).resolves.toMatchObject({ok:false});
      const recovered=await invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,input);
      expect(recovered).toMatchObject({ok:true,data:{kind:'task'}});
      await expect(invoke(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,input)).resolves.toEqual(recovered);
      expect(repo.getOperation(w,repo.candidateRequestId(w,id))).toMatchObject({stage:'complete'});
      expect(repo.getCandidate(w,id)).toMatchObject({state:'accepted'});
      expect(repo.listTaskMeta(w)).toHaveLength(1);
      expect(fs.readFileSync(path.join(vault,'Plans','roadmap.md'),'utf8').match(/唯一已写入任务/g)).toHaveLength(1);
    }finally{await db.close();}
  });

  it('keeps meeting CRUD private and accepts valid seconds while rejecting bad time ranges',async()=>{
    const {db,invoke,loadVault,repo,scopes}=await setup();
    try {
      const a=tmp(),b=tmp();await loadVault(a,'hybrid');
      const draft={requestId:'event1',title:'会议',startAt:'2027-01-05T09:00:05Z',endAt:'2027-01-05T09:45:05Z',timezone:'UTC',reminderMinutes:10,location:'仅本地办公桌',link:'https://example.com/meet'};
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_EVENT,{...draft,endAt:draft.startAt})).resolves.toMatchObject({ok:false});
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_EVENT,{...draft,link:'javascript:alert(1)'})).resolves.toMatchObject({ok:false});
      const created=await invoke<import('@shared/types').WorkdeskEvent>(IPC_CHANNELS.WORKDESK_SAVE_EVENT,draft);
      if(!created.ok)throw new Error(created.error.message);
      expect(created.data.startAt).toBe('2027-01-05T09:00:05.000Z');
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_EVENT,draft)).resolves.toEqual(created);
      await loadVault(b,'hybrid');
      await expect(invoke(IPC_CHANNELS.WORKDESK_LIST_EVENTS)).resolves.toEqual({ok:true,data:[]});
      await loadVault(a,'hybrid');
      const cancel={requestId:'cancel1',id:created.data.id,revision:created.data.revision};
      await expect(invoke(IPC_CHANNELS.WORKDESK_CANCEL_EVENT,cancel)).resolves.toMatchObject({ok:true,data:{state:'cancelled'}});
      expect(repo.listTaskMeta(scopes().id)).toHaveLength(0);
      await expect(invoke(IPC_CHANNELS.WORKDESK_SAVE_EVENT,{...draft,requestId:'edit',id:created.data.id,revision:1})).resolves.toMatchObject({ok:false});
    }finally{await db.close();}
  });
});
