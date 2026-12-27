import type { VaultConfig } from '@shared/types';

export function workspaceKey(path: string | null, config: VaultConfig) {
  const c = config.feishuBase;
  return JSON.stringify([path, config.storageMode ?? 'local', c?.docContainerMode,
    c?.folderToken, c?.wikiSpaceId, c?.wikiParentNodeToken]);
}

export function newGoalSteps(answer: string, existing: string[], title: string) {
  const normalize = (s: string) => s.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
  const seen = new Set([...existing, title].map(normalize));
  const result: string[] = [];
  for (const raw of answer.split(/\r?\n/)) {
    const line = normalize(raw.replace(/^\s*(?:[-*+]\s+|\d+[.、)）]\s*)?(?:\[[ xX]\]\s*)?/, ''));
    if (!line || /^#|[：:]$|^(?:目标拆解|关键步骤|执行步骤|行动计划|步骤拆解|建议步骤)$/.test(line) || seen.has(line)) continue;
    result.push(line);
    seen.add(line);
  }
  return result;
}
