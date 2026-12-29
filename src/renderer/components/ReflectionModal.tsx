import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { LoaderCircle, LockKeyhole, PenLine, X } from 'lucide-react';
import { initialReflection } from '@shared/initial-reflection';
import {
  REFLECTION_FIELD_META,
  hasSubstantiveReflection,
  parseReflectionMarkdown,
  serializeReflectionForm,
  type ParsedReflectionForm,
  type ReflectionFormFields,
  type ReflectionPeriodKind
} from '@shared/reflection-form';
import { IpcClientError } from '../lib/ipc-client';
import { isMemoSaveKey, nextFocusAfterTab } from '../lib/memo-drawer';
import { api, failure, ipc, mod, notify, report, useRead, useSpace } from './ui';

function toFields(parsed: ParsedReflectionForm): ReflectionFormFields {
  return {
    summary: parsed.summary,
    plans: parsed.plans,
    insights: parsed.insights
  };
}

function sameFields(a: ReflectionFormFields, b: ReflectionFormFields): boolean {
  return a.summary === b.summary && a.plans === b.plans && a.insights === b.insights;
}

function periodDocPath(kind: ReflectionPeriodKind, period: string): string {
  return (kind === 'daily' ? 'Daily/' : kind === 'weekly' ? 'Weekly/' : 'Monthly/') + period + '.md';
}

export function ReflectionModal({
  kind,
  period,
  close,
  initialDoc
}: {
  kind: ReflectionPeriodKind;
  period: string;
  close: () => void;
  initialDoc?: { userContent: string; sha256?: string };
}) {
  const { refresh } = useSpace();
  const meta = REFLECTION_FIELD_META[kind];
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const firstInputRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);
  const saving = useRef(false);
  const seq = useRef(0);
  const requestCloseRef = useRef<() => void>(() => {});
  const saveRef = useRef<() => Promise<void>>(async () => {});

  const initialParsed = initialDoc
    ? parseReflectionMarkdown(initialDoc.userContent || initialReflection[kind], kind)
    : null;

  const [loaded, setLoaded] = useState(Boolean(initialDoc));
  const [loadError, setLoadError] = useState('');
  const [parsed, setParsed] = useState<ParsedReflectionForm>(
    () => initialParsed ?? parseReflectionMarkdown(initialReflection[kind], kind)
  );
  const [fields, setFields] = useState<ReflectionFormFields>(
    () => (initialParsed ? toFields(initialParsed) : { summary: '', plans: '', insights: '' })
  );
  const [baseline, setBaseline] = useState<ReflectionFormFields>(
    () => (initialParsed ? toFields(initialParsed) : { summary: '', plans: '', insights: '' })
  );
  const [baseSha, setBaseSha] = useState<string | undefined>(initialDoc?.sha256);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);

  const dirty = loaded && !sameFields(fields, baseline);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const hasPreservedExtras =
    Boolean(parsed.leadingExtra.trim()) || parsed.extraSections.length > 0;

  async function reloadExternal() {
    if (dirtyRef.current && !window.confirm('放弃未保存的个人反思并重新加载外部版本？')) return;
    setBusy(true);
    try { await loadDoc(true); }
    finally { if (mounted.current) setBusy(false); }
  }

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(serializeReflectionForm(fields, parsed, kind));
      notify('已复制');
    } catch (error) {
      report(error);
    }
  }

  async function loadDoc(force = false) {
    const current = ++seq.current;
    try {
      const doc = await ipc(api.markdown.readDocument(kind, period));
      if (!mounted.current || current !== seq.current || saving.current) return;
      if (!force && dirtyRef.current) {
        if (doc?.sha256 && doc.sha256 !== baseSha) {
          setConflict(true);
        }
        return;
      }
      const nextParsed = parseReflectionMarkdown(doc?.userContent ?? initialReflection[kind], kind);
      const nextFields = toFields(nextParsed);
      setParsed(nextParsed);
      setFields(nextFields);
      setBaseline(nextFields);
      setBaseSha(doc?.sha256);
      setConflict(false);
      setLoadError('');
      setLoaded(true);
    } catch (error) {
      if (!mounted.current || current !== seq.current) return;
      setLoadError(failure(error));
      setLoaded(true);
    }
  }

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!initialDoc) {
      void loadDoc(true);
    }
    const targetPath = periodDocPath(kind, period);
    const offFile = api.markdown.onFileChanged((event) => {
      if (event.relativePath.replaceAll('\\', '/') === targetPath && !saving.current) {
        void loadDoc(false);
      }
    });
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        requestCloseRef.current();
      } else if (event.key === 'Tab' && dialogRef.current) {
        const next = nextFocusAfterTab(document.activeElement, dialogRef.current, event.shiftKey);
        if (next instanceof HTMLElement) {
          event.preventDefault();
          next.focus();
        }
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        void saveRef.current();
      }
    }
    window.addEventListener('keydown', onKey, true);
    return () => {
      mounted.current = false;
      seq.current++;
      offFile();
      window.removeEventListener('keydown', onKey, true);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [kind, period]);

  useEffect(() => {
    if (loaded) firstInputRef.current?.focus();
  }, [loaded]);

  function requestClose() {
    if (saving.current) return;
    if (dirty && !confirm('存在未保存的个人反思修改，确定放弃并关闭？')) return;
    close();
  }

  async function save(force = false) {
    if (!loaded || saving.current || (!force && conflict)) return;
    saving.current = true;
    setBusy(true);
    setLoadError('');
    seq.current++;
    try {
      const expectedSha256 = force ? undefined : baseSha;
      if (!force && !expectedSha256) {
        const latest = await ipc(api.markdown.readDocument(kind, period));
        if (latest?.sha256) {
          throw new IpcClientError({ code: 'MARKDOWN_CONFLICT', message: '外部文件已创建' });
        }
      }
      const nextMarkdown = serializeReflectionForm(fields, parsed, kind);
      const result = await ipc(api.markdown.saveUserZone(kind, period, nextMarkdown, force ? undefined : expectedSha256 ?? null));
      if (mounted.current) {
        setBaseSha(result.sha256);
        setBaseline(fields);
        setConflict(false);
        notify('个人反思已保存');
        refresh();
        close();
      }
    } catch (error) {
      if (error instanceof IpcClientError && error.code === 'MARKDOWN_CONFLICT') {
        if (mounted.current) setConflict(true);
      } else {
        if (mounted.current) setLoadError(failure(error));
        report(error);
      }
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => {
    requestCloseRef.current = requestClose;
    saveRef.current = () => save(false);
  });

  function onFieldKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (isMemoSaveKey(event.key, event.ctrlKey, event.metaKey, event.altKey)) {
      event.preventDefault();
      void save(false);
    }
  }

  const periodLabel = kind === 'daily' ? '日报' : kind === 'weekly' ? '周报' : '月报';

  return (
    <div
      className="shade reflection-shade"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        ref={dialogRef}
        className="dialog reflection-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="row">
          <div className="grow">
            <h2 id={titleId}>✍️ 写个人反思 · {period}</h2>
            <small>{periodLabel}独立手写区 · 用普通文字分块记录，无需编写 Markdown 语法</small>
          </div>
          <button
            type="button"
            aria-label="关闭个人反思弹窗"
            disabled={busy}
            onClick={requestClose}
          >
            <X />
          </button>
        </div>

        {conflict && (
          <div className="notice warn row" role="alert">
            <span className="grow">文档已在外部修改，为避免覆盖外部内容，请先选择操作。</span>
            <button type="button" disabled={busy} onClick={reloadExternal}>
              重新加载外部版本
            </button>
            <button type="button" disabled={busy} onClick={copyDraft}>
              复制我的修改
            </button>
            <button type="button" disabled={busy} onClick={() => void save(true)}>
              覆盖保存我的修改
            </button>
          </div>
        )}

        {loadError && !conflict && (
          <div className="notice warn" role="alert">
            {loadError}
          </div>
        )}

        {!loaded ? (
          <small>正在读取个人反思…</small>
        ) : (
          <div className="reflection-fields">
            {(['summary', 'plans', 'insights'] as const).map((key, index) => (
              <label key={key} className="reflection-field">
                <span>{meta[key].label}</span>
                <textarea
                  ref={index === 0 ? firstInputRef : undefined}
                  rows={key === 'summary' ? 5 : 3}
                  disabled={busy}
                  value={fields[key]}
                  placeholder={meta[key].placeholder}
                  onKeyDown={onFieldKeyDown}
                  onChange={(event) =>
                    setFields((prev) => ({ ...prev, [key]: event.target.value }))
                  }
                />
              </label>
            ))}
          </div>
        )}

        {hasPreservedExtras && (
          <small className="reflection-preserve-hint">
            已自动保留文档中原有的自定义段落，保存时不会丢失。
          </small>
        )}

        <div className="row reflection-footer">
          <span className="editorial-lock-note">
            <LockKeyhole />
            独立保存在手写区 · 重新生成 AI 总结永不覆盖
          </span>
          <span className="grow" />
          <button type="button" disabled={busy} onClick={requestClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!loaded || busy || conflict || (!dirty && Boolean(baseSha))}
            aria-busy={busy}
            onClick={() => void save(false)}
          >
            {busy && <LoaderCircle className="animate-spin" />}
            保存反思 ({mod}+S)
          </button>
        </div>
      </section>
    </div>
  );
}

export function ReflectionTriggerButton({
  kind,
  period,
  fileVersion = 0
}: {
  kind: ReflectionPeriodKind;
  period: string;
  fileVersion?: number;
}) {
  const { version, vault, storageMode } = useSpace();
  const [open, setOpen] = useState(false);
  const canRead = vault.exists && storageMode !== 'feishu';
  const doc = useRead(
    () =>
      canRead
        ? api.markdown.readDocument(kind, period)
        : Promise.resolve({ ok: true as const, data: null }),
    [kind, period, version, fileVersion, canRead]
  );
  const hasContent = hasSubstantiveReflection(doc?.userContent, kind);

  return (
    <>
      <button
        type="button"
        className={`reflection-trigger${hasContent ? ' has-content' : ''}`}
        disabled={!canRead}
        onClick={() => setOpen(true)}
      >
        {hasContent ? (
          <>
            <span className="reflection-dot" aria-hidden="true" />
            已写反思 · 编辑
          </>
        ) : (
          <>
            <PenLine />
            写个人反思
          </>
        )}
      </button>
      {open && <ReflectionModal kind={kind} period={period} close={() => setOpen(false)} />}
    </>
  );
}
