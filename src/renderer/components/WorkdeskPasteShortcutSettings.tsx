import { useEffect, useState } from 'react';
import { Action, api, failure, ipc, mod, useRead } from './ui';

export function WorkdeskPasteShortcutSettings({ configured, version, refresh, keyName }: {
  configured: string;
  version: number;
  refresh: () => void;
  keyName: (event: KeyboardEvent) => string | null;
}) {
  const startup = useRead(api.system.getQuickNotePasteShortcutStatus, [version]);
  const [value, setValue] = useState(configured);
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState(false);
  useEffect(() => setValue(configured), [configured]);
  const dirty = value.trim() !== configured;
  return <div className="workdesk-paste-shortcut" data-dirty={dirty}>
    <div className="row end">
      <label>
        粘贴并新建随手记 · 按组合键录制（{mod}）
        <input value={value} placeholder="未启用，可录制 Ctrl/⌘ + Alt + Shift + N"
          aria-label="粘贴并新建随手记全局快捷键" maxLength={96}
          onChange={event => setValue(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey || event.altKey)) return;
            const key = keyName(event.nativeEvent);
            if (!key) return;
            event.preventDefault();
            setValue([
              event.metaKey || event.ctrlKey ? 'CommandOrControl' : '',
              event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key
            ].filter(Boolean).join('+'));
          }} />
      </label>
      <Action className={dirty ? 'primary' : undefined} run={async () => {
        try {
          const result = await ipc(api.system.setQuickNotePasteShortcut(value));
          if (result.registered || !value.trim()) {
            setValue(result.shortcut);
            setMessage(result.registered ? '已注册：' + result.shortcut : '粘贴快捷键已关闭。');
            setWarning(false);
          } else {
            setMessage(result.error || '快捷键冲突，仍可从托盘菜单粘贴。');
            setWarning(true);
          }
        } catch (error) {
          setMessage(failure(error));
          setWarning(true);
        } finally { refresh(); }
      }}>应用粘贴快捷键</Action>
      {value && <button type="button" onClick={() => setValue('')}>清空</button>}
    </div>
    <small>默认关闭。仅当按下此快捷键或选择托盘「粘贴并新建随手记」时读取一次，不监听剪贴板，也不自动保存。留空应用即关闭。</small>
    {(message || startup?.error) && <small role={warning || startup?.error ? 'alert' : 'status'}
      className={warning || startup?.error ? 'notice warn' : undefined}>{message || startup?.error}</small>}
  </div>;
}
