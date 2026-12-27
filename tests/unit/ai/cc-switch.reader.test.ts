import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CcSwitchReader, parseSimpleToml } from '@main/ai/cc-switch.reader';
import { loadSqlJs } from '@main/storage/database';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dp-ccs-reader-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

async function createSampleDb(dbPath: string, options?: { skipUsage?: boolean }): Promise<void> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE providers (
      id TEXT NOT NULL,
      app_type TEXT NOT NULL,
      name TEXT NOT NULL,
      settings_config TEXT NOT NULL,
      category TEXT,
      sort_index INTEGER,
      is_current BOOLEAN NOT NULL DEFAULT 0,
      in_failover_queue BOOLEAN NOT NULL DEFAULT 0,
      provider_type TEXT,
      PRIMARY KEY (id, app_type)
    );
    CREATE TABLE proxy_config (
      app_type TEXT PRIMARY KEY,
      proxy_enabled INTEGER NOT NULL DEFAULT 0,
      listen_address TEXT NOT NULL DEFAULT '127.0.0.1',
      listen_port INTEGER NOT NULL DEFAULT 15721,
      enabled INTEGER NOT NULL DEFAULT 0,
      live_takeover_active INTEGER NOT NULL DEFAULT 0
    );
  `);

  if (!options?.skipUsage) {
    db.run(`
      CREATE TABLE usage_daily_rollups (
        date TEXT NOT NULL,
        app_type TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        request_model TEXT NOT NULL DEFAULT '',
        pricing_model TEXT NOT NULL DEFAULT '',
        request_count INTEGER NOT NULL DEFAULT 0,
        success_count INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
        total_cost_usd TEXT NOT NULL DEFAULT '0',
        PRIMARY KEY (date, app_type, provider_id, model, request_model, pricing_model)
      );
    `);
  }

  const insertProvider = (
    id: string,
    appType: string,
    name: string,
    cfg: unknown,
    isCurrent: number,
    sortIndex: number
  ) => {
    db.run(
      'INSERT INTO providers (id, app_type, name, settings_config, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?)',
      [id, appType, name, typeof cfg === 'string' ? cfg : JSON.stringify(cfg), sortIndex, isCurrent]
    );
  };

  insertProvider(
    'shared-id',
    'claude',
    'My Claude',
    {
      env: {
        ANTHROPIC_AUTH_TOKEN: 'sk-ant-secret-token-12345678',
        ANTHROPIC_BASE_URL: 'https://relay.example.com/anthropic?token=leakquery#frag',
        ANTHROPIC_MODEL: 'claude-sonnet-4',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4'
      }
    },
    1,
    1
  );

  insertProvider(
    'shared-id',
    'codex',
    'My Codex',
    {
      auth: { OPENAI_API_KEY: 'sk-codex-secret-key-87654321' },
      config: [
        'model = "gpt-5-codex" # inline comment',
        'model_provider = "custom"',
        '[model_providers.custom]',
        'base_url = "https://codex.example.com/v1/"',
        'name = "custom # not a comment"'
      ].join('\n'),
      modelCatalog: {
        models: [
          { model: 'glm-5.3', displayName: 'GLM 5.3' },
          { id: 'deepseek-v4', name: 'DS V4' }
        ]
      }
    },
    0,
    2
  );

  insertProvider(
    'gem-1',
    'gemini',
    'My Gemini',
    {
      env: {
        GEMINI_API_KEY: 'AIzaSyGeminiSuperSecretKey1234567890',
        GOOGLE_GEMINI_BASE_URL: 'https://gem.example.com',
        GEMINI_MODEL: 'gemini-2.5-pro'
      }
    },
    0,
    3
  );

  insertProvider(
    'dsh-1',
    'dsh',
    'My DSH',
    {
      api: 'openai-completions',
      baseURL: 'https://dsh.example.com/v1',
      apiKeyEnv: 'HOST_ONLY_SECRET',
      models: { 'deepseek-v4.1': {}, 'glm-5.3-prime': {} },
      options: { apiKey: 'sk-dsh-option-key-999999' }
    },
    0,
    4
  );

  insertProvider(
    'dsh-env-only',
    'dsh',
    'Env Ref Only',
    {
      api: 'openai-completions',
      baseURL: 'https://dsh2.example.com/v1',
      apiKeyEnv: 'HOST_ONLY_SECRET',
      models: ['m1']
    },
    0,
    5
  );

  insertProvider('broken-json', 'claude', 'Broken', '{not-valid-json', 0, 6);

  insertProvider(
    'codex-array',
    'codex',
    'Codex Array Catalog',
    {
      auth: { OPENAI_API_KEY: 'sk-arr-123456' },
      config: 'base_url = "https://arr.example.com"',
      modelCatalog: ['arr-m1', { id: 'arr-m2' }]
    },
    0,
    7
  );

  insertProvider(
    'codex-map',
    'codex',
    'Codex Map Catalog',
    {
      auth: { OPENAI_API_KEY: 'sk-map-123456' },
      config: '[model_providers.only]\nbase_url = "https://map.example.com"',
      modelCatalog: { 'map-m1': {}, 'map-m2': {} }
    },
    0,
    8
  );

  db.run(
    "INSERT INTO proxy_config (app_type, proxy_enabled, listen_address, listen_port, enabled) VALUES ('claude', 0, '127.0.0.1', 15721, 1)"
  );
  db.run(
    "INSERT INTO proxy_config (app_type, proxy_enabled, listen_address, listen_port, enabled) VALUES ('codex', 1, '10.0.0.2', 15721, 1)"
  );

  if (!options?.skipUsage) {
    db.run(
      `INSERT INTO usage_daily_rollups VALUES
        ('2026-12-27','claude','shared-id','claude-sonnet-4','req-a','price-a',3,2,100,200,50,10,'1.25'),
        ('2026-12-27','claude','shared-id','claude-sonnet-4','req-b','price-b',2,2,40,60,0,0,'0.75'),
        ('2026-12-26','claude','shared-id','claude-sonnet-4','req-old','price-old',9,9,900,900,0,0,'9.0')`
    );
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
  db.close();
}

describe('CcSwitchReader', () => {
  it('parses simple TOML with comments, quoted table headers, and ignores array-of-tables without polluting previous section', () => {
    const parsed = parseSimpleToml(`
      model = "gpt-5" # comment
      [model_providers.custom]
      base_url = 'https://example.com/v1'
      name = "keep # hash"
      [[mcp_servers]]
      base_url = "https://should-not-pollute.example.com"
      name = "ignored"
      [model_providers."my-relay"]
      base_url = "https://quoted-double.example.com/v1"
      [model_providers.'single']
      base_url = "https://quoted-single.example.com/v1"
      [model_providers."a.b"]
      base_url = "https://dotted.example.com/v1"
    `);
    expect(parsed.root.model).toBe('gpt-5');
    expect(parsed.root.base_url).toBeUndefined();
    expect(parsed.sections['model_providers.custom'].base_url).toBe('https://example.com/v1');
    expect(parsed.sections['model_providers.custom'].name).toBe('keep # hash');
    expect(parsed.sections['model_providers.my-relay'].base_url).toBe(
      'https://quoted-double.example.com/v1'
    );
    expect(parsed.sections['model_providers.single'].base_url).toBe(
      'https://quoted-single.example.com/v1'
    );
    expect(parsed.sections['model_providers.a.b'].base_url).toBe('https://dotted.example.com/v1');
  });

  it('resolves Codex base_url from quoted table header without [[array_of_tables]] pollution', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'codex-quoted.db');
    const SQL = await loadSqlJs();
    const db = new SQL.Database();
    db.run(`
      CREATE TABLE providers (
        id TEXT NOT NULL,
        app_type TEXT NOT NULL,
        name TEXT NOT NULL,
        settings_config TEXT NOT NULL,
        category TEXT,
        sort_index INTEGER,
        is_current BOOLEAN NOT NULL DEFAULT 0,
        in_failover_queue BOOLEAN NOT NULL DEFAULT 0,
        provider_type TEXT,
        PRIMARY KEY (id, app_type)
      );
      CREATE TABLE proxy_config (
        app_type TEXT PRIMARY KEY,
        proxy_enabled INTEGER NOT NULL DEFAULT 0,
        listen_address TEXT NOT NULL DEFAULT '127.0.0.1',
        listen_port INTEGER NOT NULL DEFAULT 15721,
        enabled INTEGER NOT NULL DEFAULT 0,
        live_takeover_active INTEGER NOT NULL DEFAULT 0
      );
    `);
    db.run(
      'INSERT INTO providers (id, app_type, name, settings_config, sort_index, is_current) VALUES (?, ?, ?, ?, ?, ?)',
      [
        'codex-q',
        'codex',
        'Quoted Codex',
        JSON.stringify({
          auth: { OPENAI_API_KEY: 'sk-quoted-key-123456' },
          config: [
            'model = "gpt-5-codex"',
            'model_provider = "my-relay"',
            '[model_providers."my-relay"]',
            'base_url = "https://quoted-relay.example.com/v1"',
            '[[mcp_servers]]',
            'base_url = "https://evil-mcp.example.com"'
          ].join('\n')
        }),
        0,
        1
      ]
    );
    fs.writeFileSync(dbPath, Buffer.from(db.export()));
    db.close();

    const reader = new CcSwitchReader({ defaultDbPath: dbPath });
    const runtime = await reader.resolveRuntime({
      appType: 'codex',
      providerId: 'codex-q',
      model: ''
    });
    expect(runtime.baseUrl).toBe('https://quoted-relay.example.com/v1');
  });

  it('reads composite keys, hides all secrets from summary, supports 3 modelCatalog shapes, and never mutates source DB', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'cc-switch.db');
    await createSampleDb(dbPath);
    process.env.HOST_ONLY_SECRET = 'must-never-be-read-from-process-env';

    const beforeStat = fs.statSync(dbPath);
    const beforeSha = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');

    const reader = new CcSwitchReader({ defaultDbPath: dbPath });
    try {
      const detect = await reader.detect();
      expect(detect.available).toBe(true);
      expect(detect.hasUsageTable).toBe(true);

      const serialized = JSON.stringify(detect);
      expect(serialized).not.toContain('sk-ant-secret-token-12345678');
      expect(serialized).not.toContain('sk-codex-secret-key-87654321');
      expect(serialized).not.toContain('AIzaSyGeminiSuperSecretKey1234567890');
      expect(serialized).not.toContain('sk-dsh-option-key-999999');
      expect(serialized).not.toContain('leakquery');
      expect(serialized).not.toContain('must-never-be-read-from-process-env');

      const claude = detect.providers.find(
        (p) => p.appType === 'claude' && p.providerId === 'shared-id'
      )!;
      expect(claude).toMatchObject({
        protocol: 'anthropic',
        baseUrlPreview: 'https://relay.example.com/anthropic',
        hasCredential: true,
        isCurrent: true,
        proxyEnabled: true,
        proxyUrl: 'http://127.0.0.1:15721',
        defaultModel: 'claude-sonnet-4',
        supported: true
      });

      const codex = detect.providers.find(
        (p) => p.appType === 'codex' && p.providerId === 'shared-id'
      )!;
      expect(codex).toMatchObject({
        protocol: 'openai',
        baseUrlPreview: 'https://codex.example.com/v1',
        hasCredential: true,
        proxyEnabled: true,
        supported: true
      });
      expect(codex.proxyUrl).toBeUndefined();
      expect(codex.models).toEqual(['gpt-5-codex', 'glm-5.3', 'deepseek-v4']);

      expect(
        detect.providers.find((p) => p.providerId === 'codex-array')?.models
      ).toEqual(['arr-m1', 'arr-m2']);
      expect(
        detect.providers.find((p) => p.providerId === 'codex-map')?.models
      ).toEqual(['map-m1', 'map-m2']);

      const dshEnvOnly = detect.providers.find((p) => p.providerId === 'dsh-env-only')!;
      expect(dshEnvOnly.hasCredential).toBe(false);

      const broken = detect.providers.find((p) => p.providerId === 'broken-json')!;
      expect(broken.supported).toBe(false);

      // Composite key lookup resolves distinct runtimes without collision.
      const claudeRuntime = await reader.resolveRuntime({
        appType: 'claude',
        providerId: 'shared-id',
        model: ''
      });
      const codexRuntime = await reader.resolveRuntime({
        appType: 'codex',
        providerId: 'shared-id',
        model: ''
      });
      expect(claudeRuntime.authHeaderMode).toBe('bearer');
      expect(codexRuntime.authHeaderMode).toBe('bearer');
      expect(claudeRuntime.protocol).toBe('anthropic');
      expect(codexRuntime.protocol).toBe('openai');

      // Non-loopback proxy must be rejected when useLocalProxy is enabled.
      await expect(
        reader.resolveRuntime({
          appType: 'codex',
          providerId: 'shared-id',
          model: '',
          useLocalProxy: true
        })
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

      // Valid loopback proxy overrides baseUrl.
      const proxied = await reader.resolveRuntime({
        appType: 'claude',
        providerId: 'shared-id',
        model: '',
        useLocalProxy: true
      });
      expect(proxied.baseUrl).toBe('http://127.0.0.1:15721');

      const usage = await reader.readDailyUsage('2026-12-27');
      expect(usage.rows).toHaveLength(1);
      expect(usage.rows[0]).toMatchObject({
        providerName: 'My Claude',
        requestCount: 5,
        successCount: 4,
        inputTokens: 140,
        outputTokens: 260,
        totalCostUsd: 2
      });

      const afterStat = fs.statSync(dbPath);
      const afterSha = crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex');
      expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);
      expect(afterSha).toBe(beforeSha);
    } finally {
      delete process.env.HOST_ONLY_SECRET;
    }
  });

  it('handles missing file, missing tables, and oversized database gracefully', async () => {
    const dir = makeTempDir();
    const missing = new CcSwitchReader({ defaultDbPath: path.join(dir, 'nope.db') });
    expect((await missing.detect()).available).toBe(false);

    const noUsagePath = path.join(dir, 'no-usage.db');
    await createSampleDb(noUsagePath, { skipUsage: true });
    const noUsageReader = new CcSwitchReader({ defaultDbPath: noUsagePath });
    expect((await noUsageReader.detect()).hasUsageTable).toBe(false);
    const usage = await noUsageReader.readDailyUsage('2026-12-27');
    expect(usage.rows).toEqual([]);
    expect(usage.warning).toBeTruthy();

    const smallCap = new CcSwitchReader({ defaultDbPath: noUsagePath, maxBytes: 16 });
    const cappedDetect = await smallCap.detect();
    expect(cappedDetect.available).toBe(false);
    expect(cappedDetect.error).toContain('上限');
  });
});
