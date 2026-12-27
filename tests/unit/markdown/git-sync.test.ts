import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp, { execFile } from 'node:child_process';
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});
import { afterEach, expect, it, vi } from 'vitest';
import {
  VaultGitSyncService,
  validateGitRemoteUrl,
  validateGitBranchName
} from '@main/markdown/git-sync';
import { DEFAULT_VAULT_GIT_SYNC_CONFIG } from '@shared/constants/defaults';
import { sanitizeSensitiveText } from '@shared/types';

let root = '';
function setup() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-dual-'));
  git(root, 'init', '--bare', 'remote');
}
function git(cwd: string, ...args: string[]) {
  return cp
    .execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    .trim();
}
function machine(name: string, token = '') {
  const cwd = path.join(root, name);
  fs.mkdirSync(path.join(cwd, 'Daily'), { recursive: true });
  const data: Record<string, unknown> = {
    'vault.config': {
      vaultPath: cwd,
      gitSync: {
        ...DEFAULT_VAULT_GIT_SYNC_CONFIG,
        enabled: true,
        authMode: token ? 'https_token' : 'system',
        remoteUrl: token ? 'https://example.invalid/user/repo' : path.join(root, 'remote')
      }
    }
  };
  const service = new VaultGitSyncService(
    {
      getSection: (k: string, d: unknown) => data[k] ?? d,
      setSection: async (k: string, v: unknown) => (data[k] = v)
    } as never,
    { getSecret: async () => token } as never,
    { allowLocalRemoteForTest: !token }
  );
  return { service, cwd, note: path.join(cwd, 'Daily', '2026-12-26.md'), data };
}
afterEach(() => {
  vi.restoreAllMocks();
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = '';
});
it('validates protocols, credentials and refs', () => {
  for (const url of [
    'http://host/r',
    'file:///test',
    'git://host/r',
    'ext::a',
    'fd::a',
    '--upload-pack=sh',
    '/repo',
    'https://a:b@host/r',
    'https://token@host/r',
    'ssh://a:b@host/r',
    'a@-host:r',
    'git@host:../r',
    'https://a/b\n'
  ])
    expect(() => validateGitRemoteUrl(url)).toThrow();
  for (const url of ['https://host/r', 'ssh://user@host:1234/r', 'git@host:o/r.git'])
    expect(validateGitRemoteUrl(url)).toBe(url);
  expect(() => validateGitRemoteUrl('git@host:o/r', 'https_token')).toThrow();
  for (const branch of ['-main', 'a..b', 'main.lock', 'a//b', 'a/.b', 'a/', 'a.', 'x@{'])
    expect(() => validateGitBranchName(branch)).toThrow();
  expect(sanitizeSensitiveText('https://u:p@host/ Basic abc123== glpat-abcdef')).not.toMatch(
    /u:p|abc123|abcdef/
  );
});
it('round trips, rebases and restores local handwriting on conflict', async () => {
  setup();
  const a = machine('A'),
    b = machine('B');
  fs.writeFileSync(a.note, 'original\n');
  expect((await a.service.initOrConnect()).ok).toBe(true);
  const first = a.service.syncNow();
  await expect(a.service.syncNow()).rejects.toMatchObject({ code: 'VAULT_SYNC_IN_PROGRESS' });
  expect(await first).toMatchObject({ ok: true, pushedCommits: 1 });
  await b.service.initOrConnect();
  expect(await b.service.syncNow({ direction: 'pull' })).toMatchObject({ ok: true });
  expect(fs.readFileSync(b.note, 'utf8')).toBe('original\n');
  fs.writeFileSync(a.note, 'version 2\n');
  expect((await a.service.syncNow()).ok).toBe(true);
  const second = 'Daily/2026-12-27.md';
  fs.writeFileSync(path.join(b.cwd, second), 'second');
  expect(await b.service.syncNow()).toMatchObject({ ok: true, pulledCommits: 1, pushedCommits: 1 });
  await a.service.syncNow();
  expect(fs.readFileSync(path.join(a.cwd, second), 'utf8')).toBe('second');
  expect(git(a.cwd, 'rev-parse', 'HEAD')).toBe(git(b.cwd, 'rev-parse', 'HEAD'));
  fs.writeFileSync(a.note, 'remote\n');
  expect((await a.service.syncNow()).ok).toBe(true);
  const local = Buffer.from('手写区  \n\n字节保留');
  fs.writeFileSync(b.note, local);
  const result = await b.service.syncNow();
  expect(result).toMatchObject({
    outcome: 'conflict',
    conflictFiles: ['Daily/2026-12-26.md'],
    guidance: expect.stringContaining('git merge')
  });
  expect(fs.readFileSync(b.note)).toEqual(local);
  expect(git(b.cwd, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
  expect(git(b.cwd, 'status', '--porcelain')).toBe('');
  expect(git(path.join(root, 'remote'), 'rev-parse', 'refs/heads/main')).toBe(
    git(a.cwd, 'rev-parse', 'HEAD')
  );
  expect((await b.service.getStatus()).state).toBe('conflict');
  fs.writeFileSync(path.join(b.cwd, '.git', 'MERGE_HEAD'), git(b.cwd, 'rev-parse', 'HEAD') + '\n');
  expect((await b.service.syncNow()).outcome).toBe('conflict');
  expect(fs.existsSync(path.join(b.cwd, '.git', 'MERGE_HEAD'))).toBe(true);
}, 30000);
it('does not mutate a parent repository', async () => {
  setup();
  git(root, 'init');
  git(root, 'remote', 'add', 'origin', 'https://example.org/parent');
  const b = machine('child');
  expect((await b.service.initOrConnect()).ok).toBe(false);
  expect((await b.service.syncNow()).ok).toBe(false);
  expect(git(root, 'remote', 'get-url', 'origin')).toBe('https://example.org/parent');
  expect(fs.existsSync(path.join(root, '.git', 'index'))).toBe(false);
});
it.each(['2.30.1', '2.31.0'])('protects PAT on Git %s', async (version) => {
  setup();
  const token = 'unprefixed-sensitive-42';
  const b = machine('token', token);
  const auth = Buffer.from('x-access-token:' + token).toString('base64');
  let ask = '',
    env: NodeJS.ProcessEnv = {},
    argv: string[] = [];
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    args: string[],
    opts: any,
    cb: Function
  ) => {
    if (args[0] === '--version') return cb(null, 'git version ' + version, '');
    env = opts.env;
    argv = args;
    if (env.GIT_ASKPASS) {
      ask = env.GIT_ASKPASS;
      expect(fs.readFileSync(ask, 'utf8')).not.toContain(token);
      if (process.platform !== 'win32') expect(fs.statSync(ask).mode & 0o777).toBe(0o700);
    }
    cb(new Error('failure'), '', token + ' ' + auth + ' https://u:p@host/r');
  }) as never);
  const result = await b.service.testConnection();
  expect(result.ok).toBe(false);
  expect(result.message).toContain('[REDACTED]');
  for (const secret of [token, auth, 'u:p'])
    expect(JSON.stringify([result, b.data, argv])).not.toContain(secret);
  expect(argv).toContain('--');
  if (version === '2.31.0')
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'http.https://example.invalid.extraHeader',
      GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + auth,
      GIT_CONFIG_VALUE_1: '',
      GIT_CONFIG_VALUE_2: 'false'
    });
  else {
    expect(ask).toBeTruthy();
    expect(fs.existsSync(ask)).toBe(false);
  }
});

it('gates automatic synchronization and keeps failures nonfatal', async () => {
  setup();
  const { service, data } = machine('auto');
  expect(await service.afterSummary('daily:2026-12-27')).toBeUndefined();
  const sync = vi.spyOn(service, 'syncNow').mockRejectedValue(new Error('offline'));
  (
    data['vault.config'] as { gitSync: { autoPushAfterSummary: boolean } }
  ).gitSync.autoPushAfterSummary = true;
  expect(await service.afterSummary('monthly:2026-12')).toMatchObject({
    ok: false,
    outcome: 'error',
    message: 'offline'
  });
  expect(sync).toHaveBeenCalledWith({ direction: 'both', reason: 'monthly:2026-12' });
});

it('retries a rejected push once and preserves existing ignore rules', async () => {
  setup();
  const a = machine('first'),
    b = machine('second');
  fs.writeFileSync(path.join(a.cwd, '.gitignore'), 'private/');
  await a.service.initOrConnect();
  await a.service.initOrConnect();
  const ignore = fs.readFileSync(path.join(a.cwd, '.gitignore'), 'utf8');
  expect(ignore.startsWith('private/\n')).toBe(true);
  expect(ignore.split('.DS_Store')).toHaveLength(2);
  expect(ignore).toContain('.dailypulse-data/');
  expect(ignore).toContain('*.sqlite*');
  fs.writeFileSync(a.note, 'a');
  await a.service.syncNow();
  fs.writeFileSync(path.join(b.cwd, '.gitignore'), ignore);
  await b.service.initOrConnect();
  expect((await b.service.syncNow()).ok).toBe(true);
  fs.writeFileSync(a.note, 'updated');
  await a.service.syncNow();
  fs.writeFileSync(path.join(b.cwd, 'other.md'), 'handwritten');
  expect(await b.service.syncNow({ direction: 'push' })).toMatchObject({
    ok: true,
    pushedCommits: 1,
    pulledCommits: 1
  });
  expect(fs.readFileSync(b.note, 'utf8')).toBe('updated');
  expect((await b.service.syncNow()).outcome).toBe('noop');
}, 30000);

it('syncs a fresh second machine against custom remote .gitignore without conflict and handles detached HEAD cleanly', async () => {
  setup();
  const a = machine('origin-machine'),
    b = machine('fresh-machine');
  fs.writeFileSync(path.join(a.cwd, '.gitignore'), 'private/\ncustom.log\n');
  fs.writeFileSync(a.note, 'from machine A\n');
  expect((await a.service.initOrConnect()).ok).toBe(true);
  expect(await a.service.syncNow()).toMatchObject({ ok: true, pushedCommits: 1 });

  expect((await b.service.initOrConnect()).ok).toBe(true);
  expect(await b.service.syncNow()).toMatchObject({
    ok: true,
    pulledCommits: 1,
    conflictFiles: []
  });
  expect(fs.readFileSync(b.note, 'utf8')).toBe('from machine A\n');
  const bIgnore = fs.readFileSync(path.join(b.cwd, '.gitignore'), 'utf8');
  expect(bIgnore).toContain('private/');
  expect(bIgnore).toContain('custom.log');
  expect(bIgnore).toContain('.DS_Store');
  expect(git(b.cwd, 'rev-parse', 'HEAD')).toBe(git(a.cwd, 'rev-parse', 'HEAD'));

  const head = git(b.cwd, 'rev-parse', 'HEAD');
  git(b.cwd, 'checkout', '--detach', head);
  expect(await b.service.syncNow()).toMatchObject({
    ok: false,
    outcome: 'error',
    message: '请在 Git 客户端切换到配置的同步分支'
  });
}, 30000);
