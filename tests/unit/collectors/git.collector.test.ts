import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import * as registry from '@main/collectors/registry';
import { expect, it, vi } from 'vitest';
import { GitCollector } from '@main/collectors/git.collector';
import { dateRange } from '@main/collectors/registry';
import { DEFAULT_GIT_CONFIG } from '@shared/constants/defaults';

it('discovers two real repos once, filters by local day and author and tolerates empty/bad directories', async () => {
  const root = mkdtempSync(resolve('tests/git fixtures-'));
  try {
    const repos = [join(root,'a'), join(root,'nested','b')];
    for (const cwd of repos) {
      mkdirSync(cwd, { recursive: true });
      const git = (args: string[], date = '2025-02-02T12:00:00') =>
        execFileSync('git', args, { cwd, env: { ...process.env,
          GIT_AUTHOR_DATE: new Date(date).toISOString(), GIT_COMMITTER_DATE: new Date(date).toISOString() } });
      git(['init','-q','-b','fixture']);
      git(['config','user.email','test@example.org']);
      git(['config','user.name','Fixture']);
      git(['config','commit.gpgsign','false']);
      git(['config','core.hooksPath',join(root,'no-hooks')]);
      writeFileSync(join(cwd,'file'),'old\n');
      git(['add','file']);
      git(['commit','-qm','old'],'2025-02-01T23:59:58');
      writeFileSync(join(cwd,'file'),'new\nlines\n');
      git(['commit','-qam','target']);
      git(['commit','-qm','ignored','--allow-empty','--author=Other <someone@example.org>']);
    }
    mkdirSync(join(repos[0],'nested','.git'),{recursive:true});
    const none = await new GitCollector().testConnection({...DEFAULT_GIT_CONFIG,scanRootPaths:[root],maxScanDepth:-1});
    expect(none).toMatchObject({ok:false,message:expect.stringContaining('未发现 Git 仓库')});
    const empty = join(root,'empty');
    execFileSync('git',['init','-q',empty]);
    const collect = (authorFilters: string[]) => new GitCollector().collect(dateRange('2025-02-02'),
      { ...DEFAULT_GIT_CONFIG, enabled: true, repoPaths: [repos[0], root, join(root,'missing')],
        scanRootPaths: [root], authorFilters }, new AbortController().signal);
    const output = await collect([]);
    expect(output.status).toBe('partial');
    expect(output.warnings).toHaveLength(3);
    expect(output.items.map(i => i.title)).toEqual(['target','target']);
    expect(output.items[0].metrics).toMatchObject({ branch: 'fixture', filesChanged: 1, insertions: 2, deletions: 1 });
    expect((await collect(['othER'])).items.map(i => i.title)).toEqual(['ignored','ignored']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20000);

it('keeps CRLF out of Git subjects and parses shortstat', async () => {
  const root = mkdtempSync(resolve('tests/git-crlf-'));
  const run = vi.spyOn(registry,'runFile');
  try {
    mkdirSync(join(root,'.git'));
    run.mockResolvedValueOnce('main\r\n')
      .mockResolvedValueOnce('\0hash\x1fName\x1fa@b\x1f2025-02-02\x1fmain\x1ftitle\r\n 1 file changed, 2 insertions(+)\r\n');
    const output = await new GitCollector().collect(dateRange('2025-02-02'),
      {...DEFAULT_GIT_CONFIG,repoPaths:[root],authorFilters:['Name']},new AbortController().signal);
    expect(output.items[0]).toMatchObject({title:'title',metrics:{filesChanged:1,insertions:2}});
  } finally { run.mockRestore(); rmSync(root,{recursive:true,force:true}); }
});
