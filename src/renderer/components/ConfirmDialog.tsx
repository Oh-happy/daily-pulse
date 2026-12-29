import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Briefcase,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Sparkles,
  Sprout,
  X
} from 'lucide-react';

export function formatFriendlyModelName(raw?: string): string {
  if (!raw || !raw.trim()) return '引擎默认模型';
  const cleaned = raw.trim().replace(/^[^/]+\//, '');
  const withoutDate = cleaned.replace(/-(?:20\d{6}|\d{4})$/, '');
  const tokens = withoutDate.split(/[-_]+/).filter(Boolean);
  const special: Record<string, string> = {
    kimi: 'Kimi',
    deepseek: 'DeepSeek',
    claude: 'Claude',
    gpt: 'GPT',
    gemini: 'Gemini',
    qwen: 'Qwen',
    glm: 'GLM',
    minimax: 'MiniMax',
    doubao: 'Doubao',
    sonnet: 'Sonnet',
    opus: 'Opus',
    haiku: 'Haiku',
    pro: 'Pro',
    prime: 'Prime',
    flash: 'Flash',
    mini: 'Mini',
    max: 'Max',
    plus: 'Plus',
    turbo: 'Turbo',
    codex: 'Codex',
    preview: 'Preview',
    thinking: 'Thinking'
  };
  return tokens
    .map((token) => {
      const lower = token.toLowerCase();
      if (special[lower]) return special[lower];
      if (/^[a-z]\d/.test(lower)) return token.toUpperCase();
      return token.charAt(0).toUpperCase() + token.slice(1);
    })
    .join(' ');
}

export function formatConfirmPeriod(period: string): string {
  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period);
  if (dayMatch) {
    const [, y, m, d] = dayMatch;
    const date = new Date(Number(y), Number(m) - 1, Number(d));
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${y}年${Number(m)}月${Number(d)}日 · ${weekdays[date.getDay()] ?? ''}`;
  }
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(period);
  if (monthMatch) {
    return `${monthMatch[1]}年${Number(monthMatch[2])}月`;
  }
  const quarterMatch = /^(\d{4})-Q([1-4])$/.exec(period);
  if (quarterMatch) {
    return `${quarterMatch[1]}年 第 ${quarterMatch[2]} 季度`;
  }
  return period;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  subtitle,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'default',
  onConfirm,
  onCancel
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!open || !el) return;
    if (!el.open && typeof el.showModal === 'function') el.showModal();
    return () => {
      if (el.open && typeof el.close === 'function') el.close();
    };
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={dialogRef}
      className="dp-confirm-modal"
      aria-label={title}
      onCancel={(e) => { e.preventDefault(); onCancel(); }}
      onMouseDown={(e) => { if (e.target === dialogRef.current) onCancel(); }}
    >
      <div className="dp-confirm-dialog">
        <div className="dp-confirm-head">
          <div className="dp-confirm-title-wrap">
            <h3>{title}</h3>
            {subtitle && <small>{subtitle}</small>}
          </div>
          <button type="button" className="dp-confirm-close" aria-label="关闭" onClick={onCancel}>
            <X />
          </button>
        </div>
        {description && <div className="dp-confirm-body">{description}</div>}
        <div className="dp-confirm-foot">
          <button type="button" onClick={onCancel}>{cancelLabel}</button>
          <button
            type="button"
            className={tone === 'danger' ? 'dp-confirm-danger' : 'primary'}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export interface AiGenerateConfirmInfo {
  mode: 'personal_review' | 'work_report' | 'both';
  period: string;
  isRegenerate?: boolean;
  engineName: string;
  rawModel: string;
  fallbackEnabled: boolean;
  fallbackEngineName?: string;
  fallbackRawModel?: string;
  workCount?: number;
  workHasSupplement?: boolean;
  personalCount?: number;
  personalHasSupplement?: boolean;
}

export function AiGenerateConfirmDialog({
  info,
  onConfirm,
  onCancel,
  onBackToMaterials
}: {
  info: AiGenerateConfirmInfo | null;
  onConfirm: () => void;
  onCancel: () => void;
  onBackToMaterials?: () => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setDetailsOpen(false);
  }, [info]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!info || !el) return;
    if (!el.open && typeof el.showModal === 'function') el.showModal();
    return () => {
      if (el.open && typeof el.close === 'function') el.close();
    };
  }, [info]);

  if (!info) return null;

  const isBoth = info.mode === 'both';
  const title = isBoth
    ? '确认生成两版复盘'
    : info.isRegenerate
      ? '确认重新生成'
      : info.mode === 'work_report'
        ? '确认生成工作汇报'
        : '确认生成个人复盘';
  const confirmText = isBoth
    ? '确认生成两版'
    : info.isRegenerate
      ? '重新生成'
      : '确认生成';

  const friendlyModel = formatFriendlyModelName(info.rawModel);
  const friendlyFallback = formatFriendlyModelName(info.fallbackRawModel);

  return (
    <dialog
      ref={dialogRef}
      className="dp-confirm-modal"
      aria-label={title}
      onCancel={(e) => { e.preventDefault(); onCancel(); }}
      onMouseDown={(e) => { if (e.target === dialogRef.current) onCancel(); }}
    >
      <div className="dp-confirm-dialog dp-ai-confirm">
        <div className="dp-confirm-head">
          <div className="dp-ai-confirm-title">
            <span className="dp-ai-confirm-badge"><Sparkles /></span>
            <div>
              <h3>{title}</h3>
              <small>{formatConfirmPeriod(info.period)}</small>
            </div>
          </div>
          <button type="button" className="dp-confirm-close" aria-label="关闭" onClick={onCancel}>
            <X />
          </button>
        </div>

        <div className={`dp-ai-cards ${isBoth ? 'dual' : 'single'}`}>
          {(isBoth || info.mode === 'work_report') && (
            <div className="dp-ai-card" data-tone="blue">
              <div className="dp-ai-card-head">
                <Briefcase />
                <span>工作汇报</span>
              </div>
              <div className="dp-ai-card-count">
                <strong>{info.workCount ?? 0}</strong>
                <span>项素材</span>
              </div>
              <small>
                仅保存至本地{info.workHasSupplement ? ' · 含手动补充成果' : ''}
              </small>
            </div>
          )}
          {(isBoth || info.mode === 'personal_review') && (
            <div className="dp-ai-card" data-tone="sage">
              <div className="dp-ai-card-head">
                <Sprout />
                <span>个人复盘</span>
              </div>
              <div className="dp-ai-card-count">
                <strong>{info.personalCount ?? 0}</strong>
                <span>项素材</span>
              </div>
              <small>
                个人成长与反思{info.personalHasSupplement ? ' · 含手动补充成果' : ''}
              </small>
            </div>
          )}
        </div>

        <div className="dp-ai-config-box">
          <div className="dp-ai-config-label">AI 生成配置</div>
          <div className="dp-ai-config-rows">
            <div className="dp-ai-config-row">
              <span>AI 引擎</span>
              <b>{info.engineName}</b>
            </div>
            <div className="dp-ai-config-row">
              <span>使用模型</span>
              <b title={info.rawModel || '引擎默认模型'}>{friendlyModel}</b>
            </div>
            <div className="dp-ai-config-row">
              <span>调用次数</span>
              <b>{isBoth ? '2 次独立调用' : '1 次调用'}</b>
            </div>
            {info.fallbackEnabled && (
              <div className="dp-ai-config-row">
                <span>备用模型</span>
                <button
                  type="button"
                  className="dp-ai-detail-toggle"
                  aria-expanded={detailsOpen}
                  title={info.fallbackRawModel || '备用引擎默认模型'}
                  onClick={() => setDetailsOpen((v) => !v)}
                >
                  <b>{friendlyFallback}</b>
                  {detailsOpen ? <ChevronUp /> : <ChevronDown />}
                </button>
              </div>
            )}
          </div>
          {!info.fallbackEnabled && info.rawModel && (
            <button
              type="button"
              className="dp-ai-detail-more"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((v) => !v)}
            >
              {detailsOpen ? '收起完整模型 ID' : '查看完整模型 ID'}
              {detailsOpen ? <ChevronUp /> : <ChevronDown />}
            </button>
          )}
          {detailsOpen && (
            <div className="dp-ai-config-details">
              <div>主模型 ID：<code>{info.rawModel || '默认模型'}</code></div>
              {info.fallbackEnabled && (
                <div>
                  备用链路：{info.fallbackEngineName || '备用引擎'} / <code>{info.fallbackRawModel || '默认模型'}</code>
                  （主模型失败时自动切换）
                </div>
              )}
            </div>
          )}
        </div>

        <div className="dp-ai-privacy-bar">
          <ShieldCheck />
          <span>
            {isBoth
              ? '仅发送已确认的对应素材，两份报告独立生成；工作汇报仅保存在本地。'
              : info.mode === 'work_report'
                ? '仅发送已确认的工作素材，工作汇报仅保存在本地，实际 Token 取决于模板与上下文。'
                : '仅发送已确认的个人素材，实际 Token 取决于模板、上下文与模型。'}
          </span>
        </div>

        <div className="dp-confirm-foot dp-ai-confirm-foot">
          {onBackToMaterials && (
            <button type="button" className="dp-ai-back-btn" onClick={onBackToMaterials}>
              <ArrowLeft />返回调整素材
            </button>
          )}
          <div className="dp-ai-foot-right">
            <button type="button" onClick={onCancel}>取消</button>
            <button type="button" className="primary dp-ai-submit-btn" onClick={onConfirm}>
              <Sparkles />{confirmText}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
