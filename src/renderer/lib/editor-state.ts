export type EditorSnapshot = { sha?: string; body: string; ai: string };
export type EditorDraft = { base: EditorSnapshot; text: string; conflict: boolean };
export type ExternalMergeOutcome =
  | 'initialized'
  | 'unchanged'
  | 'synced'
  | 'conflict'
  | 'reloaded';

export function isDraftDirty(draft?: EditorDraft): boolean {
  return !!draft && draft.text !== draft.base.body;
}

export function reconcileExternalSnapshot(
  prev: EditorDraft | undefined,
  incoming: EditorSnapshot,
  options?: { force?: boolean }
): { draft: EditorDraft; outcome: ExternalMergeOutcome } {
  if (!prev) {
    return {
      draft: { base: incoming, text: incoming.body, conflict: false },
      outcome: 'initialized'
    };
  }

  if (options?.force) {
    return {
      draft: { base: incoming, text: incoming.body, conflict: false },
      outcome: 'reloaded'
    };
  }

  if (prev.base.sha === incoming.sha) {
    if (!prev.conflict && prev.text === prev.base.body) {
      return {
        draft: { ...prev, base: incoming, text: incoming.body },
        outcome: 'unchanged'
      };
    }
    return { draft: prev, outcome: 'unchanged' };
  }

  if (!prev.conflict && incoming.body === prev.base.body && incoming.sha !== prev.base.sha) {
    return {
      draft: {
        ...prev,
        base: incoming
      },
      outcome: 'synced'
    };
  }

  if (prev.text !== prev.base.body || prev.conflict) {
    return {
      draft: { ...prev, conflict: true },
      outcome: 'conflict'
    };
  }

  return {
    draft: { base: incoming, text: incoming.body, conflict: false },
    outcome: 'synced'
  };
}

export function applySaveSuccess(
  draft: EditorDraft,
  savedText: string,
  newSha256: string
): EditorDraft {
  return {
    text: savedText,
    base: { ...draft.base, sha: newSha256, body: savedText },
    conflict: false
  };
}

export function applySaveConflict(draft: EditorDraft, attemptedText: string): EditorDraft {
  return {
    ...draft,
    text: attemptedText,
    conflict: true
  };
}

export function joinVaultPath(
  vaultPath: string | null | undefined,
  relativePath: string
): string {
  const base = vaultPath?.trim();
  if (!base) return '';
  const sep = base.includes('\\') ? '\\' : '/';
  const cleanBase = base.replace(/[\\/]+$/, '');
  const cleanRel = relativePath.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep);
  return `${cleanBase}${sep}${cleanRel}`;
}
