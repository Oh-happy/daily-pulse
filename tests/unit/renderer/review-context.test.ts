import { expect, it } from 'vitest';
const modulePath = '../../../src/renderer/lib/review-context';
const { workspaceKey, newGoalSteps } = await import(modulePath);

it('scopes sessions by non-credential workspace fields', () => {
  const config = { storageMode: 'hybrid', feishuBase: { appSecret: 'private' } };
  const key = workspaceKey('/vault', config);
  expect(key).not.toContain('private');
  for (const field of ['docContainerMode', 'folderToken', 'wikiSpaceId', 'wikiParentNodeToken'])
    expect(workspaceKey('/vault', { ...config, feishuBase: { [field]: 'changed' } })).not.toBe(key);
});

it('rejects headings and repeated goal steps', () => {
  expect(newGoalSteps('## 计划\n**关键步骤：**\n1. 旧步骤\n- [ ] 新步骤\n2、 新步骤', ['旧步骤'], '计划'))
    .toEqual(['新步骤']);
});
