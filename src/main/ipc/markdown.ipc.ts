import { IPC_CHANNELS } from '@shared/ipc/channels';
import type {
  MarkdownDocKind,
  MarkdownDocumentListItem,
  ParsedDualZoneDocument,
  RawMarkdownFile,
  VaultStatus
} from '@shared/types';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

export function registerMarkdownIpcHandlers(deps: IpcDependencies): void {
  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.MARKDOWN_GET_VAULT_STATUS),
    async (): Promise<VaultStatus> => {
      const local = deps.vaultManager.getVaultStatus();
      if (!deps.feishuWorkspaceService) return local;
      const status = await deps.feishuWorkspaceService.getStatus();
      return {
        ...local,
        ...(status.storageMode === 'feishu'
          ? { errorCode: undefined, errorMessage: undefined }
          : {}),
        storageMode: status.storageMode,
        effectiveReady: status.effectiveReady,
        feishuReady: status.feishuDocConfigured,
        feishuErrorMessage: status.issues.join('；') || undefined
      };
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.MARKDOWN_LIST_FILES),
    async (_event, kind: 'daily' | 'weekly' | 'monthly'): Promise<MarkdownDocumentListItem[]> => {
      return deps.vaultManager.listDocuments(kind);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.MARKDOWN_READ_DOCUMENT),
    async (
      _event,
      kind: MarkdownDocKind,
      periodKey?: string
    ): Promise<ParsedDualZoneDocument | null> => {
      return deps.vaultManager.readDocument(kind, periodKey);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.MARKDOWN_SAVE_USER_ZONE),
    async (
      _event,
      kind: 'daily' | 'weekly' | 'monthly',
      periodKey: string,
      userMarkdown: string,
      expectedSha256?: string | null
    ): Promise<{ filePath: string; sha256: string }> => {
      return deps.vaultManager.writeUserZone(kind, periodKey, userMarkdown, expectedSha256);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.MARKDOWN_READ_RAW_FILE),
    async (_event, relativePath: string): Promise<RawMarkdownFile | null> => {
      return deps.vaultManager.readRawFile(relativePath);
    }
  );

  wrapIpc(
    trackRegisteredChannel(IPC_CHANNELS.MARKDOWN_SAVE_RAW_FILE),
    async (
      _event,
      relativePath: string,
      content: string,
      expectedSha256?: string,
      options?: { exclusiveCreate?: boolean; expectedVaultPath?: string }
    ): Promise<{ sha256: string; mtimeMs: number; previous?: string }> => {
      const hybrid =
        relativePath === 'Plans/roadmap.md' &&
        deps.settingsRepo.getSection('vault.config', { storageMode: 'local' }).storageMode ===
          'hybrid';
      const previous = hybrid
        ? await deps.vaultManager.readRawFile(relativePath).catch(() => undefined)
        : undefined;
      const saved = await deps.vaultManager.writeRawFile(
        relativePath,
        content,
        expectedSha256,
        options
      );
      return hybrid && previous !== undefined
        ? { ...saved, previous: previous?.content ?? '' }
        : saved;
    }
  );
}
