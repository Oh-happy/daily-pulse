import type { IpcError, IpcResult } from '@shared/types';

export class IpcClientError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(error: IpcError) {
    super(error.message);
    this.name = 'IpcClientError';
    this.code = error.code;
    this.details = error.details;
  }
}

export function unwrapIpcResult<T>(result: IpcResult<T>): T {
  if (result.ok) {
    return result.data;
  }
  throw new IpcClientError(result.error);
}

export async function ipc<T>(request: Promise<IpcResult<T>>) {
  return unwrapIpcResult(await request);
}
