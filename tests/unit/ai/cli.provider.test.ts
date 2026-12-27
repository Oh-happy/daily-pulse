import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
      platform: 'linux',
      isExecutable: () => false,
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

    receivedStdin = '';
    await provider.generate(
      { systemPrompt: 'sys', userPrompt: longPrompt },
      { tool: 'dsh', timeoutMs: 30_000, extraArgs: ['--model', 'test'] }
    );
    expect(capturedArgs).toEqual(['--profile', 'headless', '--model', 'test', '-']);
    expect(receivedStdin).toContain(longPrompt);
    expect(buildCliArgs({ tool: 'claude', extraArgs: ['--verbose'], timeoutMs: 5000 }))
      .toEqual(['-p', '--output-format', 'text', '--verbose']);
  });

  it('kills hung CLI processes on timeout and validates binaryPath', async () => {
    vi.useFakeTimers();
    try {
      const child = createFakeChild();
      const provider = new CliProvider({
        platform: 'linux',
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
      const responsiveProvider = new CliProvider({ platform: 'linux', spawn: () => responsiveChild });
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
    expect(resolveCliBinary({ tool: 'claude', binaryPath: '/usr/local/bin/claude', timeoutMs: 10_000 }, { platform: 'linux' })).toBe(
      '/usr/local/bin/claude'
    );
  });
});

describe('CLI discovery', () => {
  const config = { tool: 'dsh', timeoutMs: 5000 } as const;
  const options = {
    platform: 'darwin' as const,
    env: { PATH: '.:/usr/bin::relative' },
    home: '/home/test',
    readVersions: () => ['v20.9.0', 'v20.10.0', 'v18.0.0', 'default']
  };

  it.each(['./dsh', 'bin/dsh', '/tmp/sh', '/tmp/dsh.js', '/tmp/dsh/', '/a\0/dsh', 'dsh;id'])(
    'rejects %s', binaryPath => {
      expect(() => resolveCliBinary({ ...config, binaryPath }, options)).toThrow();
    }
  );

  it.each(['/tmp/DSH.CmD', '/tmp/Claude.EXE', '/tmp/codex', '/tmp/dsh'])(
    'uses explicit %s without checking alternative executables', binaryPath => {
      const isExecutable = vi.fn(() => true);
      const readVersions = vi.fn(() => []);
      expect(resolveCliBinary({ ...config, binaryPath }, { ...options, isExecutable, readVersions })).toBe(binaryPath);
      expect(readVersions).not.toHaveBeenCalled();
      expect(isExecutable).not.toHaveBeenCalled();
    }
  );

  it('prefers PATH, local, Homebrew and then newest nvm, ignoring relative entries', () => {
    const files = [
      '/usr/bin/dsh', '/home/test/.local/bin/dsh', '/opt/homebrew/bin/dsh',
      '/home/test/.nvm/versions/node/v20.10.0/bin/dsh',
      '/home/test/.nvm/versions/node/v20.9.0/bin/dsh'
    ];
    const deps = { ...options, isExecutable: (file: string) => files.includes(file) };
    while (files.length) {
      expect(resolveCliBinary(config, deps)).toBe(files[0]);
      expect(resolveCliBinary({ ...config, binaryPath: 'dsh' }, deps)).toBe(files.shift());
    }
    expect(resolveCliBinary(config, deps)).toBe('dsh');
  });

  it('finds a Windows npm shim with a mixed case Path key', () => {
    const file = 'C:\\Roaming\\npm\\dsh.cmd';
    expect(resolveCliBinary(config, {
      platform: 'win32',
      env: { Path: 'C:\\System', APPDATA: 'C:\\Roaming' },
      isExecutable: name => name === file
    })).toBe(file);
  });

  it.skipIf(process.platform === 'win32')('runs env node with a merged child PATH and reports the resolved binary', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-cli-'));
    try {
      const bin = path.join(home, '.local/bin');
      const nodeBin = path.join(home, '.nvm/versions/node/v22.1.0/bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.mkdirSync(nodeBin, { recursive: true });
      fs.symlinkSync(process.execPath, path.join(nodeBin, 'node'));
      const binary = path.join(bin, 'dsh');
      fs.writeFileSync(binary, '#!/usr/bin/env node\nconsole.log(process.env.PATH)', { mode: 0o755 });
      fs.writeFileSync(path.join(home, 'dsh'), 'not executable', { mode: 0o644 });
      const env = { PATH: home + '::.:relative' };
      const provider = new CliProvider({ home, env });
      const result = await provider.testConnection(config);
      expect(result.ok).toBe(true);
      expect(result.details?.binary).toBe(binary);
      expect(result.message).toContain(binary);
      const output = await provider.generate({ systemPrompt: '', userPrompt: 'hello' }, config);
      const dirs = output.content.split(':');
      expect(dirs.slice(0, 2)).toEqual([home, bin]);
      expect(dirs).toContain(nodeBin);
      expect(dirs.every(dir => path.isAbsolute(dir))).toBe(true);
      expect(env.PATH).toBe(home + '::.:relative');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('explains ENOENT and suggests installation or switching to API', async () => {
    const provider = new CliProvider({
      isExecutable: () => false,
      spawn: () => {
        const child = createFakeChild();
        queueMicrotask(() => child.emit('error', Object.assign(new Error(), { code: 'ENOENT' })));
        return child;
      }
    });
    expect((await provider.testConnection(config)).message).toMatch(/未检测到.*dsh.*设置.*安装.*API/);
  });
});

describe('CLI launch boundaries', () => {
  const config = { tool: 'dsh', timeoutMs: 5000 } as const;
  const windows = { platform: 'win32' as const, home: 'C:\\Home' };
  const unsafe = [
    '\\\\server\\share', '//server/share', '\\\\?\\C:\\tools', '\\\\.\\device',
    '//?/C:/tools', '\\tools', '/tools', 'C:tools', 'relative'
  ];

  it.each(unsafe)('rejects Windows path %s before normalization', dir => {
    expect(() => resolveCliBinary({ ...config, binaryPath: dir + '\\dsh.exe' }, windows)).toThrow();
    const check = vi.fn(() => false);
    resolveCliBinary(config, {
      ...windows, env: { Path: ' "' + dir + '" ', APPDATA: dir, LOCALAPPDATA: dir }, isExecutable: check
    });
    expect(check.mock.calls).toEqual([['C:\\Home\\.local\\bin\\dsh.exe'], ['C:\\Home\\.local\\bin\\dsh.cmd']]);
  });

  it('trims quoted Windows PATH entries and ignores blank binaryPath', () => {
    expect(resolveCliBinary({ ...config, binaryPath: ' \t ' }, {
      ...windows, env: { Path: '  "C:\\Program Files\\CLI"  ;C:\\other' }, isExecutable: () => true
    })).toBe('C:\\Program Files\\CLI\\dsh.exe');
  });

  it.each([' ', 'relative', '//host/share', ' /safe '])('uses a safe HOME for %s', HOME => {
    const mock = vi.spyOn(os, 'homedir').mockReturnValue('/fallback');
    try {
      const home = HOME.trim() === '/safe' ? '/safe' : '/fallback';
      const readVersions = vi.fn(() => []);
      expect(resolveCliBinary(config, {
        platform: 'linux', env: { HOME, PATH: '//server/bin' }, readVersions, isExecutable: () => true
      })).toBe(home + '/.local/bin/dsh');
      expect(readVersions).toHaveBeenCalledWith(home + '/.nvm/versions/node');
      expect(() => resolveCliBinary({ ...config, binaryPath: '//server/dsh' }, { platform: 'linux' })).toThrow();
    } finally {
      mock.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('skips directories and files without execute bits', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-mode-'));
    try {
      fs.mkdirSync(path.join(home, 'dsh'));
      fs.mkdirSync(path.join(home, 'bin'));
      fs.writeFileSync(path.join(home, 'bin/dsh'), '', { mode: 0o644 });
      fs.writeFileSync(path.join(home, 'real'), '', { mode: 0o755 });
      fs.mkdirSync(path.join(home, 'ok'));
      fs.symlinkSync(path.join(home, 'real'), path.join(home, 'ok/dsh'));
      expect(resolveCliBinary(config, { home, env: { PATH: [home, home + '/bin', home + '/ok'].join(':') } }))
        .toBe(home + '/ok/dsh');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it.each(['--', '--profile', ' --profile=interactive ', '--=x'])('blocks reserved argument %s', arg => {
    expect(() => buildCliArgs({ ...config, extraArgs: [arg] })).toThrow(/--profile/);
  });

  const shim = 'C:\\npm\\dsh.cmd';
  const relative = 'node_modules\\@scope\\dsh\\bin\\dsh.js';
  const entry = 'C:\\npm\\' + relative;
  const script = [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start',
    'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\' + relative + '" %*'
  ].join('\r\n');

  function fixture() {
    const spawn = vi.fn(() => {
      const child = createFakeChild();
      queueMicrotask(() => {
        child.stdout.write('ok');
        child.emit('close', 0);
      });
      return child;
    });
    return {
      ...windows, spawn, env: { Path: '//remote/share;C:\\npm; "C:\\Node Bin" ' },
      isExecutable: (file: string) => file === shim || file.endsWith('\\node.exe'),
      isFile: (file: string) => file === shim || file === entry,
      realpath: (file: string) => file,
      readShim: () => script
    };
  }

  it.each(['C:\\npm\\node.exe', 'C:\\Node Bin\\node.exe'])('uses %s without shell for both calls', async node => {
    const deps = fixture();
    const provider = new CliProvider({
      ...deps, isExecutable: file => file === shim || file === node || file.startsWith('\\\\')
    });
    const test = await provider.testConnection({ ...config, binaryPath: shim });
    expect(test.details?.binary).toBe(shim);
    await provider.generate({ systemPrompt: '', userPrompt: 'hello' }, config);
    const opts = expect.objectContaining({ shell: false });
    expect(deps.spawn).toHaveBeenNthCalledWith(1, node, [entry, '--version'], opts);
    expect(deps.spawn).toHaveBeenNthCalledWith(2, node, [entry, '--profile', 'headless', '-'], opts);
  });

  it.each([
    script + '\r\ncalc.exe', script.replace('SETLOCAL', 'calc.exe'),
    script.replace(relative, 'node_modules\\..\\evil.js'),
    script.replace(relative, '..\\node_modules\\evil.js'),
    script.replace(relative, 'node_modules\\pkg\\evil.exe'),
    script.replace(relative, 'node_modules\\pkg\\evil.js:stream.js'),
    script.replace('%dp0%\\' + relative, 'D:\\evil.js'), 'node index.js %*'
  ])('does not launch malformed or malicious shim %#', async text => {
    const deps = fixture();
    const result = await new CliProvider({ ...deps, readShim: () => text, isFile: () => true }).testConnection(config);
    expect(result.message).toMatch(/标准 npm/);
    expect(deps.spawn).not.toHaveBeenCalled();
  });

  it.each([shim, entry, 'C:\\npm\\node_modules'])('rejects a junction or symlink escaping via %s', async link => {
    const deps = fixture();
    const provider = new CliProvider({
      ...deps, isFile: () => true,
      realpath: file => file === link ? 'C:\\npm\\node_modules-other\\evil.js' : file
    });
    await expect(provider.generate({ systemPrompt: '', userPrompt: 'x' }, config)).rejects.toThrow(/node_modules/);
    expect(deps.spawn).not.toHaveBeenCalled();
  });

  it('launches Windows exe directly and ignores a remote node target', async () => {
    const deps = fixture();
    const provider = new CliProvider({
      ...deps, realpath: file => file.endsWith('node.exe') ? '\\\\remote\\share\\node.exe' : file
    });
    expect((await provider.testConnection(config)).message).toMatch(/node\.exe/);
    expect(deps.spawn).not.toHaveBeenCalled();
    await provider.testConnection({ ...config, binaryPath: 'C:\\tools\\dsh.exe' });
    expect(deps.spawn).toHaveBeenCalledWith('C:\\tools\\dsh.exe', ['--version'], expect.objectContaining({ shell: false }));
  });

  it('reports missing node, missing entry, unsupported bat and unresolved Windows names', async () => {
    const deps = fixture();
    const provider = new CliProvider({ ...deps, isExecutable: file => file === shim });
    expect((await provider.testConnection(config)).message).toMatch(/node\.exe/);
    expect((await provider.testConnection({ ...config, binaryPath: 'C:\\npm\\dsh.BAT' })).message).toMatch(/\.bat/);
    const missing = new CliProvider({ ...deps, isFile: file => file === shim });
    expect((await missing.testConnection(config)).message).toMatch(/node_modules/);
    const absent = new CliProvider({ ...deps, isExecutable: () => false });
    expect((await absent.testConnection(config)).message).toMatch(/未检测到/);
    expect(deps.spawn).not.toHaveBeenCalled();
  });
});
