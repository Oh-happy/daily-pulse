import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LAUNCH_SERVICES_REGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/**
 * Keep unpacked macOS build intermediates out of Finder, Launchpad and Dock.
 * Archives produced later by electron-builder still contain a normal visible app.
 */
export function hideMacIntermediateBundle({
  appOutDir,
  productFilename,
  platform = process.platform,
  run = execFileSync
}) {
  if (platform !== 'darwin') return false;

  const appPath = path.join(appOutDir, `${productFilename}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`[hide-mac-intermediate] Expected app bundle not found: ${appPath}`);
  }

  run('chflags', ['hidden', appOutDir], { stdio: 'inherit' });
  try {
    // Unregister may fail when Launch Services has not indexed this new bundle yet.
    run(LAUNCH_SERVICES_REGISTER, ['-u', appPath], { stdio: 'ignore' });
  } catch {
    // The Finder-hidden flag is authoritative; unregistering is best-effort cleanup.
  }
  console.log(`[hide-mac-intermediate] Hidden: ${appPath}`);
  return true;
}
