import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AppError,
  ERROR_CODES,
  formatSafeError,
  sanitizeSensitiveText,
  type AiConfig,
  type AiGenerateRequest,
  type AiGenerateResponse,
  type AiProviderTestResult
} from '@shared/types';

const DEFAULT_TIMEOUT_MS = 180_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 600_000;
const TEST_TIMEOUT_MS = 8_000;
const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const MAX_STDERR_BYTES = 1 * 1024 * 1024;
const ALLOWED_BINARY_NAME_RE = /^(?:claude|codex|dsh)(?:\.(?:exe|cmd))?$/i;

export type SpawnLike = (
  command: string,
  args: string[],
  options: { shell: false; env: NodeJS.ProcessEnv; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] }
) => ChildProcess;

interface CliSearchOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  isExecutable?: (file: string) => boolean;
  readVersions?: (dir: string) => string[];
}

export interface CliProviderDeps extends CliSearchOptions {
  spawn?: SpawnLike;
  readShim?: (file: string) => string;
  realpath?: (file: string) => string;
  isFile?: (file: string) => boolean;
}

function localAbsolute(value: string, windows: boolean): boolean {
  if (/[\0\r\n]/.test(value)) return false;
  return windows ? /^[a-z]:[\\/][^:;"]*$/i.test(value) : /^\/(?!\/)/.test(value);
}

function isExecutable(file: string, windows: boolean): boolean {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    if (windows) return /\.(exe|cmd)$/i.test(file);
    fs.accessSync(file, fs.constants.X_OK);
    return (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function validateCliBinary(value: string, platform = process.platform): string {
  const name = value.trim();
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const basename = paths.basename(name);
  if (/\.bat$/i.test(name)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '不支持 .bat，请使用 .exe 或标准 npm .cmd 启动脚本');
  }
  if (
    !/[\0\r\n]/.test(value) &&
    ALLOWED_BINARY_NAME_RE.test(basename) &&
    (name === basename || (localAbsolute(name, platform === 'win32') && name.endsWith(basename)))
  ) {
    return name;
  }
  throw new AppError(
    ERROR_CODES.INVALID_INPUT,
    'CLI 路径必须是 claude、codex、dsh 或指向这些可执行文件的本地绝对路径'
  );
}

function searchPath(options: CliSearchOptions, binary: string) {
  const windows = (options.platform ?? process.platform) === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const env = { ...(options.env ?? process.env) };
  const preferred = (options.home ?? (windows ? env.USERPROFILE : env.HOME))?.trim();
  const home = preferred && localAbsolute(preferred, windows) ? preferred : os.homedir();
  const dirs = new Set<string>();
  function add(dir?: string, ...parts: string[]) {
    if (dir && localAbsolute(dir, windows) && !dir.includes(paths.delimiter)) {
      dirs.add(paths.join(dir, ...parts));
    }
  }
  const pathKey = windows ? Object.keys(env).find(key => key.toUpperCase() === 'PATH') : 'PATH';
  for (const dir of (env[pathKey ?? 'PATH'] ?? '').split(paths.delimiter)) {
    add(windows ? dir.trim().replace(/^"(.*)"$/, '$1') : dir);
  }
  if (windows) {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === 'PATH') delete env[key];
    }
  }
  if (paths.isAbsolute(binary)) add(paths.dirname(binary));
  if (windows) {
    if (env.APPDATA) add(env.APPDATA, 'npm');
    if (env.LOCALAPPDATA) add(env.LOCALAPPDATA, 'Programs');
    add(home, '.local', 'bin');
  } else {
    add(home, '.local/bin');
    add('/opt/homebrew/bin');
    add('/usr/local/bin');
    for (const sub of ['.volta/bin', '.pnpm', '.bun/bin', '.asdf/shims',
      '.local/share/mise/shims', '.npm-global/bin', '.yarn/bin', 'bin']) {
      add(home, sub);
    }
    if (localAbsolute(home, false) && !home.includes(paths.delimiter)) addNvm(home);
  }
  function addNvm(home: string) {
    const nvm = paths.join(home, '.nvm/versions/node');
    try {
      const versions = options.readVersions?.(nvm) ?? fs.readdirSync(nvm);
      for (const version of versions.filter(v => /^v?\d+(?:\.\d+)*$/.test(v))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
        add(nvm, version, 'bin');
      }
    } catch {
      // nvm is optional.
    }
  }
  env.PATH = [...dirs].join(paths.delimiter);
  return { env, dirs, paths, windows };
}

function configuredBinary(config: AiConfig['cli'], options: CliSearchOptions) {
  return validateCliBinary(config.binaryPath?.trim() ? config.binaryPath : config.tool, options.platform);
}

function discover(name: string, options: CliSearchOptions) {
  const { env, dirs, paths, windows } = searchPath(options, name);
  if (paths.isAbsolute(name)) return { binary: name, env, dirs, windows };
  const check = options.isExecutable ?? ((file: string) => isExecutable(file, windows));
  const names = windows && !paths.extname(name) ? [name + '.exe', name + '.cmd'] : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const file = paths.join(dir, candidate);
      if (check(file)) return { binary: file, env, dirs, windows };
    }
  }
  return { binary: name, env, dirs, windows };
}

export function resolveCliBinary(config: AiConfig['cli'], options: CliSearchOptions = {}): string {
  const name = configuredBinary(config, options);
  return ALLOWED_BINARY_NAME_RE.test(name) ? discover(name, options).binary : name;
}

// Match the complete npm cmd-shim template. Never interpret batch commands or expand variables.
const NPM_HEADER = [
  '@echo off', 'goto start', ':find_dp0', 'set dp0=%~dp0', 'exit /b', ':start',
  'setlocal', 'call :find_dp0', 'if exist "%dp0%\\node.exe" (',
  'set "_prog=%dp0%\\node.exe"', ') else (', 'set "_prog=node"',
  'set pathext=%pathext:;.js;=;%', ')'
];
const NPM_COMMAND = /^endlocal & goto #_undefined_# 2>nul \|\| title %comspec% & "%_prog%" +"%dp0%\\(node_modules\\(?:[\w@-][\w.-]*\\)+[\w-][\w.-]*\.[cm]?js)" %\*$/i;

function npmEntry(binary: string, options: CliProviderDeps): string {
  const paths = path.win32;
  const real = options.realpath ?? fs.realpathSync;
  const file = options.isFile ?? ((name: string) => fs.statSync(name).isFile());
  try {
    const dir = real(paths.dirname(binary));
    if (!localAbsolute(dir, true) || !file(binary) ||
        paths.relative(dir, paths.dirname(real(binary))) !== '') throw new Error();
    const text = options.readShim?.(binary) ?? fs.readFileSync(binary, 'utf8');
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const relative = lines.pop()?.match(NPM_COMMAND)?.[1];
    if (!relative || lines.length !== NPM_HEADER.length ||
        lines.some((line, i) => line.toLowerCase() !== NPM_HEADER[i])) throw new Error();

    const root = paths.join(dir, 'node_modules');
    if (paths.relative(root, real(root)) !== '') throw new Error();
    const entry = real(paths.join(dir, relative));
    const sub = paths.relative(root, entry);
    if (!localAbsolute(entry, true) || paths.isAbsolute(sub) || sub.startsWith('..\\') ||
        !/\.[cm]?js$/i.test(sub) || !file(entry)) throw new Error();
    return entry;
  } catch {
    throw new AppError(ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
      '无法安全启动 .cmd，请使用标准 npm 启动脚本，JS 入口必须位于同目录的 node_modules 内。');
  }
}

function resolveLaunch(name: string, options: CliProviderDeps) {
  const { binary, env, dirs, windows } = discover(name, options);
  if (!windows) return { binary, env };
  if (!localAbsolute(binary, true)) throw launchError(binary, { code: 'ENOENT' }, true);
  if (/\.exe$/i.test(binary)) return { binary, env };
  if (!/\.cmd$/i.test(binary)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'Windows CLI 仅支持 .exe 或标准 npm .cmd 启动脚本');
  }
  const entry = npmEntry(binary, options);
  for (const dir of new Set([path.win32.dirname(binary), ...dirs])) {
    const node = path.win32.join(dir, 'node.exe');
    if (!(options.isExecutable?.(node) ?? isExecutable(node, true))) continue;
    try {
      const command = (options.realpath ?? fs.realpathSync)(node);
      if (localAbsolute(command, true) && path.win32.basename(command).toLowerCase() === 'node.exe') {
        return { binary, command, entry, env };
      }
    } catch {
      // Continue searching if this node installation disappeared.
    }
  }
  throw new AppError(ERROR_CODES.AI_PROVIDER_UNAVAILABLE, '未找到本地 node.exe，请安装 Node.js 并检查 PATH。');
}

function launchError(binary: string, error: unknown, startup: boolean) {
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
    return new AppError(ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
      `未检测到 CLI 工具 ${binary}，请在设置中查看安装命令或切换到自定义 API。`);
  }
  return new AppError(
    startup ? ERROR_CODES.AI_PROVIDER_UNAVAILABLE : ERROR_CODES.AI_GENERATION_FAILED,
    `CLI 执行失败（${binary}）：${formatSafeError(error)}`
  );
}

export function safeCliArg(arg: unknown): arg is string {
  return typeof arg === 'string' && !arg.includes('\0') && arg.length <= 256 &&
    !/^--(?:profile)?(?:=|$)/i.test(arg.trim());
}

export function buildCliArgs(config: AiConfig['cli']): string[] {
  const supplied = config.extraArgs ?? [];
  if (!supplied.every(safeCliArg)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CLI 参数无效，禁止 -- 和 --profile');
  }
  const extra = supplied.filter(Boolean);
  if (config.tool === 'claude') {
    return ['-p', '--output-format', 'text', ...extra];
  }
  if (config.tool === 'dsh') return ['--profile', 'headless', ...extra, '-'];
  return ['exec', ...extra, '-'];
}

export class CliProvider {
  private readonly spawnImpl: SpawnLike;

  constructor(private readonly deps: CliProviderDeps = {}) {
    this.spawnImpl =
      deps.spawn ??
      ((command, args, options) => nodeSpawn(command, args, options));
  }

  private runProcess(
    { binary, command = binary, entry, env }: { binary: string; command?: string; entry?: string; env: NodeJS.ProcessEnv },
    args: string[],
    stdinText: string | null,
    timeoutMs: number,
    externalSignal?: AbortSignal
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve, reject) => {
      if (externalSignal?.aborted) {
        reject(new AppError(ERROR_CODES.AI_GENERATION_FAILED, 'CLI 调用已取消'));
        return;
      }

      let child: ChildProcess;
      try {
        child = this.spawnImpl(command, entry ? [entry, ...args] : args, {
          shell: false,
          env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (error) {
        reject(launchError(binary, error, true));
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let exited = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      const clearKillTimer = () => {
        exited = true;
        if (killTimer) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
      };

      child.once('exit', clearKillTimer);
      child.once('close', clearKillTimer);
      child.once('error', clearKillTimer);

      const terminateChild = () => {
        if (exited || killTimer) return;
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore kill errors.
        }
        killTimer = setTimeout(() => {
          killTimer = undefined;
          if (exited) return;
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore force-kill errors.
          }
        }, 2_000);
        killTimer.unref?.();
      };

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        if (externalSignal && onAbort) {
          externalSignal.removeEventListener('abort', onAbort);
        }
        cb();
      };

      const timeoutTimer = setTimeout(() => {
        terminateChild();
        finish(() => {
          reject(
            new AppError(
              ERROR_CODES.AI_GENERATION_FAILED,
              `CLI 执行超时（>${timeoutMs}ms）`
            )
          );
        });
      }, timeoutMs);

      const onAbort = externalSignal
        ? () => {
            terminateChild();
            finish(() => {
              reject(new AppError(ERROR_CODES.AI_GENERATION_FAILED, 'CLI 调用已取消'));
            });
          }
        : undefined;

      if (externalSignal && onAbort) {
        externalSignal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout?.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        stdoutBytes += buf.byteLength;
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          terminateChild();
          finish(() => {
            reject(
              new AppError(
                ERROR_CODES.RESPONSE_TOO_LARGE,
                `CLI 输出超过大小限制（>${MAX_STDOUT_BYTES} 字节）`
              )
            );
          });
          return;
        }
        stdoutChunks.push(buf);
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stderrBytes < MAX_STDERR_BYTES) {
          stderrBytes += buf.byteLength;
          stderrChunks.push(buf);
        }
      });

      child.on('error', (error) => {
        finish(() => {
          reject(launchError(binary, error, false));
        });
      });

      child.on('close', (exitCode) => {
        finish(() => {
          resolve({
            stdout: Buffer.concat(stdoutChunks).toString('utf8'),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
            exitCode
          });
        });
      });

      // Deliver prompt via stdin only (never argv) to prevent injection and Windows 32KB command limits.
      if (child.stdin) {
        child.stdin.on('error', () => {
          // Ignore EPIPE when child exits early; close handler reports the exit status.
        });
        if (stdinText !== null) {
          child.stdin.write(stdinText, 'utf8');
        }
        child.stdin.end();
      }
    });
  }

  async generate(
    request: AiGenerateRequest,
    config: AiConfig['cli']
  ): Promise<AiGenerateResponse> {
    const launch = resolveLaunch(configuredBinary(config, this.deps), this.deps);
    const args = buildCliArgs(config);
    const rawTimeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, rawTimeout));
    const combinedPrompt = [
      request.systemPrompt.trim(),
      '---',
      request.userPrompt
    ].filter(Boolean).join('\n\n');

    const { stdout, stderr, exitCode } = await this.runProcess(
      launch,
      args,
      combinedPrompt,
      timeoutMs,
      request.signal
    );

    if (exitCode !== 0) {
      const detail = sanitizeSensitiveText((stderr || stdout || '').trim().slice(0, 400));
      throw new AppError(
        ERROR_CODES.AI_GENERATION_FAILED,
        `CLI ${config.tool} 退出异常（code=${String(exitCode)}）：${detail || '无错误详情'}`
      );
    }

    const content = stdout.trim();
    if (!content) {
      throw new AppError(ERROR_CODES.AI_GENERATION_FAILED, `CLI ${config.tool} 返回了空内容`);
    }

    return {
      content,
      provider: 'cli',
      model: `${config.tool}-cli`
    };
  }

  async testConnection(
    config: AiConfig['cli'],
    signal?: AbortSignal
  ): Promise<AiProviderTestResult> {
    try {
      const launch = resolveLaunch(configuredBinary(config, this.deps), this.deps);
      const { stdout, stderr, exitCode } = await this.runProcess(
        launch,
        ['--version'],
        null,
        TEST_TIMEOUT_MS,
        signal
      );
      if (exitCode !== 0) {
        return {
          ok: false,
          provider: 'cli',
          message: `CLI ${config.tool} 不可用：${sanitizeSensitiveText((stderr || stdout).trim().slice(0, 200))}`
        };
      }
      const { binary } = launch;
      const version = sanitizeSensitiveText((stdout || stderr).trim().split('\n')[0] || 'unknown');
      return {
        ok: true,
        provider: 'cli',
        model: `${config.tool}-cli`,
        message: `CLI ${config.tool} 可用（${version}） · ${binary}`,
        details: { binary, version }
      };
    } catch (error) {
      return {
        ok: false,
        provider: 'cli',
        message: formatSafeError(error)
      };
    }
  }
}
