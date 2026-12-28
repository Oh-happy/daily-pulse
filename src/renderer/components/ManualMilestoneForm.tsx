import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { appendMilestoneMarkdown, MILESTONES_PATH } from '@shared/milestones-markdown';
import { IpcClientError } from '../lib/ipc-client';
import { api, failure, ipc, notify } from './ui';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function ManualMilestoneForm({
  defaultDate,
  onCancel,
  onSaved
}: {
  defaultDate: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(DATE_RE.test(defaultDate) ? defaultDate : '');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const canSubmit =
    !saving && title.trim().length > 0 && description.trim().length > 0 && DATE_RE.test(date.trim());

  async function submit() {
    const trimmedTitle = title.trim();
    const trimmedDesc = description.trim();
    const trimmedDate = date.trim();
    if (!trimmedTitle) {
      setError('请填写里程碑标题');
      return;
    }
    if (!DATE_RE.test(trimmedDate)) {
      setError('请选择有效的日期');
      return;
    }
    if (!trimmedDesc) {
      setError('请填写简短描述或收获');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const latest = await ipc(api.markdown.readRawFile(MILESTONES_PATH));
      const next = appendMilestoneMarkdown(latest?.content, {
        title: trimmedTitle,
        description: trimmedDesc,
        date: trimmedDate
      });
      await ipc(
        api.markdown.saveRawFile(MILESTONES_PATH, next, latest?.sha256, {
          exclusiveCreate: !latest
        })
      );
      notify('已记录成长里程碑');
      onSaved();
    } catch (e) {
      if (e instanceof IpcClientError && e.code === 'MARKDOWN_CONFLICT') {
        setError('成长里程碑文件已在外部更新，请保留当前内容后重试保存。');
      } else {
        setError(failure(e));
      }
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    void submit();
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !saving) {
      e.preventDefault();
      onCancel();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && canSubmit) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <form className="milestone-form" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
      <div className="milestone-form-grid">
        <label>
          <span>标题</span>
          <input
            type="text"
            value={title}
            disabled={saving}
            placeholder="例如：独立完成项目上线"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          <span>日期</span>
          <input
            type="date"
            value={date}
            disabled={saving}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
      </div>
      <label>
        <span>简短描述/收获</span>
        <textarea
          rows={3}
          value={description}
          disabled={saving}
          placeholder="记录具体成果、解决的难题或收获…"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {error && (
        <div className="notice warn" role="alert">
          {error}
        </div>
      )}
      <div className="row milestone-form-actions">
        <button type="button" disabled={saving} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="primary" disabled={!canSubmit}>
          {saving ? '保存中…' : '保存里程碑'}
        </button>
      </div>
    </form>
  );
}
