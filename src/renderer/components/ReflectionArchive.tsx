import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Sparkles } from 'lucide-react';
import { weekStart } from '@shared/iso-week';
import {
  extractReflectionPreview,
  type ReflectionPeriodKind
} from '@shared/reflection-form';
import { inPeriod, type ReviewScope } from '../lib/review-periods';
import { api, failure, ipc, useSpace } from './ui';

interface ReflectionArchiveEntry {
  kind: ReflectionPeriodKind;
  periodKey: string;
  summary: string;
  plans: string;
  insights: string;
  extraText: string;
  sortKey: string;
}

const KIND_LABELS: Record<ReflectionPeriodKind, string> = {
  daily: '日报',
  weekly: '周报',
  monthly: '月报'
};

export function ReflectionArchive({ day, scope }: { day: string; scope: ReviewScope }) {
  const { vault, storageMode, version, openDaily, openWeekly, openMonthly } = useSpace();
  const [entries, setEntries] = useState<ReflectionArchiveEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [onlyInsights, setOnlyInsights] = useState(false);

  const cloud = storageMode === 'feishu';
  const available = cloud ? Boolean(vault.feishuReady) : vault.exists;

  useEffect(() => {
    let active = true;
    if (!available) {
      setEntries([]);
      setLoading(false);
      setError('');
      return () => {
        active = false;
      };
    }

    async function load() {
      setLoading(true);
      setError('');
      try {
        const results: ReflectionArchiveEntry[] = [];
        const dailyList: Array<{ periodKey: string }> = cloud
          ? await ipc(api.feishuWorkspace.listDocs('daily'))
          : await ipc(api.markdown.listFiles('daily'));
        const targetDaily = dailyList.filter((item) => inPeriod(item.periodKey, day, scope));

        await Promise.all(
          targetDaily.map(async (item) => {
            const doc: { userContent: string; extraUserContent?: string } | null = cloud
              ? await ipc(api.feishuWorkspace.readDoc('daily', item.periodKey)).catch(() => null)
              : await ipc(api.markdown.readDocument('daily', item.periodKey)).catch(() => null);
            const rawUser = doc
              ? [doc.userContent, doc.extraUserContent ?? '']
                  .filter(Boolean)
                  .join('\n\n')
              : '';
            const preview = extractReflectionPreview(rawUser, 'daily');
            if (!preview.hasContent) return;
            results.push({
              kind: 'daily',
              periodKey: item.periodKey,
              summary: preview.summary,
              plans: preview.plans,
              insights: preview.insights,
              extraText: preview.extraText,
              sortKey: item.periodKey
            });
          })
        );

        if (!cloud && (scope === 'week' || scope === 'month' || scope === 'year')) {
          const weeklyList = await ipc(api.markdown.listFiles('weekly')).catch(() => []);
          const targetWeekly = weeklyList.filter((item) => {
            try {
              const start = weekStart(item.periodKey);
              return inPeriod(start, day, scope);
            } catch {
              return false;
            }
          });
          await Promise.all(
            targetWeekly.map(async (item) => {
              const doc = await ipc(api.markdown.readDocument('weekly', item.periodKey)).catch(() => null);
              if (!doc) return;
              const preview = extractReflectionPreview(doc.userContent, 'weekly');
              if (!preview.hasContent) return;
              results.push({
                kind: 'weekly',
                periodKey: item.periodKey,
                summary: preview.summary,
                plans: preview.plans,
                insights: preview.insights,
                extraText: preview.extraText,
                sortKey: weekStart(item.periodKey) + '-w'
              });
            })
          );
        }

        if (scope === 'month' || scope === 'year') {
          const monthlyList: Array<{ periodKey: string }> = cloud
            ? await ipc(api.feishuWorkspace.listDocs('monthly')).catch(() => [])
            : await ipc(api.markdown.listFiles('monthly')).catch(() => []);
          const targetMonthly = monthlyList.filter((item) =>
            scope === 'month'
              ? item.periodKey === day.slice(0, 7)
              : item.periodKey.startsWith(day.slice(0, 4) + '-')
          );
          await Promise.all(
            targetMonthly.map(async (item) => {
              const doc: { userContent: string; extraUserContent?: string } | null = cloud
                ? await ipc(api.feishuWorkspace.readDoc('monthly', item.periodKey)).catch(() => null)
                : await ipc(api.markdown.readDocument('monthly', item.periodKey)).catch(() => null);
              const rawUser = doc
                ? [doc.userContent, doc.extraUserContent ?? '']
                    .filter(Boolean)
                    .join('\n\n')
                : '';
              const preview = extractReflectionPreview(rawUser, 'monthly');
              if (!preview.hasContent) return;
              results.push({
                kind: 'monthly',
                periodKey: item.periodKey,
                summary: preview.summary,
                plans: preview.plans,
                insights: preview.insights,
                extraText: preview.extraText,
                sortKey: item.periodKey + '-99'
              });
            })
          );
        }

        if (!active) return;
        results.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
        setEntries(results);
      } catch (err) {
        if (active) setError(failure(err));
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [day, scope, version, available, cloud]);

  const insightCount = useMemo(
    () => entries.filter((item) => Boolean(item.insights)).length,
    [entries]
  );
  const visible = useMemo(
    () => (onlyInsights ? entries.filter((item) => Boolean(item.insights)) : entries),
    [entries, onlyInsights]
  );

  function jump(entry: ReflectionArchiveEntry) {
    if (entry.kind === 'daily') {
      openDaily?.(entry.periodKey);
    } else if (entry.kind === 'monthly') {
      openMonthly?.(entry.periodKey);
    } else {
      openWeekly?.(entry.periodKey);
    }
  }

  return (
    <section className="reflection-archive">
      <div className="row">
        <div className="grow">
          <h2>个人反思与感悟 · {visible.length}</h2>
          <small>自动汇总所选周期内写下的反思、计划增补与成长感悟，点击可回到对应复盘。</small>
        </div>
        <div className="row" role="group" aria-label="反思筛选">
          <button
            type="button"
            aria-pressed={!onlyInsights}
            onClick={() => setOnlyInsights(false)}
          >
            全部 ({entries.length})
          </button>
          <button
            type="button"
            aria-pressed={onlyInsights}
            onClick={() => setOnlyInsights(true)}
          >
            <Sparkles />
            仅看成长感悟 ({insightCount})
          </button>
        </div>
      </div>

      {!available ? (
        <small>连接知识库后即可回看个人反思与成长感悟。</small>
      ) : loading ? (
        <small>正在汇总个人反思…</small>
      ) : error ? (
        <div className="notice warn" role="alert">
          {error}
        </div>
      ) : !visible.length ? (
        <small>
          {onlyInsights
            ? '当前周期还没有记录「个人成长感悟」。'
            : '当前周期还没有写过个人反思，可在「复盘总结」右上角点击「✍️ 写个人反思」开始记录。'}
        </small>
      ) : (
        <div className="reflection-archive-list">
          {visible.map((entry) => (
            <article key={`${entry.kind}:${entry.periodKey}`} className="reflection-archive-card">
              <div className="row">
                <em>{KIND_LABELS[entry.kind]}</em>
                <b>{entry.periodKey}</b>
                <span className="grow" />
                <button type="button" onClick={() => jump(entry)}>
                  查看复盘 <ArrowUpRight />
                </button>
              </div>
              {entry.insights && (
                <div className="reflection-archive-block reflection-archive-insight">
                  <small>🌱 个人成长感悟</small>
                  <p className="whitespace-pre-wrap">{entry.insights}</p>
                </div>
              )}
              {entry.summary && (
                <div className="reflection-archive-block">
                  <small>✍️ 反思与总结</small>
                  <p className="whitespace-pre-wrap">{entry.summary}</p>
                </div>
              )}
              {entry.plans && (
                <div className="reflection-archive-block">
                  <small>🎯 未来计划增补</small>
                  <p className="whitespace-pre-wrap">{entry.plans}</p>
                </div>
              )}
              {entry.extraText && (
                <div className="reflection-archive-block">
                  <small>📝 其他手写记录</small>
                  <p className="whitespace-pre-wrap">{entry.extraText}</p>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
