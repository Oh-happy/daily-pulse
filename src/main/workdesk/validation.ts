import {
  AppError, ERROR_CODES, type WorkdeskCaptureInput, type WorkdeskDeriveTaskInput,
  type WorkdeskMaterialsInput, type WorkdeskOutcomeFilter, type WorkdeskOutcomeReviewInput, type WorkdeskOutcomeDeleteInput,
  type WorkdeskRecordFilter, type WorkdeskRecordRef, type WorkdeskEventInput, type WorkdeskEventRef, type WorkdeskCandidateAcceptance, type WorkdeskManualCandidateDraft, type WorkdeskSaveOutcomeInput,
  type WorkdeskTaskRef, type WorkdeskTaskUpdateInput, type WorkdeskTrashRef
} from '@shared/types';
import { isValidDailyPeriodKey } from '../markdown';

const invalid = (field: string): never => {
  throw new AppError(ERROR_CODES.INVALID_INPUT, `工作台字段无效：${field}`);
};

function exact(input: unknown, keys: string[], label: string): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(input)) ||
      Object.keys(input).some((key) => !keys.includes(key))) return invalid(label);
  return input as Record<string, unknown>;
}
function string(value: unknown, name: string, max: number, required = false): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim())) return invalid(name);
  return value;
}
export function workdeskId(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._:@-]{1,128}$/.test(value)) return invalid(label);
  return value;
}
function revision(value: unknown, required = true): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (required ? 1 : 0)) return invalid('revision');
  return value;
}
const date = (value: unknown, name: string): string =>
  typeof value === 'string' && isValidDailyPeriodKey(value) ? value : invalid(name);
function timestamp(value: unknown, name: string): string {
  if (typeof value !== 'string') return invalid(name);
  if (isValidDailyPeriodKey(value)) return new Date(value + 'T12:00:00').toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
      !isValidDailyPeriodKey(value.slice(0, 10)) || !Number.isFinite(Date.parse(value))) return invalid(name);
  return new Date(value).toISOString();
}
function strictTimestamp(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.includes('T')) return invalid(name);
  return timestamp(value, name);
}
function oneOf<T extends readonly string[]>(value: unknown, candidates: T, key: string): T[number] {
  if (typeof value !== 'string' || !candidates.includes(value)) return invalid(key);
  return value;
}
function numeric(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid(name);
  return value;
}
const categories = ['memo', 'pitfall', 'idea', 'plan'] as const;
const priorities = ['normal', 'high', 'low'] as const;
const taskStates = ['pending', 'in_progress', 'waiting', 'done'] as const;
const visibilities = ['local', 'personal', 'work'] as const;

export function validateWorkdeskCapture(input: unknown): WorkdeskCaptureInput {
  const r = exact(input, ['requestId','content','noteDate','category','tags','source','priority','candidates'], 'capture');
  const tags = r.tags === undefined ? undefined
    : Array.isArray(r.tags) && r.tags.length <= 30
      ? [...new Set(r.tags.map((tag) => string(tag, 'tags', 80, true).trim()))] : invalid('tags');
  return {
    requestId: workdeskId(r.requestId, 'requestId'), content: string(r.content, '正文', 50_000, true),
    noteDate: r.noteDate === undefined ? undefined : date(r.noteDate, 'noteDate'),
    category: r.category === undefined ? undefined : oneOf(r.category, categories, 'category'),
    tags, source: r.source === undefined ? undefined : string(r.source, '来源', 160).trim(),
    priority: r.priority === undefined ? undefined : oneOf(r.priority, priorities, 'priority'),
    ...(r.candidates===undefined?{}:{candidates:validateManualCandidates(r.candidates)})
  };
}

export function validateWorkdeskRecordFilter(input: unknown): WorkdeskRecordFilter {
  if (input === undefined) return {};
  const r = exact(input, ['state','query','source','limit','offset'], 'filter');
  return {
    state: r.state === undefined ? undefined : oneOf(r.state, ['inbox','archived','trash','all'] as const, 'state'),
    query: r.query === undefined ? undefined : string(r.query, 'query', 300),
    source: r.source === undefined ? undefined : string(r.source, 'source', 160),
    limit: r.limit === undefined ? undefined : numeric(r.limit, 'limit', 1, 100),
    offset: r.offset === undefined ? undefined : numeric(r.offset, 'offset', 0, 1_000_000)
  };
}

export function validateWorkdeskRecordRef(input: unknown): WorkdeskRecordRef {
  const r = exact(input, ['id','revision'], 'record');
  return { id: workdeskId(r.id), revision: revision(r.revision) };
}

function sha256(value: unknown): string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : invalid('expectedSha256');
}
function plainLine(value: unknown, name: string, max: number): string {
  const text = string(value, name, max, true).trim();
  return /[\r\n\t\u0000-\u001f\u007f]/.test(text) ? invalid(name) : text;
}
function taskTimeFields(r: Record<string, unknown>): Pick<WorkdeskTaskUpdateInput, 'dueDate' | 'dueTime' | 'timezone' | 'waitingFor' | 'followUpAt'> {
  let timezone: string | null | undefined;
  if (r.timezone === null) timezone = null;
  else if (r.timezone !== undefined) {
    const input = string(r.timezone, 'timezone', 128, true);
    try { timezone = new Intl.DateTimeFormat('en-US', { timeZone: input }).resolvedOptions().timeZone; }
    catch { return invalid('timezone'); }
  }
  const dueTime = r.dueTime == null ? r.dueTime
    : typeof r.dueTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(r.dueTime) ? r.dueTime : invalid('dueTime');
  return {
    ...(r.dueDate !== undefined ? { dueDate: r.dueDate === null ? null : date(r.dueDate, 'dueDate') } : {}),
    ...(dueTime !== undefined ? { dueTime } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
    ...(r.waitingFor !== undefined ? { waitingFor: r.waitingFor === null ? null : plainLine(r.waitingFor, 'waitingFor', 160) } : {}),
    ...(r.followUpAt !== undefined ? { followUpAt: r.followUpAt === null ? null : strictTimestamp(r.followUpAt, 'followUpAt') } : {})
  };
}
const timingKeys = ['dueDate','dueTime','timezone','waitingFor','followUpAt'];

export function validateWorkdeskDeriveTask(input: unknown): WorkdeskDeriveTaskInput {
  const r = exact(input, ['requestId','sourceRecordId','sourceRevision','title','group','state','expectedSha256',...timingKeys], 'deriveTask');
  const sourceRecordId = r.sourceRecordId === undefined ? undefined : workdeskId(r.sourceRecordId, 'sourceRecordId');
  return {
    requestId: workdeskId(r.requestId, 'requestId'),
    title: plainLine(r.title, '任务标题', 500),
    ...(r.group !== undefined ? { group: plainLine(r.group, '任务分组', 80) } : {}),
    ...(sourceRecordId ? { sourceRecordId, sourceRevision: revision(r.sourceRevision) } : {}),
    ...(r.expectedSha256 !== undefined ? { expectedSha256: sha256(r.expectedSha256) } : {}),
    ...(r.state !== undefined ? { state: oneOf(r.state, ['pending','in_progress','waiting'] as const, 'state') } : {}),
    ...taskTimeFields(r)
  };
}
const taskRefKeys = ['requestId','planId','index','revision','expectedSha256'];
function taskRef(r: Record<string, unknown>): WorkdeskTaskRef {
  const planId = r.planId === undefined ? undefined : workdeskId(r.planId, 'planId');
  const index = r.index === undefined ? undefined : numeric(r.index, 'index', 0, 1_000_000);
  if (!planId && index === undefined) return invalid('planId/index');
  return {
    requestId: workdeskId(r.requestId, 'requestId'), expectedSha256: sha256(r.expectedSha256),
    ...(planId ? { planId } : {}),
    ...(index !== undefined ? { index } : {}),
    ...(r.revision !== undefined ? { revision: revision(r.revision, false) } : {})
  };
}
export function validateWorkdeskTaskRef(input: unknown): WorkdeskTaskRef {
  return taskRef(exact(input, taskRefKeys, 'task'));
}
export function validateWorkdeskTaskUpdate(input: unknown): WorkdeskTaskUpdateInput {
  const r = exact(input, [...taskRefKeys,'expectedVaultPath','state','completedAt',...timingKeys], 'updateTask');
  return {
    ...taskRef(r), ...taskTimeFields(r),
    ...(r.expectedVaultPath !== undefined ? { expectedVaultPath: string(r.expectedVaultPath, 'expectedVaultPath', 4096, true) } : {}),
    ...(r.state !== undefined ? { state: oneOf(r.state, taskStates, 'state') } : {}),
    ...(r.completedAt !== undefined ? { completedAt: strictTimestamp(r.completedAt, 'completedAt') } : {})
  };
}

export function validateWorkdeskTrashRef(input: unknown): WorkdeskTrashRef {
  const r = exact(input, ['kind','id','revision','requestId','expectedSha256'], 'trash');
  if (r.kind === 'record') return { kind: 'record', id: workdeskId(r.id), revision: revision(r.revision) };
  if (r.kind === 'task') return {
    kind: 'task', id: workdeskId(r.id), requestId: workdeskId(r.requestId, 'requestId'),
    expectedSha256: sha256(r.expectedSha256)
  };
  return invalid('kind');
}

export function validateWorkdeskOutcome(input: unknown): WorkdeskSaveOutcomeInput {
  const optionalFields = ['evidence','background','difficulty','approach','artifact'] as const;
  const r = exact(input, ['requestId','id','revision','expectedWorkspaceId','planId','goalId','linkedPlanId','title','contribution','result','occurredAt','visibility','highlight','metric', ...optionalFields], 'outcome');
  let metric: WorkdeskSaveOutcomeInput['metric'];
  if (r.metric !== undefined) {
    const m = exact(r.metric, ['before','after','unit','basis'], 'metric');
    if (typeof m.before !== 'number' || !Number.isFinite(m.before) || typeof m.after !== 'number' || !Number.isFinite(m.after)) return invalid('metric');
    metric = { before: m.before, after: m.after, unit: plainLine(m.unit, 'metric.unit', 40),
      ...(m.basis !== undefined ? { basis: string(m.basis, 'metric.basis', 300) } : {}) };
  }
  if (r.highlight !== undefined && typeof r.highlight !== 'boolean') return invalid('highlight');
  return {
    requestId: workdeskId(r.requestId, 'requestId'),
    ...(r.id !== undefined ? { id: workdeskId(r.id), revision: revision(r.revision) } : {}),
    ...(r.expectedWorkspaceId !== undefined ? { expectedWorkspaceId: workdeskId(r.expectedWorkspaceId, 'expectedWorkspaceId') } : {}),
    ...Object.fromEntries(['planId','goalId','linkedPlanId'].filter(key => r[key] !== undefined)
      .map(key => [key, r[key] === null ? null : workdeskId(r[key], key)])),
    title: plainLine(r.title, '成果标题', 500),
    contribution: string(r.contribution, '贡献', 4_000, true),
    result: string(r.result, '效果', 4_000),
    ...(r.occurredAt !== undefined ? { occurredAt: r.occurredAt === null ? null : timestamp(r.occurredAt, 'occurredAt') } : {}),
    ...(r.visibility !== undefined ? { visibility: oneOf(r.visibility, visibilities, 'visibility') } : {}),
    ...(r.highlight !== undefined ? { highlight: r.highlight } : {}),
    ...Object.fromEntries(optionalFields.filter(k => r[k] !== undefined).map(k => [k, string(r[k], k, 4_000)])),
    ...(metric ? { metric } : {})
  };
}

export function validateWorkdeskOutcomeFilter(input: unknown): WorkdeskOutcomeFilter {
  if (input === undefined) return {};
  const r = exact(input, ['fromDate','toDate','reviewState','planId','limit','offset'], 'outcomeFilter');
  return {
    fromDate: r.fromDate === undefined ? undefined : date(r.fromDate, 'fromDate'),
    toDate: r.toDate === undefined ? undefined : date(r.toDate, 'toDate'),
    planId: r.planId === undefined ? undefined : workdeskId(r.planId, 'planId'),
    reviewState: r.reviewState === undefined ? undefined : oneOf(r.reviewState, ['none','pending','accepted','dismissed'] as const, 'reviewState'),
    limit: r.limit === undefined ? undefined : numeric(r.limit, 'limit', 1, 500),
    offset: r.offset === undefined ? undefined : numeric(r.offset, 'offset', 0, 1_000_000)
  };
}

export function validateWorkdeskOutcomeDelete(input: unknown): WorkdeskOutcomeDeleteInput {
  const r = exact(input, ['id','revision','expectedWorkspaceId'], 'deleteOutcome');
  return { ...validateWorkdeskRecordRef({ id: r.id, revision: r.revision }),
    expectedWorkspaceId: workdeskId(r.expectedWorkspaceId, 'expectedWorkspaceId') };
}

export function validateWorkdeskOutcomeReview(input: unknown): WorkdeskOutcomeReviewInput {
  const r = exact(input, ['id','revision','decision'], 'reviewOutcome');
  return { ...validateWorkdeskRecordRef({ id: r.id, revision: r.revision }), decision: oneOf(r.decision, ['accepted','dismissed'] as const, 'decision') };
}

export function validateWorkdeskMaterials(input: unknown): WorkdeskMaterialsInput {
  const r = exact(input, ['fromDate','toDate','audience','excludeIds','suggestions'], 'materials');
  const fromDate = date(r.fromDate, 'fromDate'), toDate = date(r.toDate, 'toDate');
  const span = Date.parse(toDate) - Date.parse(fromDate);
  if (span < 0 || span > 370 * 86_400_000) return invalid('选取时间范围不超过一年');
  return {
    fromDate, toDate, audience: oneOf(r.audience, visibilities, 'audience'),
    ...(r.suggestions === true ? { suggestions: true } : {}),
    ...(r.excludeIds === undefined ? {} : { excludeIds: Array.isArray(r.excludeIds) && r.excludeIds.length <= 5_000
      ? r.excludeIds.map((id) => workdeskId(id, 'excludeIds')) : invalid('excludeIds') })
  };
}


export function validateWorkdeskCandidateDate(value: unknown): string {
  return date(value, '候选日期');
}

export function validateWorkdeskEvent(input: unknown): WorkdeskEventInput {
  const r = exact(input, ['requestId','id','revision','title','startAt','endAt','timezone','reminderMinutes','location','link'], 'event');
  const startAt = strictTimestamp(r.startAt,'会议开始'), endAt = strictTimestamp(r.endAt,'会议结束');
  if (startAt >= endAt) return invalid('会议结束必须晚于开始');
  let timezone: string;
  try { timezone = new Intl.DateTimeFormat('en-US',{timeZone:string(r.timezone,'timezone',128,true)}).resolvedOptions().timeZone; }
  catch { return invalid('timezone'); }
  const rawLink = meetingLink(r.link);
  return {
    requestId: workdeskId(r.requestId,'requestId'),
    ...(r.id===undefined?{}:{id:workdeskId(r.id),revision:revision(r.revision)}),
    title:plainLine(r.title,'会议标题',500),startAt,endAt,timezone,
    reminderMinutes:r.reminderMinutes===null?null:numeric(r.reminderMinutes,'reminderMinutes',0,10080),
    ...(r.location===undefined?{}:{location:string(r.location,'地点',500).trim()}),
    ...(rawLink?{link:rawLink}:{})
  };
}
export function validateWorkdeskEventRef(input: unknown): WorkdeskEventRef {
  const r=exact(input,['requestId','id','revision'],'eventRef');
  return {requestId:workdeskId(r.requestId,'requestId'),id:workdeskId(r.id),revision:revision(r.revision)};
}
export function validateWorkdeskCandidateAcceptance(input: unknown): WorkdeskCandidateAcceptance {
  const r=exact(input,['candidateId','revision','kind','task','event'],'candidateAcceptance');
  const ref={candidateId:workdeskId(r.candidateId),revision:revision(r.revision)};
  if(r.kind==='task'&&r.event===undefined) {
    const task=validateWorkdeskDeriveTask(r.task);
    if(task.sourceRecordId!==undefined) return invalid('候选不能绑定无关原文');
    return {...ref,kind:'task',task};
  }
  if(r.kind==='event'&&r.task===undefined) {
    const event=validateWorkdeskEvent(r.event);
    if(event.id!==undefined) return invalid('候选必须新建独立日程');
    return {...ref,kind:'event',event};
  }
  return invalid('候选类型');
}


function meetingLink(value: unknown) {
  const rawLink = value === undefined ? '' : string(value,'链接',2048).trim();
  if (rawLink) {
    try {
      const url = new URL(rawLink);
      if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return invalid('会议链接');
    } catch { return invalid('会议链接'); }
  }
  return rawLink;
}

function validateManualCandidates(value:unknown):WorkdeskManualCandidateDraft[] {
  if(!Array.isArray(value)||value.length>8)return invalid('最多8条候选');
  const ids=new Set<string>();
  return value.map(raw=>{
    const r=exact(raw,['localId','title','kind','dueDate','dueTime','startAt','endAt','timezone','link'],'manual candidate');
    const localId=workdeskId(r.localId,'localId');
    if(ids.has(localId))return invalid('候选重复');ids.add(localId);
    const kind=oneOf(r.kind,['task','event'] as const,'kind');
    const startAt=r.startAt===undefined?undefined:strictTimestamp(r.startAt,'startAt');
    const endAt=r.endAt===undefined?undefined:strictTimestamp(r.endAt,'endAt');
    if(startAt&&endAt&&startAt>=endAt)return invalid('endAt');
    const time=taskTimeFields(r);
    const link = meetingLink(r.link);
    if (link && kind !== 'event') return invalid('会议链接');
    return {localId,...(link ? {link} : {}),title:plainLine(r.title,'候选标题',500),kind,
      ...(time.dueDate?{dueDate:time.dueDate}:{}),...(time.dueTime?{dueTime:time.dueTime}:{}),
      ...(time.timezone?{timezone:time.timezone}:{}),...(startAt?{startAt}:{}),...(endAt?{endAt}:{})};
  });
}

const entity = (v: unknown) =>
  typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v) ? v : invalid('目标或计划');
const scopeFields = (r: Record<string, unknown>) => ({ goalId: entity(r.goalId), planId: entity(r.planId) });
const filterFields = (r: Record<string, unknown>) => ({
  goalId: r.goalId === undefined ? undefined : entity(r.goalId),
  planId: r.planId === undefined ? undefined : entity(r.planId)
});
const refFields = (r: Record<string, unknown>) => ({ id: workdeskId(r.id), revision: revision(r.revision) });
const optionalRef = (r: Record<string, unknown>) =>
  r.id === undefined && r.revision === undefined ? {} : refFields(r);
const deleteRef = (v: unknown) => refFields(exact(v, ['id', 'revision'], '记录'));
const questionStatus = (v: unknown) =>
  oneOf(v, ['open', 'waiting', 'confirmed', 'deferred'] as const, '状态');
const decisionStatus = (v: unknown) => oneOf(v, ['active', 'superseded'] as const, '状态');
function instant(v: unknown) {
  if (typeof v !== 'string' || !v.includes('T') || !isValidDailyPeriodKey(v.slice(0, 10)))
    return invalid('时间');
  return timestamp(v, '时间');
}
function saveQuestion(v: unknown) {
  const r = exact(
    v,
    ['id', 'revision', 'goalId', 'planId', 'title', 'detail', 'owner', 'followUpAt', 'resolution', 'status'],
    '问题'
  );
  const resolution = r.resolution == null ? null : string(r.resolution, '结论', 4000).trim();
  if (r.status === 'confirmed' && !resolution) return invalid('结论');
  return {
    ...optionalRef(r),
    ...scopeFields(r),
    title: plainLine(r.title, '问题', 300),
    detail: r.detail === undefined ? '' : string(r.detail, '描述', 4000),
    owner: r.owner == null || r.owner === '' ? null : plainLine(r.owner, '确认对象', 80),
    followUpAt: r.followUpAt == null ? null : instant(r.followUpAt),
    status: questionStatus(r.status),
    resolution
  };
}
export const validate = {
  listQuestions(v: unknown = {}) {
    const r = exact(v, ['goalId', 'planId', 'statuses'], '问题筛选');
    if (r.statuses !== undefined && !Array.isArray(r.statuses)) return invalid('状态');
    return { ...filterFields(r), statuses: r.statuses?.map(questionStatus) };
  },
  getQuestion: (v: unknown) => workdeskId(v),
  saveQuestion,
  deleteQuestion: deleteRef,
  addQuestionNote(v: unknown) {
    const r = exact(v, ['requestId', 'questionId', 'content'], '沟通记录');
    return {
      requestId: workdeskId(r.requestId),
      questionId: workdeskId(r.questionId),
      content: string(r.content, '记录', 4000, true).trim()
    };
  },
  deleteQuestionNote(v: unknown) {
    const r = exact(v, ['id', 'questionId'], '沟通记录');
    return { id: workdeskId(r.id), questionId: workdeskId(r.questionId) };
  },
  confirmQuestion(v: unknown) {
    const r = exact(
      v,
      ['requestId', 'id', 'revision', 'resolution', 'createDecision', 'createTask', 'draft'],
      '确认'
    );
    if (r.createDecision !== undefined && typeof r.createDecision !== 'boolean') return invalid('沉淀决策');
    const t =
      r.createTask === undefined ? undefined : exact(r.createTask, ['title', 'group', 'dueDate'], '执行待办');
    return {
      ...refFields(r),
      requestId: workdeskId(r.requestId),
      resolution: string(r.resolution, '结论', 4000, true).trim(),
      createDecision: r.createDecision === true,
      draft: r.draft === undefined ? undefined : saveQuestion(r.draft),
      createTask: t
        ? {
            title: t.title === undefined ? undefined : plainLine(t.title, '标题', 300),
            group: t.group === undefined ? undefined : plainLine(t.group, '分组', 80),
            dueDate: t.dueDate == null ? null : date(t.dueDate, '截止日期')
          }
        : undefined
    };
  },
  listDecisions(v: unknown = {}) {
    const r = exact(v, ['goalId', 'planId', 'status'], '决策筛选');
    return { ...filterFields(r), status: r.status === undefined ? undefined : decisionStatus(r.status) };
  },
  saveDecision(v: unknown) {
    const r = exact(
      v,
      ['id', 'revision', 'goalId', 'planId', 'title', 'conclusion', 'status', 'decidedAt'],
      '决策'
    );
    return {
      ...optionalRef(r),
      ...scopeFields(r),
      title: plainLine(r.title, '标题', 300),
      conclusion: string(r.conclusion, '结论', 4000, true).trim(),
      status: decisionStatus(r.status),
      decidedAt: timestamp(r.decidedAt, '决策日期')
    };
  },
  deleteDecision: deleteRef
};
