import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider, CcSwitchProvider, CcSwitchReader, AiRouter } from '@main/ai';
import { DailyPulseDatabase, SecretStore, SettingsRepository, loadSqlJs } from '@main/storage';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-ccs-provider-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function createDbFixture(dbPath: string): Promise<void> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE providers (
      id TEXT NOT NULL,
      app_type TEXT NOT NULL,
      name TEXT NOT NULL,
      settings_config TEXT NOT NULL,
      sort_index INTEGER,
      is_current BOOLEAN NOT NULL DEFAULT 0,
      in_failover_queue BOOLEAN NOT NULL DEFAULT 0,
      PRIMARY KEY (id, app_type)
    );
    CREATE TABLE proxy_config (
      app_type TEXT PRIMARY KEY,
      proxy_enabled INTEGER NOT NULL DEFAULT 0,
      listen_address TEXT NOT NULL DEFAULT '127.0.0.1',
      listen_port INTEGER NOT NULL DEFAULT 15721,
      enabled INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.run(
    'INSERT INTO providers VALUES (?,?,?,?,?,?,?)',
    [
      'anth-bearer',
      'claude',
      'Claude Bearer',
      JSON.stringify({
        env: {
          ANTHROPIC_AUTH_TOKEN: 'relay-raw-token-abc999',
          ANTHROPIC_BASE_URL: 'https://anth.example.com',
          ANTHROPIC_MODEL: 'claude-sonnet-4'
        }
      }),
      1,
      1,
      0
    ]
  );
  db.run(
    'INSERT INTO providers VALUES (?,?,?,?,?,?,?)',
    [
      'anth-key',
      'claude',
      'Claude Key',
      JSON.stringify({
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-key-xyz999',
          ANTHROPIC_BASE_URL: 'https://anth.example.com',
          ANTHROPIC_MODEL: 'claude-opus-4'
        }
      }),
      2,
      0,
      0
    ]
  );
  db.run(
    'INSERT INTO providers VALUES (?,?,?,?,?,?,?)',
    [
      'oa-1',
      'codex',
      'Codex Relay',
      JSON.stringify({
        auth: { OPENAI_API_KEY: 'sk-oa-secret-123456' },
        config: 'model = "gpt-5-codex"\nbase_url = "https://oa.example.com"'
      }),
      3,
      0,
      0
    ]
  );
  db.run(
    'INSERT INTO providers VALUES (?,?,?,?,?,?,?)',
    [
      'gem-1',
      'gemini',
      'Gem Relay',
      JSON.stringify({
        env: {
          GEMINI_API_KEY: 'AIzaSyRelaySecretKey9876543210',
          GOOGLE_GEMINI_BASE_URL: 'https://gem.example.com',
          GEMINI_MODEL: 'gemini-2.5-flash'
        }
      }),
      4,
      0,
      0
    ]
  );
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
  db.close();
}

async function createMemoryStore() {
  const db = await DailyPulseDatabase.open({ filePath: ':memory:' });
  const secretStore = new SecretStore(
    db,
    {
      isEncryptionAvailable: () => false,
      encryptString: (v) => Buffer.from(v),
      decryptString: (b) => b.toString('utf8')
    },
    { allowPlainFallbackForTests: true }
  );
  const settingsRepo = new SettingsRepository(db);
  return { db, secretStore, settingsRepo };
}

describe('CcSwitchProvider & Import Flow', () => {
  it('sends anthropic bearer and x-api-key, openai, and gemini headers with redirect: error and redacts literal keys', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'cc-switch.db');
    await createDbFixture(dbPath);
    const { db, secretStore } = await createMemoryStore();
    try {
      const seen: Array<{ url: string; headers: Headers; redirect?: RequestRedirect }> = [];
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        seen.push({ url: u, headers: new Headers(init?.headers), redirect: init?.redirect });
        if (u.includes('/v1/messages')) {
          return Response.json({ model: 'm', content: [{ type: 'text', text: 'anth-ok' }] });
        }
        if (u.includes('/v1/chat/completions')) {
          return Response.json({ model: 'm', choices: [{ message: { content: 'oa-ok' } }] });
        }
        if (u.includes(':generateContent')) {
          return Response.json({ candidates: [{ content: { parts: [{ text: 'gem-ok' }] } }] });
        }
        return new Response('nope', { status: 404 });
      });

      const provider = new CcSwitchProvider(
        new ApiProvider(secretStore, { fetch: fetchMock as unknown as typeof fetch }),
        { reader: new CcSwitchReader({ defaultDbPath: dbPath }) }
      );

      const r1 = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { appType: 'claude', providerId: 'anth-bearer', model: '' }
      );
      expect(r1).toMatchObject({ provider: 'cc_switch', content: 'anth-ok' });
      expect(seen[0].headers.get('authorization')).toBe('Bearer relay-raw-token-abc999');

      const r2 = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { appType: 'claude', providerId: 'anth-key', model: '' }
      );
      expect(r2.content).toBe('anth-ok');
      expect(seen[1].headers.get('x-api-key')).toBe('sk-ant-key-xyz999');

      const r3 = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { appType: 'codex', providerId: 'oa-1', model: '' }
      );
      expect(r3.content).toBe('oa-ok');
      expect(seen[2].headers.get('authorization')).toBe('Bearer sk-oa-secret-123456');

      const r4 = await provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { appType: 'gemini', providerId: 'gem-1', model: '' }
      );
      expect(r4.content).toBe('gem-ok');
      expect(seen[3].headers.get('x-goog-api-key')).toBe('AIzaSyRelaySecretKey9876543210');
      expect(seen.every((s) => s.redirect === 'error')).toBe(true);

      // Redacts unprefixed relay tokens echoed back in upstream HTTP errors.
      const leakingProvider = new CcSwitchProvider(
        new ApiProvider(secretStore, {
          fetch: vi.fn(async () => new Response('bad token relay-raw-token-abc999', { status: 401 })) as unknown as typeof fetch
        }),
        { reader: new CcSwitchReader({ defaultDbPath: dbPath }) }
      );
      const err = await leakingProvider
        .generate(
          { systemPrompt: 's', userPrompt: 'u' },
          { appType: 'claude', providerId: 'anth-bearer', model: '' }
        )
        .catch((e) => e);
      expect(err.message).not.toContain('relay-raw-token-abc999');
      expect(err.message).toContain('[REDACTED]');
    } finally {
      await db.close();
    }
  });

  it('imports a CC-Switch provider into SecretStore directly without returning plaintext secrets', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'cc-switch.db');
    await createDbFixture(dbPath);
    const { db, secretStore, settingsRepo } = await createMemoryStore();
    try {
      await settingsRepo.setSection('ai.config', DEFAULT_APP_SETTINGS['ai.config']);
      const ccSwitchProvider = new CcSwitchProvider(new ApiProvider(secretStore), {
        reader: new CcSwitchReader({ defaultDbPath: dbPath })
      });
      const router = new AiRouter(settingsRepo, secretStore, { ccSwitchProvider });

      const result = await router.importCcSwitchProfile({
        appType: 'claude',
        providerId: 'anth-bearer',
        importSecretToStore: true
      });
      expect(result.secretSaved).toBe(true);
      expect(result.profile.provider).toBe('api');
      if (result.profile.provider === 'api') {
        expect(result.profile.api.authHeaderMode).toBe('bearer');
        expect(result.profile.api.vendor).toBe('anthropic');
        const storedSecret = await secretStore.getSecret(result.profile.api.secretRef);
        expect(storedSecret).toBe('relay-raw-token-abc999');
      }

      const serializedResult = JSON.stringify(result);
      const serializedSettings = JSON.stringify(settingsRepo.getAll());
      expect(serializedResult).not.toContain('relay-raw-token-abc999');
      expect(serializedSettings).not.toContain('relay-raw-token-abc999');
    } finally {
      await db.close();
    }
  });
});
