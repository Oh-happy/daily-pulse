import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CcSwitchReader } from '@main/ai/cc-switch.reader';
import { AiSessionsCollector } from '@main/collectors/ai-sessions';
import { MagpieSource } from '@main/collectors/ai-sessions/magpie.source';
import { dateRange } from '@main/collectors/registry';
import { loadSqlJs } from '@main/storage/database';
import { DEFAULT_AI_SESSIONS_CONFIG } from '@shared/constants/defaults';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-ai-ccs-usage-'));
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

async function createUsageDb(dbPath: string, withTable = true): Promise<void> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  db.run(`
    CREATE TABLE providers (
      id TEXT NOT NULL,
      app_type TEXT NOT NULL,
      name TEXT NOT NULL,
      settings_config TEXT NOT NULL,
      PRIMARY KEY (id, app_type)
    );
  `);
  db.run("INSERT INTO providers VALUES ('p1', 'codex', 'My Codex', '{}')");
  if (withTable) {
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
      INSERT INTO usage_daily_rollups VALUES
        ('2026-12-27','codex','p1','gpt-6-sol','r1','pr1',10,9,1000,200,300,0,'1.50'),
        ('2026-12-27','codex','p1','gpt-6-sol','r2','pr2',5,5,500,100,0,0,'0.75'),
        ('2026-12-27','codex','p1','glm-5.3','r3','pr3',2,2,100,50,0,0,'not-a-number');
    `);
  }
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
  db.close();
}

describe('AiSessionsCollector CC-Switch daily usage', () => {
  it('aggregates usage_daily_rollups rows by app_type, provider_id, model and avoids double counting Magpie cost', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'cc-switch.db');
    await createUsageDb(dbPath, true);
    const range = dateRange('2026-12-27');
    const reader = new CcSwitchReader({ defaultDbPath: dbPath });
    const collector = new AiSessionsCollector(new MagpieSource(vi.fn()), reader);

    const out = await collector.collect(
      range,
      {
        ...DEFAULT_AI_SESSIONS_CONFIG,
        enabled: true,
        useMagpie: false,
        enableLocalLogFallback: false,
        ccSwitchUsageEnabled: true,
        ccSwitchDbPath: dbPath
      },
      new AbortController().signal
    );

    expect(out.status).toBe('success');
    expect(out.items).toHaveLength(2);
    expect(out.items[0]).toMatchObject({
      id: 'ccswitch:2026-12-27:codex:p1:gpt-6-sol',
      category: 'ai_usage',
      title: 'CC-Switch 用量：gpt-6-sol（My Codex）',
      metrics: {
        requests: 15,
        successes: 14,
        inputTokens: 1500,
        outputTokens: 300,
        cost: 2.25
      }
    });
    expect(out.stats).toMatchObject({
      ccSwitchRequests: 17,
      ccSwitchInputTokens: 1600,
      ccSwitchOutputTokens: 350,
      ccSwitchCost: '2.2500',
      cost: 2.25
    });
    expect(String(out.stats.models)).toContain('gpt-6-sol');
    expect(String(out.stats.models)).toContain('glm-5.3');
  });

  it('degrades gracefully when DB file is missing or table is absent', async () => {
    const dir = makeTempDir();
    const range = dateRange('2026-12-27');
    const missingCollector = new AiSessionsCollector();
    const missingOut = await missingCollector.collect(
      range,
      {
        ...DEFAULT_AI_SESSIONS_CONFIG,
        enabled: true,
        useMagpie: false,
        enableLocalLogFallback: false,
        ccSwitchUsageEnabled: true,
        ccSwitchDbPath: path.join(dir, 'missing.db')
      },
      new AbortController().signal
    );
    expect(missingOut.status).toBe('partial');
    expect(missingOut.items).toEqual([]);
    expect(missingOut.warnings.length).toBeGreaterThan(0);

    const noTablePath = path.join(dir, 'no-table.db');
    await createUsageDb(noTablePath, false);
    const noTableOut = await missingCollector.collect(
      range,
      {
        ...DEFAULT_AI_SESSIONS_CONFIG,
        enabled: true,
        useMagpie: false,
        enableLocalLogFallback: false,
        ccSwitchUsageEnabled: true,
        ccSwitchDbPath: noTablePath
      },
      new AbortController().signal
    );
    expect(noTableOut.status).toBe('partial');
    expect(noTableOut.items).toEqual([]);
  });
});
