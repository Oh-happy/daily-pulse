import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { MarkdownDualEditor } from '../components/Markdown';
import { Action, notify, useSpace } from '../components/ui';
import {
  addTask,
  editTask,
  editTaskDueDate,
  groups,
  setTasksDone,
  tasks,
  validDate,
  type RoadmapTask
} from '../lib/roadmap';
import { filterTasks, monthGrid, shiftMonth, type TodoFilter } from '../lib/todo-calendar';

type Save = (text: string) => Promise<boolean>;
const filters: [TodoFilter, string][] = [
  ['pending', '未完成'],
  ['today', '今天'],
  ['upcoming', '未来 7 天'],
  ['overdue', '已逾期'],
  ['done', '已完成'],
  ['all', '全部']
];

function TodoRow({
  item,
  text,
  save,
  today
}: {
  item: RoadmapTask;
  text: string;
  save: Save;
  today: string;
}) {
  const [editing, edit] = useState(false);
  const [title, rename] = useState(item.displayName);
  const { index, displayName, dueDate, done } = item;
  const overdue = !done && dueDate && dueDate < today;
  function update() {
    if (!title.trim()) return;
    const suffix = dueDate ? item.name.slice(displayName.length) : '';
    void save(editTask(text, index, title.trim() + suffix));
    edit(false);
  }
  return (
    <div data-todo-index={index} className="entry todo-item" data-dirty={editing && title !== displayName}>
      <div className="row">
        <input
          type="checkbox"
          aria-label={'切换完成状态 ' + displayName}
          checked={done}
          onChange={() => void save(editTask(text, index, !done))}
        />
        {editing ? (
          <>
            <input
              autoFocus
              className="grow"
              aria-label="修改标题"
              value={title}
              onChange={(e) => rename(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') update();
                if (e.key === 'Escape') edit(false);
              }}
            />
            <button type="button" disabled={!title.trim()} onClick={update}>
              保存
            </button>
            <button type="button" onClick={() => edit(false)}>
              取消
            </button>
          </>
        ) : (
          <>
            <span className="grow">{done ? <s>{displayName}</s> : displayName}</span>
            <button
              type="button"
              onClick={() => {
                rename(displayName);
                edit(true);
              }}
            >
              编辑
            </button>
          </>
        )}
        <button
          type="button"
          title="删除待办"
          onClick={() => {
            if (confirm('删除此待办？')) void save(editTask(text, index, null));
          }}
        >
          <Trash2 />
        </button>
      </div>
      <div className="row">
        <small>{item.group}</small>
        <small className={overdue ? 'late' : ''}>
          {overdue && '逾期 · '}
          {dueDate ?? '无日期'}
        </small>
        <input
          type="date"
          aria-label={'修改截止日期 ' + displayName}
          value={dueDate ?? ''}
          disabled={editing}
          onChange={(e) => void save(editTaskDueDate(text, index, e.target.value || null))}
        />
        {dueDate && (
          <button
            type="button"
            disabled={editing}
            onClick={() => void save(editTaskDueDate(text, index, null))}
          >
            清除日期
          </button>
        )}
      </div>
    </div>
  );
}

function TodoBoard({
  text,
  save,
  initialDate,
  focusIndex,
  focusToken
}: {
  text: string;
  save: Save;
  initialDate?: string;
  focusIndex?: number;
  focusToken?: number;
}) {
  const { day } = useSpace();
  const validInitial = initialDate && validDate(initialDate) ? initialDate : '';
  const [month, setMonth] = useState(() =>
    validInitial ? validInitial.slice(0, 7) : day.slice(0, 7)
  );
  const [date, select] = useState(() => validInitial);
  const [filter, setFilter] = useState<TodoFilter>(() => (validInitial ? 'date' : 'pending'));
  const [group, setGroup] = useState('今日待办');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(() => validInitial);
  const appliedToken = useRef<number>();

  useEffect(() => {
    if (focusToken === undefined || focusToken === appliedToken.current) return;
    appliedToken.current = focusToken;
    if (initialDate && validDate(initialDate)) {
      setMonth(initialDate.slice(0, 7));
      select(initialDate);
      setDue(initialDate);
      setFilter('date');
    } else if (focusIndex !== undefined) setFilter('all');
  }, [initialDate, focusToken, focusIndex]);
  const items = tasks(text);
  const visible = filterTasks(items, filter, day, date);
  const focused = visible.some(item => item.index === focusIndex);
  useEffect(() => {
    if (focused) document.querySelector('[data-todo-index="' + focusIndex + '"]')?.scrollIntoView({ block: 'center' });
  }, [focused, focusToken, focusIndex]);
  const options = [...new Set(['今日待办', '本周待办', '本月重点', '长期目标', ...groups(text)])];
  const selectedGroup = options.includes(group) ? group : options[0];
  function chooseDate(value: string) {
    select(value);
    setMonth(value.slice(0, 7));
    setDue(value);
    setFilter('date');
  }
  async function add() {
    if (!title.trim()) return;
    const next = addTask(text, selectedGroup, title, due);
    if (next === text) return notify('未添加，请检查原文中的代码围栏和标题');
    if (await save(next)) {
      setTitle('');
      if (filterTasks(tasks(next), filter, day, date).length === visible.length) setFilter('all');
    }
  }
  function batch(done: boolean) {
    void save(
      setTasksDone(
        text,
        visible.map((item) => item.index),
        done
      )
    );
  }
  return (
    <div className="stack" data-dirty={!!title.trim()}>
      <div className="row todo-filters">
        {filters.map(([value, label]) => (
          <button
            type="button"
            key={value}
            aria-pressed={value === filter}
            onClick={() => setFilter(value)}
          >
            {label} <b>{filterTasks(items, value, day).length}</b>
          </button>
        ))}
        {filter === 'date' && (
          <>
            <b>
              正在查看 {date} · {visible.length}
            </b>
            <button type="button" onClick={() => setFilter('all')}>
              返回全部
            </button>
          </>
        )}
      </div>
      <div className="todo-layout">
        <section>
          <div className="row">
            <h2 className="grow">{month}</h2>
            <button type="button" aria-label="上月" onClick={() => setMonth(shiftMonth(month, -1))}>
              <ChevronLeft />
            </button>
            <button type="button" onClick={() => chooseDate(day)}>
              今天
            </button>
            <button type="button" aria-label="下月" onClick={() => setMonth(shiftMonth(month, 1))}>
              <ChevronRight />
            </button>
          </div>
          <div className="todo-grid">
            {Array.from('一二三四五六日', (d) => (
              <small key={d}>{d}</small>
            ))}
            {monthGrid(month, day, items).map((cell) => {
              const hint =
                cell.date +
                ' 共 ' +
                cell.total +
                ' 项，未完成 ' +
                cell.pending +
                '，逾期 ' +
                cell.overdue +
                '，完成 ' +
                cell.done;
              return (
                <button
                  type="button"
                  key={cell.date}
                  title={hint}
                  aria-label={hint}
                  aria-current={cell.isToday ? 'date' : undefined}
                  aria-pressed={filter === 'date' && date === cell.date}
                  data-outside={!cell.inMonth}
                  onClick={() => chooseDate(cell.date)}
                >
                  {Number(cell.date.slice(-2))}
                  <span>
                    {cell.pending > 0 && (
                      <b className={cell.overdue ? 'late' : 'open'}>•{cell.pending}</b>
                    )}
                    {cell.done > 0 && <b>✓{cell.done}</b>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="row todo-legend">
            <span className="open">• 未完成</span>
            <span className="late">• 逾期</span>
            <span>✓ 已完成</span>
          </div>
        </section>
        <section>
          <h2>待办清单 · {visible.length}</h2>
          <div className="row">
            <select
              aria-label="分组"
              value={selectedGroup}
              onChange={(e) => setGroup(e.target.value)}
            >
              {options.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <input
              type="date"
              aria-label="新待办截止日期"
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </div>
          <div className="row">
            <input
              className="grow"
              placeholder="添加待办事项"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void add();
              }}
            />
            <button
              type="button"
              className="primary"
              disabled={!title.trim()}
              onClick={() => void add()}
            >
              新增
            </button>
          </div>
          <div className="row">
            <button
              type="button"
              disabled={!visible.some((i) => !i.done)}
              onClick={() => batch(true)}
            >
              全部标为完成
            </button>
            <button
              type="button"
              disabled={!visible.some((i) => i.done)}
              onClick={() => batch(false)}
            >
              全部取消勾选
            </button>
          </div>
          {!visible.length && <small>当前筛选下没有待办事项</small>}
          {visible.map((item) => (
            <TodoRow
              key={item.index + ':' + item.name}
              item={item}
              today={day}
              text={text}
              save={save}
            />
          ))}
        </section>
      </div>
    </div>
  );
}

export default function TodoPage({
  initialDate,
  focusIndex,
  focusToken
}: {
  initialDate?: string;
  focusIndex?: number;
  focusToken?: number;
} = {}) {
  const { vault, choose } = useSpace();
  if (!vault.exists)
    return (
      <section>
        连接知识库后即可管理 Plans/roadmap.md 中的待办事项。<Action run={choose}>选择知识库</Action>
      </section>
    );
  return (
    <MarkdownDualEditor
      kind="roadmap"
      renderTasks={(text, save) => (
        <TodoBoard text={text} save={save} initialDate={initialDate} focusIndex={focusIndex} focusToken={focusToken} />
      )}
    />
  );
}
