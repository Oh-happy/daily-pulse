import { expect, it, vi } from 'vitest';
import { readTodoView, saveTodoView } from '../../../src/renderer/lib/todo-view';
it('defaults to list with calendar and restores both preferences', () => {
  const data = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value)
  });
  try {
    expect(readTodoView()).toEqual({ compact: true, calendar: true });
    saveTodoView({ compact: false, calendar: false });
    expect(readTodoView()).toEqual({ compact: false, calendar: false });
  } finally {
    vi.unstubAllGlobals();
  }
});

import { followUpQuestions } from '../../../src/renderer/lib/workdesk-tasks';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkdeskQuestion } from '@shared/types/workdesk';
it('shows only open and waiting rows with follow-up status', async () => {
  const modulePath = '../../../src/renderer/components/TodoQuestionRow';
  const { TodoQuestionRow } = await import(modulePath);
  const questions = ['open', 'confirmed', 'waiting', 'deferred'].map(
    (status) => ({ title: '确认时间', status }) as WorkdeskQuestion
  );
  expect(followUpQuestions(questions)).toHaveLength(2);
  const waiting = followUpQuestions(questions, 'waiting');
  expect(waiting).toHaveLength(1);
  const html = renderToStaticMarkup(createElement(TodoQuestionRow, { question: waiting[0], open: vi.fn() }));
  expect(html).toContain('等待回复');
  expect(html).toContain('确认时间');
  expect(html).toContain('aria-haspopup="dialog"');
});
