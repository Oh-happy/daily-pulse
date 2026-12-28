import { describe, expect, it } from 'vitest';
import type { CollectedItem } from '@shared/types';

interface AgendaItem {
  label: string;
  title: string;
  overdue?: boolean;
  done?: boolean;
  todoDate?: string;
  meta?: string;
}

const agendaPath = '../../../src/renderer/lib/dashboard-agenda';
const { buildDashboardAgenda } = await import(agendaPath);

describe('buildDashboardAgenda', () => {
  const day = '2026-12-28';

  it('merges due-today, overdue open, and today-group roadmap tasks while excluding past-done and future tasks', () => {
    const longTask = '重构日报采集调度逻辑并补齐跨平台回归测试'.repeat(4);
    const roadmap = [
      '## 今日待办',
      '- [ ] 完成接口联调 📅 2026-12-28 <!-- plan-id:11111111-1111-1111-1111-111111111111 -->',
      '- [ ] 无日期今日分组待办',
      '- [x] 今日已完成事项 📅 2026-12-28',
      '- [x] 昨日已完成事项 📅 2026-12-27',
      '## 其他计划',
      '- [ ] 昨日逾期未完成 📅 2026-12-27',
      `- [ ] ${longTask} 📅 2026-12-28`,
      '- [ ] 明日待办 📅 2026-12-29',
      '- [x] 往日已完成其他组 📅 2026-12-26'
    ].join('\n');

    const collected: CollectedItem[] = [
      {
        id: 'm1',
        source: 'feishu',
        category: 'meeting',
        title: '产品评审会',
        summary: '产品评审会',
        timestamp: '2026-12-28T02:00:00.000Z'
      },
      {
        id: 't-dup-date',
        source: 'todo',
        category: 'task',
        title: '完成接口联调 📅 2026-12-28',
        summary: '完成接口联调',
        tags: ['open'],
        metrics: { completed: 0 }
      },
      {
        id: 't-dup-trunc',
        source: 'todo',
        category: 'task',
        title: longTask.slice(0, 120),
        summary: longTask,
        tags: ['open'],
        metrics: { completed: 0 }
      },
      {
        id: 't-ext-1',
        source: 'todo',
        category: 'task',
        title: '外部独立待办',
        summary: '外部独立待办',
        tags: ['open'],
        metrics: { completed: 0 }
      },
      {
        id: 't-ext-dup',
        source: 'todo',
        category: 'task',
        title: '外部独立待办',
        summary: '外部独立待办',
        tags: ['open'],
        metrics: { completed: 0 }
      },
      {
        id: 't-ext-done',
        source: 'todo',
        category: 'task',
        title: '已完成的外部任务',
        summary: '已完成的外部任务',
        tags: ['completed'],
        metrics: { completed: 1 }
      }
    ];

    const items: AgendaItem[] = buildDashboardAgenda(collected, roadmap, day);
    expect(items.map((i) => [i.label, i.title])).toEqual([
      ['日程', '产品评审会'],
      ['逾期', '昨日逾期未完成'],
      ['待办', '完成接口联调'],
      ['待办', '无日期今日分组待办'],
      ['待办', longTask],
      ['待办', '外部独立待办'],
      ['已完成', '已完成的外部任务'],
      ['已完成', '今日已完成事项']
    ]);
    expect(items[1]).toMatchObject({ overdue: true, todoDate: '2026-12-27', meta: '2026-12-27' });
    expect(items[2]).toMatchObject({ done: false, todoDate: '2026-12-28', meta: '今日' });
    expect(items[3]).toMatchObject({ meta: '今日待办' });
  });
});
