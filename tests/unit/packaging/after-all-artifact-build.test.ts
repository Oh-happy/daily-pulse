import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import defaultHook, {
  KEEP_MAC_UNPACKED_ENV,
  LAUNCH_SERVICES_REGISTER,
  MAC_UNPACKED_DIR_NAMES,
  afterAllArtifactBuild,
  cleanupMacIntermediateDirs,
  hasMacInstallerArtifact,
  hasMacTargetInBuild,
  isMacInstallerArtifactPath,
  resolveSafeOutDir,
  shouldKeepMacUnpacked
// @ts-expect-error -- ESM packaging hook script without .d.ts
} from '../../../scripts/after-all-artifact-build.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeApp(dirPath: string, appName = 'DailyPulse.app'): string {
  const appPath = path.join(dirPath, appName);
  fs.mkdirSync(path.join(appPath, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), '<plist/>', 'utf8');
  return appPath;
}

function createReleaseFixture() {
  const outDir = makeTempDir('dp-after-all-artifacts-');
  const realOutDir = fs.realpathSync(outDir);
  const macApps: string[] = [];

  for (const name of MAC_UNPACKED_DIR_NAMES) {
    const dir = path.join(realOutDir, name);
    fs.mkdirSync(dir, { recursive: true });
    macApps.push(createFakeApp(dir));
  }

  const dmgPath = path.join(realOutDir, 'DailyPulse-0.1.0-arm64.dmg');
  const zipPath = path.join(realOutDir, 'DailyPulse-0.1.0-arm64.zip');
  const blockmapPath = path.join(realOutDir, 'DailyPulse-0.1.0-arm64.dmg.blockmap');
  const ymlPath = path.join(realOutDir, 'latest-mac.yml');
  const winDir = path.join(realOutDir, 'win-unpacked');
  const winExePath = path.join(winDir, 'DailyPulse.exe');

  fs.writeFileSync(dmgPath, 'dmg', 'utf8');
  fs.writeFileSync(zipPath, 'zip', 'utf8');
  fs.writeFileSync(blockmapPath, 'blockmap', 'utf8');
  fs.writeFileSync(ymlPath, 'version: 0.1.0\n', 'utf8');
  fs.mkdirSync(winDir, { recursive: true });
  fs.writeFileSync(winExePath, 'exe', 'utf8');

  return {
    outDir: realOutDir,
    macApps,
    dmgPath,
    zipPath,
    blockmapPath,
    ymlPath,
    winDir,
    winExePath
  };
}

function createSilentLogger() {
  return {
    log: vi.fn(),
    warn: vi.fn()
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('after-all-artifact-build helpers', () => {
  it('recognizes only .dmg and .zip installer artifact paths', () => {
    expect(isMacInstallerArtifactPath('/tmp/DailyPulse-0.1.0-arm64.dmg')).toBe(true);
    expect(isMacInstallerArtifactPath('/tmp/DailyPulse-0.1.0-arm64.ZIP')).toBe(true);
    expect(isMacInstallerArtifactPath('/tmp/DailyPulse-0.1.0-arm64.dmg.blockmap')).toBe(false);
    expect(isMacInstallerArtifactPath('/tmp/DailyPulse-0.1.0-arm64.zip.blockmap')).toBe(false);
    expect(isMacInstallerArtifactPath('/tmp/DailyPulse-0.1.0-x64-setup.exe')).toBe(false);
    expect(isMacInstallerArtifactPath('/tmp/latest-mac.yml')).toBe(false);
    expect(isMacInstallerArtifactPath('/tmp/foo.dmg/')).toBe(false);
    expect(isMacInstallerArtifactPath('   ')).toBe(false);
    expect(isMacInstallerArtifactPath(null)).toBe(false);

    expect(hasMacInstallerArtifact(['/tmp/a.exe', '/tmp/a.dmg'])).toBe(true);
    expect(hasMacInstallerArtifact(['/tmp/a.exe', '/tmp/a.dmg.blockmap'])).toBe(false);
    expect(hasMacInstallerArtifact([])).toBe(false);
  });

  it('evaluates keep env flag and mac target map safely', () => {
    expect(shouldKeepMacUnpacked({ [KEEP_MAC_UNPACKED_ENV]: '1' })).toBe(true);
    expect(shouldKeepMacUnpacked({ [KEEP_MAC_UNPACKED_ENV]: ' 1 ' })).toBe(true);
    expect(shouldKeepMacUnpacked({ [KEEP_MAC_UNPACKED_ENV]: '0' })).toBe(false);
    expect(shouldKeepMacUnpacked({})).toBe(false);

    expect(hasMacTargetInBuild(undefined)).toBe(true);
    expect(hasMacTargetInBuild(new Map())).toBe(true);
    expect(
      hasMacTargetInBuild(new Map([[{ name: 'mac', buildConfigurationKey: 'mac', nodeName: 'darwin' }, new Map()]]))
    ).toBe(true);
    expect(
      hasMacTargetInBuild(new Map([[{ name: 'windows', buildConfigurationKey: 'win', nodeName: 'win32' }, new Map()]]))
    ).toBe(false);
  });
});

describe('cleanupMacIntermediateDirs', () => {
  it('removes mac intermediate directories and unregisters apps when .dmg/.zip artifacts exist', () => {
    const fixture = createReleaseFixture();
    const run = vi.fn();
    const logger = createSilentLogger();

    const result = cleanupMacIntermediateDirs(
      {
        outDir: fixture.outDir,
        artifactPaths: [fixture.dmgPath, fixture.zipPath, fixture.blockmapPath, fixture.ymlPath]
      },
      { platform: 'darwin', env: {}, run, logger }
    );

    expect(result.skipped).toBe(false);
    expect(result.outDir).toBe(fixture.outDir);
    expect(result.removed).toEqual(
      MAC_UNPACKED_DIR_NAMES.map((name: string) => path.join(fixture.outDir, name))
    );
    expect(result.unregisteredApps).toEqual(fixture.macApps);
    expect(result.skippedSymlinks).toEqual([]);

    for (const name of MAC_UNPACKED_DIR_NAMES) {
      expect(fs.existsSync(path.join(fixture.outDir, name))).toBe(false);
    }
    expect(run).toHaveBeenCalledTimes(MAC_UNPACKED_DIR_NAMES.length);
    for (const appPath of fixture.macApps) {
      expect(run).toHaveBeenCalledWith(LAUNCH_SERVICES_REGISTER, ['-u', appPath], {
        stdio: 'ignore'
      });
    }

    expect(fs.existsSync(fixture.dmgPath)).toBe(true);
    expect(fs.existsSync(fixture.zipPath)).toBe(true);
    expect(fs.existsSync(fixture.blockmapPath)).toBe(true);
    expect(fs.existsSync(fixture.ymlPath)).toBe(true);
    expect(fs.existsSync(fixture.winDir)).toBe(true);
    expect(fs.existsSync(fixture.winExePath)).toBe(true);
  });

  it('continues removing mac-arm64 when lsregister throws', () => {
    const outDir = fs.realpathSync(makeTempDir('dp-lsregister-fail-'));
    const macArm64 = path.join(outDir, 'mac-arm64');
    fs.mkdirSync(macArm64, { recursive: true });
    const appPath = createFakeApp(macArm64);
    const dmgPath = path.join(outDir, 'DailyPulse-0.1.0-arm64.dmg');
    fs.writeFileSync(dmgPath, 'dmg', 'utf8');

    const run = vi.fn(() => {
      throw new Error('lsregister failed');
    });

    const result = cleanupMacIntermediateDirs(
      { outDir, artifactPaths: [dmgPath] },
      { platform: 'darwin', env: {}, run, logger: createSilentLogger() }
    );

    expect(result.skipped).toBe(false);
    expect(result.removed).toEqual([macArm64]);
    expect(result.unregisteredApps).toEqual([]);
    expect(run).toHaveBeenCalledWith(LAUNCH_SERVICES_REGISTER, ['-u', appPath], {
      stdio: 'ignore'
    });
    expect(fs.existsSync(macArm64)).toBe(false);
    expect(fs.existsSync(dmgPath)).toBe(true);
  });

  it('derives outDir from the first installer artifact when buildResult.outDir is omitted', () => {
    const outDir = fs.realpathSync(makeTempDir('dp-derived-outdir-'));
    const macArm64 = path.join(outDir, 'mac-arm64');
    fs.mkdirSync(macArm64, { recursive: true });
    createFakeApp(macArm64);
    const zipPath = path.join(outDir, 'DailyPulse-0.1.0-arm64.zip');
    fs.writeFileSync(zipPath, 'zip', 'utf8');

    const result = cleanupMacIntermediateDirs(
      { artifactPaths: [zipPath] },
      { platform: 'darwin', env: {}, run: vi.fn(), logger: createSilentLogger() }
    );

    expect(result.skipped).toBe(false);
    expect(result.outDir).toBe(outDir);
    expect(fs.existsSync(macArm64)).toBe(false);
    expect(fs.existsSync(zipPath)).toBe(true);
  });

  it('skips cleanup when no .dmg/.zip artifacts exist (--dir, Windows-only, metadata-only)', () => {
    const fixture = createReleaseFixture();
    const run = vi.fn();
    const cases = [
      [],
      [fixture.winExePath],
      [fixture.blockmapPath, fixture.ymlPath]
    ];

    for (const artifactPaths of cases) {
      const result = cleanupMacIntermediateDirs(
        { outDir: fixture.outDir, artifactPaths },
        { platform: 'darwin', env: {}, run, logger: createSilentLogger() }
      );

      expect(result.skipped).toBe(true);
      expect(result.reason).toBe('no-mac-installer-artifact');
      expect(fs.existsSync(path.join(fixture.outDir, 'mac-arm64'))).toBe(true);
    }

    expect(run).not.toHaveBeenCalled();
  });

  it('skips cleanup when platformToTargets explicitly contains only non-macOS targets', () => {
    const fixture = createReleaseFixture();
    const run = vi.fn();
    const platformToTargets = new Map([
      [{ name: 'windows', buildConfigurationKey: 'win', nodeName: 'win32' }, new Map()]
    ]);

    const result = cleanupMacIntermediateDirs(
      {
        outDir: fixture.outDir,
        artifactPaths: [fixture.zipPath],
        platformToTargets
      },
      { platform: 'darwin', env: {}, run, logger: createSilentLogger() }
    );

    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('non-mac-build');
    expect(run).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(fixture.outDir, 'mac-arm64'))).toBe(true);
  });

  it('skips cleanup when DAILYPULSE_KEEP_MAC_UNPACKED=1 or platform is not darwin', () => {
    const fixture = createReleaseFixture();
    const run = vi.fn();

    const keepResult = cleanupMacIntermediateDirs(
      { outDir: fixture.outDir, artifactPaths: [fixture.dmgPath] },
      {
        platform: 'darwin',
        env: { [KEEP_MAC_UNPACKED_ENV]: '1' },
        run,
        logger: createSilentLogger()
      }
    );
    expect(keepResult.skipped).toBe(true);
    expect(keepResult.reason).toBe('keep-env');

    for (const platform of ['win32', 'linux']) {
      const nonDarwinResult = cleanupMacIntermediateDirs(
        { outDir: fixture.outDir, artifactPaths: [fixture.dmgPath] },
        { platform, env: {}, run, logger: createSilentLogger() }
      );
      expect(nonDarwinResult.skipped).toBe(true);
      expect(nonDarwinResult.reason).toBe('non-darwin');
    }

    expect(run).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(fixture.outDir, 'mac-arm64'))).toBe(true);
  });

  it('refuses symlinks, root outDir, and non-directory collisions while cleaning safe siblings', () => {
    const outDir = fs.realpathSync(makeTempDir('dp-symlink-safety-'));
    const externalDir = fs.realpathSync(makeTempDir('dp-external-target-'));
    const externalApp = createFakeApp(externalDir);
    const externalSentinel = path.join(externalDir, 'sentinel.txt');
    fs.writeFileSync(externalSentinel, 'keep', 'utf8');

    const symlinkMacArm64 = path.join(outDir, 'mac-arm64');
    fs.symlinkSync(externalDir, symlinkMacArm64, 'dir');

    const realMacX64 = path.join(outDir, 'mac-x64');
    fs.mkdirSync(realMacX64, { recursive: true });
    const realX64App = createFakeApp(realMacX64);
    const linkedAppTarget = fs.realpathSync(makeTempDir('dp-linked-app-target-'));
    const linkedAppMarker = path.join(linkedAppTarget, 'marker.txt');
    fs.writeFileSync(linkedAppMarker, 'keep-linked-app', 'utf8');
    const linkedAppPath = path.join(realMacX64, 'Linked.app');
    fs.symlinkSync(linkedAppTarget, linkedAppPath, 'dir');

    const plainFileMac = path.join(outDir, 'mac');
    fs.writeFileSync(plainFileMac, 'not-a-directory', 'utf8');

    const dmgPath = path.join(outDir, 'DailyPulse-0.1.0-arm64.dmg');
    fs.writeFileSync(dmgPath, 'dmg', 'utf8');

    const symlinkOutDir = path.join(makeTempDir('dp-outdir-link-parent-'), 'out-link');
    fs.symlinkSync(outDir, symlinkOutDir, 'dir');

    expect(resolveSafeOutDir({ outDir: symlinkOutDir, artifactPaths: [dmgPath] })).toBeNull();
    expect(resolveSafeOutDir({ outDir: path.parse(outDir).root, artifactPaths: [] })).toBeNull();

    const run = vi.fn();
    const logger = createSilentLogger();

    const rootResult = cleanupMacIntermediateDirs(
      { outDir: path.parse(outDir).root, artifactPaths: [dmgPath] },
      { platform: 'darwin', env: {}, run, logger }
    );
    expect(rootResult.skipped).toBe(true);
    expect(rootResult.reason).toBe('invalid-out-dir');

    const symlinkOutResult = cleanupMacIntermediateDirs(
      { outDir: symlinkOutDir, artifactPaths: [dmgPath] },
      { platform: 'darwin', env: {}, run, logger }
    );
    expect(symlinkOutResult.skipped).toBe(true);
    expect(symlinkOutResult.reason).toBe('invalid-out-dir');

    const result = cleanupMacIntermediateDirs(
      { outDir, artifactPaths: [dmgPath] },
      { platform: 'darwin', env: {}, run, logger }
    );

    expect(result.skipped).toBe(false);
    expect(result.skippedSymlinks).toEqual([symlinkMacArm64]);
    expect(result.removed).toEqual([realMacX64]);
    expect(result.unregisteredApps).toEqual([realX64App]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalledWith(LAUNCH_SERVICES_REGISTER, ['-u', externalApp], expect.anything());
    expect(run).not.toHaveBeenCalledWith(LAUNCH_SERVICES_REGISTER, ['-u', linkedAppPath], expect.anything());
    expect(logger.warn).toHaveBeenCalledTimes(1);

    expect(fs.lstatSync(symlinkMacArm64).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(externalSentinel)).toBe(true);
    expect(fs.existsSync(externalApp)).toBe(true);
    expect(fs.existsSync(linkedAppMarker)).toBe(true);
    expect(fs.existsSync(realMacX64)).toBe(false);
    expect(fs.existsSync(plainFileMac)).toBe(true);
    expect(fs.existsSync(dmgPath)).toBe(true);
  });
});

describe('package.json integration contract', () => {
  it('registers afterAllArtifactBuild hook and exports matching default/named functions returning []', () => {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

    expect(pkg.build.afterAllArtifactBuild).toBe('scripts/after-all-artifact-build.mjs');
    expect(defaultHook).toBe(afterAllArtifactBuild);

    const outDir = fs.realpathSync(makeTempDir('dp-hook-return-'));
    const macArm64 = path.join(outDir, 'mac-arm64');
    fs.mkdirSync(macArm64, { recursive: true });
    createFakeApp(macArm64);

    // Passing empty artifactPaths avoids calling real lsregister while verifying return contract.
    expect(afterAllArtifactBuild({ outDir, artifactPaths: [] })).toEqual([]);
    expect(defaultHook({ outDir, artifactPaths: [] })).toEqual([]);
    expect(fs.existsSync(macArm64)).toBe(true);
  });
});
