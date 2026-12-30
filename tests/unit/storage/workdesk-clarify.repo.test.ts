import { it, expect } from 'vitest';
import { DailyPulseDatabase, WorkdeskRepository } from '@main/storage';
import { ClarifyRepository } from '@main/storage/repositories/workdesk-clarify.repo';
import { WORKDESK_CLARIFY_SCHEMA } from '@main/storage/workdesk-migration';
it.each(['native', 'sqljs'] as const)(
  'isolates workspaces, checks revisions, orders notes and clears links (%s)',
  async (engine) => {
    const db = await DailyPulseDatabase.open({
      filePath: ':memory:',
      engine: engine === 'native' ? 'native' : undefined
    });
    for (const sql of WORKDESK_CLARIFY_SCHEMA) db.run(sql);
    const repo = new WorkdeskRepository(db),
      a = new ClarifyRepository(repo, 'a'),
      b = new ClarifyRepository(repo, 'b');
    const q = a.saveQuestion({ goalId: 'g', planId: 'p', title: 'why', status: 'open' });
    expect(b.getQuestion(q.id)).toBeNull();
    const updated = a.saveQuestion({ ...q, status: 'waiting' });
    expect(() => a.saveQuestion(q)).toThrow();
    const input = { questionId: q.id, content: 'first', requestId: 'n' };
    const note = a.addQuestionNote(input);
    expect(a.addQuestionNote(input)).toEqual(note);
    a.addQuestionNote({ ...input, requestId: 'n2', content: 'second' });
    expect(a.getQuestion(q.id)?.notes.map((n) => n.content)).toEqual(['first', 'second']);
    a.deleteQuestionNote(note);
    expect(a.listQuestions({ statuses: ['waiting'] })[0].noteCount).toBe(1);
    const result = a.confirm({ ...updated, requestId: 'confirm', resolution: 'yes', createDecision: true });
    const d = a.listDecisions()[0];
    expect(b.listDecisions()).toEqual([]);
    const next = a.saveDecision({ ...d, status: 'superseded' });
    expect(() => a.deleteDecision(d)).toThrow();
    a.deleteQuestion(result.question);
    expect(a.listDecisions()[0].sourceQuestionId).toBeNull();
    expect(db.all('SELECT * FROM workdesk_question_notes')).toEqual([]);
    a.deleteDecision({ ...next, revision: next.revision + 1 });
    expect(a.listDecisions()).toEqual([]);
    await db.close();
  }
);
