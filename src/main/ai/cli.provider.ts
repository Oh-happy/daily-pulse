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
  type AiModelOption,
  isReasoningEffort,
  CLAUDE_REASONING_EFFORTS,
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
  options: { shell: false; env: NodeJS.ProcessEnv; cwd?: string; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] }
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

/** A single CLI argument, not an option or a shell fragment. Claude model suffixes such as [1m] are supported. */
export function validateCliModel(value: unknown): string {
  if (typeof value !== 'string') throw new AppError(ERROR_CODES.INVALID_INPUT, 'CLI 模型 ID 必须为字符串');
  const model = value.trim();
  if (model.length > 256 || /[\x00-\x1f\x7f]/.test(value) ||
      (model && !/^[a-zA-Z0-9][a-zA-Z0-9._/:@+\-]*(?:\[[a-zA-Z0-9]+\])?$/.test(model))) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CLI 模型 ID 格式无效');
  }
  return model;
}

export function parseMagpieClaudeModels(stdout: string): AiModelOption[] {
  const options = new Map<string, AiModelOption>();
  // Stable table layout from the documented read-only "magpie models claude".
  for (const line of stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/)) {
    const row = line.match(/^  (\S+\/\S+)\s{2,}(.+?)\s*$/);
    if (!row) continue;
    let id: string;
    try { id = validateCliModel(row[1]); } catch { continue; }
    if (!id) continue;
    const columns = row[2].split(/\s{2,}/);
    const name = columns[0] || id;
    const levels = columns.at(-1)?.split('/').filter(isReasoningEffort)
      .filter(level => CLAUDE_REASONING_EFFORTS.includes(level));
    options.set(id, { id, name, provider: 'cli', ...(columns.length > 1 && levels?.length ? {reasoningEfforts: [...new Set(levels)]} : {}) });
  }
  return [...options.values()];
}

export function buildCliArgs(config: AiConfig['cli']): string[] {
  const supplied = config.extraArgs ?? [];
  if (!supplied.every(safeCliArg)) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CLI 参数无效，禁止 -- 和 --profile');
  }
  const extra = supplied.filter(Boolean);
  const model = config.model === undefined ? '' : validateCliModel(config.model);
  if (model && config.tool === 'dsh') {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'DSH 暂不支持独立配置模型 ID，请使用其本机默认配置');
  }
  if (model && extra.some(a => /^--model(?:=|$)|^-m(?:=|$|[^-])/i.test(a.trim()))) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CLI 模型与额外参数中的 --model/-m 冲突，请保留一种方式');
  }
  const effort = config.reasoningEffort;
  if (effort && (config.tool !== 'claude' || !model || !CLAUDE_REASONING_EFFORTS.includes(effort))) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, '推理强度仅支持已选择模型的 Claude Code CLI 档案');
  }
  if (effort && extra.some(a => /^--effort(?:=|$)/i.test(a.trim()))) {
    throw new AppError(ERROR_CODES.INVALID_INPUT, 'CLI 推理强度与额外参数中的 --effort 冲突');
  }
  if (config.tool === 'claude') {
    return ['-p', '--output-format', 'text', ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), ...extra];
  }
  if (config.tool === 'dsh') return ['--profile', 'headless', ...extra, '-'];
  return ['exec', ...(model ? ['-m', model] : []), ...extra, '-'];
}

const REPORT_RESTRICTED_FLAGS = [
  '--safe-mode', '--restricted', '--tools', '', '--strict-mcp-config',
  '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--settings', '{}',
  '--disable-slash-commands', '--no-session-persistence', '--no-chrome',
  '--permission-mode', 'dontAsk', '--permission-prompts', 'none'
];

/** Keep authenticated routing, not arbitrary env injected by Claude settings/plugins.
 * Ordinary CLI calls retain their existing configuration. */
function reportCliEnv(env: NodeJS.ProcessEnv, deps: CliProviderDeps): NodeJS.ProcessEnv {
  const safe = { ...env };
  const transportKeys = /^(ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|DEFAULT_(?:HAIKU|OPUS|SONNET)_MODEL|SMALL_FAST_MODEL))$/;
  for (const key of Object.keys(safe)) {
    if (/^CLAUDE_CODE_|^NODE_OPTIONS$|^ENABLE_TOOL_SEARCH$|^MCP_/i.test(key)) delete safe[key];
  }
  const home = deps.home ?? env.USERPROFILE ?? env.HOME ?? os.homedir();
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude');
  try {
    const file = path.join(configDir, 'settings.json');
    if (fs.statSync(file).size <= 1024 * 1024) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { env?: Record<string, unknown> };
      for (const [key, value] of Object.entries(raw.env ?? {})) {
        if (transportKeys.test(key) && typeof value === 'string' && safe[key] === undefined) safe[key] = value;
      }
    }
  } catch { /* OAuth/native authentication or inherited API environment may still work. */ }
  return safe;
}

function assertNoManagedClaudeHooks(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  // Claude help documents that admin-managed hooks survive safe mode. Refuse
  // managed file-based installations rather than exposing selected materials.
  const root = platform === 'darwin' ? '/Library/Application Support/ClaudeCode'
    : platform === 'win32' ? path.win32.join(env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode')
      : '/etc/claude-code';
  if (Object.keys(env).some(key => /^CLAUDE_CODE_MANAGED/i.test(key)) ||
      ['managed-settings.json', 'managed-settings.d', 'managed-mcp.json'].some(part => fs.existsSync(path.join(root, part))))
    throw new AppError(ERROR_CODES.INVALID_INPUT, '当前 Claude Code 存在组织管理配置，无法确认禁用外部工具。请为汇报选择纯模型 API。');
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
    externalSignal?: AbortSignal,
    cwd?: string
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
          ...(cwd && { cwd }),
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

  /** Read-only: does not run Claude or any model, and never changes Magpie's selected agent/model. */
  async listClaudeModels(signal?: AbortSignal, configuredPath?: string): Promise<AiModelOption[]> {
    // Shared with the AI-session collector, so non-PATH installations can be discovered too.
    const name = configuredPath?.trim() || 'magpie';
    const windows = (this.deps.platform ?? process.platform) === 'win32';
    const paths = windows ? path.win32 : path.posix;
    if (name !== 'magpie' && (!localAbsolute(name, windows) || !/^magpie(?:\.exe)?$/i.test(paths.basename(name)))) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'Magpie 路径必须是 magpie 或其本机绝对路径');
    }
    const launch = resolveLaunch(name, this.deps);
    const { stdout, exitCode } = await this.runProcess(launch, ['models', 'claude'], null, TEST_TIMEOUT_MS, signal);
    const models = exitCode === 0 ? parseMagpieClaudeModels(stdout) : [];
    if (!models.length) throw new AppError(
      ERROR_CODES.AI_PROVIDER_UNAVAILABLE, '未获取到 Magpie 为 Claude Code 暴露的模型；可手动填写模型 ID'
    );
    return models;
  }

  async generate(
    request: AiGenerateRequest,
    config: AiConfig['cli'],
    magpieBinaryPath?: string
  ): Promise<AiGenerateResponse> {
    const guarded = Boolean(request.beforeSend);
    if (guarded && (config.tool !== 'claude' || config.extraArgs?.some(arg => Boolean(arg.trim())))) {
      throw new AppError(ERROR_CODES.INVALID_INPUT,
        '受授权约束的汇报只支持已验证的 Claude Code 无工具模式或纯模型 API。请移除 Claude 的额外参数并重新确认。');
    }
    const original = resolveLaunch(configuredBinary(config, this.deps), this.deps);
    const split = request.captureSplit && !guarded && config.tool === 'claude' && !config.extraArgs?.some(arg => arg.trim());
    const wiki = request.wikiJson && !guarded && config.tool === 'claude';
    if (wiki && config.extraArgs?.some(arg => arg.trim())) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'Wiki 无工具模式需要不含额外参数的 Claude Code 档案。');
    }
    const launch = guarded || split || wiki ? { ...original, env: reportCliEnv(original.env, this.deps) } : original;
    const levels = config.reasoningEffort ? (await this.listClaudeModels(request.signal, magpieBinaryPath))
      .find(model => model.id === config.model?.trim())?.reasoningEfforts : undefined;
    if (config.reasoningEffort && !levels?.includes(config.reasoningEffort)) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '当前 Claude Code 模型目录未确认该推理强度，请刷新模型列表。');
    }
    const args = buildCliArgs(split && levels?.includes('low') ? { ...config, reasoningEffort: 'low' } : config);
    if (split || wiki) {
      if (launch.env.ANTHROPIC_API_KEY || launch.env.ANTHROPIC_AUTH_TOKEN) args.push('--bare');
      args.push('--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--disable-slash-commands', '--no-session-persistence', '--system-prompt', wiki ? request.systemPrompt : '仅提取结构化数据，按输入要求输出 JSON。');
      launch.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(request.maxTokens ?? 1400);
      if (split) launch.env.MAX_THINKING_TOKENS = '0';
    }
    // Wiki requests can otherwise wait through multiple gateway retry cycles.
    const configuredTimeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const rawTimeout = wiki ? Math.min(configuredTimeout, 55_000) : configuredTimeout;
    const timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, rawTimeout));
    const combinedPrompt = [
      request.systemPrompt.trim(),
      '---',
      request.userPrompt
    ].filter(Boolean).join('\n\n');

    let cwd: string | undefined;
    let result: Awaited<ReturnType<CliProvider['runProcess']>>;
    try {
      if (guarded) {
        assertNoManagedClaudeHooks(original.env, this.deps.platform ?? process.platform);
        cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-report-cli-'));
        // Probe only the installed CLI's help, never perform a model call or pass
        // selected materials in this phase. Unknown flag sets are not safe.
        const help = await this.runProcess(launch, ['--help'], null, TEST_TIMEOUT_MS, request.signal, cwd)
          .catch(() => { throw new AppError(ERROR_CODES.INVALID_INPUT, '无法确认 Claude Code 支持无工具模式，请更新后重新确认。'); });
        if (help.exitCode !== 0 || REPORT_RESTRICTED_FLAGS.filter(flag => flag.startsWith('--')).some(flag =>
          !help.stdout.includes(flag)))
          throw new AppError(ERROR_CODES.INVALID_INPUT, 'Claude Code 未提供完整的无工具汇报模式，请更新后重新确认。');
        args.push(...REPORT_RESTRICTED_FLAGS);
      }
      request.beforeSend?.();
      if (wiki) cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pulse-wiki-cli-'));
      result = await this.runProcess(launch, args, wiki ? request.userPrompt : combinedPrompt, timeoutMs, request.signal, cwd);
    } finally {
      if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
    }
    const { stdout, stderr, exitCode } = result;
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
      model: config.model?.trim() || `${config.tool}-cli`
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
        model: config.model?.trim() || `${config.tool}-cli`,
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
