import fs from 'node:fs';
import path from 'node:path';
import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import { formatSafeError, type AutoStartStatus } from '@shared/types';

export interface TrayManagerDependencies {
  onOpenMainWindow: () => void;
  onOpenQuickNote: () => void;
  onPasteQuickNote?: () => void;
  onRunDailySummaryNow: () => Promise<unknown> | unknown;
  isAppTrackerEnabled?: () => boolean;
  isAppTrackerPaused: () => boolean;
  onToggleAppTrackerPaused: () => Promise<unknown> | unknown;
  getAutoStartStatus: () => AutoStartStatus;
  onSetAutoStart: (enabled: boolean) => Promise<unknown> | unknown;
  onQuit: () => void;
}

const FALLBACK_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAOElEQVR42mNgGAWjYBSMAhIwMDAw/P///z8DAwMDFB8/fvwfKMaABKCY0Q0g1wCymYFQgwAAGw0ZAY4mN5AAAAAASUVORK5CYII=';

export function resolveTrayIconPath(platform: NodeJS.Platform = process.platform): string | null {
  const filenames =
    platform === 'darwin'
      ? ['tray-iconTemplate.png']
      : platform === 'win32'
        ? ['tray.ico', 'tray-icon.png']
        : ['tray-icon.png'];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates: string[] = [];
  for (const filename of filenames) {
    if (resourcesPath) {
      candidates.push(path.join(resourcesPath, 'resources', filename));
      candidates.push(path.join(resourcesPath, filename));
    }
    candidates.push(path.resolve(__dirname, '../../resources', filename));
    candidates.push(path.resolve(process.cwd(), 'resources', filename));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function loadTrayImage(): NativeImage {
  const iconPath = resolveTrayIconPath(process.platform);
  const image = iconPath
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createFromDataURL(FALLBACK_ICON_DATA_URL);
  const effectiveImage = image.isEmpty()
    ? nativeImage.createFromDataURL(FALLBACK_ICON_DATA_URL)
    : image;
  if (process.platform === 'darwin') {
    effectiveImage.setTemplateImage(true);
  }
  return effectiveImage;
}

export class TrayManager {
  private readonly deps: TrayManagerDependencies;
  private tray: Tray | null = null;

  constructor(deps: TrayManagerDependencies) {
    this.deps = deps;
  }

  init(): Tray {
    if (this.tray && !this.tray.isDestroyed()) {
      this.refreshMenu();
      return this.tray;
    }

    const icon = loadTrayImage();
    const tray = new Tray(icon);
    tray.setToolTip('DailyPulse');

    if (process.platform === 'win32') {
      tray.on('click', () => {
        this.deps.onOpenMainWindow();
      });
    }

    this.tray = tray;
    this.refreshMenu();
    return tray;
  }

  refreshMenu(): void {
    if (!this.tray || this.tray.isDestroyed()) {
      return;
    }

    const trackerEnabled = this.deps.isAppTrackerEnabled?.() ?? true;
    const trackerPaused = this.deps.isAppTrackerPaused();
    const autoStartStatus = this.deps.getAutoStartStatus();

    const menu = Menu.buildFromTemplate([
      {
        label: '打开 DailyPulse 主界面',
        click: () => {
          this.deps.onOpenMainWindow();
        }
      },
      {
        label: '随手记（快速记录）',
        click: () => {
          this.deps.onOpenQuickNote();
        }
      },
      {
        type: 'separator'
      },
      ...(this.deps.onPasteQuickNote ? [{
        label: '粘贴并新建随手记',
        click: () => this.deps.onPasteQuickNote?.()
      }, { type: 'separator' as const }] : []),
      {
        label: '立即生成今日日报',
        click: () => {
          Promise.resolve(this.deps.onRunDailySummaryNow()).catch((error) => {
            console.error(
              '[TrayManager] Failed to trigger daily summary:',
              formatSafeError(error)
            );
          });
        }
      },
      {
        enabled: trackerEnabled,
        label: !trackerEnabled ? 'App 活动追踪未启用' : trackerPaused ? '恢复 App 活动追踪' : '暂停 App 活动追踪',
        click: () => {
          Promise.resolve(this.deps.onToggleAppTrackerPaused())
            .then(() => {
              this.refreshMenu();
            })
            .catch((error) => {
              console.error(
                '[TrayManager] Failed to toggle App tracker:',
                formatSafeError(error)
              );
            });
        }
      },
      {
        type: 'separator'
      },
      {
        label: '开机自启',
        type: 'checkbox',
        checked: autoStartStatus.enabled,
        enabled: autoStartStatus.supported,
        click: (menuItem) => {
          Promise.resolve(this.deps.onSetAutoStart(menuItem.checked))
            .then(() => {
              this.refreshMenu();
            })
            .catch((error) => {
              console.error(
                '[TrayManager] Failed to update autoStart setting:',
                formatSafeError(error)
              );
              this.refreshMenu();
            });
        }
      },
      {
        type: 'separator'
      },
      {
        label: '退出 DailyPulse',
        click: () => {
          this.deps.onQuit();
        }
      }
    ]);

    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    if (this.tray) {
      if (!this.tray.isDestroyed()) {
        this.tray.destroy();
      }
      this.tray = null;
    }
  }
}
