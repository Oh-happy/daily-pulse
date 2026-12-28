import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { materialContentFingerprint } from '../../../src/main/workdesk/material-freshness';

it('binds receipt to source file changes, workspace, data epoch and actual configured route', () => {
  const vault=mkdtempSync(join(tmpdir(),'dp-material-freshness-'));
  try {
    mkdirSync(join(vault,'Plans'));
    const roadmap=join(vault,'Plans','roadmap.md');
    writeFileSync(roadmap,'- [ ] task');
    const base={epoch:1,workspaceId:'desk-a',vaultPath:vault,mode:'local',gitEnabled:false,aiConfig:{model:'private-test',fallback:{enabled:false}}};
    const first=materialContentFingerprint(base);
    expect(materialContentFingerprint(base)).toBe(first);
    expect(materialContentFingerprint({...base,epoch:2})).not.toBe(first);
    expect(materialContentFingerprint({...base,workspaceId:'desk-b'})).not.toBe(first);
    expect(materialContentFingerprint({...base,aiConfig:{model:'other',fallback:{enabled:false}}})).not.toBe(first);
    expect(materialContentFingerprint({...base,gitEnabled:true})).not.toBe(first);
    writeFileSync(roadmap,'- [x] task');
    expect(materialContentFingerprint(base)).not.toBe(first);
  } finally {rmSync(vault,{recursive:true,force:true});}
});
