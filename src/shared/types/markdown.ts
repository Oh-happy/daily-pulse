import type { StorageBackendMode } from './feishu-workspace';
export type MarkdownDocKind = 'daily' | 'weekly' | 'monthly' | 'roadmap' | 'milestones';

export type DualZoneIntegrityErrorCode =
  | 'UNMATCHED_START'
  | 'UNMATCHED_END'
  | 'REVERSED_MARKERS'
  | 'DUPLICATE_MARKERS';

export interface ParsedDualZoneDocument {
  raw: string;
  frontmatter: string | null;
  hasAiMarkers: boolean;
  hasUserMarkers: boolean;
  aiContent: string;
  userContent: string;
  prefixBeforeAi: string;
  suffixAfterAi: string;
  sha256: string;
}

export interface DualZoneReplaceResult {
  content: string;
  strategy:
    | 'replaced_existing_zone'
    | 'inserted_after_frontmatter'
    | 'inserted_at_top'
    | 'created_from_template';
  preservedUserBytes: boolean;
}

export interface MarkdownDocumentListItem {
  periodKey: string;
  relativePath: string;
  mtimeMs: number;
}

export interface RawMarkdownFile {
  content: string;
  sha256: string;
  mtimeMs: number;
}

export interface VaultStatus {
  storageMode?: StorageBackendMode;
  feishuReady?: boolean;
  effectiveReady?: boolean;
  feishuErrorMessage?: string;
  configured: boolean;
  exists: boolean;
  vaultPath: string | null;
  directories: {
    daily: boolean;
    monthly: boolean;
    plans: boolean;
    growth: boolean;
  };
  errorCode?: string;
  errorMessage?: string;
}

export interface MarkdownFileChangedEvent {
  relativePath: string;
  sha256: string;
  mtimeMs: number;
}
