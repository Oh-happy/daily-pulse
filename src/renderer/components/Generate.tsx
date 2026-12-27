import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { PipelineProgressEvent, SummaryKind } from '@shared/types';
import { Action, api, ipc, notify, useSpace } from './ui';
export function Generate({
  kind,
  period,
  label
}: {
  kind: SummaryKind;
  period: string;
  label: string;
}) {
  const { vault, refresh } = useSpace();
  const [event, set] = useState<PipelineProgressEvent>();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    set(undefined);
    return api.pipeline.onProgress((e) => {
      if (e.kind === kind && e.periodKey === period) {
        set(e);
        if (e.stage === 'completed') refresh();
      }
    });
  }, [kind, period]);
  const running = event && !['completed', 'failed'].includes(event.stage);
  return (
    <div className="row">
      {running && (
        <label>
          {event.message}
          <progress value={event.progress} max={100} />
        </label>
      )}
      <Action
        className="primary"
        disabled={!vault.exists || running}
        run={async () => {
          try {
            if (kind === 'daily') {
              const result = await ipc(api.pipeline.generateDaily({ targetDate: period }));
              const errors = result.externalPushResults.filter((r) => !r.ok);
              notify(
                errors.length
                  ? '日报已生成，推送失败 · ' + errors.map((e) => e.message).join('，')
                  : '日报已生成'
              );
            } else {
              const result = await ipc(api.pipeline.generateMonthly({ targetMonth: period }));
              const errors = (result.externalPushResults ?? []).filter((r) => !r.ok);
              notify(
                errors.length
                  ? '月度复盘已生成，推送失败 · ' + errors.map((e) => e.message).join('，')
                  : '月度复盘已生成'
              );
            }
          } finally {
            if (mounted.current) set(undefined);
            refresh();
          }
        }}
      >
        <Sparkles />
        {label}
      </Action>
    </div>
  );
}
