import { createHash } from 'node:crypto';
import type { WorkdeskConfirmQuestionInput } from '@shared/types';
import type { ClarifyRepository } from '../storage/repositories/workdesk-clarify.repo';
import type { WorkdeskTaskScope, WorkdeskTaskService } from './tasks';

export async function confirmQuestion(
  store: ClarifyRepository,
  tasks: WorkdeskTaskService,
  scope: WorkdeskTaskScope,
  input: WorkdeskConfirmQuestionInput
) {
  const done = store.replay(input);
  if (done) return done;
  if (!input.createTask) return store.repo.db.transaction(() => store.confirm(input));
  const question = store.prepare(input);
  const requestId = 'question:' + createHash('sha256').update(input.requestId).digest('hex');
  await tasks.deriveTask(
    { ...input.createTask, title: input.createTask.title ?? input.draft?.title ?? question.title, requestId },
    scope,
    input
  );
  return store.replay(input)!;
}
