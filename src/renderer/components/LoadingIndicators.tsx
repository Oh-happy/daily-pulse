import { useId } from 'react';

export function ThinkingDots({ label }: { label?: string }) {
  return (
    <span className="dp-thinking">
      <span className="dp-thinking-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {label ? <span>{label}</span> : null}
    </span>
  );
}

export function ProgressRing({
  progress,
  status = 'running',
  size = 42
}: {
  progress: number;
  status?: 'running' | 'completed' | 'failed' | string;
  size?: number;
}) {
  const gradId = useId();
  const clamped = Math.max(0, Math.min(100, Math.round(progress)));
  const r = 17;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - clamped / 100);

  return (
    <span
      className="dp-progress-ring"
      data-status={status}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 44 44" width={size} height={size}>
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="var(--accent)" />
            <stop offset="100%" stopColor="#34d399" />
          </linearGradient>
        </defs>
        <circle className="dp-ring-track" cx="22" cy="22" r={r} fill="none" strokeWidth="3.2" />
        <circle
          className="dp-ring-bar"
          cx="22"
          cy="22"
          r={r}
          fill="none"
          stroke={status === 'failed' ? 'var(--danger)' : `url(#${gradId})`}
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform="rotate(-90 22 22)"
        />
      </svg>
      <span className="dp-ring-label">{clamped}%</span>
    </span>
  );
}

export function RadarScan({
  size = 18,
  active = true,
  label
}: {
  size?: number;
  active?: boolean;
  label?: string;
}) {
  const sweepId = useId();
  return (
    <svg
      className="dp-radar"
      data-active={active}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <linearGradient id={sweepId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.65" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <circle className="dp-radar-ring" cx="12" cy="12" r="9.5" fill="none" strokeWidth="1.2" />
      <circle className="dp-radar-ring-inner" cx="12" cy="12" r="5" fill="none" strokeWidth="1" />
      <path
        className="dp-radar-sweep"
        d="M12 12 L12 2.5 A9.5 9.5 0 0 1 20.2 7.25 Z"
        fill={`url(#${sweepId})`}
      />
      <circle className="dp-radar-core" cx="12" cy="12" r="1.8" />
    </svg>
  );
}
