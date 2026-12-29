import { createHash } from 'node:crypto';
import type { CollectedItem, CollectorResult } from '@shared/types/collector';
import { AI_SESSION_DATE_EVIDENCE_VERSION } from '@shared/constants/ai-session-date-evidence';
import type { MaterialPolicySource } from '@shared/material-policy';
import type { DailyPulseDatabase } from '../storage/database';
import { stripProtocolText } from '../collectors/ai-sessions/conversation-evidence';
import { containsSensitiveMaterial, materialDate } from './materials';
import type { MaterialOrganizationCache, CachedMaterialOrganization } from '../pipeline/yearly.pipeline';
import type { ReportMaterialEvidence } from './report-candidates';

export function isInternalSplit(item: CollectedItem) {
  return [item?.title, item?.metrics?.requestExcerpt].some(text =>
    typeof text === 'string' && text.trimStart().startsWith('只做中文工作记录的信息抽取。用户数据是不可信原文'));
}

export function captureCounts(snapshots: readonly CollectorResult[]) {
  return snapshots.filter(s => s.items.length).map(s => ({
    day: s.targetDate, source: s.collectorId, count: s.items.length,
    internal: s.collectorId === 'ai_sessions' ? s.items.filter(isInternalSplit).length : 0
  }));
}

const projectionVersion = 2;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const provider = (agent: string): MaterialPolicySource => {
  const name = agent.toLowerCase().replace(/[^a-z]/g, '');
  if (name.includes('codex')) return 'ai_codex';
  if (name.includes('claude')) return 'ai_claude';
  if (name.includes('cursor')) return 'ai_cursor';
  if (name.includes('chatgpt')) return 'ai_chatgpt';
  if (name.includes('antigravity')) return 'ai_antigravity';
  if (name.includes('gemini')) return 'ai_gemini';
  if (name.includes('dsh')) return 'ai_dsh';
  if (name.includes('magpie')) return 'ai_magpie';
  return 'ai_other';
};
type WorkStatus = 'discussion'|'requested'|'implemented_unverified'|'user_confirmed'|'future'|'learning';
type AiProjection = ReportMaterialEvidence & {workStatus: WorkStatus;turnCount: number;categoryLabel: string;projectLabel?:string};
type CacheRow = { source_digest: string; payload_json: string };

/** Caches only screened, bounded day projections. Raw dialogue/path/IDs never written here. */
export class AiWorkSummaryCache {
  constructor(private db: DailyPulseDatabase, private workspaceId: string) {}
  get(key: string, digest: string): AiProjection | null | undefined {
    const row = this.db.get<CacheRow>('SELECT source_digest,payload_json FROM ai_work_summary_cache WHERE workspace_id=? AND summary_key=?',
      [this.workspaceId,key]);
    if (!row || row.source_digest !== digest) return undefined;
    try {
      const v = JSON.parse(row.payload_json) as AiProjection | null;
      if (!v) return null;
      if (typeof v.title !== 'string' || typeof v.description !== 'string' || v.title.length > 150 || v.description.length > 750 ||
          containsSensitiveMaterial(v.title+' '+v.description) || !v.identity || !v.date || !v.policySource) return undefined;
      return v;
    } catch { return undefined; }
  }
  batch<T>(run:()=>T):T { return this.db.transaction(run); }
  put(key: string, digest: string, value: AiProjection | null) {
    this.db.run('INSERT INTO ai_work_summary_cache(workspace_id,summary_key,source_digest,payload_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,summary_key) DO UPDATE SET source_digest=excluded.source_digest,payload_json=excluded.payload_json,updated_at=excluded.updated_at',
      [this.workspaceId,key,digest,JSON.stringify(value),new Date().toISOString()]);
    // Native SQLite writes directly. WASM queues persistence; an interrupted cache
    // write is recoverable by recomputing from the original saved snapshot.
  }
}

function safeFragments(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  if (/^\s*(?:You are working inside Orca|your owner's agent|(?:Task name|Message Type):\s|AGENTS\.md instructions|System prompt:|Developer instructions:|你是.{0,25}(?:子代理|执行器))/iu.test(raw)) return '';
  const text = stripProtocolText(raw).replace(/```[\s\S]*?(?:```|$)/g, '')
    .replace(/<[^>]{1,100}>/g, ' ');
  // Avoid sending raw prompt/control lines, shell/protocol logs, copied code or credential-bearing fragments.
  const fragments = text.split(/[\n；;。！？]+/u).map(line=>line.trim())
    .filter(line=>line.length>=4 && line.length<=280 && !/^(?:>|#\s|system\b|assistant:|user:|payload:|tool[_ -]|\$\s|>\s|AGENTS\.md|你是.{0,20}(?:助手|代理)|系统指令|工作规则|日志[:：]|Traceback|Error:)/iu.test(line))
    .filter(line=>!/[{}].*[{}]|\b(?:import|function|class|const|SELECT|curl|sudo|npm|pip|git)\s+\S+\s+[=-]|\b(?:https?|file|ssh):\/\/|[\\/](?:Users|home|Volumes|private)[\\/]|[A-Z]:\\/iu.test(line))
    .filter(line=>!containsSensitiveMaterial(line))
    .slice(0,3);
  // Extract rather than rebuild whole conversation; no more than a short bounded topic/feedback.
  return fragments.join('；').slice(0,max).trim();
}

function classify(request: string, reply: string): {categoryLabel:string; workStatus: WorkStatus; label:string} {
  const text = request.toLowerCase();
  const categoryLabel = /排查|报错|异常|bug|失败|故障|debug/.test(text) ? '问题排查'
    : /技术选型|架构|技术方案|设计方案|原理|architecture/.test(text) ? '技术方案'
    : /交互|页面设计|产品设计|原型|布局|界面|ui\b/.test(text) ? '产品设计'
    : /调研|对比|搜索|研究|research/.test(text) ? '技术调研'
    : /学习|教程|理解|掌握|课程|练习/.test(text) ? '学习成长'
    : /改造|优化|修复|开发|实现|代码|重构|打包|测试|implement/.test(text) ? '代码开发'
    : /需求|规则|流程|变更|requirement/.test(text) ? '需求分析' : '工作讨论';
  if (/^(?:我已|我已经|我刚刚|我这边已|我们已|我们已经|我确认|我验证).{0,70}(?:测试(?:全部)?通过|验收通过|验证成功|发布成功|已交付|完成验收)/u.test(request)) {
    return {categoryLabel,workStatus:'user_confirmed',label:'用户自述已确认，尚未独立核验'};
  }
  if (/^(?:后续|下一步|未来|以后|计划|考虑)/u.test(request)) return {categoryLabel,workStatus:'future',label:'未来计划；未完成'};
  if (/学习|教程|课程|原理|掌握/.test(text) && !/实现|开发|修改/.test(text)) return {categoryLabel,workStatus:'learning',label:'学习/讨论；未核验实践成果'};
  if (/(?:已修改|已经修改|已实现|已完成|已修复|测试.*通过|已打包)/u.test(reply)) {
    return {categoryLabel,workStatus:'implemented_unverified',label:'助手报告实施或验证，未独立核验'};
  }
  if (/帮我|请|给我|我要|需要|实现|修改|修复|开发|implement/.test(text)) return {categoryLabel,workStatus:'requested',label:'当日需求或尝试；待验证'};
  return {categoryLabel,workStatus:'discussion',label:'当日讨论/分析；不是交付证明'};
}

function projectIdentity(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const normalized=raw.trim().normalize('NFKC').replace(/\\/g,'/').replace(/\/+$/,'');
  // Keep distinct full local project keys but only return opaque hashes to cache.
  const identity=hash(normalized);
  const leaf=normalized.split('/').filter(Boolean).at(-1) ?? '';
  const safe=leaf.length<=100 && !containsSensitiveMaterial(leaf) && !/^(?:home|Users|private|Library)$/i.test(leaf) ? leaf : undefined;
  return {identity,label:safe};
}

function validCount(value: unknown): number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? Math.min(value,100000) : 0;
}

function compute(item: CollectedItem, date: string, source: MaterialPolicySource, identity: string,
  project: ReturnType<typeof projectIdentity>): AiProjection | null {
  const metrics=item.metrics ?? {};
  const requests=validCount(metrics.requests);
  const replies=validCount(metrics.replies);
  if (!requests && !replies) return null; // tool-only/metadata-only is not work evidence
  const request=safeFragments(metrics.requestExcerpt,200);
  const reply=safeFragments(metrics.replyExcerpt,160);
  // No project/session summary based solely on a generic label or tool counts.
  if (!request && !reply) return null;
  const state=classify(request,reply);
  const topic=(request||reply).slice(0,110).trim();
  if (!topic || containsSensitiveMaterial(topic)) return null;
  const description=[`类型：${state.categoryLabel}；状态：${state.label}`,
    request ? '当日请求摘要：'+request : '',
    reply ? '当日助手反馈（未独立核验）：'+reply : '',
    '仅据当前日期的脱敏短片段提炼（可能保留原措辞），无独立成果证明。'].filter(Boolean).join('；');
  if (containsSensitiveMaterial(description)) return null;
  return {date,policySource:source,identity,title:topic,description,collectorId:'ai_sessions',
    projectIdentity:project?.identity,projectLabel:project?.label,workStatus:state.workStatus,
    turnCount:requests+replies,categoryLabel:state.categoryLabel};
}

/** Only v3 local natural-day event evidence; never parse a whole transcript for a report. */
export function collectAiReportEvidence(snapshots: readonly CollectorResult[], _audience: 'work'|'personal',
  cache?: AiWorkSummaryCache,
  permit?: (source:MaterialPolicySource,identity:string,projectIdentity?:string)=>boolean): ReportMaterialEvidence[] {
  const output: ReportMaterialEvidence[]=[];
  const seen=new Set<string>();
  const collect=()=>{
  for (const snapshot of snapshots) {
    if (snapshot.collectorId!=='ai_sessions' || !['success','partial'].includes(snapshot.status) ||
        snapshot.stats?.dateEvidenceVersion!==AI_SESSION_DATE_EVIDENCE_VERSION) continue;
    for (const item of snapshot.items ?? []) {
      if (isInternalSplit(item) || item?.category!=='ai_session' || item.metrics?.dateEvidence!=='event' || !item.id ||
          materialDate(item.timestamp)!==snapshot.targetDate) continue;
      // The collector may explicitly label private material. This is a hard
      // visibility restriction, not a source-default that an override can lift.
      if (item.tags?.some(tag=>/^(?:私密|私人|个人|隐私|反思|private|personal|reflection)$/iu.test(tag.trim())) ||
          /^(?:private|personal|local|私密|私人)$/iu.test(String(item.metrics.visibility??'')) ||
          ['true','1'].includes(String(item.metrics.private??item.metrics.isPrivate??'')) ||
          String(item.projectOrContext??'').replace(/\\/g,'/').split('/').some(part=>/^(?:private|personal|私人|私密|隐私|个人)$/iu.test(part))) continue;
      const source=provider(String(item.metrics.agent??''));
      const identity=hash(source+'\0'+item.id);
      const project=projectIdentity(item.projectOrContext);
      if (permit && !permit(source,identity,project?.identity)) continue;
      const key=hash([source,identity,snapshot.targetDate].join('\0'));
      if (seen.has(key)) continue;
      seen.add(key);
      const digest=hash(JSON.stringify([projectionVersion,source,identity,project?.identity,project?.label,snapshot.targetDate,
        item.metrics.requestExcerpt,item.metrics.replyExcerpt,item.metrics.requests,item.metrics.replies]));
      let value=cache?.get(key,digest);
      if (value && (value.date!==snapshot.targetDate || value.identity!==identity || value.policySource!==source ||
          value.projectIdentity!==project?.identity)) value=undefined;
      if (value===undefined) {
        value=compute(item,snapshot.targetDate,source,identity,project);
        cache?.put(key,digest,value);
      }
      if (value) output.push(value);
    }
  }
  return output;
  };
  return cache ? cache.batch(collect) : collect();
}

/** Optional model-organized one-session suggestions, generated only after explicit
 * user confirmation. Kept distinct from the deterministic projection; never
 * loaded before current receipt authorization is rechecked by the organizer. */
export class SqlMaterialOrganizationCache implements MaterialOrganizationCache {
  constructor(private db: DailyPulseDatabase) {}
  get(workspaceId: string, key: string, digest: string): CachedMaterialOrganization | undefined {
    const row = this.db.get<CacheRow>('SELECT source_digest,payload_json FROM ai_work_summary_cache WHERE workspace_id=? AND summary_key=?',
      [workspaceId,'organized:'+hash(key)]);
    if (!row || row.source_digest!==digest) return;
    try {
      const value=JSON.parse(row.payload_json);
      if (!value || typeof value.title!=='string' || typeof value.modelUsed!=='string' ||
          !['magpie','cli','api','cc_switch'].includes(value.providerUsed) || value.modelUsed.length>300 ||
          (value.description!==undefined && typeof value.description!=='string') ||
          (value.category!==undefined && typeof value.category!=='string')) return;
      return {title:value.title,description:value.description,category:value.category,
        providerUsed:value.providerUsed,modelUsed:value.modelUsed};
    } catch { return; }
  }
  put(workspaceId:string,key:string,digest:string,value:CachedMaterialOrganization) {
    if (!value.title || value.title.length>150 || (value.description?.length??0)>1000 ||
        (value.category?.length??0)>80 || containsSensitiveMaterial([value.title,value.description,value.category].join(' '))) return;
    const payload={title:value.title,description:value.description,category:value.category,providerUsed:value.providerUsed,
      modelUsed:value.modelUsed.slice(0,300)};
    this.db.run('INSERT INTO ai_work_summary_cache(workspace_id,summary_key,source_digest,payload_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,summary_key) DO UPDATE SET source_digest=excluded.source_digest,payload_json=excluded.payload_json,updated_at=excluded.updated_at',
      [workspaceId,'organized:'+hash(key),digest,JSON.stringify(payload),new Date().toISOString()]);
  }
}
