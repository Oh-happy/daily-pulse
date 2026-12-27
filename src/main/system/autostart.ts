import { app } from 'electron';
import { DEFAULT_APP_SETTINGS } from '@shared/constants/defaults';
import { AppError, ERROR_CODES, formatSafeError, type AutoStartStatus } from '@shared/types';
import type { SettingsRepository } from '../storage';

const SUPPORTED_PLATFORMS = new Set<NodeJS.Platform>(['darwin', 'win32']);

export const HIDDEN_STARTUP_ARG = '--hidden';

export function isHiddenStartup(
  argv: readonly string[] = process.argv,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (argv.includes(HIDDEN_STARTUP_ARG)) {
    return true;
  }
  if (platform === 'darwin') {
    try {
      return Boolean(app.getLoginItemSettings().wasOpenedAsHidden);
    } catch {
      return false;
    }
  }
  return false;
}

export class AutoStartManager {
  private readonly settingsRepo: SettingsRepository;
  private readonly platform: NodeJS.Platform;

  constructor(settingsRepo: SettingsRepository, platform: NodeJS.Platform = process.platform) {
    this.settingsRepo = settingsRepo;
    this.platform = platform;
  }

  private getWindowsExecutablePath(): string | undefined {
    if (this.platform !== 'win32') {
      return undefined;
    }
    const portableExecutable = process.env.PORTABLE_EXECUTABLE_FILE?.trim();
    return portableExecutable ? portableExecutable : undefined;
  }

  private readOsOpenAtLogin(): boolean {
    if (this.platform === 'win32') {
      const portablePath = this.getWindowsExecutablePath();
      const hiddenOptions: Electron.LoginItemSettingsOptions = {
        args: [HIDDEN_STARTUP_ARG],
        ...(portablePath ? { path: portablePath } : {})
      };
      if (app.getLoginItemSettings(hiddenOptions).openAtLogin) {
        return true;
      }
      const fallbackSettings = portablePath
        ? app.getLoginItemSettings({ path: portablePath })
        : app.getLoginItemSettings();
      return Boolean(fallbackSettings.openAtLogin);
    }
    return Boolean(app.getLoginItemSettings().openAtLogin);
  }

  getStatus(): AutoStartStatus {
    const supported = SUPPORTED_PLATFORMS.has(this.platform);
    const isPackaged = app.isPackaged;
    const configured = Boolean(
      this.settingsRepo.getSection('system.config', DEFAULT_APP_SETTINGS['system.config']).autoStart
    );

    if (!supported) {
      return {
        enabled: configured,
        supported: false,
        isPackaged,
        appliedToOs: false,
        reason: `当前平台（${this.platform}）暂不支持系统开机自启。`
      };
    }

    if (!isPackaged) {
      return {
        enabled: configured,
        supported: true,
        isPackaged: false,
        appliedToOs: false,
        reason: '开发模式下仅记录自启偏好，打包安装后会自动写入系统启动项。'
      };
    }

    try {
      return {
        enabled: this.readOsOpenAtLogin(),
        supported: true,
        isPackaged: true,
        appliedToOs: true
      };
    } catch (error) {
      return {
        enabled: configured,
        supported: true,
        isPackaged: true,
        appliedToOs: false,
        reason: `读取系统开机自启状态失败：${formatSafeError(error)}`
      };
    }
  }

  async setEnabled(enabled: boolean): Promise<AutoStartStatus> {
    if (typeof enabled !== 'boolean') {
      throw new AppError(ERROR_CODES.INVALID_INPUT, 'autoStart 参数必须为布尔值。');
    }

    const current = this.settingsRepo.getSection(
      'system.config',
      DEFAULT_APP_SETTINGS['system.config']
    );
    await this.settingsRepo.setSection('system.config', {
      ...current,
      autoStart: enabled
    });

    return this.applyOsSetting(enabled);
  }

  applyOsSetting(enabled: boolean): AutoStartStatus {
    const supported = SUPPORTED_PLATFORMS.has(this.platform);
    const isPackaged = app.isPackaged;

    if (!supported) {
      return {
        enabled,
        supported: false,
        isPackaged,
        appliedToOs: false,
        reason: `当前平台（${this.platform}）暂不支持系统开机自启。`
      };
    }

    if (!isPackaged) {
      return {
        enabled,
        supported: true,
        isPackaged: false,
        appliedToOs: false,
        reason: '开发模式下仅记录自启偏好，打包安装后会自动写入系统启动项。'
      };
    }

    try {
      if (this.platform === 'win32') {
        const portablePath = this.getWindowsExecutablePath();
        app.setLoginItemSettings({
          openAtLogin: enabled,
          openAsHidden: true,
          args: [HIDDEN_STARTUP_ARG],
          ...(portablePath ? { path: portablePath } : {})
        });
      } else {
        app.setLoginItemSettings({
          openAtLogin: enabled,
          openAsHidden: true
        });
      }

      return {
        enabled: this.readOsOpenAtLogin(),
        supported: true,
        isPackaged: true,
        appliedToOs: true
      };
    } catch (error) {
      return {
        enabled,
        supported: true,
        isPackaged: true,
        appliedToOs: false,
        reason: `设置系统开机自启失败：${formatSafeError(error)}`
      };
    }
  }
}
