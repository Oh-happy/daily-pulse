import { expect, it, vi } from 'vitest';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { registerSettingsIpcHandlers } from '@main/ipc/settings.ipc';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>());
vi.mock('@main/ipc/index', () => ({
  trackRegisteredChannel: (key: string) => key,
  wrapIpc: (key: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(key, handler)
}));

it('saves dsh through settings IPC and rejects invalid tools and paths before saving', async () => {
  const setSection = vi.fn((_key, value) => value);
  registerSettingsIpcHandlers({
    settingsRepo: { getSection: () => DEFAULT_APP_SETTINGS['ai.config'], setSection }
  } as never);
  const update = handlers.get(IPC_CHANNELS.SETTINGS_UPDATE_SECTION)!;
  const save = (tool: string, binaryPath: string) =>
    update({}, 'ai.config', { activeProvider: 'cli', cli: { tool, binaryPath } });
  const binaryPath = process.platform === 'win32' ? 'C:\\opt\\bin\\dsh.CMD' : '/opt/bin/dsh.CMD';
  await save('DSH', binaryPath);
  expect(setSection).toHaveBeenCalledWith('ai.config', expect.objectContaining({
    cli: expect.objectContaining({ tool: 'dsh', binaryPath })
  }));
  await expect(save('bash', '/bin/dsh')).rejects.toThrow();
  await expect(save('dsh', '/bin/bash')).rejects.toThrow();
  await expect(save('dsh', './dsh')).rejects.toThrow();
  expect(setSection).toHaveBeenCalledTimes(1);
});

it('clears whitespace paths and blocks unsafe paths and reserved options before saving', async () => {
  const base = DEFAULT_APP_SETTINGS['ai.config'];
  const setSection = vi.fn((_key, value) => value);
  registerSettingsIpcHandlers({
    settingsRepo: {
      getSection: () => ({ ...base, cli: { ...base.cli, binaryPath: 'dsh' } }), setSection
    }
  } as never);
  const update = handlers.get(IPC_CHANNELS.SETTINGS_UPDATE_SECTION)!;
  const save = (cli: unknown) => update({}, 'ai.config', { cli });
  await save({ binaryPath: ' \t ', extraArgs: ['--model', 'test'] });
  expect(setSection.mock.calls[0][1].cli).not.toHaveProperty('binaryPath');
  for (const binaryPath of ['//server/share/dsh', '\\\\server\\share\\dsh', 'dsh.bat']) {
    await expect(save({ binaryPath })).rejects.toThrow();
  }
  for (const arg of ['--', '--=x', '--profile', ' --profile=other ']) {
    await expect(save({ extraArgs: [arg] })).rejects.toThrow(/extraArgs/);
  }
  expect(setSection).toHaveBeenCalledTimes(1);
});
