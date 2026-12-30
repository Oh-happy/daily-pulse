import {GoalQuestionDetailDialog} from '../components/GoalQuestionDetailDialog';
import {GoalDecisionDialog} from '../components/GoalDecisionDialog';
import {PlanInput,type PlanWorkspace} from '../components/GoalPlans';
import type {WorkdeskQuestion,WorkdeskDecision} from '@shared/types';
import { GoalPlans, type GoalPlanDraft } from '../components/GoalPlans';
import {
  GoalPlanAddTodoDialog,
  type GoalPlanAddTodoSubmitPayload,
  type GoalPlanAddTodoSubmitResult
} from '../components/GoalPlanAddTodoDialog';
import { scrubSensitiveText } from '@shared/web-safety';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { api, failure, ipc, notify, report, useRead, useSpace } from '../components/ui';
import { joinVaultPath } from '../lib/editor-state';
import { acceptPlaceholderOnTab } from '../lib/placeholder-tab';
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
  type GoalPlan,
  type GoalStatus,
  type GoalStep
} from '../lib/goals';
import { IpcClientError } from '../lib/ipc-client';
import { weeklyGoalValues } from '../lib/week-quick-add';
import { createGoalTaskProgress, legacyGoalProgress, makePlan, type GoalTaskProgress } from '../lib/goal-task-links';
import { useWorkdeskRevision } from '../lib/workdesk-task-client';
import type { WorkdeskEvent } from '@shared/types/workdesk';
import { editTask, tasks, type RoadmapTask } from '../lib/roadmap';

const GOALS_RELATIVE_PATH = 'Plans/goals.md';
const TASKS_RELATIVE_PATH = 'Plans/roadmap.md';

type ActivePlanDraft = GoalPlanDraft & { goalId: string; previousTitle?: string; sha?: string };
type ActiveTodoTarget = { goalId: string; planId: string; goalTitle: string; planTitle: string };

function useLinkedTodos(available: boolean, vaultPath: string | null, version: number) {
  const [state, setState] = useState<{ tasks: RoadmapTask[]; ready: boolean; error?: string }>({ tasks: [], ready: false });
  useEffect(() => {
    if (!available) return;
    let active = true;
    let sequence = 0;
    async function read() {
      const token = ++sequence;
      try {
        const file = await ipc(api.markdown.readRawFile(TASKS_RELATIVE_PATH));
        if (active && token === sequence) setState({ tasks: tasks(file?.content ?? ''), ready: true });
      } catch (error) {
        if (active && token === sequence) setState({ tasks: [], ready: false, error: failure(error) });
      }
    }
    void read();
    const unsubscribe = api.markdown.onFileChanged(event => {
      if (event.relativePath.replaceAll('\\', '/') === TASKS_RELATIVE_PATH) void read();
    });
    return () => { active = false; unsubscribe(); };
  }, [available, vaultPath, version]);
  return available ? state : { tasks: [], ready: false };
}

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
                if (acceptPlaceholderOnTab(e, title, setTitle)) return;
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
              onKeyDown={(e) => { acceptPlaceholderOnTab(e, targetDate, setTargetDate); }}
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
          {(!editingGoal || editingGoal.steps.length > 0) && <label>
            {editingGoal ? '历史步骤（每行一条）' : '阶段计划（可选，每行一项）'}
            <textarea
              rows={3}
              disabled={busy}
              value={stepsText}
              placeholder={editingGoal ? '原有步骤和完成状态会保留' : '例如：完成幻觉检测系统建设'}
              onChange={(e) => setStepsText(e.target.value)}
              onKeyDown={(e) => { acceptPlaceholderOnTab(e, stepsText, setStepsText); }}
            />
          </label>}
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
  onDeleteStep,
  onAiPlan,
  taskProgress,
  todosReady,
  children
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
  onAiPlan: (goalId: string, text: string) => Promise<boolean>;
  taskProgress: GoalTaskProgress;
  todosReady: boolean;
  children: ReactNode;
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
  const planCount = goal.plans?.length ?? 0;
  const historicProgress = legacyGoalProgress(goal);
  const editableLegacyProgress = !hasSteps && !planCount && goal.manualProgress !== undefined;
  const progressUnavailable = !todosReady && !!goal.plans?.some(plan => plan.taskIds.length);
  const displayProgress = progressUnavailable ? undefined : taskProgress.percent;
  const completedSteps = goal.steps.filter((step) => step.done).length;
  const actionsDisabled = busy || conflict;

  function commitSlider() {
    if (actionsDisabled || !editableLegacyProgress) return;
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
      data-horizon={goal.horizon}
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
          <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <h2>{goal.title}</h2>
            <button type="button" style={{ alignSelf: 'center', flexShrink: 0 }} disabled={busy || conflict} onClick={() => openChat({
              scene:'goal', steps:[...goal.steps.map(step => step.text), ...(goal.plans ?? []).map(plan => plan.title)], key:goal.id, title:goal.title,
              body:JSON.stringify({...goal, plans:goal.plans?.map(plan => ({ title:plan.title })), horizon:GOAL_HORIZON_HEADINGS[goal.horizon], progress:progressUnavailable ? '待办进度暂不可用' : displayProgress === undefined ? '尚未拆解' : displayProgress+'%'}, (_, v) => typeof v === 'string' ? scrubSensitiveText(v) : v),
              append:text => onAiPlan(goal.id,text)
            })}><Sparkles />AI 拆解/诊断</button>
          </div>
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
          <small className="grow">{progressUnavailable ? '读取关联待办后更新目标进度'
            : taskProgress.total ? `已完成 ${taskProgress.completed} / ${taskProgress.total} 条有效待办 · ${planCount} 项计划`
              : '尚未拆解 · 无有效关联待办'}</small>
          {displayProgress !== undefined && <b>{displayProgress}%</b>}
        </div>
        {displayProgress !== undefined && <progress max={100} value={displayProgress} aria-label={goal.title + '的待办进度'} />}
        {!progressUnavailable && !!taskProgress.missing && <small>{taskProgress.missing} 条已移除或重复的关联未计入完成率。</small>}
        {historicProgress !== undefined && <details className="goal-legacy-progress">
          <summary>历史进度 · {editableLegacyProgress ? draftProgress : historicProgress}%（不计入待办完成率）</summary>
          {editableLegacyProgress && <input
            type="range"
            className="goal-slider"
            aria-label={'调整历史进度 ' + goal.title}
            min={0}
            max={100}
            step={1}
            value={draftProgress}
            disabled={actionsDisabled}
            onChange={(e) => {
              const next = Number(e.target.value);
              draftProgressRef.current = next;
              setDraftProgress(next);
            }}
            onPointerUp={commitSlider}
            onBlur={commitSlider}
            onKeyUp={(e) => { if (SLIDER_COMMIT_KEYS.has(e.key)) commitSlider(); }}
          />}
        </details>}
      </div>

      {children}
      {hasSteps && <details className="goal-steps">
        <summary>历史步骤 · {completedSteps} / {goal.steps.length}</summary>
        <div className="goal-legacy-steps">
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
            placeholder="补充历史步骤…"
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
      </details>}
    </section>
  );
}

type GoalsPageProps = { focusGoalId?: string; focusToken?: number };

export default function GoalsPage(props: GoalsPageProps = {}) {
  const { vault, storageMode } = useSpace();
  return <GoalsPageWorkspace key={JSON.stringify([vault.vaultPath, storageMode])} {...props} />;
}

function GoalsPageWorkspace({ focusGoalId, focusToken }: GoalsPageProps) {
  const { vault, version, refresh, choose, day, storageMode, settings, openWorkdeskTodo } = useSpace();
  const canReadTodoProgress = vault.exists && storageMode !== 'feishu';
  const canOpenLinkedTodos = storageMode === 'local' && !settings?.['vault.config']?.gitSync?.enabled && !!openWorkdeskTodo;
  const canAddLinkedTodo = storageMode === 'local' && !settings?.['vault.config']?.gitSync?.enabled && !!api.workdesk?.deriveTask;
  const linked = useLinkedTodos(canReadTodoProgress, vault.vaultPath, version);
  const eventRevision = useWorkdeskRevision();
  const events = useRead<WorkdeskEvent[]>(() => canOpenLinkedTodos && api.workdesk?.listEvents
    ? api.workdesk.listEvents() : Promise.resolve({ ok: true as const, data: [] }),
    [canOpenLinkedTodos, vault.vaultPath, version, eventRevision]);
  const questions=useRead(()=>canAddLinkedTodo&&api.workdesk.listQuestions?api.workdesk.listQuestions():Promise.resolve({ok:true as const,data:[] as WorkdeskQuestion[]}),[version,eventRevision,vault.vaultPath,canAddLinkedTodo]);
  const decisions=useRead(()=>canAddLinkedTodo&&api.workdesk.listDecisions?api.workdesk.listDecisions():Promise.resolve({ok:true as const,data:[] as WorkdeskDecision[]}),[version,eventRevision,vault.vaultPath,canAddLinkedTodo]);
  const [panel,setPanel]=useState<(ActiveTodoTarget&{kind:'question'|'decision'|'batch';question?:WorkdeskQuestion;decision?:WorkdeskDecision})>();
  useEffect(()=>setPanel(undefined),[vault.vaultPath]);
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
  const [planDraft, setPlanDraft] = useState<ActivePlanDraft>();
  const [todoTarget, setTodoTarget] = useState<ActiveTodoTarget>();
  const [rename, setRename] = useState<{ id: string; original: string; title: string; path: string }>();
  const [renameError, setRenameError] = useState('');
  const [renaming, setRenaming] = useState(false);
  const renameDialog = useRef<HTMLDialogElement>(null);
  const renameId = rename?.id;
  useEffect(() => {
    if (renameId) renameDialog.current?.showModal();
  }, [renameId]);

  async function saveTitle() {
    if (!rename || renaming || !canOpenLinkedTodos || rename.path !== vault.vaultPath) return;
    const title = rename.title.trim();
    if (!title || title === rename.original) return;
    setRenaming(true);
    try {
      const file = await ipc(api.markdown.readRawFile(TASKS_RELATIVE_PATH));
      const matches = tasks(file?.content ?? '').filter(task => task.planId === rename.id);
      const task = matches[0];
      if (!file || matches.length !== 1 || task.displayName !== rename.original) {
        throw new Error('待办已变更，请关闭后重新打开。');
      }
      const content = editTask(file.content, task.index, title + task.name.slice(task.displayName.length));
      const updated = tasks(content).find(item => item.planId === rename.id);
      if (updated?.displayName !== title || updated.dueDate !== task.dueDate || /<!--\s*plan-id:/i.test(title)) {
        throw new Error('标题不能包含待办标识或改变截止日期，请调整后再保存。');
      }
      await ipc(api.markdown.saveRawFile(TASKS_RELATIVE_PATH, content, file.sha256, { expectedVaultPath: rename.path }));
      setRename(undefined);
      refresh();
      notify('待办标题已更新');
    } catch (error) {
      setRenameError(failure(error));
    } finally {
      setRenaming(false);
    }
  }
  const todoRequestIdsRef = useRef(new Map<string, string>());
  const hasStepsDraft = Object.values(stepDrafts).some(value => value.trim());
  const hasPlanDraft = !!planDraft && planDraft.title.trim() !== (planDraft.previousTitle ?? '');
  const editing = useRef(false);
  editing.current = modalOpen || hasStepsDraft || !!planDraft || !!todoTarget || !!rename;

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
        if (discard) { setStepDrafts({}); setPlanDraft(undefined); }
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
  }, [focusGoalId, focusToken, filter, loaded, goals, busy, conflict, day]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    },
    []
  );

  const saveGoals = useCallback(
    async (nextGoals: GoalItem[], successMessage?: string): Promise<boolean> => {
      if (!mountedRef.current || !vault.exists || savingRef.current || conflictRef.current) {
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
            { expectedVaultPath: vault.vaultPath ?? undefined, exclusiveCreate: shaRef.current === undefined }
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
    [vault.exists, vault.vaultPath, refresh]
  );

  const progressByGoal = useMemo(() => createGoalTaskProgress(linked.tasks, goals), [linked.tasks, goals]);
  const summary = useMemo(() => {
    const base = summarizeGoals(goals);
    const measured = linked.ready ? goals.map(goal => progressByGoal.goal(goal)).filter(row => row.total > 0) : [];
    const total = measured.reduce((sum, row) => sum + row.total, 0);
    const done = measured.reduce((sum, row) => sum + row.completed, 0);
    const avgProgress = total ? done === total ? 100 : Math.min(99, Math.round(done / total * 100)) : undefined;
    return { ...base, avgProgress, measured: measured.length };
  }, [goals, progressByGoal, linked.ready]);
  const visibleGoals = useMemo(() => filterGoalList(goals, filter), [goals, filter]);
  const taskGroups = useMemo(() => {
    const seen = new Set<string>(['本周待办']);
    for (const task of linked.tasks) {
      const name = task.group.trim();
      if (name) seen.add(name);
    }
    return [...seen];
  }, [linked.tasks]);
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
      steps: target ? nextSteps : [],
      plans: target ? target.plans : [...new Set(nextSteps.map(step => step.text))].map(makePlan)
    };
    if (cleanDate) nextGoal.targetDate = cleanDate;
    if (cleanMotivation) nextGoal.motivation = cleanMotivation;
    if (nextGoal.steps.length === 0 && target?.manualProgress !== undefined) {
      nextGoal.manualProgress = target.manualProgress;
    }

    const nextGoals = target
      ? goalsRef.current.map((goal) => (goal.id === target.id ? nextGoal : goal))
      : [...goalsRef.current, nextGoal];

    return saveGoals(nextGoals, target ? '目标已更新' : '目标已创建');
  }

  function handleStatusChange(goalId: string, status: GoalStatus) {
    if (status === 'completed' && !confirm('确认这个目标已达成？待办的完成状态与进度不会被改动。')) return;
    const nextGoals = goalsRef.current.map((goal) =>
      goal.id === goalId ? { ...goal, status } : goal
    );
    void saveGoals(nextGoals, `目标已标记为${GOAL_STATUS_LABELS[status]}`);
  }

  function handleDeleteGoal(goal: GoalItem) {
    const plans = goal.plans ?? [];
    const taskCount = new Set(plans.flatMap(plan => plan.taskIds)).size;
    const meetingCount = new Set(plans.flatMap(plan => plan.eventIds ?? [])).size;
    if (!confirm(`删除目标「${goal.title}」及其 ${plans.length} 项计划？将解除 ${taskCount} 条待办、${meetingCount} 场会议的关联。原待办、会议与成果均保留。`)) return;
    const nextGoals = goalsRef.current.filter((item) => item.id !== goal.id);
    void saveGoals(nextGoals, '目标已删除').then(ok => {
      if (ok) {
        setStepDrafts(prev => ({ ...prev, [goal.id]: '' }));
        setPlanDraft(previous => previous?.goalId === goal.id ? undefined : previous);
      }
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
          manualProgress: goal.plans?.length ? goal.manualProgress : computeGoalProgress(goal)
        };
      }
      return { ...goal, steps: remaining };
    });
    void saveGoals(nextGoals);
  }

  function startPlanDraft(goal: GoalItem, plan?: GoalPlan) {
    if (planDraft && hasPlanDraft && !confirm('放弃未保存的计划？')) return;
    setPlanDraft({ goalId: goal.id, planId: plan?.id, title: plan?.title ?? '', previousTitle: plan?.title, sha: shaRef.current });
  }

  function cancelPlanDraft() {
    if (busy || (hasPlanDraft && !confirm('放弃未保存的计划？'))) return;
    setPlanDraft(undefined);
  }

  async function savePlanDraft() {
    const draft = planDraft;
    if (!draft || !draft.title.trim() || busy || conflictRef.current) return;
    if (draft.sha !== shaRef.current) {
      conflictRef.current = true;
      setConflict(true);
      notify('计划已在其他位置修改，当前草稿未覆盖原文件。');
      return;
    }
    const current = goalsRef.current.find(goal => goal.id === draft.goalId);
    if (!current || (draft.planId && !current.plans?.some(plan => plan.id === draft.planId))) return;
    const title = draft.title.trim().replace(/\s+/g, ' ');
    if (current.plans?.some(plan => plan.id !== draft.planId && plan.title === title)) {
      notify('此目标下已有同名计划。');
      return;
    }
    const planList = current.plans ?? [];
    const plans = draft.planId
      ? planList.map(plan => plan.id === draft.planId ? { ...plan, title } : plan)
      : [...planList, makePlan(title)];
    const saved = await saveGoals(goalsRef.current.map(goal => goal.id === current.id ? { ...goal, plans } : goal),
      draft.planId ? '计划已更新' : '计划已添加');
    if (saved) setPlanDraft(undefined);
  }

  async function addAiPlans(goalId: string, text: string): Promise<boolean> {
    const goal = goalsRef.current.find(item => item.id === goalId);
    if (!goal || editing.current) return false;
    const titles = new Set((goal.plans ?? []).map(plan => plan.title));
    const additions = [...new Set(text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !titles.has(line)))];
    if (!additions.length) return false;
    return saveGoals(goalsRef.current.map(item => item.id === goalId
      ? { ...item, plans: [...(item.plans ?? []), ...additions.map(makePlan)] } : item), '已添加阶段计划');
  }

  function deletePlan(goal: GoalItem, plan: GoalPlan) {
    const taskCount = plan.taskIds.length;
    const meetingCount = plan.eventIds?.length ?? 0;
    if (!confirm(`删除计划「${plan.title}」？将解除 ${taskCount} 条待办、${meetingCount} 场会议的关联。原待办、会议与成果均保留。`)) return;
    void saveGoals(goalsRef.current.map(item => item.id === goal.id
      ? { ...item, plans: item.plans?.filter(value => value.id !== plan.id) } : item), '计划已删除，原事项与成果保留');
  }

  async function handleAddTodosToPlan(
    target: ActiveTodoTarget,
    payload: GoalPlanAddTodoSubmitPayload
  ): Promise<GoalPlanAddTodoSubmitResult> {
    if (conflictRef.current) {
      return {
        failedLines: payload.items.map((item) => item.raw),
        error: 'Plans/goals.md 已被外部修改，请先重新读取后再添加待办。'
      };
    }

    const currentGoal = goalsRef.current.find((item) => item.id === target.goalId);
    const currentPlan = currentGoal?.plans?.find((item) => item.id === target.planId);
    if (!currentGoal || !currentPlan) {
      return {
        failedLines: payload.items.map((item) => item.raw),
        error: '目标或阶段计划已不存在，请刷新后重试。'
      };
    }

    const createdPlanIds: string[] = [];
    const failedLines: string[] = [];
    const errors: string[] = [];

    for (const item of payload.items) {
      const requestKey = `${target.goalId}:${target.planId}:${payload.group}:${payload.dueDate ?? ''}:${item.title}`;
      const requestId = todoRequestIdsRef.current.get(requestKey) ?? crypto.randomUUID();
      todoRequestIdsRef.current.set(requestKey, requestId);
      try {
        const result = await ipc(
          api.workdesk.deriveTask({
            requestId,
            group: payload.group,
            title: item.title,
            dueDate: payload.dueDate
          })
        );
        todoRequestIdsRef.current.delete(requestKey);
        if (result?.planId) {
          createdPlanIds.push(result.planId);
        } else {
          failedLines.push(item.raw);
          errors.push(`「${item.raw}」未返回任务标识`);
        }
      } catch (reason) {
        failedLines.push(item.raw);
        errors.push(`「${item.raw}」：${failure(reason)}`);
      }
    }

    if (createdPlanIds.length > 0) {
      const nextGoals = goalsRef.current.map((goal) => {
        if (goal.id !== target.goalId) return goal;
        const plans = (goal.plans ?? []).map((plan) => {
          if (plan.id !== target.planId) return plan;
          const existing = new Set(plan.taskIds);
          const merged = [...plan.taskIds];
          for (const id of createdPlanIds) {
            if (!existing.has(id)) {
              existing.add(id);
              merged.push(id);
            }
          }
          return { ...plan, taskIds: merged };
        });
        return { ...goal, plans };
      });
      const saved = await saveGoals(
        nextGoals,
        failedLines.length === 0 ? `已添加 ${createdPlanIds.length} 条待办并关联到「${target.planTitle}」` : undefined
      );
      if (!saved) {
        return {
          failedLines,
          error: `已创建 ${createdPlanIds.length} 条待办到 Plans/roadmap.md，但关联到「${target.planTitle}」失败，请刷新后到「待办事项」手动关联。${errors.length ? ` 另 ${errors.length} 条创建失败：${errors[0]}` : ''}`
        };
      }
      refresh();
    }

    if (failedLines.length > 0) {
      return {
        failedLines,
        error: `${createdPlanIds.length > 0 ? `已成功添加并关联 ${createdPlanIds.length} 条；` : ''}${failedLines.length} 条失败：${errors[0]}`
      };
    }

    return { failedLines: [] };
  }

  function workspaceFor(goal:GoalItem):PlanWorkspace {
    const target=(plan:GoalPlan)=>({goalId:goal.id,goalTitle:goal.title,planId:plan.id,planTitle:plan.title});
    return {
      questions:(questions??[]).filter(q=>q.goalId===goal.id),
      decisions:(decisions??[]).filter(d=>d.goalId===goal.id),
      question:(plan,question)=>setPanel({...target(plan),kind:'question',question}),
      decision:(plan,decision)=>setPanel({...target(plan),kind:'decision',decision}),
      batch:plan=>setPanel({...target(plan),kind:'batch'}),
      async submit(plan,items){
        const failedLines:string[]=[];
        let error='';
        const scope={goalId:goal.id,planId:plan.id};
        for(const item of items){
          try{
            if(item.kind==='question')await ipc(api.workdesk.saveQuestion({...scope,title:item.title,status:'open'}));
            if(item.kind==='decision')await ipc(api.workdesk.saveDecision({...scope,title:item.title,conclusion:item.title,status:'active',decidedAt:new Date().toISOString()}));
          }catch(reason){failedLines.push(item.raw);error=failure(reason)}
        }
        const todos=items.filter(item=>item.kind==='todo');
        if(todos.length){
          const result=await handleAddTodosToPlan(target(plan),{items:todos,group:'本周待办',dueDate:null});
          failedLines.push(...result.failedLines);
          if(result.error)error=result.error;
        }
        return {failedLines,error}
      }
    }
  }
  const panelGoal=goals.find(g=>g.id===panel?.goalId);
  const panelPlan=panelGoal?.plans?.find(p=>p.id===panel?.planId);
  const breadcrumb=panel?panel.goalTitle+' / '+panel.planTitle:'';
  const closePanel=()=>setPanel(undefined);
  if (!vault.exists) {
    return (
      <section className="goal-empty">
        <div className="row" style={{ justifyContent: 'center' }}>
          <Target />
          <h2>连接知识库以管理长期目标与计划</h2>
        </div>
        <small>
          目标与计划将保存在知识库的 Plans/goals.md 中，兼容 Obsidian；是否用于 AI 汇报由素材授权和本次选择决定。
        </small>
        <div className="row" style={{ justifyContent: 'center' }}>
          <button type="button" className="primary" onClick={() => void choose()}>
            选择知识库
          </button>
        </div>
      </section>
    );
  }

  const completionRate =
    summary.total > 0 ? Math.round((summary.completed / summary.total) * 100) : 0;

  return (
    <div className="stack" data-dirty={hasStepsDraft || hasPlanDraft || busy}>
      <div className="row period-bar" style={{ gap: 12 }}>
        <div
          className="row grow"
          style={{ gap: 7, color: 'var(--muted)', fontSize: 13 }}
          title="每个目标可拆成多个阶段计划。在「待办事项」关联具体任务和会议。任务完成率按有效待办汇总，会议不计入，目标是否达成由你确认。"
        >
          <Sparkles size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span>
            拆解阶段计划，在「待办事项」关联任务追踪进度；完成率按有效待办汇总，由你确认达成。
            {!canOpenLinkedTodos && <small> 当前知识库模式暂不支持新建待办关联；已有计划与关联会保留。</small>}
          </span>
        </div>
        <div className="row" style={{ gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            className="primary"
            disabled={busy || conflict || !loaded || !!planDraft}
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
      </div>

      {conflict && (
        <div className="notice warn row" role="alert">
          <span className="grow">
            Plans/goals.md 已被外部修改，未覆盖外部内容，请重新读取后再继续编辑。
          </span>
          <button type="button" disabled={busy} onClick={() => {
            if ((!hasStepsDraft && !hasPlanDraft) || confirm('放弃未保存的步骤和计划并重新读取？')) void loadGoals(false, true);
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

      {linked.error && <div className="notice warn" role="alert">无法读取关联待办。{linked.error}</div>}
      <div className="metrics growth-metrics goals-metrics">
        <section
          data-morandi="sage"
          className="growth-metric-clickable"
          role="button"
          tabIndex={0}
          onClick={() => setFilter('all')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilter('all'); } }}
        >
          <div className="row">
            <span className="growth-metric-icon"><Target /></span>
            总目标数
          </div>
          <strong>{summary.total}</strong>
          <small>
            长期 {summary.byHorizon.long_term} · 季度 {summary.byHorizon.quarterly} · 本月{' '}
            {summary.byHorizon.monthly}
          </small>
        </section>
        <section
          data-morandi="lavender"
          className="growth-metric-clickable"
          role="button"
          tabIndex={0}
          onClick={() => setFilter('all')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilter('all'); } }}
        >
          <div className="row">
            <span className="growth-metric-icon"><PlayCircle /></span>
            进行中
          </div>
          <strong>{summary.active}</strong>
          <small>已暂停 {summary.paused} 项</small>
        </section>
        <section
          data-morandi="blue"
          className="growth-metric-clickable"
          role="button"
          tabIndex={0}
          onClick={() => setFilter('completed')}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setFilter('completed'); } }}
        >
          <div className="row">
            <span className="growth-metric-icon"><CheckCircle2 /></span>
            已达成
          </div>
          <strong>{summary.completed}</strong>
          <small>达成率 {completionRate}%</small>
        </section>
        <section data-morandi="sand">
          <div className="row">
            <span className="growth-metric-icon"><Sparkles /></span>
            关联待办完成率
          </div>
          <strong>{summary.avgProgress === undefined ? (linked.ready ? '尚未拆解' : '暂不可用') : summary.avgProgress + '%'}</strong>
          {summary.avgProgress !== undefined && <progress max={100} value={summary.avgProgress} />}
          {summary.total > summary.measured && <small>{summary.total - summary.measured} 项无有效待办或暂不可读取</small>}
        </section>
      </div>

      <div className="editorial-seg goals-seg" role="group" aria-label="目标筛选">
        {FILTER_OPTIONS.map(([key, label]) => (
          <button
            type="button"
            key={key}
            data-filter={key}
            aria-pressed={filter === key}
            onClick={() => {
              if (planDraft && !filterGoalList(goals, key).some(goal => goal.id === planDraft.goalId)) {
                if (hasPlanDraft && !confirm('放弃未保存的计划并切换筛选？')) return;
                setPlanDraft(undefined);
              }
              setFilter(key);
            }}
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
          <span className="goal-empty-icon"><Target /></span>
          <h2>{goals.length === 0 ? '还没有设定长期目标' : '当前筛选下没有目标'}</h2>
          <small>
            {goals.length === 0
              ? '先写下你的长期愿景、季度目标或本月重点，再拆解阶段计划。'
              : '切换上方筛选标签，或点击「新建目标」添加新条目。'}
          </small>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button
              type="button"
              className="primary"
              disabled={busy || conflict || !loaded || !!planDraft}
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
              busy={busy || !!planDraft}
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
              onAiPlan={addAiPlans}
              taskProgress={progressByGoal.goal(goal)}
              todosReady={linked.ready}
            >
              <GoalPlans workspace={canAddLinkedTodo?workspaceFor(goal):undefined} plans={goal.plans ?? []} tasks={linked.tasks} tasksReady={linked.ready}
                events={canOpenLinkedTodos ? events : undefined} progressOf={progressByGoal.plan}
                disabled={busy || conflict || modalOpen || !!todoTarget || (!!planDraft && planDraft.goalId !== goal.id)}
                draft={planDraft?.goalId === goal.id ? planDraft : undefined}
                onAdd={() => startPlanDraft(goal)}
                onEdit={plan => startPlanDraft(goal, plan)}
                onDelete={plan => deletePlan(goal, plan)}
                onChangeDraft={title => setPlanDraft(previous => previous ? { ...previous, title } : previous)}
                onSaveDraft={() => { void savePlanDraft(); }}
                onCancelDraft={cancelPlanDraft}
                onOpenTask={canOpenLinkedTodos ? id => {
                  const task = linked.tasks.find(item => item.planId === id);
                  if (!task || !vault.vaultPath) return;
                  setRenameError('');
                  setRename({ id, original: task.displayName, title: task.displayName, path: vault.vaultPath });
                } : undefined}
                onOpenEvent={canOpenLinkedTodos ? eventId => openWorkdeskTodo?.({ view: 'tasks', eventId }) : undefined}
                onAddTask={canAddLinkedTodo ? plan => {
                  todoRequestIdsRef.current.clear();
                  setTodoTarget({ goalId: goal.id, planId: plan.id, goalTitle: goal.title, planTitle: plan.title });
                } : undefined} />
            </GoalCard>
          ))}
        </div>
      )}

      {rename && rename.path === vault.vaultPath && canOpenLinkedTodos && (
        <dialog ref={renameDialog} className="detail-dialog" aria-label="编辑待办"
          onCancel={event => { event.preventDefault(); if (!renaming) setRename(undefined); }}>
          <form className="stack" style={{ padding: 24 }} onSubmit={event => { event.preventDefault(); void saveTitle(); }}>
            <h3>编辑待办</h3>
            <label className="stack">待办标题
              <textarea autoFocus rows={4} disabled={renaming} value={rename.title}
                onChange={event => {
                  setRename({ ...rename, title: event.target.value.replace(/[\r\n]+/g, ' ') });
                  setRenameError('');
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void saveTitle();
                  }
                }} />
            </label>
            {renameError && <div role="alert">{renameError}</div>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" disabled={renaming} onClick={() => setRename(undefined)}>取消</button>
              <button className="primary" disabled={renaming || !rename.title.trim() || rename.title.trim() === rename.original}>
                {renaming ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </dialog>
      )}
      {panel?.kind==='batch'&&panelGoal&&panelPlan&&<PlanInput close={closePanel} submit={items=>workspaceFor(panelGoal).submit(panelPlan,items)}/>}
      {panel?.kind==='question'&&<GoalQuestionDetailDialog plan={panel} breadcrumb={breadcrumb} initial={panel.question} close={closePanel}/>}
      {panel?.kind==='decision'&&<GoalDecisionDialog plan={panel} breadcrumb={breadcrumb} initial={panel.decision} close={closePanel} source={id=>{
        const question=questions?.find(q=>q.id===id);
        if(question)setPanel({...panel,kind:'question',question});else notify('来源问题已删除或不可读取');
      }}/>}
      {todoTarget && (
        <GoalPlanAddTodoDialog todoOnly
          goalTitle={todoTarget.goalTitle}
          planTitle={todoTarget.planTitle}
          groups={taskGroups}
          onClose={() => {
            todoRequestIdsRef.current.clear();
            setTodoTarget(undefined);
          }}
          onSubmit={(payload) => handleAddTodosToPlan(todoTarget, payload)}
        />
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
