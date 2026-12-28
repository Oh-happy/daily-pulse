import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function DetailDialog({ title, close, children, headingActions }: {
  title: string;
  close: () => void;
  children: ReactNode;
  headingActions?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [notice, setNotice] = useState('');
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    const announce = (event: Event) => setNotice((event as CustomEvent<string>).detail);
    window.addEventListener('notice', announce);
    dialog.showModal();
    return () => {
      window.removeEventListener('notice', announce);
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={ref} className="detail-dialog" aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); close(); }
        if ((event.ctrlKey || event.metaKey) && ['j','k','s'].includes(event.key.toLowerCase())) event.preventDefault();
      }}>
      <div className="detail-inner">
        <div className="row detail-heading">
          <h2 id={heading}>{title}</h2>
          {headingActions}
          <button type="button" aria-label="关闭详情" onClick={close}><X /></button>
        </div>
        {notice && <small role="status">{notice}</small>}
        {children}
      </div>
    </dialog>
  );
}
