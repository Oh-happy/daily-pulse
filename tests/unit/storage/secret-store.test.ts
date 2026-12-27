import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@shared/types';
import { DailyPulseDatabase, SecretStore, type SafeStorageAdapter } from '@main/storage';

function createMockAdapter(available: boolean): SafeStorageAdapter {
  const prefix = Buffer.from('ENC:v1:', 'utf8');
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) => {
      const reversed = Buffer.from(plainText, 'utf8').reverse();
      return Buffer.concat([prefix, reversed]);
    },
    decryptString: (encrypted: Buffer) => {
      const body = encrypted.subarray(prefix.length);
      return Buffer.from(body).reverse().toString('utf8');
    }
  };
}

describe('SecretStore', () => {
  it('encrypts, decrypts, lists, checks, and deletes secrets with safe_storage mode', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const store = new SecretStore(db, createMockAdapter(true));

      await store.setSecret('notion.token', 'secret-notion-123');
      await store.setSecret('ai.apiKey', 'sk-test-abcdef');

      const rawRow = db.get<{ encrypted_base64: string; encryption_mode: string }>(
        'SELECT encrypted_base64, encryption_mode FROM secrets WHERE secret_key = ?',
        ['ai.apiKey']
      );
      expect(rawRow?.encryption_mode).toBe('safe_storage');
      expect(rawRow?.encrypted_base64).not.toContain('sk-test-abcdef');
      expect(Buffer.from(rawRow!.encrypted_base64, 'base64').toString('utf8')).not.toBe(
        'sk-test-abcdef'
      );

      expect(await store.hasSecret('ai.apiKey')).toBe(true);
      expect(await store.hasSecret('missing.key')).toBe(false);
      expect(await store.getSecret('ai.apiKey')).toBe('sk-test-abcdef');
      expect(await store.getSecret('notion.token')).toBe('secret-notion-123');
      expect(await store.getSecret('missing.key')).toBeNull();
      expect(await store.listSecretKeys()).toEqual(['ai.apiKey', 'notion.token']);

      await store.deleteSecret('ai.apiKey');
      expect(await store.hasSecret('ai.apiKey')).toBe(false);
      expect(await store.listSecretKeys()).toEqual(['notion.token']);

      // Idempotent delete for non-existent key
      await expect(store.deleteSecret('does.not.exist')).resolves.toBeUndefined();
    } finally {
      await db.close();
    }
  });

  it('refuses plaintext fallback when safe storage is unavailable in production mode', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const store = new SecretStore(db, createMockAdapter(false));

      await expect(store.setSecret('feishu.appSecret', 'top-secret')).rejects.toMatchObject({
        code: ERROR_CODES.SAFE_STORAGE_UNAVAILABLE
      });

      const countRow = db.get<{ count: number }>('SELECT COUNT(*) AS count FROM secrets');
      expect(countRow?.count).toBe(0);
    } finally {
      await db.close();
    }
  });

  it('allows plain_fallback_test only when explicitly opted in for unit tests', async () => {
    const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
    try {
      const testStore = new SecretStore(db, createMockAdapter(false), {
        allowPlainFallbackForTests: true
      });
      await testStore.setSecret('todo.todoistToken', 'todo-test-token');
      expect(await testStore.getSecret('todo.todoistToken')).toBe('todo-test-token');

      const rawRow = db.get<{ encryption_mode: string }>(
        'SELECT encryption_mode FROM secrets WHERE secret_key = ?',
        ['todo.todoistToken']
      );
      expect(rawRow?.encryption_mode).toBe('plain_fallback_test');

      const prodStore = new SecretStore(db, createMockAdapter(false));
      await expect(prodStore.getSecret('todo.todoistToken')).rejects.toMatchObject({
        code: ERROR_CODES.SAFE_STORAGE_UNAVAILABLE
      });
    } finally {
      await db.close();
    }
  });
});
