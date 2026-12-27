import { describe, expect, it } from 'vitest';
// The Node composite project excludes renderer sources. Load their web-checked implementations via Vitest.
const modulePath = '../../../src/renderer/lib/editor-state';
const {
  isDraftDirty,
  reconcileExternalSnapshot,
  applySaveSuccess,
  applySaveConflict,
  joinVaultPath
} = await import(modulePath);

describe('editor-state optimistic concurrency & conflict handling', () => {
  const baseSnap = { sha: 'sha-1', body: '初始反思', ai: 'AI 摘要 v1' };
  const externalSnap = { sha: 'sha-2', body: 'Obsidian 修改后的反思', ai: 'AI 摘要 v2' };

  it('initializes draft when prev is undefined', () => {
    const res = reconcileExternalSnapshot(undefined, baseSnap);
    expect(res.outcome).toBe('initialized');
    expect(res.draft).toEqual({ base: baseSnap, text: '初始反思', conflict: false });
    expect(isDraftDirty(res.draft)).toBe(false);
  });

  it('returns unchanged when sha matches without false sync notification', () => {
    const clean = { base: baseSnap, text: '初始反思', conflict: false };
    expect(reconcileExternalSnapshot(clean, baseSnap).outcome).toBe('unchanged');

    const dirty = { base: baseSnap, text: '本地编辑中', conflict: false };
    const res = reconcileExternalSnapshot(dirty, baseSnap);
    expect(res.outcome).toBe('unchanged');
    expect(res.draft).toBe(dirty);
  });

  it('auto-syncs external changes when there are no unsaved local edits', () => {
    const clean = { base: baseSnap, text: '初始反思', conflict: false };
    const res = reconcileExternalSnapshot(clean, externalSnap);
    expect(res.outcome).toBe('synced');
    expect(res.draft).toEqual({ base: externalSnap, text: 'Obsidian 修改后的反思', conflict: false });
  });

  it('raises conflict and preserves local draft when external change collides with unsaved edits', () => {
    const dirty = { base: baseSnap, text: '本地尚未保存的内容', conflict: false };
    const res = reconcileExternalSnapshot(dirty, externalSnap);
    expect(res.outcome).toBe('conflict');
    expect(res.draft.conflict).toBe(true);
    expect(res.draft.text).toBe('本地尚未保存的内容');
    expect(res.draft.base).toBe(baseSnap);
  });

  it('force reloads external snapshot and clears conflict', () => {
    const conflicted = { base: baseSnap, text: '本地冲突草稿', conflict: true };
    const res = reconcileExternalSnapshot(conflicted, externalSnap, { force: true });
    expect(res.outcome).toBe('reloaded');
    expect(res.draft).toEqual({ base: externalSnap, text: 'Obsidian 修改后的反思', conflict: false });
  });

  it('transitions state on save success and save conflict', () => {
    const dirty = { base: baseSnap, text: '新保存内容', conflict: false };
    const conflictDraft = applySaveConflict(dirty, '新保存内容');
    expect(conflictDraft.conflict).toBe(true);
    expect(conflictDraft.text).toBe('新保存内容');

    const savedDraft = applySaveSuccess(conflictDraft, '新保存内容', 'sha-3');
    expect(savedDraft.conflict).toBe(false);
    expect(savedDraft.base.sha).toBe('sha-3');
    expect(savedDraft.base.body).toBe('新保存内容');
    expect(isDraftDirty(savedDraft)).toBe(false);
  });

  it('preserves local draft and conflict flag across external refreshes after MARKDOWN_CONFLICT', () => {
    const dirty = { base: baseSnap, text: '本地未保存草稿', conflict: false };
    const conflicted = applySaveConflict(dirty, '本地未保存草稿');
    expect(conflicted.conflict).toBe(true);

    const sameSha = reconcileExternalSnapshot(conflicted, baseSnap);
    expect(sameSha.outcome).toBe('unchanged');
    expect(sameSha.draft.conflict).toBe(true);
    expect(sameSha.draft.text).toBe('本地未保存草稿');

    const aiOnlyUpdated = { sha: 'sha-ai-2', body: baseSnap.body, ai: 'AI 摘要 v2' };
    const afterAiRefresh = reconcileExternalSnapshot(conflicted, aiOnlyUpdated);
    expect(afterAiRefresh.outcome).toBe('conflict');
    expect(afterAiRefresh.draft.conflict).toBe(true);
    expect(afterAiRefresh.draft.text).toBe('本地未保存草稿');

    const bothUpdated = reconcileExternalSnapshot(conflicted, externalSnap);
    expect(bothUpdated.outcome).toBe('conflict');
    expect(bothUpdated.draft.conflict).toBe(true);
    expect(bothUpdated.draft.text).toBe('本地未保存草稿');
  });

  it('syncs updated AI zone and sha without losing unsaved user edits when disk user body is unchanged', () => {
    const dirty = { base: baseSnap, text: '用户正在手写的新内容', conflict: false };
    const aiRegenerated = { sha: 'sha-ai-2', body: baseSnap.body, ai: '重新生成的 AI 摘要' };

    const res = reconcileExternalSnapshot(dirty, aiRegenerated);
    expect(res.outcome).toBe('synced');
    expect(res.draft.conflict).toBe(false);
    expect(res.draft.text).toBe('用户正在手写的新内容');
    expect(res.draft.base).toEqual(aiRegenerated);
    expect(isDraftDirty(res.draft)).toBe(true);

    const saved = applySaveSuccess(res.draft, res.draft.text, 'sha-saved-3');
    expect(saved.conflict).toBe(false);
    expect(saved.base.ai).toBe('重新生成的 AI 摘要');
    expect(saved.base.sha).toBe('sha-saved-3');
    expect(saved.base.body).toBe('用户正在手写的新内容');
    expect(isDraftDirty(saved)).toBe(false);
  });

  it('joins vault paths safely for empty, POSIX, and Windows paths', () => {
    expect(joinVaultPath(null, 'Daily/2026-12-27.md')).toBe('');
    expect(joinVaultPath('   ', 'Daily/2026-12-27.md')).toBe('');
    expect(joinVaultPath('/Users/me/Vault/', 'Daily/2026-12-27.md')).toBe(
      '/Users/me/Vault/Daily/2026-12-27.md'
    );
    expect(joinVaultPath('C:\\Vault\\', 'Plans/roadmap.md')).toBe('C:\\Vault\\Plans\\roadmap.md');
  });
});
