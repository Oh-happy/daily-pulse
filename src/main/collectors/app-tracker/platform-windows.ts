import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { ActiveWindowSample, DiscoveredApp } from '@shared/types/app-tracker';
import { runFile } from '../registry';
import { mergeApps } from './platform-macos';

const foreground = `$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Window {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder text, int length);
}
'@
while ($null -ne [Console]::ReadLine()) {
  try {
    $handle = [Window]::GetForegroundWindow()
    [int]$processId = 0
    [void][Window]::GetWindowThreadProcessId($handle,[ref]$processId)
    if ($handle -eq [IntPtr]::Zero -or $processId -le 0) { throw 'No window' }
    $p = [System.Diagnostics.Process]::GetProcessById($processId)
    try {
      $name = $p.ProcessName
      try { if ($p.Description) { $name = $p.Description } } catch {}
      $text = New-Object System.Text.StringBuilder 2048
      [void][Window]::GetWindowText($handle,$text,$text.Capacity)
      $row = @{appId=$p.ProcessName;appName=$name;windowTitle=$text.ToString()}
      [Console]::WriteLine(($row | ConvertTo-Json -Compress))
    } finally { $p.Dispose() }
  } catch { [Console]::WriteLine('null') }
}`;

const scan = String.raw`
$apps = @(Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | ForEach-Object {
  @{appId=$_.ProcessName;appName=$_.Description;source='running'}
})
$apps += @(Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName } | ForEach-Object {
    $icon = ([string]($_.DisplayIcon -split ',')[0]).Trim('"')
    $id = if ($icon -like '*.exe') { [IO.Path]::GetFileNameWithoutExtension($icon) } else { $_.DisplayName }
    @{appId=$id;appName=$_.DisplayName;source='installed'}
  })
ConvertTo-Json -InputObject $apps -Compress`;

const args = (script: string) => ['-NoProfile','-NonInteractive','-WindowStyle','Hidden',
  '-Command', '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n' + script];

export class WindowsPlatform {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: (line?: string) => void;
  private scans = new Set<AbortController>();

  constructor(private run = runFile, private launch = (command: string, argv: string[]) =>
    spawn(command, argv, { windowsHide: true })) {}

  private connect() {
    const child = this.child = this.launch('powershell.exe', args(foreground));
    const closed = () => {
      if (this.child === child) this.disconnect();
    };
    child.on('error', closed).once('exit', closed).once('close', closed);
    child.stdin.on('error', closed);
    child.stderr.on('error', closed).resume();
    const lines = createInterface({ input: child.stdout });
    lines.on('error', closed).on('close', closed).on('line', line => {
      if (this.child === child) this.pending?.(line);
    });
    return child;
  }

  private disconnect() {
    const child = this.child;
    this.child = undefined;
    this.pending?.();
    child?.kill();
  }

  dispose() {
    this.disconnect();
    for (const scan of this.scans) scan.abort();
  }

  async sample(signal?: AbortSignal): Promise<ActiveWindowSample> {
    signal?.throwIfAborted();
    if (this.pending) throw new Error('正在采样');
    const child = this.child ?? this.connect();
    return new Promise((resolve, reject) => {
      const cancel = () => this.disconnect();
      const timeout = setTimeout(cancel, 4000);
      signal?.addEventListener('abort', cancel, { once: true });
      this.pending = line => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
        this.pending = undefined;
        try {
          const row = line && JSON.parse(line.replace(/^\uFEFF/, ''));
          if (!row?.appId) return reject(new Error('未获取到前台应用'));
          resolve({ appId: row.appId.toLowerCase(), appName: row.appName || row.appId,
            windowTitle: row.windowTitle || '', sampledAt: new Date().toISOString() });
        } catch (error) {
          this.disconnect();
          reject(error);
        }
      };
      try { child.stdin.write('sample\n'); } catch { cancel(); }
    });
  }

  async scanApps() {
    const controller = new AbortController();
    this.scans.add(controller);
    try {
      const output = await this.run('powershell.exe', args(scan), 12000, controller.signal);
      const rows: DiscoveredApp[] = JSON.parse(output.replace(/^\uFEFF/, ''));
      return mergeApps(rows.map(r => ({ ...r, appName: r.appName || r.appId })));
    } finally { this.scans.delete(controller); }
  }

  async checkPermission() {
    return { granted: await this.sample().then(() => true, () => false), needsAccessibility: false };
  }
}
