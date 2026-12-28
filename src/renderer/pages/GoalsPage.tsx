import { TaskOverview, useReviewDays } from '../components/TaskOverview';
import { scrubSensitiveText } from '@shared/web-safety';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Sparkles,
  Target,
  Trash2,
  X
} from 'lucide-react';
import { api, Tabs, canLeave, failure, ipc, notify, report, useSpace } from '../components/ui';
import { joinVaultPath } from '../lib/editor-state';
import {
  GOAL_HORIZON_HEADINGS,
  GOAL_HORIZON_ORDER,
  GOAL_STATUS_LABELS,
  applyGoalChanges,
  computeGoalProgress,
  createGoalId,
  keepGoalDraft,
  parseGoalsMarkdown,
  serializeGoalsMarkdown,
  summarizeGoals,
  type GoalHorizon,
  type GoalItem,
  type GoalStatus,
  type GoalStep
} from '../lib/goals';
import { IpcClientError } from '../lib/ipc-client';
import { weeklyGoalValues } from '../lib/week-quick-add';

const GOALS_RELATIVE_PATH = 'Plans/goals.md';

type GoalFilter = 'all' | GoalHorizon | 'completed' | 'paused';

const FILTER_OPTIONS: readonly [GoalFilter, string][] = [
  ['all', '全部'],
  ['long_term', '长期愿景'],
  ['quarterly', '季度目标'],
  ['monthly', '本月重点'],
  ['completed', '已达成'],
  ['paused', '已暂停']
];

const SLIDER_COMMIT_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown'
]);

function filterGoalList(goals: GoalItem[], filter: GoalFilter): GoalItem[] {
  if (filter === 'all') return goals;
  if (filter === 'completed' || filter === 'paused') {
    return goals.filter((goal) => goal.status === filter);
  }
  return goals.filter((goal) => goal.horizon === filter);
}

interface GoalFormValues {
  horizon: GoalHorizon;
  title: string;
  targetDate: string;
  motivation: string;
  stepsText: string;
}

function GoalModal({
  editingGoal,
  conflict,
  defaultHorizon,
  initialDraft,
  busy,
  onClose,
  onSubmit
}: {
  editingGoal: GoalItem | null;
  conflict: boolean;
  defaultHorizon: GoalHorizon;
  initialDraft?: Partial<GoalFormValues>;
  busy: boolean;
  onClose: () => void;
  onSubmit: (values: GoalFormValues, editingGoal: GoalItem | null) => Promise<boolean>;
}) {
  const initial = useMemo<GoalFormValues>(
    () =>
      editingGoal
        ? {
            horizon: editingGoal.horizon,
            title: editingGoal.title,
            targetDate: editingGoal.targetDate ?? '',
            motivation: editingGoal.motivation ?? '',
            stepsText: editingGoal.steps.map((step) => step.text).join('\n')
          }
        : {
            horizon: defaultHorizon,
            title: '',
            targetDate: '',
            motivation: '',
            stepsText: '',
            ...initialDraft
          },
    [editingGoal, defaultHorizon, initialDraft]
  );

  const [horizon, setHorizon] = useState<GoalHorizon>(initial.horizon);
  const [title, setTitle] = useState(initial.title);
  const [targetDate, setTargetDate] = useState(initial.targetDate);
  const [motivation, setMotivation] = useState(initial.motivation);
  const [stepsText, setStepsText] = useState(initial.stepsText);

  const dirty =
    horizon !== initial.horizon ||
    title !== initial.title ||
    targetDate !== initial.targetDate ||
    motivation !== initial.motivation ||
    stepsText !== initial.stepsText;

  const requestClose = useCallback(() => {
    if (busy) return;
    if (dirty && !confirm('存在未保存的目标编辑，确定放弃并关闭？')) return;
    onClose();
  }, [busy, dirty, onClose]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        requestClose();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [requestClose]);

  async function handleSave() {
    if (!title.trim() || busy) return;
    const ok = await onSubmit(
      { horizon, title, targetDate, motivation, stepsText },
      editingGoal
    );
    if (ok) {
      onClose();
    }
  }

  return (
    <div className="shade" onClick={requestClose}>
      <section
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={editingGoal ? '编辑目标' : '新建目标'}
        data-dirty={dirty}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row">
          <h2>{editingGoal ? '编辑目标' : '新建目标'}</h2>
          <button type="button" aria-label="关闭弹窗" disabled={busy} onClick={requestClose}>
            <X />
            关闭
          </button>
        </div>
        <div className="stack">
          {conflict && <div role="alert">外部文件已修改或删除。草稿已保留，请复制后关闭并重新读取。</div>}
          <label>
            目标周期
            <select
              value={horizon}
              disabled={busy}
              onChange={(e) => setHorizon(e.target.value as GoalHorizon)}
            >
              {GOAL_HORIZON_ORDER.map((key) => (
                <option key={key} value={key}>
                  {GOAL_HORIZON_HEADINGS[key]}
                </option>
              ))}
            </select>
          </label>
          <label>
            目标标题
            <input
              type="text"
              autoFocus
              disabled={busy}
              value={title}
              placeholder="例如：一年内沉淀系统架构与 AI 工程化能力"
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && title.trim()) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
          </label>
          <label>
            目标时间（可选）
            <input
              type="text"
              disabled={busy}
              value={targetDate}
              placeholder="可选，例如 2027-06-30 或 2027-Q2"
              onChange={(e) => setTargetDate(e.target.value)}
            />
          </label>
          <label>
            成长方向 / 为什么做（可选）
            <textarea
              rows={2}
              disabled={busy}
              value={motivation}
              placeholder="写下这个目标背后的动机、期望的能力跃迁或长期价值"
              onChange={(e) => setMotivation(e.target.value)}
            />
          </label>
          <label>
            关键步骤（可选，每行一条）
            <textarea
              rows={4}
              disabled={busy}
              value={stepsText}
              placeholder={'例如：\n完成 2 次核心模块重构与复盘\n每周输出 1 篇技术沉淀笔记'}
              onChange={(e) => setStepsText(e.target.value)}
            />
          </label>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" disabled={busy} onClick={requestClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !title.trim()}
            onClick={() => void handleSave()}
          >
            {busy ? '保存中…' : editingGoal ? '保存修改' : '创建目标'}
          </button>
        </div>
      </section>
    </div>
  );
}

function GoalCard({
  newStepText, setNewStepText,
  goal,
  busy,
  conflict,
  highlighted = false,
  onEdit,
  onDelete,
  onStatusChange,
  onProgressCommit,
  onToggleStep,
  onAddStep,
  onDeleteStep
}: {
  newStepText: string;
  setNewStepText: (value: string) => void;
  goal: GoalItem;
  busy: boolean;
  conflict: boolean;
  highlighted?: boolean;
  onEdit: (goal: GoalItem) => void;
  onDelete: (goal: GoalItem) => void;
  onStatusChange: (goalId: string, status: GoalStatus) => void;
  onProgressCommit: (goalId: string, progress: number) => Promise<boolean>;
  onToggleStep: (goalId: string, stepIndex: number) => void;
  onAddStep: (goalId: string, text: string) => Promise<boolean>;
  onDeleteStep: (goalId: string, stepIndex: number) => void;
}) {
  const { openChat } = useSpace();
  const baseManual = goal.manualProgress ?? 0;
  const [draftProgress, setDraftProgress] = useState(baseManual);
  const draftProgressRef = useRef(baseManual);
  const lastCommittedRef = useRef(baseManual);


  useEffect(() => {
    setDraftProgress(baseManual);
    draftProgressRef.current = baseManual;
    lastCommittedRef.current = baseManual;
  }, [goal.id, baseManual]);

  const hasSteps = goal.steps.length > 0;
  const displayProgress =
    goal.status === 'completed'
      ? 100
      : hasSteps
        ? computeGoalProgress(goal)
        : draftProgress;
  const completedSteps = goal.steps.filter((step) => step.done).length;
  const actionsDisabled = busy || conflict;

  function commitSlider() {
    if (actionsDisabled || hasSteps || goal.status === 'completed') return;
    const next = draftProgressRef.current;
    if (next === lastCommittedRef.current || next === baseManual) {
      return;
    }
    const previousCommitted = lastCommittedRef.current;
    lastCommittedRef.current = next;
    void onProgressCommit(goal.id, next).then((ok) => {
      if (!ok) {
        lastCommittedRef.current = previousCommitted;
      }
    });
  }

  async function submitNewStep() {
    const trimmed = newStepText.trim();
    if (!trimmed || actionsDisabled) return;
    const ok = await onAddStep(goal.id, trimmed);
    if (ok) {
      setNewStepText('');
    }
  }

  return (
    <section
      className={`goal-card${highlighted ? ' goal-card-highlight' : ''}`}
      data-status={goal.status}
      data-goal-id={goal.id}
    >
      <div className="goal-card-head">
        <div className="stack" style={{ gap: 8, flex: '1 1 280px' }}>
          <div className="goal-badges">
            <span className="goal-badge" data-horizon={goal.horizon}>
              {GOAL_HORIZON_HEADINGS[goal.horizon]}
            </span>
            <span className="goal-status" data-status={goal.status}>
              {GOAL_STATUS_LABELS[goal.status]}
            </span>
            {goal.targetDate && (
              <span className="goal-date">
                <Calendar />
                {goal.targetDate}
              </span>
            )}
          </div>
          <h2>{goal.title}</h2>
          <button disabled={busy || conflict} onClick={() => openChat({
            scene:'goal', steps:goal.steps.map(step => step.text), key:goal.id, title:goal.title,
            body:JSON.stringify({...goal, horizon:GOAL_HORIZON_HEADINGS[goal.horizon], progress:computeGoalProgress(goal)+'%'}, (_, v) => typeof v === 'string' ? scrubSensitiveText(v) : v),
            append:text => onAddStep(goal.id,text)
          })}><Sparkles />AI 拆解/诊断</button>
          {goal.motivation && <p className="goal-motivation">{goal.motivation}</p>}
        </div>
        <div className="row" style={{ gap: 6 }}>
          {goal.status === 'active' && (
            <>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onStatusChange(goal.id, 'completed')}
              >
                <CheckCircle2 />
                标记达成
              </button>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onStatusChange(goal.id, 'paused')}
              >
                <PauseCircle />
                暂停
              </button>
            </>
          )}
          {goal.status === 'completed' && (
            <>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onStatusChange(goal.id, 'active')}
              >
                <PlayCircle />
                恢复进行中
              </button>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onStatusChange(goal.id, 'paused')}
              >
                <PauseCircle />
                暂停
              </button>
            </>
          )}
          {goal.status === 'paused' && (
            <>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onStatusChange(goal.id, 'active')}
              >
                <PlayCircle />
                恢复进行中
              </button>
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onStatusChange(goal.id, 'completed')}
              >
                <CheckCircle2 />
                标记达成
              </button>
            </>
          )}
          <button
            type="button"
            disabled={actionsDisabled}
            aria-label={'编辑目标 ' + goal.title}
            onClick={() => onEdit(goal)}
          >
            <Pencil />
            编辑
          </button>
          <button
            type="button"
            disabled={actionsDisabled}
            title="删除目标"
            aria-label={'删除目标 ' + goal.title}
            onClick={() => onDelete(goal)}
          >
            <Trash2 />
          </button>
        </div>
      </div>

      <div className="goal-progress">
        <div className="row">
          <small className="grow">
            {hasSteps
              ? `关键步骤完成 ${completedSteps} / ${goal.steps.length}`
              : goal.status === 'completed'
                ? '目标已达成'
                : '手动进度（松手或失焦后自动保存）'}
          </small>
          <b>{displayProgress}%</b>
        </div>
        {hasSteps ? (
          <progress max={100} value={displayProgress} />
        ) : (
          <input
            type="range"
            className="goal-slider"
            aria-label={'调整目标进度 ' + goal.title}
            min={0}
            max={100}
            step={1}
            value={displayProgress}
            disabled={actionsDisabled || goal.status === 'completed'}
            onChange={(e) => {
              const next = Number(e.target.value);
              draftProgressRef.current = next;
              setDraftProgress(next);
            }}
            onPointerUp={commitSlider}
            onBlur={commitSlider}
            onKeyUp={(e) => {
              if (SLIDER_COMMIT_KEYS.has(e.key)) {
                commitSlider();
              }
            }}
          />
        )}
      </div>

      <div className="goal-steps">
        {goal.steps.map((step, index) => (
          <div key={`${goal.id}-step-${index}`} className="goal-step-row">
            <input
              type="checkbox"
              aria-label={'切换步骤完成状态 ' + step.text}
              checked={step.done}
              disabled={actionsDisabled}
              onChange={() => onToggleStep(goal.id, index)}
            />
            <span className="grow">{step.done ? <s>{step.text}</s> : step.text}</span>
            <button
              type="button"
              title="删除步骤"
              aria-label={'删除步骤 ' + step.text}
              disabled={actionsDisabled}
              onClick={() => onDeleteStep(goal.id, index)}
            >
              <Trash2 />
            </button>
          </div>
        ))}
        <div className="goal-step-add">
          <input
            type="text"
            className="grow"
            disabled={actionsDisabled}
            value={newStepText}
            placeholder={hasSteps ? '追加新的关键步骤…' : '拆解一条关键步骤（添加后自动按步骤计算进度）…'}
            onChange={(e) => setNewStepText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submitNewStep();
              }
            }}
          />
          <button
            type="button"
            disabled={actionsDisabled || !newStepText.trim()}
            onClick={() => void submitNewStep()}
          >
            <Plus />
            添加步骤
          </button>
        </div>
      </div>
    </section>
  );
}

export default function GoalsPage({
  focusGoalId,
  focusToken
}: {
  focusGoalId?: string;
  focusToken?: number;
} = {}) {
  const { vault, version, refresh, choose, day } = useSpace();
  const [tab, setTab] = useState(0);
  const reviews = useReviewDays();
  const tabs = <Tabs items={['长期目标', '任务全景']} index={tab}
    set={next => { if (next !== tab && canLeave()) setTab(next); }} />;
  const [goals, setGoals] = useState<GoalItem[]>([]);
  const [fileSha, setFileSha] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState<GoalFilter>('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<GoalItem | null>(null);
  const [modalKey, setModalKey] = useState(0);
  const [initialDraft, setInitialDraft] = useState<Partial<GoalFormValues> | undefined>();
  const modalSnapshotShaRef = useRef<string | undefined>(undefined);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const focusTokenRef = useRef<number>();
  const [stepDrafts, setStepDrafts] = useState<Record<string, string>>({});
  const hasStepsDraft = Object.values(stepDrafts).some(value => value.trim());
  const editing = useRef(false);
  editing.current = modalOpen || hasStepsDraft;

  const seqRef = useRef(0);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const shaRef = useRef<string | undefined>(undefined);
  const conflictRef = useRef(false);
  const goalsRef = useRef<GoalItem[]>([]);
  /** 上次成功读取/写入的 Plans/goals.md 原文（用于按区间最小改写，保留手写内容） */
  const rawRef = useRef<string>('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadGoals = useCallback(
    async (external = false, discard = false) => {
      if (!vault.exists) {
        shaRef.current = undefined;
        goalsRef.current = [];
        conflictRef.current = false;
        setGoals([]);
        setFileSha(undefined);
        setLoaded(false);
        setConflict(false);
        setLoadError('');
        return;
      }
      const currentSeq = ++seqRef.current;
      try {
        const file = await ipc(api.markdown.readRawFile(GOALS_RELATIVE_PATH));
        if (currentSeq !== seqRef.current || savingRef.current || !mountedRef.current) {
          return;
        }
        const incomingSha = file?.sha256;
        const prevSha = shaRef.current;
        if (keepGoalDraft(prevSha, incomingSha, editing.current, conflictRef.current, discard)) {
          conflictRef.current = true;
          setConflict(true);
          return;
        }
        if (discard) setStepDrafts({});
        const rawContent = file?.content ?? '';
        const parsed = parseGoalsMarkdown(rawContent);
        shaRef.current = incomingSha;
        rawRef.current = rawContent;
        goalsRef.current = parsed;
        conflictRef.current = false;
        setGoals(parsed);
        setFileSha(incomingSha);
        setLoaded(true);
        setConflict(false);
        setLoadError('');
        if (external && incomingSha !== prevSha) {
          notify('已同步 Plans/goals.md 的外部修改');
        }
      } catch (e) {
        if (currentSeq !== seqRef.current || !mountedRef.current) {
          return;
        }
        setLoadError(failure(e));
      }
    },
    [vault.exists]
  );

  useEffect(() => {
    void loadGoals(false);
    return () => {
      seqRef.current += 1;
    };
  }, [loadGoals, vault.vaultPath, version]);

  useEffect(
    () =>
      api.markdown.onFileChanged((event) => {
        if (
          event.relativePath.replaceAll('\\', '/') === GOALS_RELATIVE_PATH &&
          !savingRef.current &&
          !conflictRef.current
        ) {
          void loadGoals(true);
        }
      }),
    [loadGoals]
  );

  useEffect(() => {
    if (!focusGoalId || focusTokenRef.current === focusToken) return;
    if (focusGoalId === 'new-week' || focusGoalId.startsWith('new-week:')) {
      if (tab) { setTab(0); return; }
      if (!loaded || busy || conflict) return;
      focusTokenRef.current = focusToken;
      modalSnapshotShaRef.current = shaRef.current;
      let title = '';
      if (focusGoalId.startsWith('new-week:')) {
        try { title = decodeURIComponent(focusGoalId.slice(9)); } catch { /* An invalid target opens an empty draft. */ }
      }
      setEditingGoal(null);
      setInitialDraft(weeklyGoalValues(day, title) ?? undefined);
      setModalKey(key => key + 1);
      setModalOpen(true);
      return;
    }
    if (tab) { setTab(0); return; }
    if (filter !== 'all') { setFilter('all'); return; }
    if (!loaded || !goals.some(g => g.id === focusGoalId)) return;
    const target = document.querySelector('[data-goal-id="' + CSS.escape(focusGoalId) + '"]');
    if (!target) return;
    focusTokenRef.current = focusToken;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setHighlightId(focusGoalId);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightId(null);
      highlightTimerRef.current = null;
    }, 6000);
  }, [focusGoalId, focusToken, filter, loaded, goals, tab, busy, conflict, day]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    },
    []
  );

  const saveGoals = useCallback(
    async (nextGoals: GoalItem[], successMessage?: string): Promise<boolean> => {
      if (!vault.exists || savingRef.current || conflictRef.current) {
        return false;
      }
      savingRef.current = true;
      setBusy(true);
      seqRef.current += 1;
      let savedOk = false;
      try {
        const previousRaw = rawRef.current;
        // 按原文区块最小改写：只改动被编辑目标对应的行区间，保留手写备注/自定义字段/代码块
        const nextRaw =
          previousRaw.length > 0
            ? applyGoalChanges(previousRaw, goalsRef.current, nextGoals)
            : serializeGoalsMarkdown(nextGoals);
        const saved = await ipc(
          api.markdown.saveRawFile(
            GOALS_RELATIVE_PATH,
            nextRaw,
            shaRef.current,
            shaRef.current === undefined ? { exclusiveCreate: true } : undefined
          )
        );
        const normalized = parseGoalsMarkdown(nextRaw);
        shaRef.current = saved.sha256;
        rawRef.current = nextRaw;
        goalsRef.current = normalized;
        conflictRef.current = false;
        savedOk = true;
        if (mountedRef.current) {
          setFileSha(saved.sha256);
          setGoals(normalized);
          setLoaded(true);
          setConflict(false);
          setLoadError('');
        }
        if (successMessage) {
          notify(successMessage);
        }
        return true;
      } catch (e) {
        if (e instanceof IpcClientError && e.code === 'MARKDOWN_CONFLICT') {
          conflictRef.current = true;
          if (mountedRef.current) {
            setConflict(true);
          }
          notify(failure(e));
        } else {
          report(e);
        }
        return false;
      } finally {
        savingRef.current = false;
        if (mountedRef.current) {
          setBusy(false);
        }
        if (savedOk) {
          refresh();
        }
      }
    },
    [vault.exists, refresh]
  );

  const summary = useMemo(() => summarizeGoals(goals), [goals]);
  const visibleGoals = useMemo(() => filterGoalList(goals, filter), [goals, filter]);
  const fullPath = joinVaultPath(vault.vaultPath, GOALS_RELATIVE_PATH);
  const canOpenFile = vault.exists && !!fullPath && !!fileSha;
  const defaultModalHorizon: GoalHorizon =
    filter === 'long_term' || filter === 'quarterly' || filter === 'monthly'
      ? filter
      : 'quarterly';

  async function handleFormSubmit(
    values: GoalFormValues,
    target: GoalItem | null
  ): Promise<boolean> {
    // 编辑目标时：如果弹窗打开后文件被外部修改（SHA 变化），拒绝用新 SHA 覆盖外部内容，保留草稿并提示。
    if (conflictRef.current || modalSnapshotShaRef.current !== shaRef.current) {
      conflictRef.current = true;
      setConflict(true);
      notify('Plans/goals.md 在编辑期间被外部修改，已保留你的草稿，请重新读取后重试');
      return false;
    }
    const cleanTitle = values.title.replace(/\r?\n+/g, ' ').trim();
    if (!cleanTitle) return false;
    const cleanDate = values.targetDate.replace(/\r?\n+/g, ' ').trim();
    const cleanMotivation = values.motivation.replace(/\r?\n+/g, ' ').trim();

    const preserved = new Map<string, boolean[]>();
    if (target) {
      for (const step of target.steps) {
        const key = step.text.replace(/\r?\n+/g, ' ').trim();
        const queue = preserved.get(key) ?? [];
        queue.push(step.done);
        preserved.set(key, queue);
      }
    }

    const nextSteps: GoalStep[] = values.stepsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((text) => {
        const queue = preserved.get(text);
        const done = queue && queue.length > 0 ? queue.shift()! : false;
        return { text, done };
      });

    const nextGoal: GoalItem = {
      id: target ? target.id : createGoalId(),
      horizon: values.horizon,
      title: cleanTitle,
      status: target ? target.status : 'active',
      steps: nextSteps
    };
    if (cleanDate) nextGoal.targetDate = cleanDate;
    if (cleanMotivation) nextGoal.motivation = cleanMotivation;
    if (nextSteps.length === 0) {
      nextGoal.manualProgress = target ? (target.manualProgress ?? 0) : 0;
    }

    const nextGoals = target
      ? goalsRef.current.map((goal) => (goal.id === target.id ? nextGoal : goal))
      : [...goalsRef.current, nextGoal];

    return saveGoals(nextGoals, target ? '目标已更新' : '目标已创建');
  }

  function handleStatusChange(goalId: string, status: GoalStatus) {
    const nextGoals = goalsRef.current.map((goal) =>
      goal.id === goalId ? { ...goal, status } : goal
    );
    void saveGoals(nextGoals, `目标已标记为${GOAL_STATUS_LABELS[status]}`);
  }

  function handleDeleteGoal(goal: GoalItem) {
    if (!confirm(`确定删除目标「${goal.title}」？`)) return;
    const nextGoals = goalsRef.current.filter((item) => item.id !== goal.id);
    void saveGoals(nextGoals, '目标已删除').then(ok => {
      if (ok) setStepDrafts(prev => ({ ...prev, [goal.id]: '' }));
    });
  }

  function handleProgressCommit(goalId: string, progress: number): Promise<boolean> {
    const nextGoals = goalsRef.current.map((goal) =>
      goal.id === goalId ? { ...goal, manualProgress: progress } : goal
    );
    return saveGoals(nextGoals);
  }

  function handleToggleStep(goalId: string, stepIndex: number) {
    const nextGoals = goalsRef.current.map((goal) => {
      if (goal.id !== goalId) return goal;
      const steps = goal.steps.map((step, idx) =>
        idx === stepIndex ? { ...step, done: !step.done } : step
      );
      return { ...goal, steps };
    });
    void saveGoals(nextGoals);
  }

  function handleAddStep(goalId: string, text: string): Promise<boolean> {
    const nextGoals = goalsRef.current.map((goal) => {
      if (goal.id !== goalId) return goal;
      const next: GoalItem = {
        ...goal,
        steps: [...goal.steps, ...text.split('\n').map(text => ({ text, done: false }))]
      };
      delete next.manualProgress;
      return next;
    });
    return saveGoals(nextGoals, '已添加关键步骤');
  }

  function handleDeleteStep(goalId: string, stepIndex: number) {
    const nextGoals = goalsRef.current.map((goal) => {
      if (goal.id !== goalId) return goal;
      const remaining = goal.steps.filter((_, idx) => idx !== stepIndex);
      if (remaining.length === 0) {
        return {
          ...goal,
          steps: remaining,
          manualProgress: computeGoalProgress(goal)
        };
      }
      return { ...goal, steps: remaining };
    });
    void saveGoals(nextGoals);
  }

  if (tab) return <>{tabs}<TaskOverview reviews={reviews} /></>;
  if (!vault.exists) {
    return (
      <>{tabs}<section className="goal-empty">
        <div className="row" style={{ justifyContent: 'center' }}>
          <Target />
          <h2>连接知识库以管理长期目标与计划</h2>
        </div>
        <small>
          目标与计划将保存在知识库的 Plans/goals.md 中，兼容 Obsidian，并自动同步至每日总结与月度成长的 AI 上下文。
        </small>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button type="button" className="primary" onClick={() => void choose()}>
            选择知识库
          </button>
        </div>
      </section></>
    );
  }

  const completionRate =
    summary.total > 0 ? Math.round((summary.completed / summary.total) * 100) : 0;

  return (
    <div className="stack" data-dirty={hasStepsDraft || busy}>
      {tabs}
      <div className="row">
        <div className="grow">
          <small>{GOALS_RELATIVE_PATH}</small>
          <h1>目标与计划</h1>
        </div>
        <button
          type="button"
          className="primary"
          disabled={busy || conflict || !loaded}
          onClick={() => {
            modalSnapshotShaRef.current = shaRef.current;
            setInitialDraft(undefined);
            setEditingGoal(null);
            setModalKey((k) => k + 1);
            setModalOpen(true);
          }}
        >
          <Plus />
          新建目标
        </button>
        <button
          type="button"
          disabled={!canOpenFile}
          onClick={() => void ipc(api.system.openPath(fullPath)).catch(report)}
        >
          <FolderOpen />
          系统打开
        </button>
        <button
          type="button"
          disabled={!canOpenFile}
          onClick={() =>
            void ipc(
              api.system.openExternal('obsidian://open?path=' + encodeURIComponent(fullPath))
            ).catch(report)
          }
        >
          <ExternalLink />
          Obsidian 打开
        </button>
      </div>

      <div className="notice row">
        <Sparkles />
        <span className="grow">
          此处的长期目标会自动同步至每日总结与月度成长的 AI 上下文，帮助复盘目标推进度。
        </span>
      </div>

      {conflict && (
        <div className="notice warn row" role="alert">
          <span className="grow">
            Plans/goals.md 已被外部修改，未覆盖外部内容，请重新读取后再继续编辑。
          </span>
          <button type="button" disabled={busy} onClick={() => {
            if (!hasStepsDraft || confirm('放弃未保存的步骤并重新读取？')) void loadGoals(false, true);
          }}>
            <RefreshCw />
            重新读取
          </button>
        </div>
      )}

      {loadError && !conflict && (
        <div className="notice warn row" role="alert">
          <span className="grow">{loadError}</span>
          <button type="button" disabled={busy} onClick={() => void loadGoals(false)}>
            <RefreshCw />
            重新读取
          </button>
        </div>
      )}

      <div className="metrics">
        <section>
          <div className="row">
            <Target />
            总目标数
          </div>
          <strong>{summary.total}</strong>
          <small>
            长期 {summary.byHorizon.long_term} · 季度 {summary.byHorizon.quarterly} · 本月{' '}
            {summary.byHorizon.monthly}
          </small>
        </section>
        <section>
          <div className="row">
            <PlayCircle />
            进行中
          </div>
          <strong>{summary.active}</strong>
          <small>已暂停 {summary.paused} 项</small>
        </section>
        <section>
          <div className="row">
            <CheckCircle2 />
            已达成
          </div>
          <strong>{summary.completed}</strong>
          <small>达成率 {completionRate}%</small>
        </section>
        <section>
          <div className="row">
            <Sparkles />
            平均完成度
          </div>
          <strong>{summary.avgProgress}%</strong>
          <progress max={100} value={summary.avgProgress} />
        </section>
      </div>

      <div className="row goals-filters">
        {FILTER_OPTIONS.map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label} <b>{filterGoalList(goals, key).length}</b>
          </button>
        ))}
      </div>

      {!loaded && !loadError ? (
        <section className="goal-empty">
          <small>正在读取 Plans/goals.md…</small>
        </section>
      ) : visibleGoals.length === 0 ? (
        <section className="goal-empty">
          <h2>{goals.length === 0 ? '还没有设定长期目标' : '当前筛选下没有目标'}</h2>
          <small>
            {goals.length === 0
              ? '先写下你的长期愿景、季度目标或本月重点，并拆解关键步骤。'
              : '切换上方筛选标签，或点击「新建目标」添加新条目。'}
          </small>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button
              type="button"
              className="primary"
              disabled={busy || conflict || !loaded}
              onClick={() => {
                modalSnapshotShaRef.current = shaRef.current;
                setEditingGoal(null);
                setModalKey((k) => k + 1);
                setModalOpen(true);
              }}
            >
              <Plus />
              新建目标
            </button>
          </div>
        </section>
      ) : (
        <div className="goals-list">
          {visibleGoals.map((goal) => (
            <GoalCard
              key={goal.id}
              goal={goal}
              newStepText={Object.hasOwn(stepDrafts, goal.id) ? stepDrafts[goal.id] : ''}
              setNewStepText={value => setStepDrafts(prev => ({ ...prev, [goal.id]: value }))}
              busy={busy}
              conflict={conflict}
              highlighted={highlightId === goal.id}
              onEdit={(item) => {
                modalSnapshotShaRef.current = shaRef.current;
                setInitialDraft(undefined);
                setEditingGoal(item);
                setModalKey((k) => k + 1);
                setModalOpen(true);
              }}
              onDelete={handleDeleteGoal}
              onStatusChange={handleStatusChange}
              onProgressCommit={handleProgressCommit}
              onToggleStep={handleToggleStep}
              onAddStep={handleAddStep}
              onDeleteStep={handleDeleteStep}
            />
          ))}
        </div>
      )}

      {modalOpen && (
        <GoalModal
          key={modalKey}
          editingGoal={editingGoal}
          conflict={conflict}
          defaultHorizon={defaultModalHorizon}
          initialDraft={initialDraft}
          busy={busy}
          onClose={() => {
            setModalOpen(false);
            setEditingGoal(null);
            setInitialDraft(undefined);
            modalSnapshotShaRef.current = undefined;
          }}
          onSubmit={handleFormSubmit}
        />
      )}
    </div>
  );
}
