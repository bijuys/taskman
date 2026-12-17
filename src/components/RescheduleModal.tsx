import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CalendarClock, X } from 'lucide-react';
import { api, ApiError } from '../api';
import type { Task } from '../types';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';
import { shiftPlainDate, todayPlainDateString } from '../utils/dates';

interface RescheduleModalProps {
  task: Task | null;
  onClose: () => void;
  onRescheduled: (updatedTask: Task) => void;
}

export function RescheduleModal({ task, onClose, onRescheduled }: RescheduleModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [scheduledDate, setScheduledDate] = useState('');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (task) {
      setError(null);
      const tomorrow = shiftPlainDate(todayPlainDateString(), 1);
      setScheduledDate(task.scheduledDate < tomorrow ? tomorrow : shiftPlainDate(task.scheduledDate, 1));
      if (task.deadline) {
        const [dPart, tPart] = task.deadline.split('T');
        setDeadlineDate(dPart || '');
        setDeadlineTime(tPart ? tPart.slice(0, 5) : '');
      } else {
        setDeadlineDate('');
        setDeadlineTime('');
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [task]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogAnimated(dialog).then(() => onClose());
    };
    const cleanupLightDismiss = attachLightDismissFallback(dialog, () => {
      void closeDialogAnimated(dialog).then(() => onClose());
    });
    const handleClose = () => {
      dialog.returnValue = '';
      if (task) onClose();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanupLightDismiss();
    };
  }, [onClose, task]);

  const applyPreset = (offsetDays: number) => {
    const target = shiftPlainDate(todayPlainDateString(), offsetDays);
    setScheduledDate(target);
    setDeadlineDate(target);
    if (!deadlineTime) setDeadlineTime('18:00');
  };

  const requestDismiss = () => {
    void closeDialogAnimated(dialogRef.current).then(() => onClose());
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!task) return;
    setError(null);
    if (!scheduledDate) {
      setError('Please pick a target date.');
      return;
    }

    const nextDeadline = deadlineDate
      ? deadlineTime
        ? `${deadlineDate}T${deadlineTime}`
        : deadlineDate
      : null;

    setSaving(true);
    try {
      const res = await api.rescheduleTask(task.id, {
        scheduledDate,
        deadline: nextDeadline,
      });
      await closeDialogAnimated(dialogRef.current);
      onRescheduled(res.task);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reschedule task.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog ref={dialogRef} className="sheet-mobile" aria-labelledby={titleId} closedby="any">
      <form onSubmit={handleSubmit}>
        <div className="dialog-header">
          <h1 id={titleId} className="dialog-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <CalendarClock size={20} aria-hidden="true" />
            <span>Reschedule Task</span>
          </h1>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Close reschedule dialog"
            onClick={requestDismiss}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="dialog-body">
          {task ? (
            <p style={{ margin: 0, fontWeight: 600 }}>{task.title}</p>
          ) : null}

          {error ? (
            <div className="alert-banner alert-danger" role="alert">
              <span>{error}</span>
            </div>
          ) : null}

          <div className="chip-row">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset(1)}>
              Tomorrow
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset(3)}>
              In 3 days
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => applyPreset(7)}>
              Next week
            </button>
          </div>

          <div className="field">
            <label htmlFor="reschedule-date">New Scheduled Date</label>
            <input
              id="reschedule-date"
              type="date"
              className="input"
              value={scheduledDate}
              onChange={(e) => setScheduledDate(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="two-col">
            <div className="field">
              <label htmlFor="reschedule-deadline-date">New Deadline Date</label>
              <div style={{ display: 'flex', gap: '0.375rem' }}>
                <input
                  id="reschedule-deadline-date"
                  type="date"
                  className="input"
                  value={deadlineDate}
                  onChange={(e) => setDeadlineDate(e.target.value)}
                />
                {deadlineDate ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setDeadlineDate('');
                      setDeadlineTime('');
                    }}
                  >
                    Clear
                  </button>
                ) : null}
              </div>
            </div>

            <div className="field">
              <label htmlFor="reschedule-deadline-time">New Deadline Time</label>
              <input
                id="reschedule-deadline-time"
                type="time"
                className="input"
                value={deadlineTime}
                disabled={!deadlineDate}
                onChange={(e) => setDeadlineTime(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" onClick={requestDismiss}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Updating…' : 'Set New Date & Deadline'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
