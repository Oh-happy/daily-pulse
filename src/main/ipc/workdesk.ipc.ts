import {validate} from '../workdesk/validation';
import {ClarifyRepository} from '../storage/repositories/workdesk-clarify.repo';
import {confirmQuestion} from '../workdesk/clarify';
import { createHash } from 'node:crypto';
import { formatLocalDate } from '../storage';
import { collectWorkdeskCandidates, extractWorkdeskCandidates } from '../workdesk/candidates';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import { AppError, ERROR_CODES, sanitizeSensitiveText, type WorkdeskChange, type WorkdeskMaterialsInput, type WorkdeskMaterialsPreview, type WorkdeskTrashItem } from '@shared/types';
import { resolveWorkdeskWorkspace } from '../workdesk/workspace';
import { parseGoalsMarkdown } from '../../renderer/lib/goals';
import type { WorkdeskRepository } from '../storage';
import type { MaterialPolicyRepository } from '../storage/repositories/material-policy.repo';
import type { WorkdeskTaskService } from '../workdesk/tasks';
import {
  validateWorkdeskCandidateAcceptance, validateWorkdeskCandidateDate, validateWorkdeskEvent, validateWorkdeskEventRef,
  validateWorkdeskCapture, validateWorkdeskDeriveTask, validateWorkdeskMaterials,
  validateWorkdeskOutcome, validateWorkdeskOutcomeDelete, validateWorkdeskOutcomeFilter, validateWorkdeskOutcomeReview,
  validateWorkdeskRecordFilter, validateWorkdeskRecordRef, validateWorkdeskTaskRef,
  validateWorkdeskTaskUpdate, validateWorkdeskTrashRef, workdeskId
} from '../workdesk/validation';
import { trackRegisteredChannel, wrapIpc, type IpcDependencies } from './index';

export interface WorkdeskIpcServices {
  repo: WorkdeskRepository;
  materialPolicies?: MaterialPolicyRepository;
  tasks: WorkdeskTaskService;
  previewMaterials: (input: WorkdeskMaterialsInput) => Promise<WorkdeskMaterialsPreview>;
  privatePlanIds: () => ReadonlySet<string>;
  modelRoadmap: () => Promise<string | null>;
  assertVaultShareable?: (vaultPath: string | null, mode: 'git' | 'cloud' | 'mobile') => void;
  isTrustedSender: (sender: WebContents) => boolean;
  onChange: (change: WorkdeskChange) => void;
}

export function registerWorkdeskIpcHandlers(deps: IpcDependencies, workdesk: WorkdeskIpcServices): void {
  const { repo, tasks, onChange, previewMaterials } = workdesk;
  const register = <T>(channel: string, fn: (id: string, canWriteTasks: boolean, input: unknown, scope: ReturnType<typeof resolveWorkdeskWorkspace>) => T) => {
    wrapIpc(trackRegisteredChannel(channel), (event: IpcMainInvokeEvent, input?: unknown) => {
      if (!workdesk.isTrustedSender(event.sender) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '工作台仅可在 DailyPulse 桌面窗口使用。');
      }
      const workspace = resolveWorkdeskWorkspace(deps.settingsRepo, deps.vaultManager);
      return fn(workspace.id, workspace.canWriteTasks, input, workspace);
    });
  };

  register(IPC_CHANNELS.WORKDESK_STATUS, (workspaceId, canWriteTasks) => ({ canWriteTasks, workspaceId }));
  const writeClarification = <T>(channel: string, action: (store: ClarifyRepository, input: unknown) => T) =>
    register(channel, async (workspace, _, input, scope) => {
      requireTaskScope(scope);
      const result = repo.db.transaction(() => action(new ClarifyRepository(repo, workspace), input));
      await repo.persist();
      onChange({ kind: 'clarify' });
      return result;
    });
  register(IPC_CHANNELS.WORKDESK_LIST_QUESTIONS, (w, _, input) => new ClarifyRepository(repo, w).listQuestions(validate.listQuestions(input)));
  register(IPC_CHANNELS.WORKDESK_GET_QUESTION, (w, _, input) => new ClarifyRepository(repo, w).getQuestion(validate.getQuestion(input)));
  register(IPC_CHANNELS.WORKDESK_LIST_DECISIONS, (w, _, input) => new ClarifyRepository(repo, w).listDecisions(validate.listDecisions(input)));
  writeClarification(IPC_CHANNELS.WORKDESK_SAVE_QUESTION, (store, input) => store.saveQuestion(validate.saveQuestion(input)));
  writeClarification(IPC_CHANNELS.WORKDESK_DELETE_QUESTION, (store, input) => store.deleteQuestion(validate.deleteQuestion(input)));
  writeClarification(IPC_CHANNELS.WORKDESK_ADD_QUESTION_NOTE, (store, input) => store.addQuestionNote(validate.addQuestionNote(input)));
  writeClarification(IPC_CHANNELS.WORKDESK_DELETE_QUESTION_NOTE, (store, input) => store.deleteQuestionNote(validate.deleteQuestionNote(input)));
  writeClarification(IPC_CHANNELS.WORKDESK_SAVE_DECISION, (store, input) => store.saveDecision(validate.saveDecision(input)));
  writeClarification(IPC_CHANNELS.WORKDESK_DELETE_DECISION, (store, input) => store.deleteDecision(validate.deleteDecision(input)));
  register(IPC_CHANNELS.WORKDESK_CONFIRM_QUESTION, async (workspace, _, input, scope) => {
    const result = await confirmQuestion(new ClarifyRepository(repo, workspace), tasks, requireTaskScope(scope), validate.confirmQuestion(input));
    await repo.persist();
    onChange({ kind: 'clarify' });
    return result;
  });
  register(IPC_CHANNELS.WORKDESK_LIST_EVENTS, workspace => repo.listEvents(workspace));
  register(IPC_CHANNELS.WORKDESK_SAVE_EVENT, async (workspace,_canWrite,input) => {
    const event = await repo.saveEvent(workspace,validateWorkdeskEvent(input));
    onChange({kind:'events'});return event;
  });
  register(IPC_CHANNELS.WORKDESK_CANCEL_EVENT, async (workspace,_canWrite,input) => {
    const event = await repo.cancelEvent(workspace,validateWorkdeskEventRef(input));
    onChange({kind:'events'});return event;
  });
  const listCandidates=async (workspace:string,_canWrite:boolean,input:unknown) => {
    const today=formatLocalDate(),date=input===undefined?undefined:validateWorkdeskCandidateDate(input);
    if((date===undefined||date===today)&&deps.collectorRegistry) {
      // Only existing, verified snapshots. No collection run/model invocation.
      const drafts=collectWorkdeskCandidates(deps.collectorRegistry,today);
      await repo.persistCandidates(workspace,drafts);
    }
    return repo.listCandidates(workspace,date);
  };
  register(IPC_CHANNELS.WORKDESK_GET_CANDIDATE_SOURCE,(workspace,_canWrite,input):import('@shared/types').WorkdeskCandidateSource=>{
    const ref=validateWorkdeskRecordRef(input),candidate=repo.getCandidate(workspace,ref.id);
    if(!candidate||candidate.revision!==ref.revision)throw new AppError(ERROR_CODES.NOT_FOUND,'候选已更新，请刷新。');
    if(candidate.source==='manual') {
      const record=repo.getRecord(workspace,candidate.sourceId);
      return record?{kind:'record',record}:{kind:'unavailable',message:'原文已移除。'};
    }
    const snapshots=deps.collectorRegistry?.getSnapshots(candidate.date)??[];
    const matched=extractWorkdeskCandidates(snapshots,candidate.date)
      .find(item=>item.id===candidate.id&&item.sourceId===candidate.sourceId);
    const excerpt=matched&&snapshots.find(s=>s.collectorId==='ai_sessions'&&s.targetDate===matched.date)?.items
      .find(item=>item.id===matched.sourceId&&'ai_sessions:'+item.metrics?.agent===matched.source)?.metrics?.requestExcerpt;
    return matched&&typeof excerpt==='string'&&excerpt.trim()
      ?{kind:'snapshot',date:matched.date,source:matched.source,sourceId:matched.sourceId,
        excerpt:sanitizeSensitiveText(excerpt).slice(0,1200)}
      :{kind:'unavailable',message:'原已核实快照或对应片段已不再可用。'};
  });
  register(IPC_CHANNELS.WORKDESK_GET_SOURCE_CANDIDATE,(workspace,_canWrite,input)=>repo.findCandidateByTarget(workspace,workdeskId(input)));
  register(IPC_CHANNELS.WORKDESK_LIST_CANDIDATES,listCandidates);
  register(IPC_CHANNELS.WORKDESK_REFRESH_CANDIDATES,listCandidates);
  // Electron has one main process; all candidate-changing IPCs share this
  // ownership lock across awaited persistence and the separate task queue.
  // A duplicate invocation cannot release an in-flight writer's reservation.
  const candidateMutations = new Set<string>();
  const withCandidateMutation = async <T>(workspace:string,id:string,fn:()=>Promise<T>):Promise<T> => {
    const key=JSON.stringify([workspace,id]);
    if(candidateMutations.has(key))throw new AppError(ERROR_CODES.INVALID_INPUT,'候选正在处理，请稍后重试。');
    candidateMutations.add(key);
    try{return await fn();}finally{candidateMutations.delete(key);}
  };
  register(IPC_CHANNELS.WORKDESK_DISMISS_CANDIDATE,async (workspace,_canWrite,input) => {
    const ref=validateWorkdeskRecordRef(input);
    return withCandidateMutation(workspace,ref.id,async()=>{
      const item=await repo.dismissCandidate(workspace,ref);
      onChange({kind:'candidates'});return item;
    });
  });
  register(IPC_CHANNELS.WORKDESK_ACCEPT_CANDIDATE,async (workspace,canWrite,input,scope) => {
    const accepted=validateWorkdeskCandidateAcceptance(input);
    if(accepted.kind==='task')assertCanWriteTasks(canWrite);
    const reqId=repo.candidateRequestId(workspace,accepted.candidateId);
    // The UI request ID and fresh SHA precondition are not the stable semantic identity.
    const mutation=accepted.kind==='event'?{...accepted.event,requestId:reqId}:
      {...accepted.task,requestId:reqId};
    const consent=accepted.kind==='task'?{...mutation,expectedSha256:undefined}:mutation;
    const digest=createHash('sha256').update(JSON.stringify([accepted.kind,consent])).digest('hex');
    const ref={id:accepted.candidateId,revision:accepted.revision};
    return withCandidateMutation(workspace,ref.id,async()=>{
      const candidate=repo.getCandidate(workspace,ref.id);
      if(!candidate)throw new AppError(ERROR_CODES.NOT_FOUND,'候选不存在。');
      const origin=candidate.source==='manual'?repo.getRecord(workspace,candidate.sourceId):null;
      if(candidate.state==='pending'&&candidate.source==='manual'&&(!origin||origin.state==='trash')) {
        if(!repo.getOperation(workspace,reqId))throw new AppError(ERROR_CODES.NOT_FOUND,'原文已删除，无法确认候选。');
      }
      try {
        const previous=await repo.reserveCandidate(workspace,ref,digest,repo.getOperation(workspace,reqId)?undefined:origin?.revision);
        if(previous)return previous;
        if(resolveWorkdeskWorkspace(deps.settingsRepo,deps.vaultManager).id!==workspace)
          throw new AppError(ERROR_CODES.INVALID_INPUT,'工作区已切换，请刷新后重试。');
        let result: import('@shared/types').WorkdeskCandidateResult;
        if(accepted.kind==='task') result={kind:'task',result:await tasks.deriveTask({...accepted.task,requestId:reqId,
          ...(candidate.source==='manual'?{sourceRecordId:candidate.sourceId,sourceRevision:repo.candidateSourceRevision(workspace,ref.id)}:{})
        },requireTaskScope(scope))};
        else result={kind:'event',result:await repo.saveEvent(workspace,{...accepted.event,requestId:reqId},candidate.source==='manual'?candidate.sourceId:undefined)};
        const saved=await repo.finishCandidate(workspace,ref,digest,result);
        onChange({kind:accepted.kind==='event'?'events':'tasks'});
        onChange({kind:'candidates'});return saved;
      } catch(error) {
        // The lock is still ours. Before journaling, a failed precondition must
        // not make this pending candidate permanently immutable. If journaling
        // has begun, preserve all identity/material for safe recovery.
        await repo.releaseCandidateReservation(workspace,ref,digest).catch(()=>undefined);
        throw error;
      }
    });
  });

  register(IPC_CHANNELS.WORKDESK_CAPTURE, async (workspace, _canWriteTasks, input) => {
    const saved = await repo.capture(workspace, validateWorkdeskCapture(input));
    onChange({ kind: 'records' });
    return saved;
  });
  register(IPC_CHANNELS.WORKDESK_LIST_RECORDS, (workspace, _canWriteTasks, input) =>
    repo.listRecords(workspace, validateWorkdeskRecordFilter(input)));
  register(IPC_CHANNELS.WORKDESK_GET_RECORD, (workspace, _canWriteTasks, input) =>
    repo.getRecord(workspace, workdeskId(input)));

  const setState = (state: 'archived' | 'trash') => async (workspace: string, _canWriteTasks: boolean, input: unknown) => {
    const ref = validateWorkdeskRecordRef(input);
    const old = repo.getRecord(workspace, ref.id);
    if (!old || old.state === 'trash') throw new AppError(ERROR_CODES.NOT_FOUND, '记录不在当前列表。');
    const next = repo.setRecordState(workspace, ref.id, ref.revision, state);
    await repo.persist();
    onChange({ kind: state === 'trash' ? 'trash' : 'records' });
    return next;
  };
  register(IPC_CHANNELS.WORKDESK_ARCHIVE_RECORD, setState('archived'));
  register(IPC_CHANNELS.WORKDESK_TRASH_RECORD, setState('trash'));
  register(IPC_CHANNELS.WORKDESK_DERIVE_TASK, async (_workspace, canWriteTasks, input, scope) => {
    assertCanWriteTasks(canWriteTasks);
    const saved = await tasks.deriveTask(validateWorkdeskDeriveTask(input), requireTaskScope(scope));
    onChange({ kind: 'tasks' });
    return saved;
  });
  register(IPC_CHANNELS.WORKDESK_LIST_TASK_META, (workspace) => repo.listTaskMeta(workspace, { visibleSourcesOnly: true }));
  register(IPC_CHANNELS.WORKDESK_UPDATE_TASK, async (_workspace, canWriteTasks, input, scope) => {
    assertCanWriteTasks(canWriteTasks);
    const request = validateWorkdeskTaskUpdate(input);
    if (request.expectedVaultPath !== undefined && request.expectedVaultPath !== scope.vaultPath) {
      throw new AppError(ERROR_CODES.MARKDOWN_CONFLICT, '知识库已切换，未修改待办。');
    }
    const updated = await tasks.updateTask(request, requireTaskScope(scope));
    onChange({ kind: 'tasks' });
    return updated;
  });
  register(IPC_CHANNELS.WORKDESK_TRASH_TASK, async (_workspace, canWriteTasks, input, scope) => {
    assertCanWriteTasks(canWriteTasks);
    const deleted = await tasks.trashTask(validateWorkdeskTaskRef(input), requireTaskScope(scope));
    onChange({ kind: 'trash' });
    return deleted;
  });

  register(IPC_CHANNELS.WORKDESK_LIST_TRASH, async (workspace): Promise<WorkdeskTrashItem[]> => {
    await repo.purgeExpired(workspace);
    return [
      ...repo.listRecords(workspace, { state: 'trash' }).map(record => ({ kind: 'record' as const, record })),
      ...repo.listTaskTrash(workspace).map(task => ({ kind: 'task' as const, task }))
    ];
  });
  register(IPC_CHANNELS.WORKDESK_RESTORE_TRASH, async (workspace, canWriteTasks, input, scope) => {
    const ref = validateWorkdeskTrashRef(input);
    if (ref.kind === 'record') {
      const restored = repo.restoreRecord(workspace, ref.id, ref.revision);
      await repo.persist();
      onChange({ kind: 'trash' });
      return restored;
    }
    assertCanWriteTasks(canWriteTasks);
    const restored = await tasks.restoreTask({ planId: ref.id, requestId: ref.requestId, expectedSha256: ref.expectedSha256 }, requireTaskScope(scope));
    onChange({ kind: 'trash' });
    return restored;
  });
  register(IPC_CHANNELS.WORKDESK_PURGE_TRASH, async (workspace, _canWriteTasks, input) => {
    const ref = validateWorkdeskTrashRef(input);
    if (ref.kind === 'record') repo.purgeRecord(workspace, ref.id, ref.revision);
    else repo.purgeTaskTrash(workspace, ref.id);
    await repo.persist();
    onChange({ kind: 'trash' });
  });
  register(IPC_CHANNELS.WORKDESK_SAVE_OUTCOME, async (workspace, _canWriteTasks, input, scope) => {
    const outcome = validateWorkdeskOutcome(input);
    const previous = outcome.id ? repo.getOutcome(workspace, outcome.id) : null;
    const taskId = outcome.planId === undefined ? previous?.planId : outcome.planId;
    const changingTask = taskId && taskId !== previous?.planId;
    if ((outcome.expectedWorkspaceId !== undefined || !taskId) && outcome.expectedWorkspaceId !== workspace) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '工作区已切换，请重新打开成果表单。');
    }
    // Check newly assigned goal references using the current vault, not arbitrary
    // renderer-supplied paths. Preserve orphaned history when no association changed.
    const goalId = outcome.goalId === undefined ? previous?.goalId : outcome.goalId;
    const linkedPlanId = outcome.linkedPlanId === undefined
      ? (goalId === previous?.goalId ? previous?.linkedPlanId : undefined)
      : outcome.linkedPlanId;
    if (linkedPlanId && !goalId) throw new AppError(ERROR_CODES.INVALID_INPUT, '请选择计划所属的目标。');
    if (goalId && (goalId !== previous?.goalId || (linkedPlanId ?? undefined) !== previous?.linkedPlanId)) {
      if (!scope.vaultPath || !deps.vaultManager.getVaultStatus().exists) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '当前工作区没有可关联的本地目标。');
      }
      const file = await deps.vaultManager.readRawFile('Plans/goals.md');
      const goal = parseGoalsMarkdown(file?.content ?? '').find(row => row.id === goalId);
      if (!goal || (linkedPlanId && !goal.plans?.some(plan => plan.id === linkedPlanId))) {
        throw new AppError(ERROR_CODES.INVALID_INPUT, '目标或计划已变更，请重新选择。');
      }
    }
    const fresh = resolveWorkdeskWorkspace(deps.settingsRepo, deps.vaultManager);
    if (fresh.id !== scope.id || fresh.canWriteTasks !== scope.canWriteTasks) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '工作区已切换，请重新打开成果表单。');
    }
    const saved = changingTask
      ? await tasks.withCompletedTask(requireTaskScope(fresh), taskId, id => repo.saveOutcome(id, outcome))
      : await repo.saveOutcome(workspace, outcome);
    onChange({ kind: 'outcomes' });
    return saved;
  });
  register(IPC_CHANNELS.WORKDESK_DELETE_OUTCOME, async (workspace, _canWriteTasks, input) => {
    const ref = validateWorkdeskOutcomeDelete(input);
    if (ref.expectedWorkspaceId !== workspace) {
      throw new AppError(ERROR_CODES.INVALID_INPUT, '工作区已切换，请重新打开成果管理。');
    }
    await repo.deleteOutcome(workspace, ref.id, ref.revision);
    onChange({ kind: 'outcomes' });
  });
  register(IPC_CHANNELS.WORKDESK_LIST_OUTCOMES, (workspace, _canWriteTasks, input) =>
    repo.listOutcomes(workspace, validateWorkdeskOutcomeFilter(input)));
  register(IPC_CHANNELS.WORKDESK_REVIEW_OUTCOME, async (workspace, _canWriteTasks, input) => {
    const reviewed = await repo.reviewOutcome(workspace, validateWorkdeskOutcomeReview(input));
    onChange({ kind: 'outcomes' });
    return reviewed;
  });
  register(IPC_CHANNELS.WORKDESK_MODEL_ROADMAP, () => workdesk.modelRoadmap());
  const materialPolicies = workdesk.materialPolicies;
  if (materialPolicies) {
    register(IPC_CHANNELS.WORKDESK_GET_MATERIAL_POLICY, workspace => materialPolicies.get(workspace));
    register(IPC_CHANNELS.WORKDESK_UPDATE_MATERIAL_POLICY, async (workspace, _canWriteTasks, input) => {
      const saved = await materialPolicies.update(workspace, input);
      onChange({ kind: 'material-policies' });
      return saved;
    });
    register(IPC_CHANNELS.WORKDESK_RESET_MATERIAL_POLICY, async (workspace, _canWriteTasks, input) => {
      const saved = await materialPolicies.reset(workspace, input);
      onChange({ kind: 'material-policies' });
      return saved;
    });
  }
  register(IPC_CHANNELS.WORKDESK_PREVIEW_MATERIALS, (_workspace, _canWriteTasks, input) =>
    previewMaterials(validateWorkdeskMaterials(input)));
}

function assertCanWriteTasks(canWriteTasks: boolean): void {
  if (!canWriteTasks) throw new AppError(ERROR_CODES.INVALID_INPUT, '当前工作区尚未配置本地知识库或使用了同步模式。可保留原文在收集箱，不直接写入任务。');
}

function requireTaskScope(scope: ReturnType<typeof resolveWorkdeskWorkspace>) {
  assertCanWriteTasks(scope.canWriteTasks && !!scope.vaultPath);
  return { id: scope.id, vaultPath: scope.vaultPath! };
}
