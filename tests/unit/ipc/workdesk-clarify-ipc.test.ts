import { it, expect, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DailyPulseDatabase, SettingsRepository, WorkdeskRepository } from '@main/storage';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { VaultManager } from '@main/markdown';
import { WorkdeskTaskService } from '@main/workdesk/tasks';
import { resolveWorkdeskWorkspace } from '@main/workdesk/workspace';
import { validate } from '@main/workdesk/validation';
import { confirmQuestion } from '@main/workdesk/clarify';
import { ClarifyRepository } from '@main/storage/repositories/workdesk-clarify.repo';
const draft = { goalId: 'g', planId: 'p', title: 'what', status: 'open' as const };
it('validates fields and defaults', () => {
  for (const patch of [
    { goalId: '../' },
    { owner: 'x'.repeat(81) },
    { title: 'x'.repeat(301) },
    { title: 'a\nb' },
    { detail: 'a'.repeat(4001) },
    { followUpAt: 'yesterday' },
    { status: 'bad' },
    { id: 'q' }
  ])
    expect(() => validate.saveQuestion({ ...draft, ...patch })).toThrow();
  expect(
    validate.confirmQuestion({ id: 'q', revision: 1, requestId: 'a', resolution: 'done' })
  ).toMatchObject({ createDecision: false, createTask: undefined });
  expect(() => validate.addQuestionNote({ questionId: 'q', requestId: 'a', content: ' ' })).toThrow();
  expect(() => validate.listQuestions({ statuses: ['a'] })).toThrow();
});
it('retries failed writes and commits the task, decision and question once', async () => {
  const vaultPath = await fs.mkdtemp(path.join(os.tmpdir(), 'clarify-'));
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  try {
    const settings = new SettingsRepository(db),
      repo = new WorkdeskRepository(db);
    await settings.setSection('vault.config', {
      ...DEFAULT_APP_SETTINGS['vault.config'],
      storageMode: 'local',
      vaultPath
    });
    const manager = new VaultManager(() => vaultPath);
    const scope = { id: resolveWorkdeskWorkspace(settings, manager).id, vaultPath };
    const store = new ClarifyRepository(repo, scope.id);
    const service = new WorkdeskTaskService(repo, {
      settingsRepo: settings,
      vaultManager: manager,
      onReminder: () => true
    });
    const q = store.saveQuestion(draft);
    const input = validate.confirmQuestion({
      id: q.id,
      revision: 1,
      requestId: 'try',
      resolution: 'yes',
      createDecision: true,
      createTask: { title: 'execute' }
    });
    const run = () => confirmQuestion(store, service, scope, input);
    vi.spyOn(manager, 'writeRawFile').mockRejectedValueOnce(new Error('disk'));
    await expect(run()).rejects.toThrow();
    expect(store.question(q.id)?.status).toBe('open');
    expect(store.listDecisions()).toHaveLength(0);
    vi.spyOn(repo, 'putTaskMeta').mockImplementationOnce(() => {
      throw new Error('metadata');
    });
    await expect(run()).rejects.toThrow('metadata');
    expect(store.question(q.id)?.status).toBe('open');
    expect(store.listDecisions()).toHaveLength(0);
    const result = await run();
    expect(await run()).toEqual(result);
    expect(result.question.linkedTaskPlanId).toBeTruthy();
    expect(store.listDecisions()).toHaveLength(1);
    expect((await manager.readRawFile('Plans/roadmap.md'))?.content.match(/execute/g)).toHaveLength(1);
    service.stop();
  } finally {
    await db.close();
    await fs.rm(vaultPath, { recursive: true, force: true });
  }
});
