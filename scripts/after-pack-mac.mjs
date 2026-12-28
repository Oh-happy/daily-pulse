import { stageSqlite } from './stage-sqlite.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { hideMacIntermediateBundle } from './hide-mac-intermediate.mjs';

/**
 * electron-builder afterPack hook:
 * On macOS builds without commercial Apple signing credentials, apply an ad-hoc
 * deep signature and verify it strictly so the app bundle does not fail with
 * "code has no resources but signature indicates they must be present".
 * In either signing mode, hide the unpacked intermediate from Launch Services;
 * the DMG/ZIP generated afterwards still contains a normal installable app.
 */
export async function afterPack(context) {
  stageSqlite(context);
  if (context.electronPlatformName !== 'darwin' || process.platform !== 'darwin') {
    return;
  }

  hideMacIntermediateBundle({
    appOutDir: context.appOutDir,
    productFilename: context.packager.appInfo.productFilename
  });

  const bundle = path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app');
  const native = path.join(context.packager.projectDir, 'scripts/mac-share');
  const plugin = path.join(bundle, 'Contents/PlugIns/DailyPulseShare.appex');
  const contents = path.join(plugin, 'Contents');
  const archs = execFileSync('lipo', ['-archs', path.join(bundle, 'Contents/MacOS', context.packager.appInfo.productFilename)], { encoding: 'utf8' }).trim().split(/\s+/);
  fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
  fs.copyFileSync(path.join(native, 'Info.plist'), path.join(contents, 'Info.plist'));
  execFileSync('xcrun', ['clang', ...archs.flatMap(a => ['-arch', a]), '-mmacosx-version-min=12.0',
    '-fobjc-arc', '-framework', 'Cocoa', '-larchive', '-e', '_NSExtensionMain',
    path.join(native, 'Share.m'), '-o', path.join(contents, 'MacOS/DailyPulseShare')], { stdio: 'inherit' });

  const hasCommercialCreds = Boolean(
    process.env.CSC_LINK?.trim() || process.env.CSC_NAME?.trim()
  );
  if (hasCommercialCreds) {
    console.log('[after-pack-mac] Commercial signing credentials detected; skipping ad-hoc signing.');
    return;
  }

  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`
  );
  if (!fs.existsSync(appPath)) {
    throw new Error(`[after-pack-mac] Expected macOS app bundle not found: ${appPath}`);
  }

  console.log(`[after-pack-mac] Applying ad-hoc deep signature: ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
    stdio: 'inherit'
  });

  // Deep signing can strip the extension sandbox. Sign from the inside out.
  execFileSync('codesign', ['--force', '--sign', '-', '--entitlements', path.join(native, 'sandbox.plist'), plugin]);
  execFileSync('codesign', ['--force', '--sign', '-', appPath]);

  console.log(`[after-pack-mac] Verifying signature strictly: ${appPath}`);
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], {
    stdio: 'inherit'
  });

  hideMacIntermediateBundle({
    appOutDir: context.appOutDir,
    productFilename: context.packager.appInfo.productFilename
  });
}

export default afterPack;
