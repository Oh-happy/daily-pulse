import fs from 'node:fs';
import path from 'node:path';

export interface SmokeIsolationResult {
  ok: boolean;
  error?: string;
  overrideDir?: string;
}

function resolveExistingRealPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const missingSegments: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) {
        return resolved;
      }
      missingSegments.unshift(path.basename(current));
      current = parent;
      try {
        const realParent = fs.realpathSync(current);
        return path.join(realParent, ...missingSegments);
      } catch {
        // Keep walking up until an existing ancestor is found.
      }
    }
  }
}

export function normalizePathForComparison(
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const realResolved = resolveExistingRealPath(targetPath);
  const root = path.parse(realResolved).root;
  let normalized = realResolved;
  while (normalized.length > root.length && (normalized.endsWith('/') || normalized.endsWith('\\'))) {
    normalized = normalized.slice(0, -1);
  }
  if (platform === 'win32' || platform === 'darwin') {
    normalized = normalized.toLowerCase();
  }
  return normalized;
}

export function validateSmokeUserDataIsolation(
  overrideUserDataDir: string | null | undefined,
  defaultUserDataDir: string,
  platform: NodeJS.Platform = process.platform
): SmokeIsolationResult {
  if (!overrideUserDataDir || !overrideUserDataDir.trim()) {
    return {
      ok: false,
      error:
        '冒烟模式必须显式传入独立的 userData 目录（--user-data-dir=<dir> 或 DAILYPULSE_USER_DATA_DIR）'
    };
  }

  const resolvedOverride = path.resolve(overrideUserDataDir.trim());
  const normalizedOverride = normalizePathForComparison(resolvedOverride, platform);
  const normalizedDefault = normalizePathForComparison(defaultUserDataDir, platform);

  if (normalizedOverride === normalizedDefault) {
    return {
      ok: false,
      error: `冒烟模式禁止使用默认 userData 目录：${resolvedOverride}`
    };
  }

  return {
    ok: true,
    overrideDir: resolvedOverride
  };
}
