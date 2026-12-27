import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, FileUp, MessageSquare, Trash2, Upload } from 'lucide-react';
import type {
  CollectorsConfig,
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
  const wechatEnabled = Boolean(settings['collectors.config'].wechat?.enabled);

  const [targetDate, setTargetDate] = useState(defaultDate);
  const [chatName, setChatName] = useState('');
  const [forceDate, setForceDate] = useState(false);
  const [sourceType, setSourceType] = useState<WeChatImportSourceType>('paste');
  const [fileName, setFileName] = useState('');
  const [rawText, setRawText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<WeChatImportPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [imports, setImports] = useState<WeChatImportRecord[]>([]);
  const [expandedId, setExpandedId] = useState('');
  const [importVersion, setImportVersion] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
      setPreview(null);
      setPreviewError('');
      setPreviewing(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPreviewing(true);
      setPreviewError('');
      ipc(
        api.wechat.previewImport({
          rawText,
          sourceType,
          ...(sourceType === 'file_drop' && fileName ? { fileName } : {}),
          defaultDate: targetDate,
          ...(chatName.trim() ? { chatName: chatName.trim() } : {}),
          forceDate
        })
      )
        .then((res) => {
          if (!cancelled) {
            setPreview(res);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setPreview(null);
            setPreviewError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setPreviewing(false);
        });
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [rawText, sourceType, fileName, targetDate, chatName, forceDate]);

  async function loadDroppedFile(file: File) {
    if (!hasAllowedExtension(file.name)) {
      notify('仅支持 .txt / .md / .json / .csv / .html / .htm 格式的微信导出文件');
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
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value || defaultDate)}
          />
        </label>
        <label className="grow">
          会话 / 群聊名称（选填，留空自动识别）
          <input
            type="text"
            value={chatName}
            placeholder="例如：产品研发群"
            onChange={(e) => setChatName(e.target.value)}
          />
        </label>
        <Toggle label="强制全部归属到上述目标日期" value={forceDate} set={setForceDate} />
      </div>

      {!wechatEnabled && (
        <div className="notice row">
          <span className="grow">
            记录可正常导入保存；如需纳入每日 AI 日报汇总，请启用「微信记录」采集器。
          </span>
          <Action
            run={async () => {
              await ipc(
                api.settings.updateSection('collectors.config', {
                  wechat: { enabled: true }
                } as unknown as CollectorsConfig)
              );
              refresh();
              notify('已启用微信记录采集');
            }}
          >
            立即启用微信记录采集
          </Action>
        </div>
      )}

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
              : '直接粘贴微信电脑端「多选 → 复制」文本，或将导出文件拖入此处'}
          </small>
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.json,.csv,.html,.htm"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void loadDroppedFile(file);
              e.target.value = '';
            }}
          />
          <button type="button" onClick={() => fileInputRef.current?.click()}>
            <FileUp />
            选择导出文件
          </button>
          {rawText && (
            <button
              type="button"
              onClick={() => {
                setRawText('');
                setFileName('');
                setSourceType('paste');
                setPreview(null);
                setPreviewError('');
              }}
            >
              清空
            </button>
          )}
        </div>
        <textarea
          rows={5}
          placeholder="例如：&#10;张三 2026-12-27 10:00:00&#10;明天上午评审方案&#10;&#10;支持 .txt / .md / .json / .csv / .html 拖拽或选择导入（落库前自动脱敏手机号/身份证/银行卡/Token）"
          value={rawText}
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
                  ? `已识别 ${preview.totalMessages} 条消息 · 会话：${preview.chats.join('、') || '未命名会话'}`
                  : '支持多行消息、日期分隔行与 [图片]/[文件]/[链接] 占位符'}
          </small>
          <Action
            className="primary"
            disabled={!rawText.trim() || previewing || Boolean(previewError)}
            run={async () => {
              const saved = await ipc(
                api.wechat.importPasted({
                  rawText,
                  sourceType,
                  ...(sourceType === 'file_drop' && fileName ? { fileName } : {}),
                  defaultDate: targetDate,
                  ...(chatName.trim() ? { chatName: chatName.trim() } : {}),
                  forceDate
                })
              );
              setRawText('');
              setFileName('');
              setSourceType('paste');
              setPreview(null);
              setImportVersion((v) => v + 1);
              refresh();
              onImported?.();
              notify(
                saved.skippedDuplicates > 0
                  ? `已导入 ${saved.imports.length} 组会话（${saved.totalMessages} 条消息），跳过 ${saved.skippedDuplicates} 组重复内容`
                  : `已导入 ${saved.imports.length} 组会话（${saved.totalMessages} 条消息）`
              );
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
          <h3>已导入微信记录（{targetDate} · {imports.length} 组）</h3>
        </div>
        {imports.length === 0 && <small>该日期暂无软件内导入的微信聊天记录。</small>}
        {imports.map((rec) => {
          const isOpen = expandedId === rec.id;
          return (
            <div key={rec.id} className="entry stack" style={{ gap: 6 }}>
              <div className="row">
                <b>{rec.chatName}</b>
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
                      notify('已删除微信导入记录');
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
