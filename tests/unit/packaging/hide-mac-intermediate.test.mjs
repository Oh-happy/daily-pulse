import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { hideMacIntermediateBundle } from '../../../scripts/hide-mac-intermediate.mjs';

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

test('hides and unregisters only the unpacked macOS intermediate', () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-hide-intermediate-'));
  try {
    const appPath = path.join(appOutDir, 'DailyPulse.app');
    fs.mkdirSync(appPath);
    const calls = [];
    const changed = hideMacIntermediateBundle({
      appOutDir,
      productFilename: 'DailyPulse',
      platform: 'darwin',
      run(command, args) {
        calls.push([command, args]);
      }
    });

    assert.equal(changed, true);
    assert.deepEqual(calls, [
      ['chflags', ['hidden', appOutDir]],
      [LSREGISTER, ['-u', appPath]]
    ]);
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});

test('an unregistered new bundle does not fail packaging', () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-hide-intermediate-'));
  try {
    const appPath = path.join(appOutDir, 'DailyPulse.app');
    fs.mkdirSync(appPath);
    const calls = [];
    const changed = hideMacIntermediateBundle({
      appOutDir,
      productFilename: 'DailyPulse',
      platform: 'darwin',
      run(command, args) {
        calls.push([command, args]);
        if (command === LSREGISTER) throw new Error('Not registered');
      }
    });

    assert.equal(changed, true);
    assert.deepEqual(calls, [
      ['chflags', ['hidden', appOutDir]],
      [LSREGISTER, ['-u', appPath]]
    ]);
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});

test('failure to hide the intermediate fails packaging instead of exposing a duplicate', () => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-hide-intermediate-'));
  try {
    fs.mkdirSync(path.join(appOutDir, 'DailyPulse.app'));
    assert.throws(
      () =>
        hideMacIntermediateBundle({
          appOutDir,
          productFilename: 'DailyPulse',
          platform: 'darwin',
          run() {
            throw new Error('Unable to hide');
          }
        }),
      /Unable to hide/
    );
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true });
  }
});

test('does not touch Windows build output', () => {
  const calls = [];
  const changed = hideMacIntermediateBundle({
    appOutDir: 'release/0.1.0/win-unpacked',
    productFilename: 'DailyPulse',
    platform: 'win32',
    run(...args) {
      calls.push(args);
    }
  });
  assert.equal(changed, false);
  assert.deepEqual(calls, []);
});
