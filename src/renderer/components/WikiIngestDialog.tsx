import { useState } from 'react';
import type { WikiIngestSource, WikiIngestPlan, WikiPageInput } from '@shared/wiki';
import { ConfirmDialog } from './ConfirmDialog';
import { api, ipc, useRead, failure, notify } from './ui';
import '../styles/wiki.css';

function Preview({ page }: { page: WikiPageInput }) {
  return (
    <div>
      <strong>
        {page.title} · {page.slug}
      </strong>
      <p>
        {page.kind} / {page.category} · {page.tags.join(' · ')}
      </p>
      <p>{page.summary}</p>
      <pre>{page.body}</pre>
      <small>来源 · {page.sources.join('、')}</small>
    </div>
  );
}
export function WikiIngestDialog({
  initial,
  close,
  applied
}: {
  initial?: WikiIngestSource;
  close: () => void;
  applied?: (slug: string) => void;
}) {
  const notes = useRead(() => api.knowledge.list(), []);
  const articles = useRead(() => api.wiki.readings(), []);
  const [selected, set] = useState<WikiIngestSource[]>(initial ? [initial] : []);
  const [raw, setRaw] = useState(''),
    [title, setTitle] = useState('');
  const [plan, preview] = useState<WikiIngestPlan>();
  const [busy, lock] = useState(false),
    [error, show] = useState('');
  async function submit() {
    if (busy) return;
    lock(true);
    show('');
    try {
      if (!plan) {
        const sources = selected.slice();
        if (raw.trim()) sources.push({ type: 'raw', title: title.trim() || '临时摘录', content: raw });
        preview(await ipc(api.wiki.planIngest(sources)));
      } else {
        const slugs = await ipc(api.wiki.applyIngest(plan.token));
        notify('已写入 Wiki · ' + slugs.length + ' 篇');
        applied?.(slugs[0]);
        close();
      }
    } catch (e) {
      show(failure(e));
    } finally {
      lock(false);
    }
  }
  function option(source: WikiIngestSource, label: string) {
    const key = JSON.stringify(source);
    const index = selected.findIndex((s) => JSON.stringify(s) === key);
    return (
      <label key={key}>
        <input
          type="checkbox"
          checked={index >= 0}
          onChange={() => set(index < 0 ? [...selected, source] : selected.filter((_, i) => i !== index))}
        />
        {label}
      </label>
    );
  }
  return (
    <ConfirmDialog
      open
      title={plan ? '确认编译变更' : '编译到 Wiki'}
      subtitle={
        plan
          ? '确认后写入 Wiki，原始资料保持不变'
          : '将向当前 AI 引擎发送所选素材、Wiki 索引和最多 6 篇相关词条。'
      }
      confirmLabel={busy ? (plan ? '写入中…' : '编译中…') : plan ? '确认写入' : '生成预览'}
      onConfirm={() => void submit()}
      onCancel={() => {
        if (!busy) close();
      }}
      description={
        <div className="wiki-dialog">
          {error && <p role="alert">{error}</p>}
          {plan ? (
            <>
              <strong>
                新建 {plan.createPages.length} 篇 · 更新 {plan.updatePages.length} 篇
              </strong>
              <p>{plan.indexSummary}</p>
              <p>日志 · {plan.logEntry}</p>
              {plan.createPages.map((p) => (
                <details open key={p.slug}>
                  <summary>新建 · {p.title}</summary>
                  <Preview page={p} />
                </details>
              ))}
              {plan.updatePages.map((p, i) => (
                <details open key={p.slug}>
                  <summary>更新 · {p.title}</summary>
                  <div className="wiki-compare">
                    <section>
                      当前
                      <Preview page={plan.previous[i]} />
                    </section>
                    <section>
                      拟写入
                      <Preview page={p} />
                    </section>
                  </div>
                </details>
              ))}
              <button
                disabled={busy}
                onClick={() => {
                  preview(undefined);
                  show('');
                }}
              >
                重新选择素材
              </button>
            </>
          ) : (
            <fieldset disabled={busy}>
              <legend>已选 {selected.length} 份 · 最多 20 份</legend>
              <h4>知识笔记</h4>
              {notes?.map((p) => option({ type: 'knowledge', fileName: p.fileName }, p.title))}
              <h4>阅读收藏</h4>
              {articles?.map((p) => option({ type: 'reading', id: p.id }, p.title))}
              <h4>临时摘录</h4>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="来源标题" />
              <textarea
                placeholder="粘贴补充材料（可选）"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
              />
            </fieldset>
          )}
        </div>
      }
    />
  );
}
