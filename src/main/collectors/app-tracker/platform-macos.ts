import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ActiveWindowSample, DiscoveredApp } from '@shared/types/app-tracker';
import { runFile } from '../registry';

const front = `tell application "System Events"
  set p to first application process whose frontmost is true
  set t to ""
  try
    set t to name of front window of p
  end try
  return (name of p) & tab & (bundle identifier of p) & tab & t
end tell`;
const permissionProbe = `tell application "System Events"
  set p to first application process whose frontmost is true
  return count of windows of p
end tell`;
const running = `tell application "System Events"
  set rows to ""
  repeat with p in (application processes whose background only is false)
    try
      set rows to rows & (name of p) & tab & (bundle identifier of p) & linefeed
    end try
  end repeat
  return rows
end tell`;

export function mergeApps(apps: DiscoveredApp[]) {
  const map = new Map<string, DiscoveredApp>();
  for (const app of apps) {
    const appId = app.appId.trim().toLowerCase();
    if (!appId) continue;
    const old = map.get(appId);
    map.set(appId, { ...old, ...app, appId, source: old && old.source !== app.source ? 'both' : app.source });
  }
  return [...map.values()].sort((a,b) => a.appName.localeCompare(b.appName));
}

function parse(line: string) {
  const [appName, bundle, ...title] = line.replace(/\r?\n$/, '').split('\t');
  if (!appName) throw new Error('未获取到前台应用');
  return { appName, appId: (bundle && bundle !== 'missing value' ? bundle : appName).toLowerCase(),
    windowTitle: title.join('\t') };
}

export class MacOSPlatform {
  constructor(private run = runFile, private list: (root: string) => Promise<string[]> = root => readdir(root)) {}

  async sample(signal?: AbortSignal): Promise<ActiveWindowSample> {
    const output = await this.run('osascript', ['-e', front], 3000, signal);
    return { ...parse(output), sampledAt: new Date().toISOString() };
  }

  async checkPermission() {
    try {
      await this.run('osascript', ['-e', permissionProbe], 3000);
      return { granted: true, needsAccessibility: false };
    } catch (error) {
      if (/-1719|-25211|-1743|not allowed assistive access/i.test(String(error)))
        return { granted: false, needsAccessibility: true,
          guide: '请在 系统设置 -> 隐私与安全 -> 系统与 App 保护覆盖（旧版 macOS：隐私与安全性 -> 辅助功能）中勾选 DailyPulse' };
      return { granted: false, needsAccessibility: false, guide: '请检查系统自动化权限' };
    }
  }

  async scanApps() {
    const apps: DiscoveredApp[] = [];
    const output = await this.run('osascript', ['-e', running], 3000).catch(() => '');
    for (const line of output.split(/\r?\n/).filter(Boolean)) {
      if (!line.includes('\t')) continue;
      try {
        const {appId, appName} = parse(line);
        apps.push({ appId, appName, source: 'running' });
      } catch { continue; }
    }
    for (const root of ['/Applications', join(homedir(), 'Applications')]) {
      const paths = (await this.list(root).catch(() => [] as string[])).filter(p => p.endsWith('.app'));
      while (paths.length) {
        await Promise.all(paths.splice(0, 6).map(async file => {
          const executablePath = join(root, file);
          const name = file.slice(0, -4);
          const info = await this.run('plutil', ['-convert','json','-o','-', join(executablePath,'Contents','Info.plist')], 3000)
            .then(text => JSON.parse(text)).catch(() => ({}));
          apps.push({ appId: String(info.CFBundleIdentifier || name),
            appName: String(info.CFBundleDisplayName || info.CFBundleName || name), executablePath, source: 'installed' });
        }));
      }
    }
    return mergeApps(apps);
  }
}
