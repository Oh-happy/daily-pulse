import { useId } from 'react';
import type { ManualCaptureRow } from '../lib/workdesk-manual-split';
import { itemKinds, type WorkdeskItemKind } from '../lib/workdesk-events';
import '../styles/workdesk-manual-split.css';

export function WorkdeskManualPreview({ rows, change, disabled, enhanced }: {
  enhanced?: boolean;
  rows: ManualCaptureRow[];
  change: (id: string, value: Partial<ManualCaptureRow>) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <section className="workdesk-manual-preview" aria-labelledby={id}>
      <header><strong id={id}>拆分预览</strong><small>{enhanced ? 'AI 辅助' : '本地识别'} · 你确认后才会加入待办或会议</small></header>
      {rows.map((row, index) => {
        const field = (value: Partial<ManualCaptureRow>) => change(row.localId, value);
        return (
          <fieldset key={row.localId} disabled={disabled}>
            <legend>第 {index + 1} 条</legend>
            <label className="workdesk-check">
              <input type="checkbox" checked={row.selected} onChange={event => field({ selected: event.target.checked })} />
              保存为候选
            </label>
            {row.selected && <div className="workdesk-input-grid">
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
            {row.selected && row.hint && <small>{row.hint}</small>}
          </fieldset>
        );
      })}
    </section>
  );
}
