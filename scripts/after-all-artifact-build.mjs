import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const MAC_UNPACKED_DIR_NAMES = Object.freeze([
  'mac',
  'mac-arm64',
  'mac-x64',
  'mac-universal'
]);

export const LAUNCH_SERVICES_REGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export const KEEP_MAC_UNPACKED_ENV = 'DAILYPULSE_KEEP_MAC_UNPACKED';

const MAC_INSTALLER_EXT_RE = /\.(dmg|zip)$/i;
const APP_BUNDLE_EXT_RE = /\.app$/i;

export function shouldKeepMacUnpacked(env = process.env) {
  return String(env?.[KEEP_MAC_UNPACKED_ENV] ?? '').trim() === '1';
}

export function isMacInstallerArtifactPath(artifactPath) {
  if (typeof artifactPath !== 'string') return false;
  const trimmed = artifactPath.trim();
  return trimmed.length > 0 && MAC_INSTALLER_EXT_RE.test(trimmed);
}

export function hasMacInstallerArtifact(artifactPaths) {
  return Array.isArray(artifactPaths) && artifactPaths.some(isMacInstallerArtifactPath);
}

export function hasMacTargetInBuild(platformToTargets) {
  if (!(platformToTargets instanceof Map) || platformToTargets.size === 0) {
    return true;
  }
  for (const key of platformToTargets.keys()) {
    if (
      key === 'mac' ||
      key === 'darwin' ||
      key?.name === 'mac' ||
      key?.buildConfigurationKey === 'mac' ||
      key?.nodeName === 'darwin'
    ) {
      return true;
    }
  }
  return false;
}

export function resolveSafeOutDir(buildResult, fsImpl = fs) {
  let candidate = null;
  if (typeof buildResult?.outDir === 'string' && buildResult.outDir.trim().length > 0) {
    candidate = buildResult.outDir.trim();
  } else if (Array.isArray(buildResult?.artifactPaths)) {
    const firstInstaller = buildResult.artifactPaths.find(isMacInstallerArtifactPath);
    if (firstInstaller) {
      candidate = path.dirname(firstInstaller.trim());
    }
  }

  if (!candidate) return null;

  const resolved = path.resolve(candidate);
  if (resolved === path.parse(resolved).root) {
    return null;
  }

  let stat;
  try {
    stat = fsImpl.lstatSync(resolved);
  } catch {
    return null;
  }

  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return null;
  }

  let realOutDir;
  try {
    realOutDir = fsImpl.realpathSync(resolved);
  } catch {
    return null;
  }

  if (realOutDir === path.parse(realOutDir).root) {
    return null;
  }

  return realOutDir;
}

function createSkippedResult(reason) {
  return {
    skipped: true,
    reason,
    outDir: null,
    removed: [],
    unregisteredApps: [],
    skippedSymlinks: []
  };
}

/**
 * Clean up unpacked macOS intermediate directories after formal DMG/ZIP artifacts are built.
 * Leaves --dir outputs, Windows artifacts, installers, blockmaps, metadata, and symlinks untouched.
 */
export function cleanupMacIntermediateDirs(buildResult, options = {}) {
  const {
    platform = process.platform,
    env = process.env,
    fsImpl = fs,
    run = execFileSync,
    logger = console
  } = options;

  if (platform !== 'darwin') {
    return createSkippedResult('non-darwin');
  }

  if (shouldKeepMacUnpacked(env)) {
    return createSkippedResult('keep-env');
  }

  if (!hasMacTargetInBuild(buildResult?.platformToTargets)) {
    return createSkippedResult('non-mac-build');
  }

  if (!hasMacInstallerArtifact(buildResult?.artifactPaths)) {
    return createSkippedResult('no-mac-installer-artifact');
  }

  const outDir = resolveSafeOutDir(buildResult, fsImpl);
  if (!outDir) {
    return createSkippedResult('invalid-out-dir');
  }

  const removed = [];
  const unregisteredApps = [];
  const skippedSymlinks = [];

  for (const dirName of MAC_UNPACKED_DIR_NAMES) {
    const targetDir = path.join(outDir, dirName);
    if (path.dirname(targetDir) !== outDir || path.basename(targetDir) !== dirName) {
      continue;
    }

    let targetStat;
    try {
      targetStat = fsImpl.lstatSync(targetDir);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        continue;
      }
      throw error;
    }

    if (targetStat.isSymbolicLink()) {
      skippedSymlinks.push(targetDir);
      logger.warn(
        `[after-all-artifact-build] Refusing to remove symlink intermediate directory: ${targetDir}`
      );
      continue;
    }

    if (!targetStat.isDirectory()) {
      continue;
    }

    const expectedRealTarget = path.join(outDir, dirName);
    const realTargetDir = fsImpl.realpathSync(targetDir);
    if (realTargetDir !== expectedRealTarget) {
      skippedSymlinks.push(targetDir);
      logger.warn(
        `[after-all-artifact-build] Refusing to remove directory resolving outside expected path: ${targetDir}`
      );
      continue;
    }

    const entries = fsImpl.readdirSync(targetDir);
    for (const entry of entries) {
      if (!APP_BUNDLE_EXT_RE.test(entry)) {
        continue;
      }
      const appPath = path.join(targetDir, entry);
      let appStat;
      try {
        appStat = fsImpl.lstatSync(appPath);
      } catch {
        continue;
      }
      if (!appStat.isDirectory() || appStat.isSymbolicLink()) {
        continue;
      }
      try {
        run(LAUNCH_SERVICES_REGISTER, ['-u', appPath], { stdio: 'ignore' });
        unregisteredApps.push(appPath);
      } catch {
        // Best-effort unregister; do not block intermediate directory removal.
      }
    }

    fsImpl.rmSync(targetDir, { recursive: true, force: true });
    removed.push(targetDir);
    logger.log(
      `[after-all-artifact-build] Removed macOS intermediate directory: ${targetDir}`
    );
  }

  return {
    skipped: false,
    reason: null,
    outDir,
    removed,
    unregisteredApps,
    skippedSymlinks
  };
}

/**
 * electron-builder afterAllArtifactBuild hook.
 * Returns [] so no duplicate artifacts are added to publish/output lists.
 */
export function afterAllArtifactBuild(buildResult) {
  cleanupMacIntermediateDirs(buildResult);
  return [];
}

export default afterAllArtifactBuild;
