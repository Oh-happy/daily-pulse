import { readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CollectorPlugin, GitCollectorConfig, CollectDateRange, CollectedItem } from '@shared/types/collector';
import { result, runFile } from './registry';

async function discover(config: GitCollectorConfig, warnings: string[], signal: AbortSignal) {
  const repos = new Set<string>();
  async function visit(path: string, depth: number, explicit = false) {
    signal.throwIfAborted();
    try {
      const root = await realpath(path);
      const git = await stat(join(root, '.git')).catch(() => null);
      if (git) { repos.add(root); return; }
      else if (explicit) warnings.push('非 Git 仓库: ' + path);
      if (depth <= 0) return;
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules')
          await visit(join(root, entry.name), depth - 1);
      }
    } catch {
      signal.throwIfAborted();
      warnings.push('无法读取目录: ' + path);
    }
  }
  for (const path of config.repoPaths) await visit(path, 0, true);
  for (const root of config.scanRootPaths) await visit(root, Math.max(0, Math.min(3, config.maxScanDepth || 0)));
  return repos;
}

export class GitCollector implements CollectorPlugin<GitCollectorConfig> {
  readonly id = 'git';
  readonly displayName = 'Git';
  readonly category = 'local';
  readonly description = '读取本地仓库提交及增删统计';
  isEnabled(config: GitCollectorConfig) { return config.enabled; }

  async testConnection(config: GitCollectorConfig) {
    const version = await runFile('git', ['--version'], 15000);
    const warnings: string[] = [];
    const repos = await discover(config, warnings, AbortSignal.timeout(15000));
    return { ok: repos.size > 0, message: repos.size ? version.trim() : '未发现 Git 仓库，请检查仓库路径和扫描深度', details: { count: repos.size, warnings } };
  }

  async collect(range: CollectDateRange, config: GitCollectorConfig, signal: AbortSignal) {
    const items: CollectedItem[] = [];
    const warnings: string[] = [];
    const repos = await discover(config, warnings, signal);
    const stats = { repositories: repos.size, commits: 0, filesChanged: 0, insertions: 0, deletions: 0 };
    for (const cwd of repos) {
      signal.throwIfAborted();
      const git = (...args: string[]) => runFile('git', args, 15000, signal, cwd);
      try {
        const branch = (await git('rev-parse', '--abbrev-ref', 'HEAD')).trim();
        const filters = config.authorFilters.map(f => f.trim().toLowerCase()).filter(Boolean);
        if (!filters.length) {
          const email = await git('config', 'user.email').catch(() => '');
          if (email.trim()) filters.push(email.trim().toLowerCase());
        }
        const log = await git('log', '--all', '--no-ext-diff', '--no-textconv', '--no-color',
          '--since=' + range.startIso, '--until=' + range.endIso,
          ...(config.includeMergeCommits ? [] : ['--no-merges']),
          '--pretty=format:%x00%H%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s', '--shortstat');
        for (const record of log.split('\0').slice(1)) {
          const [header, ...rest] = record.split(/\r?\n/);
          const [hash, author, email, timestamp, refs, ...subject] = header.split('\x1f');
          if (filters.length && !filters.some(f => (author + ' ' + email).toLowerCase().includes(f))) continue;
          const line = rest.join(' ');
          const filesChanged = Number(line.match(/(\d+) files? changed/)?.[1] ?? 0);
          const insertions = Number(line.match(/(\d+) insertions?/)?.[1] ?? 0);
          const deletions = Number(line.match(/(\d+) deletions?/)?.[1] ?? 0);
          stats.commits++;
          stats.filesChanged += filesChanged;
          stats.insertions += insertions;
          stats.deletions += deletions;
          items.push({ id: cwd + ':' + hash, source: this.id, category: 'commit',
            title: subject.join(' '), summary: line.trim(), timestamp, projectOrContext: cwd,
            rawRef: hash, metrics: { hash, author, email, branch, refs, filesChanged, insertions, deletions, authorMatched: filters.some(f => f === author?.trim().toLowerCase() || f === email?.trim().toLowerCase()) ? 1 : 0 } });
        }
      } catch {
        signal.throwIfAborted();
        warnings.push('仓库为空或 Git 读取失败: ' + cwd);
      }
    }
    return result(this.id, range, items, stats, warnings);
  }
}
