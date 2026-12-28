import fs from 'node:fs';
import path from 'node:path';
import { AppError, ERROR_CODES } from '@shared/types';
import type { WorkdeskRepository } from '../storage';
import { hasLocalOnlyReportPrefix, LOCAL_ONLY_REPORT_PREFIX_BYTES } from '@shared/work-report';
import { localWorkdeskWorkspaceId } from './workspace';

const MAX_ROADMAP_BYTES = 5 * 1024 * 1024;
const denial = () => new AppError(ERROR_CODES.WORKDESK_PRIVATE_VAULT,
  '此知识库包含仅本地的工作台任务、成果或汇报，已阻止同步或通过移动端共享路线图。请使用另一个不含私密内容的知识库。');
const unverified = () => new AppError(ERROR_CODES.WORKDESK_PRIVATE_VAULT,
  '无法确认路线图不含仅本地的工作台任务，已阻止共享。');

export function assertWorkdeskVaultShareable(
  repo: Pick<WorkdeskRepository, 'listPrivateTaskIds'>,
  vaultPath: string | null,
  includeReportFiles = false
): void {
  if (!vaultPath) return;
  try {
    const canonical = path.resolve(vaultPath);
    if (repo.listPrivateTaskIds(localWorkdeskWorkspaceId(canonical)).length) throw denial();
    if (includeReportFiles && hasMarkedWorkReport(canonical)) throw denial();
    const allIds = repo.listPrivateTaskIds();
    if (!allIds.length) return;
    const ids = new Set(allIds.map(id => id.toLowerCase()));
    // Non-destructive relocation/copy: a stable private marker still protects a task
    // when the Vault's directory has changed. Inspect only the roadmap, never other files.
    const planDir = path.join(canonical, 'Plans');
    const parent = fs.lstatSync(planDir, { throwIfNoEntry: false });
    if (!parent) return;
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw unverified();
    const file = path.join(planDir, 'roadmap.md');
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size > MAX_ROADMAP_BYTES) throw unverified();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const actual = fs.fstatSync(fd);
      if (!actual.isFile() || actual.dev !== entry.dev || actual.ino !== entry.ino || actual.size > MAX_ROADMAP_BYTES) throw unverified();
      const bytes = Buffer.alloc(actual.size);
      const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (count !== actual.size || fs.fstatSync(fd).size !== actual.size) throw unverified();
      for (const match of bytes.toString('utf8').matchAll(/<!--\s*plan-id:\s*([\w-]+)\s*-->/gi)) {
        if (ids.has(match[1].toLowerCase())) throw denial();
      }
    } finally { fs.closeSync(fd); }
  } catch (error) {
    if (error instanceof AppError && error.code === ERROR_CODES.WORKDESK_PRIVATE_VAULT) throw error;
    throw unverified();
  }
}

// The report can be moved and renamed. Read only a fixed signature prefix, not
// the document content. Git never stages its own .git metadata.
function hasMarkedWorkReport(vaultPath: string): boolean {
  const root = fs.statSync(vaultPath, { throwIfNoEntry: false });
  if (!root) return false;
  if (!root.isDirectory()) throw unverified();
  const stack = [vaultPath];
  let entries = 0;
  while (stack.length) {
    const folder = stack.pop()!;
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      if (++entries > 20_000) throw unverified();
      if (item.name.toLowerCase() === '.git' || item.isSymbolicLink()) continue;
      const fullPath = path.join(folder, item.name);
      if (item.isDirectory()) stack.push(fullPath);
      else if (item.isFile()) {
        const fd = fs.openSync(fullPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          if (!fs.fstatSync(fd).isFile()) throw unverified();
          const bytes = Buffer.alloc(LOCAL_ONLY_REPORT_PREFIX_BYTES);
          const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
          if (hasLocalOnlyReportPrefix(bytes.subarray(0, count).toString('utf8'))) return true;
        } finally { fs.closeSync(fd); }
      }
    }
  }
  return false;
}

export function assertWorkdeskDatabaseOutsideVault(databasePath: string, vaultPath: string | null) {
  if (!vaultPath) return;
  const existingRealpath = (target: string): string => {
    const absolute = path.resolve(target);
    try { return fs.realpathSync.native(absolute); }
    catch (error) {
      const parent = path.dirname(absolute);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === absolute) throw error;
      return path.join(existingRealpath(parent), path.basename(absolute));
    }
  };
  const relative = path.relative(existingRealpath(vaultPath), existingRealpath(databasePath));
  if (relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw new AppError(ERROR_CODES.WORKDESK_PRIVATE_VAULT,
      '应用数据库位于 Git 知识库目录内，可能包含私密工作台内容。请将应用数据移到知识库目录外再同步。');
  }
}
