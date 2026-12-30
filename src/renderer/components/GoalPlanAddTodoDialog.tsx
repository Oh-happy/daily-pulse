import { useMemo, useRef, useState } from 'react';
import { DetailDialog } from './DetailDialog';

export type GoalPlanTodoKind = 'todo' | 'question';

export interface ParsedBatchTodoItem {
  raw: string;
  title: string;
}

export interface ParsedBatchTodoResult {
  items: ParsedBatchTodoItem[];
  error?: string;
}

export interface GoalPlanAddTodoSubmitPayload {
  items: ParsedBatchTodoItem[];
  group: string;
  dueDate: string | null;
}

export interface GoalPlanAddTodoSubmitResult {
  failedLines: string[];
  error?: string;
}

const QUESTION_PREFIX = '[待确认]';
const MAX_TITLE_LENGTH = 500;
const CONTROL_MARKER_RE = /[\r\n\u0000-\u001f\u007f]|<!--|-->/;
const INLINE_DATE_SUFFIX_RE = /(?:^|\s)(?:📅 |@)\d{4}-\d{2}-\d{2}\s*$/;

export function parseBatchTodoLines(text: string, kind: GoalPlanTodoKind): ParsedBatchTodoResult {
  const rawLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (rawLines.length === 0) {
    return { items: [] };
  }

  const items: ParsedBatchTodoItem[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const title =
      kind === 'question' && !raw.startsWith(QUESTION_PREFIX)
        ? `${QUESTION_PREFIX} ${raw}`
        : raw;

    if (CONTROL_MARKER_RE.test(title)) {
      return {
        items: [],
        error: `第 ${i + 1} 行包含不支持的控制字符或 Markdown 注释标记（<!-- / -->）。`
      };
    }
    if (title.length > MAX_TITLE_LENGTH) {
      return {
        items: [],
        error: `第 ${i + 1} 行超过 ${MAX_TITLE_LENGTH} 字符上限（当前 ${title.length} 字符）。`
      };
    }
    if (INLINE_DATE_SUFFIX_RE.test(title)) {
      return {
        items: [],
        error: `第 ${i + 1} 行请把截止日期填在下方日期字段中，不要写在标题末尾。`
      };
    }
    items.push({ raw, title });
  }

  return { items };
}

export function GoalPlanAddTodoDialog({
  todoOnly = false,
  goalTitle,
  planTitle,
  groups = ['本周待办'],
  onClose,
  onSubmit
}: {
  todoOnly?: boolean;
  goalTitle: string;
  planTitle: string;
  groups?: readonly string[];
  onClose: () => void;
  onSubmit: (payload: GoalPlanAddTodoSubmitPayload) => Promise<GoalPlanAddTodoSubmitResult>;
}) {
  const defaultGroup = groups.includes('本周待办') ? '本周待办' : groups[0] ?? '本周待办';
  const [kind, setKind] = useState<GoalPlanTodoKind>('todo');
  const [text, setText] = useState('');
  const [group, setGroup] = useState(defaultGroup);
  const [dueDate, setDueDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);

  const parsed = useMemo(() => parseBatchTodoLines(text, kind), [text, kind]);
  const lineCount = parsed.items.length;

  function requestClose() {
    if (submittingRef.current) return;
    if (text.trim() && !confirm('放弃未保存的待办草稿？')) return;
    onClose();
  }

  async function handleSubmit() {
    if (submittingRef.current) return;
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    if (parsed.items.length === 0) return;

    submittingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await onSubmit({
        items: parsed.items,
        group: group.trim() || '本周待办',
        dueDate: dueDate || null
      });
      if (!result.error && result.failedLines.length === 0) {
        onClose();
        return;
      }
      setText(result.failedLines.join('\n'));
      setError(result.error ?? '');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '添加待办失败，请重试。');
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <DetailDialog title="添加待办到计划" close={requestClose}>
      <div className="goal-plan-todo-dialog">
        <div className="goal-plan-todo-target">
          <small>自动关联到</small>
          <div>
            <b>{goalTitle}</b>
            <span aria-hidden="true"> → </span>
            <span>{planTitle}</span>
          </div>
        </div>

        {!todoOnly && <div className="goal-plan-todo-kind" role="group" aria-label="记录类型">
          <button
            type="button"
            aria-pressed={kind === 'todo'}
            disabled={busy}
            onClick={() => {
              setKind('todo');
              setError('');
            }}
          >
            待办
          </button>
          <button
            type="button"
            aria-pressed={kind === 'question'}
            disabled={busy}
            onClick={() => {
              setKind('question');
              setError('');
            }}
          >
            待确认
          </button>
          <small>
            {kind === 'question' ? '提交时自动加上 [待确认] 前缀' : '适合拆需求时快速记下具体要做的事'}
          </small>
        </div>}

        <label className="goal-plan-todo-field">
          <span>待办内容（每行一条）</span>
          <textarea
            className="goal-plan-todo-textarea"
            autoFocus
            rows={5}
            disabled={busy}
            value={text}
            placeholder={'例如：\n在 tools.md 中补充幻觉检测触发条件\n调用接口判断当前 skill 是否内部\n封装成可复用 skill'}
            onChange={(event) => {
              setText(event.target.value);
              if (error) setError('');
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault();
                void handleSubmit();
              }
            }}
          />
        </label>

        <div className="goal-plan-todo-row">
          <label className="goal-plan-todo-field">
            <span>任务分组</span>
            <select
              value={group}
              disabled={busy}
              onChange={(event) => setGroup(event.target.value)}
            >
              {(groups.length > 0 ? groups : ['本周待办']).map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <label className="goal-plan-todo-field">
            <span>截止日期（可选）</span>
            <input
              type="date"
              value={dueDate}
              disabled={busy}
              onChange={(event) => setDueDate(event.target.value)}
            />
          </label>
        </div>

        {(error || parsed.error) && (
          <p className="notice warn goal-plan-todo-error" role="alert">
            {error || parsed.error}
          </p>
        )}

        <div className="row goal-plan-todo-actions">
          <small className="grow">
            {lineCount > 0
              ? `将添加 ${lineCount} 条待办并关联到此计划（⌘/Ctrl+Enter 提交）`
              : '支持每行输入一条碎片要点，自动忽略空行'}
          </small>
          <button type="button" disabled={busy} onClick={requestClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || lineCount === 0 || !!parsed.error}
            onClick={() => void handleSubmit()}
          >
            {busy ? '正在添加…' : lineCount > 1 ? `加入 ${lineCount} 条` : '加入待办'}
          </button>
        </div>
      </div>
    </DetailDialog>
  );
}
