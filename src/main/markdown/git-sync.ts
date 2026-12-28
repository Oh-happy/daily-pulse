import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_APP_SETTINGS, DEFAULT_VAULT_GIT_SYNC_CONFIG } from '@shared/constants/defaults';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  validateGitSync,
  type VaultGitSyncConfig,
  type VaultSyncAction,
  type VaultSyncInitInput,
  type VaultSyncNowOptions,
  type VaultSyncResult,
  type VaultSyncStatus,
  type VaultSyncTestResult
} from '@shared/types';
import type { SecretStore, SettingsRepository } from '../storage';
export { validateGitBranchName, validateGitRemoteUrl } from '@shared/types';

const runtimeKey = 'vault.gitSync.runtime';
const initial = {
  lastSyncAt: null,
  lastSyncAction: null,
  lastSyncOutcome: null,
  lastError: null,
  conflictFiles: [] as string[],
  guidance: undefined
};
const ignores = [
  '.dailypulse-backups/',
  '.dailypulse-data/',
  '.migration-backups/',
  '*.sqlite*',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '*.tmp',
  '.obsidian/workspace.json',
  '.obsidian/workspace-mobile.json',
  '.obsidian/cache'
];

export function ensureVaultGitIgnore(cwd: string): void {
  ensureIgnore(cwd);
}

function ensureIgnore(cwd: string) {
  const file = path.join(cwd, '.gitignore');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('.gitignore 必须为普通文件');
  const text = stat ? fs.readFileSync(file, 'utf8') : '';
  const lines = new Set(text.split(/\r?\n/));
  const missing = ignores.filter((x) => !lines.has(x));
  if (missing.length)
    fs.appendFileSync(file, (text && !text.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n');
}

function execute(cwd: string, args: string[], env: NodeJS.ProcessEnv, remote: boolean, token = '') {
  const redact = (value: string) => {
    if (token) {
      for (const secret of [
        Buffer.from('x-access-token:' + token).toString('base64'),
        Buffer.from(token).toString('base64'),
        token
      ])
        value = value.split(secret).join('[REDACTED]');
    }
    return sanitizeSensitiveText(value);
  };
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        timeout: remote ? 60000 : 15000,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(redact(stderr || error.message)));
        else resolve(remote ? redact(stdout) : stdout);
      }
    );
  });
}

class Repository {
  version = '';
  constructor(
    readonly cwd: string,
    readonly config: VaultGitSyncConfig,
    private secrets: SecretStore
  ) {}
  async git(args: string[], remote = false) {
    const c = this.config;
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (
        /^GIT_(CONFIG|TRACE|DIR$|WORK_TREE$|INDEX_FILE$|COMMON_DIR$|OBJECT_DIRECTORY$|ALTERNATE_OBJECT_DIRECTORIES$|CURL_VERBOSE)/i.test(
          key
        )
      )
        delete env[key];
    }
    Object.assign(env, {
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      LC_ALL: 'C',
      GIT_AUTHOR_NAME: c.commitAuthorName,
      GIT_AUTHOR_EMAIL: c.commitAuthorEmail,
      GIT_COMMITTER_NAME: c.commitAuthorName,
      GIT_COMMITTER_EMAIL: c.commitAuthorEmail
    });
    env.GIT_SSH_COMMAND ||= 'ssh -o BatchMode=yes';
    if (!remote || c.authMode !== 'https_token') return execute(this.cwd, args, env, remote);
    const token = await this.secrets.getSecret(c.tokenSecretRef);
    if (!token || /[\r\n\0]/.test(token)) throw new Error('请先保存有效的 Git 访问令牌');
    const [, major, minor] = this.version.match(/(\d+)\.(\d+)/) ?? [];
    if (+major > 2 || (+major === 2 && +minor >= 31)) {
      Object.assign(env, {
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_0: 'http.' + new URL(c.remoteUrl).origin + '.extraHeader',
        GIT_CONFIG_VALUE_0:
          'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
        GIT_CONFIG_KEY_1: 'credential.helper',
        GIT_CONFIG_VALUE_1: '',
        GIT_CONFIG_KEY_2: 'http.followRedirects',
        GIT_CONFIG_VALUE_2: 'false'
      });
      return execute(this.cwd, args, env, true, token);
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-askpass-'));
    try {
      const win = process.platform === 'win32';
      env.GIT_ASKPASS = path.join(dir, win ? 'ask.cmd' : 'ask.sh');
      env.DP_GIT_TOKEN = token;
      env.DP_GIT_USER = 'x-access-token';
      fs.writeFileSync(
        env.GIT_ASKPASS,
        win
          ? '@echo off\r\nsetlocal EnableDelayedExpansion\r\necho !DP_GIT_TOKEN!\r\n'
          : '#!/bin/sh\ncase "$1" in Username*) echo "$DP_GIT_USER";; *) printf "%s\\n" "$DP_GIT_TOKEN";; esac\n',
        { mode: 0o700 }
      );
      return await execute(
        this.cwd,
        [
          '-c',
          'credential.helper=',
          '-c',
          'credential.username=x-access-token',
          '-c',
          'http.followRedirects=false',
          ...args
        ],
        env,
        true,
        token
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async top() {
    const top = await this.git(['rev-parse', '--show-toplevel']).catch(() => null);
    if (!top) return false;
    if (fs.realpathSync(top.replace(/\r?\n$/, '')) !== fs.realpathSync(this.cwd))
      throw new Error('Vault 位于父仓库内，请使用独立目录');
    return true;
  }

  async changes() {
    return (
      await this.git(['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames'])
    )
      .split('\0')
      .filter(Boolean);
  }
  async unfinished() {
    const root = (await this.git(['rev-parse', '--git-dir'])).trimEnd();
    return [
      'MERGE_HEAD',
      'REBASE_HEAD',
      'rebase-merge',
      'rebase-apply',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD'
    ].some((f) => fs.existsSync(path.resolve(this.cwd, root, f)));
  }
  get ref() {
    return 'refs/heads/' + this.config.branch;
  }
  get tracking() {
    return 'refs/remotes/origin/' + this.config.branch;
  }
  async counts() {
    const [ahead, behind] = (
      await this.git(['rev-list', '--left-right', '--count', 'HEAD...' + this.tracking])
    )
      .trim()
      .split(/\s+/)
      .map(Number);
    return { ahead, behind };
  }
  async exists() {
    const output = await this.git(
      ['ls-remote', '--heads', '--', this.config.remoteUrl, this.ref],
      true
    );
    return output.trim().length > 0;
  }

  async prepare(init: boolean) {
    if (!(await this.top())) {
      if (!init || fs.existsSync(path.join(this.cwd, '.git')))
        throw new Error('请先初始化独立 Git 仓库');
      await this.git(['init']);
      if (!(await this.top())) throw new Error('无法确认仓库根目录');
      await this.git(['symbolic-ref', 'HEAD', this.ref]);
    }
    const changes = await this.changes();
    if ((await this.unfinished()) || changes.some((x) => /^(UU|AA|DD|AU|UA|DU|UD)/.test(x))) {
      throw new Conflict(
        changes.filter((x) => /^(UU|AA|DD|AU|UA|DU|UD)/.test(x)).map((x) => x.slice(3)),
        '已有合并或变基尚未完成，请在 Git 客户端处理后再同步'
      );
    }
    if ((await this.git(['symbolic-ref', 'HEAD']).catch(() => '')).trim() !== this.ref)
      throw new Error('请在 Git 客户端切换到配置的同步分支');
    const url = this.config.remoteUrl;
    if (init) {
      const hasOrigin = (await this.git(['remote'])).split(/\r?\n/).includes('origin');
      await this.git(['remote', hasOrigin ? 'set-url' : 'add', '--', 'origin', url]);
    }
    for (const flags of [[], ['--push']]) {
      if (
        (await this.git(['remote', 'get-url', ...flags, '--all', 'origin']).catch(() => '')).trimEnd() !==
        url
      )
        throw new Error('origin 与配置不一致，请检查拉取和推送地址后重新关联');
    }
    ensureIgnore(this.cwd);
  }
}

class Conflict extends Error {
  constructor(
    readonly files: string[],
    readonly guidance: string
  ) {
    super('同步冲突，请手动处理');
  }
}

interface Options {
  allowLocalRemoteForTest?: boolean;
  onStatusChanged?: (status: VaultSyncStatus) => void;
  assertVaultShareable?: (vaultPath: string) => void;
}

export class VaultGitSyncService {
  private syncInFlight = false;
  constructor(
    private settings: SettingsRepository,
    private secrets: SecretStore,
    private options: Options = {}
  ) {}

  private vault() {
    return this.settings.getSection('vault.config', DEFAULT_APP_SETTINGS['vault.config']);
  }

  private config(override: Partial<VaultGitSyncConfig> = {}) {
    const c = { ...DEFAULT_VAULT_GIT_SYNC_CONFIG, ...this.vault().gitSync };
    const url = override?.remoteUrl ?? c.remoteUrl;
    if (
      this.options.allowLocalRemoteForTest &&
      path.isAbsolute(url) &&
      (override.authMode ?? c.authMode) === 'system'
    ) {
      return {
        ...validateGitSync({ ...override, remoteUrl: 'https://test.invalid/repo' }, c),
        remoteUrl: url
      };
    }
    return validateGitSync(override, c);
  }

  async getStatus(): Promise<VaultSyncStatus> {
    const c = this.config();
    const cwd = this.vault().vaultPath;
    const vaultConfigured = !!cwd && !!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory();
    const repo = new Repository(vaultConfigured && cwd ? cwd : os.tmpdir(), c, this.secrets);
    const gitVersion = (await repo.git(['--version']).catch(() => '')).trim();
    const isGitRepo = !!gitVersion && vaultConfigured && (await repo.top().catch(() => false));
    const changes = isGitRepo ? await repo.changes().catch(() => []) : [];
    const unfinished = isGitRepo && (await repo.unfinished().catch(() => false));
    const counts = isGitRepo ? await repo.counts().catch(() => null) : null;
    const runtime = {
      ...this.settings.getSection<Pick<VaultSyncStatus, keyof typeof initial>>(runtimeKey, initial)
    };
    if (unfinished && !this.syncInFlight) {
      runtime.conflictFiles = changes
        .filter((x) => /^(UU|AA|DD|AU|UA|DU|UD)/.test(x))
        .map((x) => sanitizeSensitiveText(x.slice(3)));
      runtime.guidance = '已有合并或变基尚未完成，请在 Git 客户端处理后再同步';
    }
    const outcome = unfinished ? 'conflict' : runtime.lastSyncOutcome;
    return {
      ...runtime,
      enabled: c.enabled,
      remoteUrl: c.remoteUrl,
      branch: c.branch,
      authMode: c.authMode,
      vaultConfigured,
      gitVersion,
      gitAvailable: !!gitVersion,
      isGitRepo,
      dirtyFilesCount: changes.length,
      ahead: counts?.ahead ?? 0,
      behind: counts?.behind ?? 0,
      state: !c.enabled
        ? 'disabled'
        : this.syncInFlight
          ? 'syncing'
          : outcome === 'conflict' || outcome === 'error'
            ? outcome
            : !isGitRepo
              ? 'unconfigured'
              : runtime.lastSyncAction !== 'init' &&
                  outcome &&
                  !changes.length &&
                  !counts?.ahead &&
                  !counts?.behind
                ? 'synced'
                : 'idle'
    };
  }

  async testConnection(override?: Partial<VaultGitSyncConfig>): Promise<VaultSyncTestResult> {
    const c = this.config(override);
    if (!c.remoteUrl) throw new AppError(ERROR_CODES.INVALID_INPUT, '请填写仓库地址');
    const repo = new Repository(os.tmpdir(), c, this.secrets);
    try {
      repo.version = (await repo.git(['--version'])).trim();
      const exists = await repo.exists();
      return {
        ok: true,
        gitAvailable: true,
        gitVersion: repo.version,
        remoteReachable: true,
        branchExistsOnRemote: exists,
        message: exists ? '连接成功' : '连接成功，首次推送将创建分支'
      };
    } catch (error) {
      return {
        ok: false,
        gitAvailable: !!repo.version,
        gitVersion: repo.version,
        remoteReachable: false,
        branchExistsOnRemote: false,
        message: formatSafeError(error)
      };
    }
  }

  initOrConnect(input: VaultSyncInitInput = {}) {
    return this.run('init', undefined, input.config);
  }
  syncNow(options: VaultSyncNowOptions = {}) {
    return this.run(
      options.direction === 'pull' || options.direction === 'push' ? options.direction : 'sync',
      options.reason
    );
  }

  async afterSummary(reason: string) {
    try {
      const c = this.vault().gitSync;
      if (!c?.enabled || !c.autoPushAfterSummary) return;
      const { ok, outcome, message } = await this.syncNow({ direction: 'both', reason });
      return { ok, outcome, message };
    } catch (error) {
      return { ok: false, outcome: 'error' as const, message: formatSafeError(error) };
    }
  }

  private async run(
    action: VaultSyncAction,
    reason?: string,
    override?: Partial<VaultGitSyncConfig>
  ): Promise<VaultSyncResult> {
    if (this.syncInFlight)
      throw new AppError(ERROR_CODES.VAULT_SYNC_IN_PROGRESS, '正在同步，请稍后重试');
    const c = this.config(override);
    const cwd = this.vault().vaultPath;
    if (cwd) this.options.assertVaultShareable?.(cwd);
    this.syncInFlight = true;
    const stats = { committedFiles: 0, pushedCommits: 0, pulledCommits: 0 };
    let outcome: VaultSyncResult['outcome'] = 'noop',
      message = '已是最新',
      guidance: string | undefined;
    let conflictFiles: string[] = [];
    try {
      if (override) await this.settings.setSection('vault.config', { ...this.vault(), gitSync: c });
      this.options.onStatusChanged?.(await this.getStatus());
      if (!c.enabled || !cwd || !fs.statSync(cwd).isDirectory())
        throw new Error('请先选择有效 Vault 并启用 Git 同步');
      const repo = new Repository(fs.realpathSync(cwd), c, this.secrets);
      repo.version = (await repo.git(['--version'])).trim();
      await repo.prepare(action === 'init');
      if (action === 'init') {
        outcome = 'success';
        message = '仓库已关联，请点击同步';
      } else {
        await this.transfer(repo, action, stats, reason);
        if (Object.values(stats).some(Boolean)) {
          outcome = 'success';
          message = '同步成功';
        }
      }
    } catch (error) {
      outcome = error instanceof Conflict ? 'conflict' : 'error';
      message = formatSafeError(error);
      if (error instanceof Conflict) {
        conflictFiles = error.files.map(sanitizeSensitiveText);
        guidance = error.guidance;
      } else guidance = '请检查仓库关联、网络与凭据后重试';
    } finally {
      try {
        await this.settings.setSection(runtimeKey, {
          lastSyncAt: new Date().toISOString(),
          lastSyncAction: action,
          lastSyncOutcome: outcome,
          lastError: ['error', 'conflict'].includes(outcome) ? message : null,
          conflictFiles,
          guidance
        });
      } finally {
        this.syncInFlight = false;
      }
    }
    const status = await this.getStatus();
    this.options.onStatusChanged?.(status);
    return {
      ...stats,
      ok: outcome === 'success' || outcome === 'noop',
      action,
      outcome,
      message,
      conflictFiles,
      guidance,
      status
    };
  }

  private async transfer(
    repo: Repository,
    action: VaultSyncAction,
    stats: Pick<VaultSyncResult, 'committedFiles' | 'pulledCommits' | 'pushedCommits'>,
    reason?: string
  ) {
    let head = await repo.git(['rev-parse', '--verify', 'HEAD']).catch(() => '');
    let pulledInitial = false;
    if (!head && action !== 'push') {
      const initialChanges = await repo.changes();
      const gitignorePath = path.join(repo.cwd, '.gitignore');
      const isOnlyDefaultIgnore =
        initialChanges.length === 1 &&
        initialChanges[0] === '?? .gitignore' &&
        fs.existsSync(gitignorePath) &&
        fs.readFileSync(gitignorePath, 'utf8') === ignores.join('\n') + '\n';
      if ((initialChanges.length === 0 || isOnlyDefaultIgnore) && (await repo.exists())) {
        await repo.git(['fetch', '--no-tags', 'origin', repo.ref + ':' + repo.tracking], true);
        try {
          if (isOnlyDefaultIgnore) fs.rmSync(gitignorePath, { force: true });
          await repo.git([
            'checkout',
            '-B',
            repo.config.branch,
            '--track',
            'origin/' + repo.config.branch
          ]);
        } finally {
          ensureIgnore(repo.cwd);
        }
        stats.pulledCommits = Number(await repo.git(['rev-list', '--count', 'HEAD']));
        if (action === 'pull') return;
        head = await repo.git(['rev-parse', '--verify', 'HEAD']).catch(() => '');
        pulledInitial = true;
      }
    }
    if ((await repo.changes()).length) {
      this.options.assertVaultShareable?.(repo.cwd);
      await repo.git(['add', '-A']);
      const staged = await repo.git(['diff', '--cached', '--name-only', '-z']);
      stats.committedFiles = staged.split('\0').filter(Boolean).length;
      if (stats.committedFiles)
        await repo.git([
          'commit',
          '-m',
          'DailyPulse sync (' + (reason || action) + '): ' + new Date().toLocaleString()
        ]);
    }
    head = head || (await repo.git(['rev-parse', '--verify', 'HEAD']).catch(() => ''));
    const pull = async () => {
      if (!(await repo.exists())) return false;
      await repo.git(['fetch', '--no-tags', 'origin', repo.ref + ':' + repo.tracking], true);
      if (!head) {
        if ((await repo.changes()).length) throw new Error('工作区已变化，请重试');
        await repo.git([
          'checkout',
          '-B',
          repo.config.branch,
          '--track',
          'origin/' + repo.config.branch
        ]);
        stats.pulledCommits = Number(await repo.git(['rev-list', '--count', 'HEAD']));
        return true;
      }
      const { ahead, behind } = await repo.counts();
      if (behind && !ahead) await repo.git(['merge', '--ff-only', repo.tracking]);
      if (behind && ahead) {
        try {
          await repo.git([
            '-c',
            'rebase.autoStash=false',
            '-c',
            'rerere.enabled=false',
            'rebase',
            repo.tracking
          ]);
        } catch (error) {
          let files: string[] = [];
          try {
            files = (await repo.git(['diff', '--name-only', '--diff-filter=U', '-z']))
              .split('\0')
              .filter(Boolean);
          } finally {
            if (files.length || (await repo.unfinished())) await repo.git(['rebase', '--abort']);
          }
          if (!files.length) throw error;
          throw new Conflict(
            files,
            '本地修改已保留为提交。请手动对比合并，或执行 git fetch origin && git merge origin/' +
              repo.config.branch +
              '，解决冲突并提交后再同步'
          );
        }
      }
      stats.pulledCommits += behind;
      return true;
    };
    let exists = pulledInitial ? true : action === 'push' ? await repo.exists() : await pull();
    if (action === 'pull' || !head) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (action === 'push' && !attempt && exists) {
        await repo.git(['fetch', '--no-tags', 'origin', repo.ref + ':' + repo.tracking], true);
      }
      const count = exists
        ? (await repo.counts()).ahead
        : Number(await repo.git(['rev-list', '--count', 'HEAD']));
      if (!count) return;
      this.options.assertVaultShareable?.(repo.cwd);
      try {
        await repo.git(['push', '-u', 'origin', 'HEAD:' + repo.ref], true);
        stats.pushedCommits = count;
        return;
      } catch (error) {
        if (attempt || !/non-fast-forward|fetch first/i.test(formatSafeError(error))) throw error;
        exists = await pull();
      }
    }
  }
}
