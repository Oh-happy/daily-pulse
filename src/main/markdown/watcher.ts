import fs from 'node:fs';
import path from 'node:path';
import type { MarkdownFileChangedEvent } from '@shared/types';
import { computeSha256 } from './dual-zone';

const WATCHED_SUBDIRS = ['Daily', 'Weekly', 'Monthly', 'Plans', 'Growth'] as const;
const DEFAULT_SELF_WRITE_TTL_MS = 5000;

export interface VaultWatcherOptions {
  debounceMs?: number;
  selfWriteTtlMs?: number;
}

interface SelfWriteEntry {
  sha256: string;
  expiresAt: number;
}

function normalizeRel(relativePath: string): string {
  return relativePath.replace(/\\/g, '/');
}

export class VaultWatcher {
  private readonly onChange: (event: MarkdownFileChangedEvent) => void;
  private readonly debounceMs: number;
  private readonly selfWriteTtlMs: number;
  private vaultPath: string | null = null;
  private watchers: fs.FSWatcher[] = [];
  private timers = new Map<string, NodeJS.Timeout>();
  private lastKnownHashes = new Map<string, string>();
  private selfWriteHashes = new Map<string, SelfWriteEntry>();

  constructor(
    onChange: (event: MarkdownFileChangedEvent) => void,
    options?: VaultWatcherOptions
  ) {
    this.onChange = onChange;
    this.debounceMs = options?.debounceMs ?? 300;
    this.selfWriteTtlMs = options?.selfWriteTtlMs ?? DEFAULT_SELF_WRITE_TTL_MS;
  }

  recordSelfWrite(relativePath: string, sha256: string): () => void {
    const normalized = normalizeRel(relativePath);
    const now = Date.now();

    for (const [key, entry] of this.selfWriteHashes.entries()) {
      if (now > entry.expiresAt) {
        this.selfWriteHashes.delete(key);
      }
    }

    const prevSelfEntry = this.selfWriteHashes.get(normalized);
    const prevKnownHash = this.lastKnownHashes.get(normalized);
    const entry: SelfWriteEntry = {
      sha256,
      expiresAt: now + this.selfWriteTtlMs
    };

    this.selfWriteHashes.set(normalized, entry);
    // Clear lastKnownHashes until the self-write event arrives (or expires),
    // so if the OS drops the self-write event and an external edit reverts to
    // the previous hash, it is not mistakenly suppressed.
    this.lastKnownHashes.delete(normalized);

    return () => {
      if (this.selfWriteHashes.get(normalized) === entry) {
        if (prevSelfEntry && Date.now() <= prevSelfEntry.expiresAt) {
          this.selfWriteHashes.set(normalized, prevSelfEntry);
        } else {
          this.selfWriteHashes.delete(normalized);
        }
      }
      if (prevKnownHash !== undefined && !this.lastKnownHashes.has(normalized)) {
        this.lastKnownHashes.set(normalized, prevKnownHash);
      }
    };
  }

  start(vaultPath: string): void {
    this.stop();
    const resolvedRoot = path.resolve(vaultPath);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      return;
    }

    this.vaultPath = resolvedRoot;

    for (const subdir of WATCHED_SUBDIRS) {
      const dirPath = path.join(resolvedRoot, subdir);
      if (!fs.existsSync(dirPath)) {
        continue;
      }

      try {
        const watcher = fs.watch(dirPath, (_eventType, filename) => {
          if (!filename) {
            return;
          }
          const name = filename.toString();
          if (!name.endsWith('.md') || name.endsWith('.tmp')) {
            return;
          }
          const relativePath = normalizeRel(`${subdir}/${name}`);
          this.scheduleCheck(relativePath);
        });
        watcher.on('error', () => {
          // Ignore transient watcher errors (e.g., folder deleted externally).
        });
        this.watchers.push(watcher);
      } catch {
        // Ignore directories that cannot be watched in current OS state.
      }
    }
  }

  restart(vaultPath: string | null): void {
    this.stop();
    if (vaultPath) {
      this.start(vaultPath);
    }
  }

  stop(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();

    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // Best-effort close.
      }
    }
    this.watchers = [];
    this.lastKnownHashes.clear();
    this.selfWriteHashes.clear();
    this.vaultPath = null;
  }

  private scheduleCheck(relativePath: string): void {
    const existingTimer = this.timers.get(relativePath);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      this.timers.delete(relativePath);
      void this.handleFileChange(relativePath);
    }, this.debounceMs);
    this.timers.set(relativePath, timer);
  }

  private async handleFileChange(relativePath: string): Promise<void> {
    if (!this.vaultPath) {
      return;
    }

    const fullPath = path.join(this.vaultPath, relativePath);
    if (!fs.existsSync(fullPath)) {
      return;
    }

    try {
      const [content, stat] = await Promise.all([
        fs.promises.readFile(fullPath, 'utf8'),
        fs.promises.stat(fullPath)
      ]);
      const sha256 = computeSha256(content);

      const selfEntry = this.selfWriteHashes.get(relativePath);
      if (selfEntry) {
        if (Date.now() <= selfEntry.expiresAt && selfEntry.sha256 === sha256) {
          this.selfWriteHashes.delete(relativePath);
          this.lastKnownHashes.set(relativePath, sha256);
          return;
        }
        this.selfWriteHashes.delete(relativePath);
      }

      if (this.lastKnownHashes.get(relativePath) === sha256) {
        return;
      }

      this.lastKnownHashes.set(relativePath, sha256);
      this.onChange({
        relativePath,
        sha256,
        mtimeMs: stat.mtimeMs
      });
    } catch {
      // File may have been deleted or replaced mid-read.
    }
  }
}
