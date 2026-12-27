import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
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
const ALLOWED_BINARY_NAME_RE = /^(?:claude|codex)(?:\.(?:exe|cmd))?$/i;

export type SpawnLike = (
  command: string,
  args: string[],
  options: { shell: false; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] }
) => ChildProcess;

export interface CliProviderDeps {
  spawn?: SpawnLike;
}

export function resolveCliBinary(config: AiConfig['cli']): string {
  const override = config.binaryPath?.trim();
  if (!override) {
    return config.tool;
  }
  if (override === 'claude' || override === 'codex') {
    return override;
  }
  if (!path.isAbsolute(override) || !ALLOWED_BINARY_NAME_RE.test(path.basename(override))) {
    throw new AppError(
      ERROR_CODES.INVALID_INPUT,
      `CLI 路径必须是 'claude'/'codex' 或指向 claude/codex 可执行文件的绝对路径`
    );
  }
  return override;
}

export function buildCliArgs(config: AiConfig['cli']): string[] {
  const extra = (config.extraArgs ?? []).filter(
    (arg) => typeof arg === 'string' && arg.length > 0 && !arg.includes('\0')
  );
  if (config.tool === 'claude') {
    return ['-p', '--output-format', 'text', ...extra];
  }
  return ['exec', ...extra, '-'];
}

export class CliProvider {
  private readonly spawnImpl: SpawnLike;

  constructor(deps: CliProviderDeps = {}) {
    this.spawnImpl =
      deps.spawn ??
      ((command, args, options) => nodeSpawn(command, args, options));
  }

  private runProcess(
    binary: string,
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
        child = this.spawnImpl(binary, args, {
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (error) {
        reject(
          new AppError(
            ERROR_CODES.AI_PROVIDER_UNAVAILABLE,
            `无法启动 CLI 工具 ${binary}：${formatSafeError(error)}`
          )
        );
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
          const code = (error as NodeJS.ErrnoException)?.code;
          reject(
            new AppError(
              code === 'ENOENT'
                ? ERROR_CODES.AI_PROVIDER_UNAVAILABLE
                : ERROR_CODES.AI_GENERATION_FAILED,
              `CLI 执行失败（${binary}）：${formatSafeError(error)}`
            )
          );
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
    const binary = resolveCliBinary(config);
    const args = buildCliArgs(config);
    const rawTimeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, rawTimeout));
    const combinedPrompt = [
      request.systemPrompt.trim(),
      '---',
      request.userPrompt
    ].filter(Boolean).join('\n\n');

    const { stdout, stderr, exitCode } = await this.runProcess(
      binary,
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
      const binary = resolveCliBinary(config);
      const { stdout, stderr, exitCode } = await this.runProcess(
        binary,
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
      const version = sanitizeSensitiveText((stdout || stderr).trim().split('\n')[0] || 'unknown');
      return {
        ok: true,
        provider: 'cli',
        model: `${config.tool}-cli`,
        message: `CLI ${config.tool} 可用（${version}）`,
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
