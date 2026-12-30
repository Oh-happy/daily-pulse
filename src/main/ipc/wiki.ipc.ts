import { IPC_CHANNELS } from '@shared/ipc/channels';
import type { WikiIngestSource, WikiIngestPlan, WikiPageInput, WikiQueryResult } from '@shared/wiki';
import { WikiStore, invalid } from '../wiki/wiki-store';
import {
  applyIngestPlan,
  lintWiki,
  planIngest,
  queryWiki,
  saveQueryAnswerToWiki
} from '../wiki/wiki-compiler';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

export function registerWikiIpcHandlers(deps: IpcDependencies) {
  const store = () => {
    const status = deps.vaultManager.getVaultStatus();
    return new WikiStore(status.exists ? status.vaultPath : null);
  };
  const ai = () => deps.aiRouter ?? invalid('请先配置 AI 引擎');
  const pending = new Map<number, { root: string; plan: WikiIngestPlan; expires: number }>();
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_LIST), () => store().listPages());
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_READ), (_, slug: string) => store().readPage(slug));
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_SAVE), (_, page: WikiPageInput) => store().savePage(page));
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_DELETE), (_, slug: string, revision: string) => {
    if (!revision) invalid('请重新打开待删除的词条');
    store().deletePage(slug, revision);
  });
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_READ_ASSET), (_, src: string) => store().asset(src));
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_READ_INDEX), () => store().readIndex());
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_READ_LOG), () => store().readLog());
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_READINGS), () => store().readings());
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_GET_GRAPH), () => store().getGraph());
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_PLAN_INGEST), async (e, sources: WikiIngestSource[]) => {
    const db = store(),
      id = e.sender.id;
    const plan = await planIngest(ai(), db, sources);
    const expires = Date.now() + 1800000;
    pending.set(id, { root: db.root, plan, expires });
    setTimeout(() => {
      if (pending.get(id)?.expires === expires) pending.delete(id);
    }, 1800000).unref();
    return plan;
  });
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_APPLY_INGEST), (e, token: string) => {
    const db = store(),
      preview = pending.get(e.sender.id);
    if (!preview || preview.root !== db.root || preview.plan.token !== token || preview.expires <= Date.now())
      invalid('预览已失效，请重新编译');
    pending.delete(e.sender.id);
    return applyIngestPlan(db, preview.plan);
  });
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_QUERY), (_, q: string) => queryWiki(ai(), store(), q));
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_SAVE_QUERY_ANSWER), (_, q: string, r: WikiQueryResult) =>
    saveQueryAnswerToWiki(store(), q, r)
  );
  wrapIpc(trackRegisteredChannel(IPC_CHANNELS.WIKI_LINT), (_, deep: boolean) =>
    lintWiki(deep === true ? ai() : undefined, store())
  );
}
