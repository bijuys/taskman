import { useEffect, useRef } from 'react';
import { Undo2, X } from 'lucide-react';
import type { ToastItem } from '../types';

interface ToastCardProps {
  toast: ToastItem;
  index: number;
  onDismiss: (id: string) => void;
}

function ToastCard({ toast, index, onDismiss }: ToastCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedRef = useRef(false);

  const startTimer = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const timeoutMs = toast.actionLabel ? 8500 : 4500;
    timerRef.current = setTimeout(() => {
      if (!pausedRef.current) {
        onDismiss(toast.id);
      }
    }, timeoutMs);
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.setAttribute('popover', 'manual');
    try {
      if (!el.matches(':popover-open')) {
        el.showPopover();
      }
    } catch {
      // Fallback if polyfill still initializing
    }

    const announcement = toast.actionLabel ? `${toast.message}. Actions available` : toast.message;
    const nav = navigator as unknown as { ariaNotify?: (msg: string) => void };
    if (typeof nav.ariaNotify === 'function') {
      nav.ariaNotify(announcement);
    }

    startTimer();
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      try {
        if (el.matches(':popover-open')) {
          el.hidePopover();
        }
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [toast.id]);

  const handlePause = () => {
    pausedRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
  };

  const handleResume = () => {
    pausedRef.current = false;
    startTimer();
  };

  return (
    <div
      ref={ref}
      id={`toast-${toast.id}`}
      className="toast-card"
      style={{ '--toast-index': index } as React.CSSProperties}
      onMouseEnter={handlePause}
      onMouseLeave={handleResume}
      onFocus={handlePause}
      onBlur={handleResume}
    >
      <p className="toast-message">{toast.message}</p>
      <div className="toast-actions">
        {toast.actionLabel && toast.onAction ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              toast.onAction?.();
              onDismiss(toast.id);
            }}
          >
            <Undo2 size={15} aria-hidden="true" />
            <span>{toast.actionLabel}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label="Close notification"
          onClick={() => onDismiss(toast.id)}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

interface ToastRegionProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  const latestAnnouncement = toasts.at(-1)
    ? toasts.at(-1)!.actionLabel
      ? `${toasts.at(-1)!.message}. Actions available`
      : toasts.at(-1)!.message
    : '';

  return (
    <>
      <p className="visually-hidden">Notifications</p>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {latestAnnouncement}
      </div>
      <div role="region" aria-label="Notifications" className="toast-region">
        {toasts.map((toast, index) => (
          <ToastCard key={toast.id} toast={toast} index={index} onDismiss={onDismiss} />
        ))}
      </div>
    </>
  );
}
