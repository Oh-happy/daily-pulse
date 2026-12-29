import { createPortal } from 'react-dom';
import { nextFocusAfterTab } from '../lib/memo-drawer';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import type { ManualCaptureRow } from '../lib/workdesk-manual-split';
import { itemKinds, type WorkdeskItemKind } from '../lib/workdesk-events';
import '../styles/workdesk-manual-split.css';

export function WorkdeskManualPreview({ rows, change, disabled, enhanced, close, finish, accept,
  joined, existing, message, splitButton, splitStatus, toggle, taskHint }: {
  close: () => void;
  finish: () => void;
  accept: (row: ManualCaptureRow) => void;
  joined: string[];
  existing: boolean;
  message: string;
  splitButton: ReactNode;
  splitStatus?: string;
  toggle?: () => void;
  taskHint: string;
  enhanced?: boolean;
  rows: ManualCaptureRow[];
  change: (id: string, value: Partial<ManualCaptureRow>) => void;
  disabled: boolean;
}) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const latestClose = useRef(close);
  latestClose.current = close;
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        latestClose.current();
      } else if (event.key === 'Tab' && dialog.current) {
        event.preventDefault();
        const next = nextFocusAfterTab(document.activeElement, dialog.current, event.shiftKey);
        if (next instanceof HTMLElement) next.focus();
      }
    }
    window.addEventListener('keydown', keydown, true);
    return () => {
      window.removeEventListener('keydown', keydown, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return createPortal(
    <div className="workdesk-candidate-overlay" onClick={event => event.stopPropagation()}>
      <div ref={dialog} className="workdesk-candidate-modal" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
        <div className="workdesk-candidate-tools">
          <strong id={id}>确认提取的候选事项</strong>
          <small>{enhanced ? 'AI 辅助' : '本地识别'}</small>
          {toggle && <button type="button" disabled={disabled} onClick={toggle}>{enhanced ? '查看本地结果' : '查看 AI 结果'}</button>}
          {splitButton}
          <button type="button" onClick={close}>关闭</button>
        </div>
        {splitStatus && <small className="workdesk-task-muted" role="status">{splitStatus}</small>}
        <div className="workdesk-manual-preview">
          {!rows.length && <small>未发现候选，可切换识别来源。</small>}
          {rows.map((row, index) => {
            const added = joined.includes(row.localId);
            const blocked = row.kind !== 'event' && !!taskHint;
            const field = (value: Partial<ManualCaptureRow>) => change(row.localId, value);
            return (
              <fieldset key={row.localId} disabled={disabled || added}>
                <legend>第 {index + 1} 条 {added && <b>已加入</b>}</legend>
                <label className="workdesk-check">
                  <input type="checkbox" disabled={existing} checked={existing || row.selected} onChange={event => field({ selected: event.target.checked })} />
                  {existing ? '已存入收集箱' : row.selected ? '保存为候选' : row.title}
                </label>
                {(existing || row.selected) && <div className="workdesk-input-grid">
                  <label className="workdesk-manual-title">名称
                    <input value={row.title} maxLength={240} onChange={event => field({ title: event.target.value })} />
                  </label>
                  <label>类型
                    <select value={row.kind} onChange={event => field({ kind: event.target.value as WorkdeskItemKind })}>
                      {Object.entries(itemKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  {row.kind === 'event' ? <>
                    <label>开始时间
                      <input type="datetime-local" step={1} value={row.start}
                        onChange={event => field({ start: event.target.value })} />
                    </label>
                    <label>结束时间
                      <input type="datetime-local" step={1} value={row.end}
                        onChange={event => field({ end: event.target.value })} />
                    </label>
                    <label className="workdesk-manual-title">入会链接
                      <input type="url" maxLength={2048} value={row.link ?? ''} onChange={event => field({ link: event.target.value })} />
                    </label>
                    <small>时区 · {row.timezone}</small>
                  </> : <>
                    <label>截止日期
                      <input type="date" value={row.dueDate} onChange={event => field({ dueDate: event.target.value })} />
                    </label>
                    {row.kind === 'timed' && <label>截止时分秒
                      <input type="time" step={1} value={row.dueTime}
                        onChange={event => field({ dueTime: event.target.value })} />
                    </label>}
                  </>}
                </div>}
                {row.hint && <small>{row.hint}</small>}
                {!added && <button type="button" disabled={blocked || (!existing && !row.selected)}
                  title={blocked ? taskHint : '原文和全部候选将存入收集箱，仅加入这一条'} onClick={() => accept(row)}>
                  {row.kind === 'event' ? '加入会议' : '加入待办'}
                </button>}
              </fieldset>
            );
          })}
        </div>
        {message && <p role="alert" className="workdesk-error">{message}</p>}
        <div className="workdesk-candidate-tools">
          <small>已加入 {joined.length} · 待处理 {rows.length - joined.length}</small>
          <button type="button" onClick={close}>返回编辑</button>
          <button type="button" disabled={disabled} className="primary" onClick={finish}>
            {existing ? '完成（其余保留在收集箱）' : '存入收集箱（原文+勾选）'}
          </button>
        </div>
      </div>
    </div>, document.body
  );
}
