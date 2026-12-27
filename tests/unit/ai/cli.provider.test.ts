import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@shared/types';
import { CliProvider, buildCliArgs, resolveCliBinary } from '@main/ai';

function createFakeChild() {
  const proc = new EventEmitter() as ChildProcess & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = vi.fn();
  return proc;
}

describe('CliProvider', () => {
  it('passes prompts via stdin with shell:false and never via argv', async () => {
    const longPrompt = `包含 $(whoami) 与引号 "test"\n${'内容'.repeat(2000)}`;
    let receivedStdin = '';
    let capturedArgs: string[] = [];
    let capturedOptions: { shell: false; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] } | undefined;

    const provider = new CliProvider({
      spawn: (command, args, options) => {
        capturedArgs = args;
        capturedOptions = options;
        const child = createFakeChild();
        child.stdin.on('data', (chunk) => {
          receivedStdin += chunk.toString('utf8');
        });
        child.stdin.on('end', () => {
          child.stdout.write(`ok from ${command}`);
          child.stdout.end();
          child.emit('close', 0);
        });
        return child;
      }
    });

    const claudeRes = await provider.generate(
      { systemPrompt: '系统指令', userPrompt: longPrompt },
      { tool: 'claude', timeoutMs: 30_000 }
    );
    expect(claudeRes.content).toBe('ok from claude');
    expect(capturedOptions?.shell).toBe(false);
    expect(capturedArgs).toEqual(['-p', '--output-format', 'text']);
    expect(capturedArgs.join(' ')).not.toContain('$(whoami)');
    expect(receivedStdin).toContain('系统指令');
    expect(receivedStdin).toContain('$(whoami)');

    receivedStdin = '';
    const codexRes = await provider.generate(
      { systemPrompt: 'sys', userPrompt: 'hello' },
      { tool: 'codex', timeoutMs: 30_000 }
    );
    expect(codexRes.content).toBe('ok from codex');
    expect(capturedArgs).toEqual(['exec', '-']);
    expect(receivedStdin).toContain('hello');
  });

  it('kills hung CLI processes on timeout and validates binaryPath', async () => {
    vi.useFakeTimers();
    try {
      const child = createFakeChild();
      const provider = new CliProvider({
        spawn: () => child
      });

      const promise = provider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { tool: 'claude', timeoutMs: 5_000 }
      );

      vi.advanceTimersByTime(5_100);
      await expect(promise).rejects.toMatchObject({ code: ERROR_CODES.AI_GENERATION_FAILED });
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');

      vi.advanceTimersByTime(2_000);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');

      // When child exits promptly after SIGTERM, SIGKILL must not be sent.
      const responsiveChild = createFakeChild();
      const responsiveProvider = new CliProvider({ spawn: () => responsiveChild });
      const responsivePromise = responsiveProvider.generate(
        { systemPrompt: 's', userPrompt: 'u' },
        { tool: 'claude', timeoutMs: 5_000 }
      );
      vi.advanceTimersByTime(5_100);
      await expect(responsivePromise).rejects.toMatchObject({ code: ERROR_CODES.AI_GENERATION_FAILED });
      expect(responsiveChild.kill).toHaveBeenCalledWith('SIGTERM');
      responsiveChild.emit('close', 143);
      vi.advanceTimersByTime(2_000);
      expect(responsiveChild.kill).not.toHaveBeenCalledWith('SIGKILL');
    } finally {
      vi.useRealTimers();
    }

    expect(
      buildCliArgs({ tool: 'codex', extraArgs: ['--model', 'o3'], timeoutMs: 10_000 })
    ).toEqual(['exec', '--model', 'o3', '-']);

    expect(() =>
      resolveCliBinary({ tool: 'claude', binaryPath: '/bin/sh', timeoutMs: 10_000 })
    ).toThrowError(expect.objectContaining({ code: ERROR_CODES.INVALID_INPUT }));
    expect(resolveCliBinary({ tool: 'claude', binaryPath: '/usr/local/bin/claude', timeoutMs: 10_000 })).toBe(
      '/usr/local/bin/claude'
    );
  });
});
