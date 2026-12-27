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
  if (context.electronPlatformName !== 'darwin' || process.platform !== 'darwin') {
    return;
  }

  hideMacIntermediateBundle({
    appOutDir: context.appOutDir,
    productFilename: context.packager.appInfo.productFilename
  });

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
