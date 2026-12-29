import { newGoalSteps, workspaceKey } from '../lib/review-context';
import { scrubSensitiveText } from '@shared/web-safety';
import { weekDates, weekStart } from '@shared/iso-week';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BrowserCapture, StorageBackendMode } from '@shared/types';
import type { ApplyInput, ChatMessage, Scene } from '@shared/types/review-chat';
import { nextFocusAfterTab } from '../lib/memo-drawer';
import { tasks } from '../lib/roadmap';
import { Action, api, failure, ipc, notify, useSpace } from './ui';
import { Markdown } from './Markdown';
import { collectArticle } from './ReadingLibrary';
import { ThinkingDots } from './LoadingIndicators';

const useDrawerLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function overlayShortcut(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.altKey || !(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key === 'j' || key === 'k') return key;
}

export type ChatTarget = { key: string; title: string } & (
  | { scene: 'daily' | 'weekly' | 'monthly' | 'global' }
  | { scene: 'browser'; page: BrowserCapture }
  | { scene: 'goal'; steps: string[]; body: string; append: (text: string) => Promise<boolean> }
);
type Context = { body: string; report?: Omit<ApplyInput, 'content'> };
type Turn = ChatMessage & { route?: string; report?: Context['report'] };
const sessions = new Map<string, Turn[]>();
export function clearReviewSessions() { sessions.clear(); }
const suggestions: Record<Scene, string[]> = {
  daily: ['精简突出核心成果', '对照长期目标查偏差', '展开今日重点'],
  weekly: ['总结本周关键进展', '对照上周决策查偏差', '规划下周行动'],
  monthly: ['精简突出核心成果', '对照长期目标查偏差', '展开本月重点'],
  goal: ['拆解可执行的关键步骤', '诊断目前的卡点'],
  browser: ['提炼核心论点', '结合我的长期目标，哪些行动可以落地？'],
  global: ['梳理今日重点', '规划明日待办优先级']
};

async function loadContext(
  target: ChatTarget,
  mode: StorageBackendMode,
  local: boolean
): Promise<Context> {
  const { scene, key } = target;
  if (scene === 'goal') return { body: target.body };
  const read = async (path: string) =>
    local ? ((await ipc(api.markdown.readRawFile(path)))?.content ?? '') : '';
  const goals = '长期目标\n' + scrubSensitiveText(await read('Plans/goals.md')).slice(0, 4500);
  if (scene === 'browser')
    return { body: [target.page.url, target.page.excerpt, goals].join('\n') };
  if (scene === 'global') {
    const [snapshots, usage, notes, todo] = await Promise.all([
      ipc(api.collectors.getSnapshots(key)),
      ipc(api.appTracker.getDailyStats(key)),
      ipc(api.notes.list({ date: key })),
      mode === 'feishu'
        ? ipc(api.feishuWorkspace.listPlans()).then((rows) =>
            rows.filter((r) => r.status !== '已完成').map((r) => r.title + ' ' + r.period)
          )
        : api.workdesk?.modelRoadmap
          ? ipc(api.workdesk.modelRoadmap()).catch(() => null).then(text => tasks(text ?? '')
              .filter(t => !t.done).map(t => t.displayName + ' ' + (t.dueDate ?? '')))
          : Promise.resolve([])
    ]);
    const counts = snapshots.map((s) => [s.collectorId, s.items.length, s.stats]);
    return {
      body: [
        '今日概览 · 专注分钟 ' +
          Math.round(usage.totalActiveSec / 60) +
          ' · 随手记 ' +
          notes.length,
        JSON.stringify(counts, (_, v) => typeof v === 'string' ? scrubSensitiveText(v) : v).slice(0, 2500),
        goals,
        '今日随手记\n' +
          notes
            .map((n) => scrubSensitiveText(n.content))
            .join('\n')
            .slice(0, 8000),
        '未完成待办\n' + todo.map(scrubSensitiveText).join('\n').slice(0, 8000)
      ].join('\n')
    };
  }
  const dates = scene === 'weekly' ? weekDates(weekStart(key)) : undefined;
  const [file, cloud, notes] = await Promise.all([
    mode === 'feishu' ? null : ipc(api.markdown.readDocument(scene, key)),
    mode === 'local' || scene === 'weekly'
      ? null
      : ipc(api.feishuWorkspace.readDoc(scene, key)).catch((error) => {
          if (mode === 'feishu') throw error;
          notify('飞书文档暂不可读，本次仅使用本地报告。');
          return null;
        }),
    ipc(
      api.notes.list(
        scene === 'daily'
          ? { date: key }
          : scene === 'weekly'
            ? { fromDate: dates![0], toDate: dates![6] }
          : {
              fromDate: key + '-01',
              toDate:
                key + '-' + new Date(Number(key.slice(0, 4)), Number(key.slice(5)), 0).getDate()
            }
      )
    )
  ]);
  const report = file ?? cloud;
  const personal = [report?.userContent, cloud?.extraUserContent].filter(Boolean).join('\n');
  return {
    body: [
      'AI 总结\n' + scrubSensitiveText(report?.aiContent ?? '').slice(0, 9000),
      '个人手写区\n' + scrubSensitiveText(personal).slice(0, 7000),
      goals,
      '随手记\n' +
        notes
          .filter((n) => scene === 'weekly' || n.noteDate.startsWith(key))
          .map((n) => scrubSensitiveText(n.content))
          .join('\n')
          .slice(0, 3200)
    ].join('\n'),
    report: {
      kind: scene,
      period: key,
      ...(mode !== 'feishu' && { expectedSha256: file?.sha256 ?? null }),
      ...(cloud && { expectedRevisionId: cloud.revisionId, expectedDocumentId: cloud.documentId })
    }
  };
}

export function ReviewChatDrawer({ target, requestToken, close }: { target: ChatTarget; requestToken: number; close: () => void }) {
  const { day, vault, settings, storageMode, refresh } = useSpace();
  const session = JSON.stringify([workspaceKey(vault.vaultPath, settings['vault.config']), target.scene, target.key]);
  const [turns, setTurns] = useState<Turn[]>(() => sessions.get(session) ?? []);
  const [context, setContext] = useState<Context>();
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const state = closing ? 'closing' : 'open';
  const input = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const activeRequest = useRef<number>();
  const closeTimer = useRef<number>();
  function requestClose() {
    if (activeRequest.current !== requestToken || closeTimer.current !== undefined) return;
    setClosing(true);
    cancel();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    closeTimer.current = window.setTimeout(close, reduced ? 140 : 200);
  }
  useDrawerLayoutEffect(() => {
    return () => cancel(false);
  }, []);
  useDrawerLayoutEffect(() => {
    cancel();
    activeRequest.current = requestToken;
    setClosing(false);
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      if (overlayShortcut(event)) return;
      const exiting = closeTimer.current !== undefined;
      if (!exiting && event.key === 'Tab' && dialog.current) {
        event.preventDefault();
        event.stopPropagation();
        const next = nextFocusAfterTab(document.activeElement, dialog.current, event.shiftKey);
        (next instanceof HTMLElement ? next : dialog.current).focus();
        return;
      }
      if (!exiting && event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      if (!exiting) requestClose();
    }
    window.addEventListener('keydown', onKey, true);
    return () => {
      activeRequest.current = undefined;
      window.clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
      window.removeEventListener('keydown', onKey, true);
    };
  }, [requestToken]);
  useDrawerLayoutEffect(() => {
    if (closing || busy) dialog.current?.focus();
    else input.current?.focus();
  }, [requestToken, closing, busy]);
  const pending = useRef<{ token: number; text: string; turns: Turn[] }>();
  const end = useRef<HTMLDivElement>(null);
  function cancel(restore = true) {
    const generation = pending.current;
    if (!generation) return;
    pending.current = undefined;
    if (restore) {
      setDraft(generation.text);
      setTurns(generation.turns);
      setBusy(false);
    }
    void api.reviewChat.cancel();
  }
  useEffect(() => {
    let active = true;
    void loadContext(target, storageMode, vault.exists)
      .then((value) => {
        if (active) setContext(value);
      })
      .catch((e) => {
        if (active) setError(failure(e));
      });
    return () => {
      active = false;
    };
  }, [target, storageMode, vault.exists]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [turns, busy]);
  function remember(next: Turn[]) {
    const recent = next.slice(-24);
    sessions.set(session, recent);
    if (sessions.size > 40) sessions.delete(sessions.keys().next().value!);
    setTurns(recent);
  }
  async function send(text: string) {
    if (closeTimer.current !== undefined || !context || !text.trim() || busy || pending.current) return;
    const next: Turn[] = [...turns, { role: 'user', content: text.trim() }];
    const generation = { token: requestToken, text, turns };
    pending.current = generation;
    const isCurrent = () => activeRequest.current === generation.token && pending.current === generation;
    setBusy(true);
    setDraft('');
    setError('');
    setTurns(next);

    try {
      const result = await ipc(
        api.reviewChat.send({
          scene: target.scene,
          contextKey: target.key,
          contextTitle: target.title,
          contextBody: context.body,
          messages: next.slice(-12).map(({ role, content }) => ({ role, content }))
        })
      );
      if (!isCurrent()) return;
      remember([
          ...next,
          {
            role: 'assistant',
            content: result.reply,
            report: context.report,
            route: [result.providerUsed, result.modelUsed, result.fallbackUsed ? '备用引擎' : '']
              .filter(Boolean)
              .join(' · ')
          }
        ]);
    } catch (e) {
      if (!isCurrent()) return;
      setError(failure(e));
      setDraft(text);
      setTurns(turns);
    } finally {
      if (isCurrent()) {
        pending.current = undefined;
        setBusy(false);
      }
    }
  }
  return (
    <div className="shade chat-shade" data-state={state} onClick={requestClose}>
      <section
        ref={dialog}
        tabIndex={-1}
        className="review-chat"
        data-state={state}
        role="dialog"
        aria-modal="true"
        aria-label="AI 对话"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={event => {
          // Let the IME handle Escape without dismissing an underlying goals dialog.
          if (event.key === 'Escape') event.stopPropagation();
        }}
        onClickCapture={(event) => {
          if (closeTimer.current !== undefined) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
      >
        <div className="row">
          <h2 className="grow">{target.title}</h2>
          <button disabled={busy} onClick={() => remember([])}>
            清空
          </button>
          <button onClick={requestClose}>收起</button>
        </div>
        <small>
          {context
            ? '发送时将附带当前场景资料，使用已配置的 AI 引擎。'
            : error
              ? '上下文加载失败'
              : '正在读取上下文…'}
        </small>
        <div className="chat-turns" aria-live="polite">
          {turns.map((turn, i) => (
            <div key={i} className={'chat-turn ' + turn.role}>
              {turn.role === 'user' ? (
                turn.content
              ) : (
                <>
                  <small>{turn.route}</small>
                  <Markdown text={turn.content} />
                  <div className="row">
                    {turn.report && (
                      <Action
                        disabled={busy}
                        run={async () => {
                          const result = await ipc(
                            api.reviewChat.apply({ ...turn.report!, content: turn.content })
                          );
                          refresh();
                          notify(result.warning ?? '已应用到 AI 总结区');
                          requestClose();
                        }}
                      >
                        应用到 AI 总结区
                      </Action>
                    )}
                    {target.scene === 'goal' && (
                      <Action
                        run={async () => {
                          const lines = newGoalSteps(turn.content, target.steps, target.title);
                          if (!lines.length) notify('没有可追加的新步骤');
                          if (lines.length && (await target.append(lines.join('\n')))) requestClose();
                        }}
                      >
                        追加为关键步骤
                      </Action>
                    )}
                    {target.scene === 'browser' && (
                      <Action
                        disabled={!vault.exists}
                        run={() => collectArticle(target.page, day, vault.vaultPath, turn.content)}
                      >
                        收藏到好文精读
                      </Action>
                    )}
                    <Action
                      run={async () => {
                        await ipc(
                          api.notes.create({
                            noteDate: day,
                            category: 'memo',
                            tags: ['AI 复盘'],
                            content: turn.content
                          })
                        );
                        notify('已写入今日随手记');
                      }}
                    >
                      写入随手记
                    </Action>
                  </div>
                </>
              )}
            </div>
          ))}
          {busy && (
            <div className="chat-thinking" role="status">
              <ThinkingDots label="正在生成…" />
            </div>
          )}
          <div ref={end} />
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="row">
          {suggestions[target.scene].map((text) => (
            <button disabled={!context || busy} key={text} onClick={() => void send(text)}>
              {text}
            </button>
          ))}
        </div>
        <textarea
          ref={input}
          rows={3}
          maxLength={8000}
          disabled={busy}
          placeholder="继续追问，Shift + Enter 换行"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              void send(draft);
            }
          }}
        />
        {busy ? (
          <button onClick={() => cancel()}>停止生成</button>
        ) : (
          <button
            className="primary"
            disabled={!context || !draft.trim()}
            onClick={() => void send(draft)}
          >
            发送
          </button>
        )}
      </section>
    </div>
  );
}
