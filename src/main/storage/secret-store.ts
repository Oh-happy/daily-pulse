import { AppError, ERROR_CODES } from '@shared/types';
import type { DailyPulseDatabase } from './database';

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export class SecretStoreError extends AppError {
  constructor(code: string, message: string, details?: unknown) {
    super(code, message, details);
    this.name = 'SecretStoreError';
  }
}

interface SecretRow {
  secret_key: string;
  encrypted_base64: string;
  encryption_mode: 'safe_storage' | 'plain_fallback_test';
  updated_at: string;
}

export class SecretStore {
  private readonly db: DailyPulseDatabase;
  private readonly adapter: SafeStorageAdapter;
  private readonly allowPlainFallbackForTests: boolean;

  constructor(
    db: DailyPulseDatabase,
    adapter: SafeStorageAdapter,
    options?: { allowPlainFallbackForTests?: boolean }
  ) {
    this.db = db;
    this.adapter = adapter;
    this.allowPlainFallbackForTests = options?.allowPlainFallbackForTests === true;
  }

  async setSecret(key: string, plainValue: string): Promise<void> {
    const normalizedKey = key.trim();
    if (!normalizedKey) {
      throw new SecretStoreError(ERROR_CODES.INVALID_INPUT, 'Secret key must not be empty.');
    }

    let encryptedBase64: string;
    let encryptionMode: 'safe_storage' | 'plain_fallback_test';

    if (this.adapter.isEncryptionAvailable()) {
      const encrypted = this.adapter.encryptString(plainValue);
      encryptedBase64 = encrypted.toString('base64');
      encryptionMode = 'safe_storage';
    } else if (this.allowPlainFallbackForTests) {
      encryptedBase64 = Buffer.from(plainValue, 'utf8').toString('base64');
      encryptionMode = 'plain_fallback_test';
    } else {
      throw new SecretStoreError(
        ERROR_CODES.SAFE_STORAGE_UNAVAILABLE,
        'System safe storage encryption is unavailable. Please unlock the OS keychain before saving credentials.'
      );
    }

    this.db.run(
      `INSERT INTO secrets (secret_key, encrypted_base64, encryption_mode, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(secret_key) DO UPDATE SET
         encrypted_base64 = excluded.encrypted_base64,
         encryption_mode = excluded.encryption_mode,
         updated_at = excluded.updated_at`,
      [normalizedKey, encryptedBase64, encryptionMode, new Date().toISOString()]
    );
    await this.db.persist();
  }

  async getSecret(key: string): Promise<string | null> {
    const normalizedKey = key.trim();
    if (!normalizedKey) {
      return null;
    }

    const row = this.db.get<SecretRow>(
      'SELECT secret_key, encrypted_base64, encryption_mode, updated_at FROM secrets WHERE secret_key = ?',
      [normalizedKey]
    );
    if (!row) {
      return null;
    }

    if (row.encryption_mode === 'plain_fallback_test') {
      if (!this.allowPlainFallbackForTests) {
        throw new SecretStoreError(
          ERROR_CODES.SAFE_STORAGE_UNAVAILABLE,
          'Refusing to read plain fallback secret outside test mode.'
        );
      }
      return Buffer.from(row.encrypted_base64, 'base64').toString('utf8');
    }

    if (!this.adapter.isEncryptionAvailable()) {
      throw new SecretStoreError(
        ERROR_CODES.SAFE_STORAGE_UNAVAILABLE,
        'System safe storage encryption is unavailable. Please unlock the OS keychain to decrypt credentials.'
      );
    }

    return this.adapter.decryptString(Buffer.from(row.encrypted_base64, 'base64'));
  }

  async hasSecret(key: string): Promise<boolean> {
    const normalizedKey = key.trim();
    if (!normalizedKey) {
      return false;
    }
    const row = this.db.get<{ present: number }>(
      'SELECT 1 AS present FROM secrets WHERE secret_key = ?',
      [normalizedKey]
    );
    return Boolean(row);
  }

  async deleteSecret(key: string): Promise<void> {
    const normalizedKey = key.trim();
    if (!normalizedKey) {
      return;
    }
    this.db.run('DELETE FROM secrets WHERE secret_key = ?', [normalizedKey]);
    await this.db.persist();
  }

  async listSecretKeys(): Promise<string[]> {
    const rows = this.db.all<{ secret_key: string }>(
      'SELECT secret_key FROM secrets ORDER BY secret_key ASC'
    );
    return rows.map((row) => row.secret_key);
  }
}

export function createElectronSafeStorageAdapter(): SafeStorageAdapter {
  // Dynamically require electron so non-Electron unit tests can import this module cleanly.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { safeStorage } = require('electron') as typeof import('electron');
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plainText: string) => safeStorage.encryptString(plainText),
    decryptString: (encrypted: Buffer) => safeStorage.decryptString(encrypted)
  };
}
