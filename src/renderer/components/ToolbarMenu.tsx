import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function ToolbarMenu({ label, compact, children }: {
  label: string; compact?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  return <div className="toolbar-menu" ref={root} onKeyDown={e => {
    if (e.key === 'Escape') {
      setOpen(false);
      root.current?.querySelector('button')?.focus();
    }
  }}>
    <button type="button" aria-expanded={open} aria-label={label} title={label}
      className={compact ? 'primary' : ''} onClick={() => setOpen(!open)}>
      {!compact && label}<ChevronDown size={14} />
    </button>
    <div className="toolbar-options" hidden={!open} onClick={e => {
      if ((e.target as Element).closest('button')) setOpen(false);
    }}>{children}</div>
  </div>;
}
