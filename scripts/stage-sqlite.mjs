import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Arch } from 'builder-util';

// npm installs only host-compatible optional dependencies. For cross builds
// extract the target binary independently without changing the host installation.
export function stageSqlite(context) {
  const platform = context.electronPlatformName;
  if (!['darwin', 'win32'].includes(platform)) return;
  const arch = Arch[context.arch];
  const target = platform === 'darwin' ? 'darwin-' + arch : 'win32-' + arch + '-msvc';
  const root = context.packager.projectDir;
  const name = '@libsql/' + target;
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const entry = lock.packages['node_modules/' + name];
  if (!entry || entry.version !== lock.packages['node_modules/libsql'].version) {
    throw Error('Missing matching SQLite package for ' + target);
  }
  const resources = platform === 'darwin'
    ? path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const destination = path.join(resources, 'node_modules', name);
  const local = path.join(root, 'node_modules', name);
  fs.mkdirSync(destination, { recursive: true });
  if (fs.existsSync(path.join(local, 'index.node')) &&
      JSON.parse(fs.readFileSync(path.join(local, 'package.json'), 'utf8')).version === entry.version) {
    for (const file of ['index.node', 'package.json']) fs.copyFileSync(path.join(local,file),path.join(destination,file));
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-driver-'));
  try {
    const file = execFileSync('npm', ['pack', '--ignore-scripts', '--silent', name + '@' + entry.version],
      { cwd: dir, encoding: 'utf8' }).trim();
    const bytes = fs.readFileSync(path.join(dir, file));
    if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== entry.integrity) {
      throw Error('SQLite package integrity mismatch');
    }
    execFileSync('tar', ['-xzf', file, '--strip-components=1', '-C', destination,
      'package/index.node', 'package/package.json'], { cwd: dir });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
