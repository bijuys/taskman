import { useId } from 'react';

interface TaskmanMarkProps {
  size?: number;
  className?: string;
}

export function TaskmanMark({ size = 40, className }: TaskmanMarkProps) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={gradId} x1="12" y1="8" x2="116" y2="120" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#4f46e5" />
        </linearGradient>
      </defs>
      <rect width="128" height="128" rx="30" fill={`url(#${gradId})`} />
      <path d="M87 40A34 34 0 1 0 87 88" stroke="#ffffff" strokeWidth="13" strokeLinecap="round" />
      <path
        d="M56 65L68 77L99 46"
        stroke="#4ade80"
        strokeWidth="12"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function TaskmanWordmark() {
  return (
    <span className="taskman-wordmark">
      <span>Task</span>
      <span className="taskman-wordmark-accent">man</span>
    </span>
  );
}
