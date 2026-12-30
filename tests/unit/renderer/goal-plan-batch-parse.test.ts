import { expect, it } from 'vitest';
import { parsePlanBatch } from '../../../src/renderer/lib/goal-plan-batch-parse';
it('parses mixed notes locally', () => {
  const result = parsePlanBatch(' ? a\n？b\n- c\n* d\n- [ ] e\n\n ! f\n！g\n h ');
  expect(result.items.map((item) => item.title).join('')).toBe('abcdefgh');
  expect(result.counts).toEqual({ todo: 4, question: 2, decision: 2 });
});
it.each(['?', '! <!-- hi -->', 'x'.repeat(301), 'a\0b', '- [ ]', '* a @2026-01-01'])(
  'rejects invalid lines %s',
  (line) => expect(parsePlanBatch(line).error).toBeTruthy()
);
