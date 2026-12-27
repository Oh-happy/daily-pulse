import { expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/ipc-client';
const { ipc, IpcClientError, unwrapIpcResult } = await import(modulePath);

it('preserves falsy data', () => {
  expect(unwrapIpcResult({ ok: true, data: false })).toBe(false);
  expect(unwrapIpcResult({ ok: true, data: 0 })).toBe(0);
  expect(unwrapIpcResult({ ok: true, data: '' })).toBe('');
  expect(unwrapIpcResult({ ok: true, data: null })).toBeNull();
});

it('keeps structured conflicts and error metadata', async () => {
  const error = { message: '冲突', code: 'MARKDOWN_CONFLICT', details: { currentSha256: '123' } };
  let caught: unknown;
  try {
    unwrapIpcResult({ ok: false, error });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(IpcClientError);
  expect((caught as InstanceType<typeof IpcClientError>).name).toBe('IpcClientError');
  expect((caught as InstanceType<typeof IpcClientError>).code).toBe('MARKDOWN_CONFLICT');
  expect((caught as InstanceType<typeof IpcClientError>).message).toBe('冲突');
  expect((caught as InstanceType<typeof IpcClientError>).details).toEqual({
    currentSha256: '123'
  });
  await expect(ipc(Promise.resolve({ ok: false, error }))).rejects.toMatchObject(error);
});
