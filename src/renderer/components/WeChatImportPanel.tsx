import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, FileUp, MessageSquare, Trash2, Upload } from 'lucide-react';
import { MESSAGE_IMPORT_PLATFORMS, MESSAGE_IMPORT_PLATFORM_LABELS } from '@shared/types';
import type {
  CollectorsConfig,
  MessageImportPlatform,
  WeChatImportPreviewResult,
  WeChatImportRecord,
  WeChatImportSourceType
} from '@shared/types';
import { Action, api, ipc, notify, report, stamp, Toggle, useSpace } from './ui';

const ALLOWED_EXTENSIONS = ['.txt', '.md', '.json', '.csv', '.html', '.htm'];
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function hasAllowedExtension(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function WeChatImportPanel({
  defaultDate,
  onImported
}: {
  defaultDate: string;
  onImported?: () => void;
}) {
  const { settings, version, refresh } = useSpace();
  const wechatEnabled = Boolean(settings['collectors.config']?.wechat?.enabled);

  const [targetDate, setTargetDate] = useState(defaultDate);
  const [chatName, setChatName] = useState('');
  const [forceDate, setForceDate] = useState(false);
  const [platform, setPlatform] = useState<MessageImportPlatform>('unknown');
  const [sourceType, setSourceType] = useState<WeChatImportSourceType>('paste');
  const [fileName, setFileName] = useState('');
  const [rawText, setRawText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [previewResult, setPreviewResult] = useState<{ key: string; data?: WeChatImportPreviewResult; error?: string }>();
  const [importing, setImporting] = useState(false);
  const [imports, setImports] = useState<WeChatImportRecord[]>([]);
  const [expandedId, setExpandedId] = useState('');
  const [importVersion, setImportVersion] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // An import must correspond to the exact current successful preview, including the chosen
  // platform. Old previews cannot authorize a newly edited or re-labelled message.
  const input = {
    rawText, sourceType, platform,
    ...(sourceType === 'file_drop' && fileName ? { fileName } : {}),
    defaultDate: targetDate,
    ...(chatName.trim() ? { chatName: chatName.trim() } : {}),
    forceDate
  };
  const previewKey = JSON.stringify(input);
  const currentPreview = previewResult?.key === previewKey ? previewResult : undefined;
  const preview = currentPreview?.data;
  const previewError = currentPreview?.error ?? '';
  const previewing = !!rawText.trim() && !currentPreview;

  useEffect(() => {
    setTargetDate(defaultDate);
  }, [defaultDate]);

  useEffect(() => {
    let active = true;
    ipc(api.wechat.listImports({ date: targetDate }))
      .then((rows) => {
        if (active) setImports(rows);
      })
      .catch((err) => {
        if (active) report(err);
      });
    return () => {
      active = false;
    };
  }, [targetDate, version, importVersion]);

  useEffect(() => {
    if (!rawText.trim()) {
      setPreviewResult(undefined);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      ipc(api.wechat.previewImport(input))
        .then(res => {
          if (cancelled) return;
          if (res.platform !== platform) {
            setPreviewResult({ key: previewKey, error: '当前预览未确认消息来源，请更新应用后重试。' });
            return;
          }
          setPreviewResult({ key: previewKey, data: res });
        })
        .catch(err => {
          if (!cancelled) setPreviewResult({ key: previewKey, error: err instanceof Error ? err.message : String(err) });
        });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [previewKey]);

  async function loadDroppedFile(file: File) {
    if (importing) return;
    if (!hasAllowedExtension(file.name)) {
      notify('仅支持 .txt / .md / .json / .csv / .html / .htm 格式的文本导出文件');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      notify('文件超过 10 MiB 上限，请按日期拆分后再导入');
      return;
    }
    try {
      const content = await file.text();
      setSourceType('file_drop');
      setFileName(file.name);
      setRawText(content);
    } catch (err) {
      report(err);
    }
  }

  return (
    <div className="stack">
      <div className="row end">
        <label style={{ maxWidth: 180 }}>
          目标日期
          <input
            type="date"
            disabled={importing}
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value || defaultDate)}
          />
        </label>
        <label style={{ minWidth: 125, maxWidth: 180 }}>
          消息来源
          <select aria-label="消息来源" value={platform} disabled={importing}
            onChange={e => setPlatform(e.target.value as MessageImportPlatform)}>
            {MESSAGE_IMPORT_PLATFORMS.map(value => <option value={value} key={value}>{MESSAGE_IMPORT_PLATFORM_LABELS[value]}</option>)}
          </select>
        </label>
        <label className="grow">
          会话 / 群聊名称（选填，留空自动识别）
          <input
            type="text"
            value={chatName}
            disabled={importing}
            placeholder="例如：产品研发群"
            onChange={(e) => setChatName(e.target.value)}
          />
        </label>
        <Toggle label="强制全部归属到上述目标日期" value={forceDate} set={value => { if (!importing) setForceDate(value); }} />
      </div>

      <small>来源由你手动选择，未指定的记录标记为未知来源；不会自动读取聊天数据库或登录消息平台。</small>
      {!wechatEnabled && (
        <div className="notice row">
          <span className="grow">
            记录可正常导入保存；如需纳入每日 AI 日报汇总，请启用「消息记录」采集器。
          </span>
          <Action
            run={async () => {
              await ipc(
                api.settings.updateSection('collectors.config', {
                  wechat: { enabled: true }
                } as unknown as CollectorsConfig)
              );
              refresh();
              notify('已启用消息记录采集');
            }}
          >
            立即启用消息记录采集
          </Action>
        </div>
      )}

      <details>
        <summary>消息记录怎么导入？（Mac / Windows）</summary>
        <p>在微信、飞书、钉钉、企业微信等消息应用中复制需要保留的文字，粘贴到下方，或导入可读的通用文本文件。手动选择实际来源，核对日期和脱敏预览后，点击「确认导入」。</p>
        <p>支持常见 TXT、Markdown、JSON、CSV 和 HTML 文本格式，不保证兼容各平台所有专有导出格式，也不支持聊天数据库或加密备份，图片和文件只处理文字占位符。</p>
        <p>DailyPulse Mac 版内置微信分享测试，无需另装。用测试文字 DPTEST123 和一张无敏感信息的图片，在微信多选后点「合并转发 → 其他应用 → DailyPulse」。分享扩展只显示检测结果，不会导入记录。</p>
        <p>Windows 版暂未接入系统分享。如果菜单里找不到分享扩展，请用上面的粘贴或文件导入方式。</p>
      </details>

      <div
        className="composer stack"
        style={
          dragging
            ? { borderColor: 'var(--accent)', background: 'var(--soft)' }
            : undefined
        }
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) {
            void loadDroppedFile(file);
          }
        }}
      >
        <div className="row">
          <MessageSquare />
          <small className="grow">
            {sourceType === 'file_drop' && fileName
              ? `已加载文件：${fileName}（通过浏览器安全读取文本，不传递本地路径）`
              : '复制聊天、群聊或邮件文字粘贴到此处，或拖入通用文本导出文件'}
          </small>
          <input
            ref={fileInputRef}
            type="file"
            disabled={importing}
            accept=".txt,.md,.json,.csv,.html,.htm"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void loadDroppedFile(file);
              e.target.value = '';
            }}
          />
          <button type="button" disabled={importing} onClick={() => fileInputRef.current?.click()}>
            <FileUp />
            选择导出文件
          </button>
          {rawText && (
            <button
              type="button"
              disabled={importing}
              onClick={() => {
                setRawText('');
                setFileName('');
                setSourceType('paste');
                setPreviewResult(undefined);
              }}
            >
              清空
            </button>
          )}
        </div>
        <textarea
          rows={5}
          disabled={importing}
          placeholder="例如：&#10;张三 2026-12-27 10:00:00&#10;明天上午评审方案&#10;&#10;支持常见 .txt / .md / .json / .csv / .html 文本拖拽或选择导入（落库前自动脱敏手机号/身份证/银行卡/Token）"
          value={rawText}
          aria-label="消息记录文本"
          onChange={(e) => {
            setSourceType('paste');
            setFileName('');
            setRawText(e.target.value);
          }}
        />
        <div className="row">
          <small className="grow">
            {previewing
              ? '正在实时解析与脱敏预览…'
              : previewError
                ? `预览失败：${previewError}`
                : preview
                  ? `来源：${MESSAGE_IMPORT_PLATFORM_LABELS[preview.platform ?? 'unknown']} · 已识别 ${preview.totalMessages} 条消息 · 会话：${preview.chats.join('、') || '未命名会话'}`
                  : '支持多行消息、日期分隔行与 [图片]/[文件]/[链接] 占位符'}
          </small>
          <Action
            className="primary"
            disabled={!preview || !preview.totalMessages || importing || previewing || Boolean(previewError)}
            run={async () => {
              if (!preview || !preview.totalMessages) return;
              setImporting(true);
              try {
                const saved = await ipc(api.wechat.importPasted(input));
                setRawText('');
                setFileName('');
                setSourceType('paste');
                setPlatform('unknown');
                setPreviewResult(undefined);
                setImportVersion((v) => v + 1);
                refresh();
                onImported?.();
                notify(
                  saved.skippedDuplicates > 0
                    ? `已导入 ${saved.imports.length} 组会话（${saved.totalMessages} 条消息），跳过 ${saved.skippedDuplicates} 组重复内容`
                    : `已导入 ${saved.imports.length} 组会话（${saved.totalMessages} 条消息）`
                );
              } finally {
                setImporting(false);
              }
            }}
          >
            <Upload />
            确认导入
          </Action>
        </div>
      </div>

      {preview && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row">
            <em>来源：{MESSAGE_IMPORT_PLATFORM_LABELS[preview.platform ?? 'unknown']}</em>
            <em>识别总数：{preview.totalMessages} 条</em>
            {Object.entries(preview.dateDistribution)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([dateKey, count]) => (
                <em key={dateKey}>
                  {dateKey}: {count} 条
                </em>
              ))}
          </div>
          {preview.warnings.length > 0 && (
            <small className="warn" style={{ padding: '6px 10px', borderRadius: 8 }}>
              提示：{preview.warnings.join('；')}
            </small>
          )}
          <div className="preview">
            {preview.sampleMessages.slice(0, 5).map((msg, idx) => (
              <p key={idx}>
                <em>{msg.localDate}{msg.localTime ? ` ${msg.localTime}` : ''}</em>{' '}
                <b>{msg.sender}</b>: {msg.content}
              </p>
            ))}
            {preview.totalMessages > 5 && (
              <small>仅展示脱敏后的前 5 条预览样本（共 {preview.totalMessages} 条）。</small>
            )}
          </div>
        </div>
      )}

      <div className="stack" style={{ gap: 8 }}>
        <div className="row">
          <h3>已导入消息记录（{targetDate} · {imports.length} 组）</h3>
        </div>
        {imports.length === 0 && <small>该日期暂无手动导入的消息记录。</small>}
        {imports.map((rec) => {
          const isOpen = expandedId === rec.id;
          return (
            <div key={rec.id} className="entry stack" style={{ gap: 6 }}>
              <div className="row">
                <b>{rec.chatName}</b>
                <em>{MESSAGE_IMPORT_PLATFORM_LABELS[rec.platform ?? 'wechat']}</em>
                <em>{rec.sourceType === 'file_drop' ? '文件导入' : '粘贴导入'}</em>
                <small>
                  {rec.messageCount} 条 · {stamp(rec.createdAt)}
                  {rec.sourceName ? ` · ${rec.sourceName}` : ''}
                </small>
                <span className="grow" />
                <button
                  type="button"
                  onClick={() => setExpandedId(isOpen ? '' : rec.id)}
                >
                  {isOpen ? <ChevronUp /> : <ChevronDown />}
                  {isOpen ? '收起' : '展开详情'}
                </button>
                <Action
                  title="删除导入记录"
                  run={async () => {
                    if (confirm(`确定删除「${rec.chatName}」的导入记录？`)) {
                      await ipc(api.wechat.deleteImport(rec.id));
                      setImportVersion((v) => v + 1);
                      refresh();
                      notify('已删除消息导入记录');
                    }
                  }}
                >
                  <Trash2 />
                </Action>
              </div>
              {!isOpen && <small>{rec.summaryPreview || '（无摘要）'}</small>}
              {isOpen && (
                <div className="preview">
                  {rec.messages.map((msg, idx) => (
                    <p key={idx}>
                      <em>{msg.localTime || msg.localDate}</em> <b>{msg.sender}</b>:{' '}
                      <span className="whitespace-pre-wrap">{msg.content}</span>
                    </p>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
