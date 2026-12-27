import { useEffect, useRef, useState } from 'react';
import { isSecureLink, type FeishuDualZoneDoc } from '@shared/types';
import { Action, api, ipc, mod, notify, report, useRead, useSpace } from './ui';
import { unwrapIpcResult } from '../lib/ipc-client';
import { Markdown } from './Markdown';

export function CloudLink({ url, table = false }: { url?: string | null; table?: boolean }) {
  const { openBrowser } = useSpace();
  if (!isSecureLink(url)) return null;
  return (
    <Action run={() => openBrowser(url)}>
      {table ? '在飞书多维表格中打开' : '在飞书中打开'}
    </Action>
  );
}
export function FeishuDocEditor({
  kind,
  period,
  focusQuery
}: {
  kind: 'daily' | 'monthly';
  period: string;
  focusQuery?: string;
}) {
  const { version, refresh } = useSpace();
  const [reload, bump] = useState(0);
  const doc = useRead(
    () => api.feishuWorkspace.readDoc(kind, period),
    [kind, period, version, reload]
  );
  const [base, setBase] = useState<FeishuDualZoneDoc>();
  const [raw, toggle] = useState(false),
    [text, edit] = useState(''),
    [conflict, warn] = useState(false),
    [busy, lock] = useState(false);
  const dirty = !!base && text !== base.userContent;
  const saving = useRef(false);
  useEffect(() => {
    if (doc && !dirty && !saving.current) {
      setBase(doc);
      edit(doc.userContent);
    }
  }, [doc]);
  async function save(force = false) {
    if (!base || saving.current || !dirty || (!force && conflict)) return;
    saving.current = true;
    lock(true);
    try {
      const r = await api.feishuWorkspace.saveUserZone(
        kind,
        period,
        text,
        force ? undefined : (base.revisionId ?? undefined)
      );
      if (!r.ok && r.error.code === 'FEISHU_DOC_CONFLICT') {
        warn(true);
        return;
      }
      const saved = unwrapIpcResult(r);
      setBase({ ...base, ...saved, userContent: text });
      warn(false);
      notify('手写区已保存到飞书');
      refresh();
    } finally {
      saving.current = false;
      lock(false);
    }
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save().catch(report);
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  if (!base)
    return (
      <section>
        正在读取云文档… <button onClick={() => bump((n) => n + 1)}>重试</button>
      </section>
    );
  return (
    <div className="stack" data-dirty={dirty}>
      <div className="row">
        <small className="grow">
          重新生成只修改 AI 区。手写区按 Markdown 保存，图片、表格等复杂内容请在飞书编辑。
        </small>
        <CloudLink url={base.documentUrl} />
      </div>
      {base.extraUserContent && (
        <details>
          <summary>检测到手写区外还有内容，保存时将保留</summary>
          <pre>{base.extraUserContent}</pre>
        </details>
      )}
      {conflict && (
        <div className="notice warn row">
          飞书端已有修改
          <Action
            run={async () => {
              const latest = await ipc(api.feishuWorkspace.readDoc(kind, period));
              setBase(latest);
              edit(latest.userContent);
              warn(false);
            }}
          >
            重新加载飞书最新版
          </Action>
          <Action run={() => save(true)}>覆盖保存我的修改</Action>
          <Action run={() => navigator.clipboard.writeText(text)}>复制我的修改</Action>
        </div>
      )}
      <div className="cols">
        <section>
          <div className="row">
            <h2>AI 总结 · 只读</h2>
            <button onClick={() => toggle(!raw)}>{raw ? '预览' : '原文'}</button>
            <Action run={() => navigator.clipboard.writeText(base.aiContent)}>复制</Action>
          </div>
          {raw ? (
            <pre>{base.aiContent}</pre>
          ) : (
            <Markdown
              text={base.aiContent || '暂无总结，点击生成开始复盘。'}
              focusQuery={focusQuery}
            />
          )}
        </section>
        <section>
          <div className="row">
            <h2>个人手写区{dirty ? ' · 未保存' : ''}</h2>
            <Action className="primary" disabled={!dirty || conflict || busy} run={() => save()}>
              保存 {mod}+S
            </Action>
          </div>
          <textarea
            className="editor"
            maxLength={500000}
            disabled={busy}
            value={text}
            onChange={(e) => edit(e.target.value)}
          />
        </section>
      </div>
    </div>
  );
}
