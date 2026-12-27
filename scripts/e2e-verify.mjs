import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { Module, createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hideMacIntermediateBundle } from './hide-mac-intermediate.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const checks = [];
const activeTempDirs = new Set();
let activeChild = null;
let signalCleanupDone = false;

function createManagedTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  activeTempDirs.add(dir);
  return dir;
}

function removeManagedTempDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } finally {
    activeTempDirs.delete(dir);
  }
}

function cleanupAll() {
  if (activeChild) {
    const child = activeChild;
    activeChild = null;
    try {
      child.kill('SIGKILL');
    } catch {
      // Child may already have exited.
    }
  }
  for (const dir of [...activeTempDirs]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup during exit.
    } finally {
      activeTempDirs.delete(dir);
    }
  }
}

function handleTerminationSignal(signal, exitCode) {
  if (signalCleanupDone) return;
  signalCleanupDone = true;
  console.error(`\nReceived ${signal}, cleaning up temporary E2E resources...`);
  cleanupAll();
  process.exit(exitCode);
}

process.on('SIGINT', () => handleTerminationSignal('SIGINT', 130));
process.on('SIGTERM', () => handleTerminationSignal('SIGTERM', 143));
process.on('exit', () => {
  cleanupAll();
});

function addCheck(status, name, detail) {
  checks.push({ status, name, detail });
  const badge =
    status === 'PASS'
      ? '[PASS]'
      : status === 'WARN'
        ? '[WARN]'
        : status === 'SKIP'
          ? '[SKIP]'
          : '[FAIL]';
  console.log(`${badge} ${name}: ${detail}`);
}

function scanForbiddenFiles(rootDir) {
  const skip = new Set(['node_modules', '.git', 'out', 'release', 'dist']);
  const yaml = [];
  const tsbuildinfo = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.ya?ml$/i.test(entry.name)) {
        yaml.push(path.relative(rootDir, full));
      } else if (entry.name.endsWith('.tsbuildinfo')) {
        tsbuildinfo.push(path.relative(rootDir, full));
      }
    }
  }
  walk(rootDir);
  return { yaml, tsbuildinfo };
}

function runElectronSmokeTest(binaryPath, args, tmpUserDataDir) {
  return new Promise((resolve) => {
    const childEnv = {
      ...process.env,
      DAILYPULSE_SMOKE_TEST: '1'
    };
    if (tmpUserDataDir) {
      childEnv.DAILYPULSE_USER_DATA_DIR = tmpUserDataDir;
    } else {
      delete childEnv.DAILYPULSE_USER_DATA_DIR;
    }
    delete childEnv.ELECTRON_RUN_AS_NODE;

    let stdout = '';
    let stderr = '';
    let settled = false;

    const child = spawn(binaryPath, args, {
      cwd: repoRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChild = child;

    const clearChild = () => {
      if (activeChild === child) {
        activeChild = null;
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        clearChild();
        child.kill('SIGKILL');
        resolve({
          exitCode: null,
          timedOut: true,
          stdout,
          stderr,
          result: null
        });
      }
    }, 25_000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      if (!settled) {
        settled = true;
        clearChild();
        clearTimeout(timer);
        resolve({
          exitCode: -1,
          timedOut: false,
          stdout,
          stderr: `${stderr}\n${error.message}`,
          result: null
        });
      }
    });
    child.on('close', (exitCode) => {
      if (!settled) {
        settled = true;
        clearChild();
        clearTimeout(timer);
        const match = stdout.match(/\[DAILYPULSE_SMOKE_RESULT\]\s*(\{.*\})/);
        let parsed = null;
        if (match) {
          try {
            parsed = JSON.parse(match[1]);
          } catch {
            parsed = null;
          }
        }
        resolve({
          exitCode,
          timedOut: false,
          stdout,
          stderr,
          result: parsed
        });
      }
    });
  });
}

async function main() {
  console.log('=== DailyPulse E2E Verification ===');
  console.log(`Repo: ${repoRoot}`);
  console.log(`Node: ${process.version} | Platform: ${process.platform}/${process.arch}\n`);

  // 1. Build artifacts & icon assets
  const requiredArtifacts = [
    'out/main/index.js',
    'out/preload/index.js',
    'out/renderer/index.html',
    'node_modules/sql.js/dist/sql-wasm.wasm',
    'resources/icon.png',
    'resources/icon.icns',
    'resources/icon.ico',
    'resources/tray.ico',
    'resources/tray-icon.png',
    'resources/tray-iconTemplate.png',
    'resources/tray-iconTemplate@2x.png'
  ];
  const missingArtifacts = requiredArtifacts.filter(
    (rel) => !fs.existsSync(path.join(repoRoot, rel))
  );
  if (missingArtifacts.length === 0) {
    addCheck('PASS', '构建产物与图标资产完整性', `共 ${requiredArtifacts.length} 项全部就绪`);
  } else {
    addCheck('FAIL', '构建产物与图标资产完整性', `缺失：${missingArtifacts.join(', ')}`);
  }

  // 2. Zero YAML / tsbuildinfo check
  const forbidden = scanForbiddenFiles(repoRoot);
  if (forbidden.yaml.length === 0 && forbidden.tsbuildinfo.length === 0) {
    addCheck(
      'PASS',
      '零 YAML / tsbuildinfo 约束校验',
      '排除 node_modules/.git/out/release/dist 后无违规文件'
    );
  } else {
    addCheck(
      'FAIL',
      '零 YAML / tsbuildinfo 约束校验',
      `yaml=[${forbidden.yaml.join(', ')}], tsbuildinfo=[${forbidden.tsbuildinfo.join(', ')}]`
    );
  }

  const strictLiveAi = process.argv.includes('--strict-live-ai');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

  // 3. Bundle & execute real pipeline runner in os.tmpdir() (never inside out/)
  const runnerTmpDir = createManagedTempDir('dp-e2e-runner-');
  try {
    const outfile = path.join(runnerTmpDir, 'runner.cjs');
    await esbuild.build({
      entryPoints: [path.join(repoRoot, 'scripts', 'e2e-pipeline-runner.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      external: ['sql.js', 'croner', 'electron'],
      alias: {
        '@shared': path.join(repoRoot, 'src', 'shared'),
        '@main': path.join(repoRoot, 'src', 'main')
      }
    });
    const repoNodeModules = path.join(repoRoot, 'node_modules');
    const existingNodePath = process.env.NODE_PATH
      ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean)
      : [];
    if (!existingNodePath.includes(repoNodeModules)) {
      process.env.NODE_PATH = [repoNodeModules, ...existingNodePath].join(path.delimiter);
      Module._initPaths();
    }
    const runnerMod = require(outfile);
    const pipelineChecks = await runnerMod.runLivePipelineChecks(repoRoot, { strictLiveAi });
    for (const item of pipelineChecks) {
      addCheck(item.status, item.name, item.detail);
    }
  } catch (error) {
    addCheck(
      'FAIL',
      '真实全链路流水线实测',
      error instanceof Error ? error.stack || error.message : String(error)
    );
  } finally {
    removeManagedTempDir(runnerTmpDir);
  }

  // 4. Real Electron desktop app smoke launch (isolation gate + dev build)
  const electronBinary = require('electron');
  try {
    const gateSmoke = await runElectronSmokeTest(electronBinary, [repoRoot, '--smoke-test'], null);
    const gateRejected =
      !gateSmoke.timedOut &&
      gateSmoke.exitCode !== 0 &&
      gateSmoke.result &&
      gateSmoke.result.ok === false;
    if (gateRejected) {
      addCheck(
        'PASS',
        '冒烟模式 userData 隔离门禁拦截',
        `exitCode=${gateSmoke.exitCode}, reason=${(gateSmoke.result.uncaughtErrors ?? []).join('; ')}`
      );
    } else {
      addCheck(
        'FAIL',
        '冒烟模式 userData 隔离门禁拦截',
        `未按预期拒绝启动：exitCode=${gateSmoke.exitCode}, timedOut=${gateSmoke.timedOut}, result=${JSON.stringify(gateSmoke.result)}`
      );
    }
  } catch (error) {
    addCheck(
      'FAIL',
      '冒烟模式 userData 隔离门禁拦截',
      error instanceof Error ? error.message : String(error)
    );
  }

  const smokeUserDataDir = createManagedTempDir('dp-electron-smoke-');
  try {
    const smoke = await runElectronSmokeTest(
      electronBinary,
      [repoRoot, '--smoke-test'],
      smokeUserDataDir
    );
    if (smoke.timedOut) {
      addCheck(
        'FAIL',
        'Electron 真实桌面应用冒烟启动',
        `超时退出（25s） stderr=${smoke.stderr.trim()}`
      );
    } else if (smoke.exitCode === 0 && smoke.result && smoke.result.ok) {
      addCheck(
        'PASS',
        'Electron 真实桌面应用冒烟启动',
        `exitCode=0, isPackaged=${smoke.result.isPackaged}, dbExists=${smoke.result.databaseExists}, bridge=${smoke.result.hasDailyPulseBridge}, jobs=${smoke.result.schedulerJobCount}, rootRendered=${smoke.result.rootRendered}, wasm=${smoke.result.wasmPath}, tray=${smoke.result.trayIconPath}`
      );
    } else {
      addCheck(
        'FAIL',
        'Electron 真实桌面应用冒烟启动',
        `exitCode=${smoke.exitCode}, result=${JSON.stringify(smoke.result)}, stderr=${smoke.stderr.trim().slice(0, 600)}`
      );
    }
  } catch (error) {
    addCheck(
      'FAIL',
      'Electron 真实桌面应用冒烟启动',
      error instanceof Error ? error.message : String(error)
    );
  } finally {
    removeManagedTempDir(smokeUserDataDir);
  }

  // 5. Packaged app smoke launch (macOS .app / Windows win-unpacked .exe)
  const packagedTarget =
    process.platform === 'darwin'
      ? {
          label: '打包态 DailyPulse.app 冒烟启动',
          binaryPath:
            ['mac-' + process.arch, 'mac']
              .map((dir) =>
                path.join(
                  repoRoot,
                  'release',
                  pkg.version,
                  dir,
                  'DailyPulse.app',
                  'Contents',
                  'MacOS',
                  'DailyPulse'
                )
              )
              .find((p) => fs.existsSync(p)) ?? ''
        }
      : process.platform === 'win32'
        ? {
            label: '打包态 DailyPulse.exe 冒烟启动',
            binaryPath: path.join(
              repoRoot,
              'release',
              pkg.version,
              'win-unpacked',
              'DailyPulse.exe'
            )
          }
        : null;

  if (packagedTarget) {
    if (fs.existsSync(packagedTarget.binaryPath)) {
      const packagedUserDataDir = createManagedTempDir('dp-packaged-smoke-');
      try {
        const resources =
          process.platform === 'darwin'
            ? path.resolve(path.dirname(packagedTarget.binaryPath), '..', 'Resources')
            : path.join(path.dirname(packagedTarget.binaryPath), 'resources');
        const size = fs.statSync(path.join(resources, 'app.asar')).size;
        addCheck(
          size <= 8 * 1024 * 1024 ? 'PASS' : 'FAIL',
          'app.asar 体积',
          size + ' bytes (上限 8 MiB)'
        );
        const entries = require('@electron/asar')
          .listPackage(path.join(resources, 'app.asar'))
          .map((p) => p.replaceAll('\\', '/'))
          .filter((p) => p.includes('/node_modules/sql.js/dist/'))
          .map((p) => path.basename(p))
          .sort();
        const valid =
          entries.join(',') === 'sql-wasm.js,sql-wasm.wasm' &&
          fs.existsSync(
            path.join(resources, 'app.asar.unpacked/node_modules/sql.js/dist/sql-wasm.wasm')
          ) &&
          fs.existsSync(path.join(resources, 'resources', 'tray-icon.png'));
        addCheck(valid ? 'PASS' : 'FAIL', 'sql.js / WASM / 托盘图标', entries.join(', '));
        const pkgSmoke = await runElectronSmokeTest(
          packagedTarget.binaryPath,
          ['--smoke-test'],
          packagedUserDataDir
        );
        const r = pkgSmoke.result;
        const normalizedWasm =
          typeof r?.wasmPath === 'string' ? r.wasmPath.replace(/\\/g, '/') : '';
        const normalizedTray =
          typeof r?.trayIconPath === 'string' ? r.trayIconPath.replace(/\\/g, '/') : '';
        const ok =
          !pkgSmoke.timedOut &&
          pkgSmoke.exitCode === 0 &&
          Boolean(r) &&
          r.ok === true &&
          r.isPackaged === true &&
          normalizedWasm.includes('app.asar.unpacked') &&
          /\/resources\/resources\//i.test(normalizedTray) &&
          r.hasDailyPulseBridge === true &&
          r.rootRendered === true &&
          Array.isArray(r.consoleErrors) &&
          r.consoleErrors.length === 0 &&
          Array.isArray(r.uncaughtErrors) &&
          r.uncaughtErrors.length === 0;
        if (ok) {
          addCheck(
            'PASS',
            packagedTarget.label,
            `exitCode=0, isPackaged=true, wasm=${r.wasmPath}, tray=${r.trayIconPath}, bridge=true, jobs=${r.schedulerJobCount}, rootRendered=true`
          );
        } else {
          addCheck(
            'FAIL',
            packagedTarget.label,
            `exitCode=${pkgSmoke.exitCode}, timedOut=${pkgSmoke.timedOut}, result=${JSON.stringify(r)}, stderr=${pkgSmoke.stderr.trim().slice(0, 600)}`
          );
        }
      } catch (error) {
        addCheck(
          'FAIL',
          packagedTarget.label,
          error instanceof Error ? error.message : String(error)
        );
      } finally {
        removeManagedTempDir(packagedUserDataDir);
        if (process.platform === 'darwin') {
          // Launching a smoke test may register the intermediate again; keep it out of Launchpad.
          hideMacIntermediateBundle({
            appOutDir: path.dirname(path.dirname(path.dirname(packagedTarget.binaryPath))),
            productFilename: 'DailyPulse'
          });
        }
      }
    } else {
      const missingPath =
        packagedTarget.binaryPath ||
        path.join(repoRoot, 'release', pkg.version, `mac-${process.arch} | mac`, 'DailyPulse.app');
      addCheck('SKIP', packagedTarget.label, `未找到产物 ${missingPath}`);
    }
  }

  // Summary
  const counts = { PASS: 0, WARN: 0, SKIP: 0, FAIL: 0 };
  for (const c of checks) counts[c.status] += 1;
  console.log(
    `\nSummary: PASS=${counts.PASS} WARN=${counts.WARN} SKIP=${counts.SKIP} FAIL=${counts.FAIL}`
  );
  if (counts.FAIL > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('Fatal e2e-verify error:', error);
  process.exit(1);
});
