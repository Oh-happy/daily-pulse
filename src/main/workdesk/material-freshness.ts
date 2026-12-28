import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { READING_PATH } from '@shared/reading';

/** Synchronous, cheap fingerprint of the source files used by material projections.
 * Do not follow paths outside the active Vault; never include raw file paths or
 * contents in receipts. ctime and inode also detect atomic replacement/reset mtime. */
function fileStamp(vaultRoot: string, relative: string): string {
  try {
    const root=fs.realpathSync(vaultRoot);
    const requested=path.resolve(root,relative);
    if (!requested.startsWith(root+path.sep)) return 'outside';
    const info=fs.lstatSync(requested,{bigint:true});
    const target=fs.realpathSync(requested);
    if (!target.startsWith(root+path.sep) || info.isSymbolicLink() || !info.isFile()) return 'unsafe';
    return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unavailable';
  }
}
export function materialContentFingerprint(input:{
  epoch:number; workspaceId:string; vaultPath:string|null; mode:string;
  gitEnabled?:boolean; aiConfig:unknown;
}) {
  const files=input.vaultPath ? ['Plans/roadmap.md','Plans/goals.md',READING_PATH].map(p=>fileStamp(input.vaultPath!,p)) : [];
  // A configured route/profile/model/base URL/fallback change invalidates the
  // exact selection. Secret changes are accounted for by the database epoch.
  // The fingerprint is opaque; no provider details or file data are returned.
  return createHash('sha256').update(JSON.stringify(['material-content-v1',input.workspaceId,input.epoch,input.mode,
    Boolean(input.gitEnabled),files,input.aiConfig])).digest('hex');
}
