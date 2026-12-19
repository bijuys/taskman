import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CalendarDays,
  Camera,
  CheckCircle2,
  Clock,
  Edit3,
  Flame,
  FolderKanban,
  RefreshCw,
  Trash2,
  Undo2,
} from 'lucide-react';
import { api } from '../api';
import { useOfflineImageUrl } from '../hooks/useOfflineImageUrl';
import type { Priority, Task } from '../types';
import {
  formatDeadlineInfo,
  formatShortDate,
  formatTimeFromIso,
} from '../utils/dates';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';
import { prepareImageForUpload } from '../utils/image';

interface TaskDetailModalProps {
  task: Task | null;
  todayStr: string;
  onClose: () => void;
  onToggleComplete: (task: Task) => Promise<void>;
  onSaveCompletionNote: (task: Task, note: string) => Promise<void>;
  onSaveCompletionImage: (task: Task, imageId: string | null) => Promise<void>;
  onEdit: (task: Task) => void;
  onReschedule: (task: Task) => void;
  onRequestDelete: (task: Task) => void;
  onPreviewImage: (url: string, title: string) => void;
}

const PRIORITY_LABELS: Record<Priority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export function TaskDetailModal({
  task,
  todayStr,
  onClose,
  onToggleComplete,
  onSaveCompletionNote,
  onSaveCompletionImage,
  onEdit,
  onReschedule,
  onRequestDelete,
  onPreviewImage,
}: TaskDetailModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const compFileRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const noteId = useId();

  const [noteDraft, setNoteDraft] = useState('');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [uploadingCompImg, setUploadingCompImg] = useState(false);

  const resolvedImageUrl = useOfflineImageUrl(task?.imageUrl ?? null);
  const resolvedCompletionImageUrl = useOfflineImageUrl(task?.completionImageUrl ?? null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (task && !dialog.open) {
      dialog.showModal();
    } else if (!task && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [Boolean(task)]);

  useEffect(() => {
    setNoteDraft(task?.completionNote ?? '');
    setSaveState('idle');
  }, [task?.id, task?.completionNote]);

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
  }, [onClose, Boolean(task)]);

  const handleBack = () => {
    void closeDialogAnimated(dialogRef.current).then(() => onClose());
  };

  const handleSaveNote = async () => {
    if (!task || noteDraft === task.completionNote) return;
    setSaveState('saving');
    await onSaveCompletionNote(task, noteDraft);
    setSaveState('saved');
    setTimeout(() => setSaveState('idle'), 1800);
  };

  const handleCompletionImageSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    if (!task) return;
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCompImg(true);
    try {
      const prepared = await prepareImageForUpload(file);
      const uploaded = await api.uploadImage(prepared);
      await onSaveCompletionImage(task, uploaded.imageId);
    } finally {
      setUploadingCompImg(false);
      if (compFileRef.current) compFileRef.current.value = '';
    }
  };

  const runAfterClose = (fn: () => void) => {
    void closeDialogAnimated(dialogRef.current).then(() => {
      onClose();
      fn();
    });
  };

  const isCompleted = task?.status === 'completed';
  const isRolled = task?.status === 'rolled_over';
  const deadlineInfo = task ? formatDeadlineInfo(task.deadline, task.status) : null;
  const carriedOrigin =
    task && task.carriedFromTaskId && task.originDate && task.originDate !== task.scheduledDate
      ? formatShortDate(task.originDate)
      : null;

  return (
    <dialog
      ref={dialogRef}
      className="sheet-mobile task-detail-dialog"
      aria-labelledby={titleId}
      closedby="any"
    >
      <div className="dialog-header">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          autoFocus
          onClick={handleBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>Back to tasks</span>
        </button>

        <h1 id={titleId} className="dialog-title" style={{ fontSize: '1rem', color: 'var(--text-secondary)' }}>
          Task Details
        </h1>

        {task ? (
          <button
            type="button"
            className={`btn btn-sm ${isCompleted ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => void onToggleComplete(task)}
          >
            {isCompleted ? (
              <>
                <Undo2 size={14} aria-hidden="true" />
                <span>Undo</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>Complete</span>
              </>
            )}
          </button>
        ) : null}
      </div>

      {task ? (
        <>
          <div className="dialog-body">
            <h2
              className="task-detail-heading"
              style={{
                textDecoration: isCompleted ? 'line-through' : undefined,
                color: isCompleted ? 'var(--text-secondary)' : undefined,
              }}
            >
              {task.title}
            </h2>

            <div className="task-meta-row">
              <span className={`badge badge-priority-${task.priority}`}>
                {task.priority === 'urgent' ? (
                  <Flame size={12} aria-hidden="true" />
                ) : task.priority === 'high' ? (
                  <AlertTriangle size={12} aria-hidden="true" />
                ) : null}
                <span>{PRIORITY_LABELS[task.priority]}</span>
              </span>

              {task.category ? (
                <span className="badge badge-neutral">
                  <span
                    className="cat-dot"
                    style={{ backgroundColor: task.category.color }}
                    aria-hidden="true"
                  />
                  <span>{task.category.name}</span>
                </span>
              ) : (
                <span className="badge badge-neutral">General</span>
              )}

              {task.project ? (
                <span className="badge badge-neutral">
                  <FolderKanban size={12} style={{ color: task.project.color }} aria-hidden="true" />
                  <span>{task.project.name}</span>
                </span>
              ) : null}

              <span className="badge badge-neutral">
                <CalendarDays size={12} aria-hidden="true" />
                <span>{formatShortDate(task.scheduledDate)}</span>
              </span>

              {deadlineInfo ? (
                <span
                  className={`badge ${
                    deadlineInfo.overdue
                      ? 'badge-overdue'
                      : deadlineInfo.dueSoon
                        ? 'badge-due-soon'
                        : 'badge-neutral'
                  }`}
                >
                  <Clock size={12} aria-hidden="true" />
                  <span>{deadlineInfo.text}</span>
                </span>
              ) : null}

              {task.estimatedMinutes ? (
                <span className="badge badge-neutral">{task.estimatedMinutes}m est.</span>
              ) : null}

              {carriedOrigin ? (
                <span className="badge badge-due-soon">
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>Carried from {carriedOrigin}</span>
                </span>
              ) : null}

              {isRolled && task.scheduledDate < todayStr ? (
                <span className="badge badge-neutral">Recreated for next day</span>
              ) : null}

              {isCompleted && task.completedAt ? (
                <span className="badge badge-success">
                  <CheckCircle2 size={12} aria-hidden="true" />
                  <span>Done {formatTimeFromIso(task.completedAt)}</span>
                </span>
              ) : null}

              <span className="badge badge-neutral">
                Auto-rollover: {task.autoRollover ? 'On' : 'Off'}
              </span>
            </div>

            {task.description ? (
              <div className="task-detail-section">
                <h3 className="task-detail-section-label">Description</h3>
                <p className="task-desc">{task.description}</p>
              </div>
            ) : null}

            {task.imageUrl ? (
              <div className="task-detail-section">
                <h3 className="task-detail-section-label">Attachment</h3>
                {resolvedImageUrl ? (
                  <button
                    type="button"
                    className="task-thumb-btn"
                    aria-label={`View attached image for ${task.title}`}
                    onClick={() => onPreviewImage(task.imageUrl!, task.title)}
                  >
                    <img
                      src={resolvedImageUrl}
                      alt={`Attachment for ${task.title}`}
                      className="task-thumb-img"
                      loading="lazy"
                    />
                  </button>
                ) : (
                  <span className="badge badge-neutral">
                    Image cached on server (connect to view)
                  </span>
                )}
              </div>
            ) : null}

            <div className="completion-box">
              <div className="completion-box-header">
                <label htmlFor={noteId} className="completion-box-label">
                  Completion details
                </label>
              </div>
              <textarea
                id={noteId}
                className="completion-textarea"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onBlur={() => void handleSaveNote()}
                placeholder="Write outcomes, notes, or details of how this task was completed…"
                maxLength={4000}
              />
              <div className="completion-box-footer">
                <span className="save-status" aria-live="polite">
                  {saveState === 'saving'
                    ? 'Saving details…'
                    : saveState === 'saved'
                      ? 'Details saved'
                      : noteDraft !== task.completionNote
                        ? 'Unsaved changes'
                        : 'Saved'}
                </span>
                {noteDraft !== task.completionNote ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleSaveNote()}
                    disabled={saveState === 'saving'}
                  >
                    Save details
                  </button>
                ) : null}
              </div>

              <div className="completion-photo-row">
                <input
                  ref={compFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="visually-hidden"
                  aria-label={`Upload completion photo for ${task.title}`}
                  onChange={(e) => void handleCompletionImageSelect(e)}
                />
                {task.completionImageUrl ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', flexWrap: 'wrap' }}>
                    {resolvedCompletionImageUrl ? (
                      <button
                        type="button"
                        className="task-thumb-btn"
                        aria-label={`View completion photo for ${task.title}`}
                        onClick={() =>
                          onPreviewImage(task.completionImageUrl!, `${task.title} (Completed)`)
                        }
                      >
                        <img
                          src={resolvedCompletionImageUrl}
                          alt={`Completion attachment for ${task.title}`}
                          className="task-thumb-img"
                          style={{ maxInlineSize: 132, maxBlockSize: 88 }}
                          loading="lazy"
                        />
                      </button>
                    ) : (
                      <span className="badge badge-neutral">Completion photo stored on server</span>
                    )}
                    <div style={{ display: 'flex', gap: '0.375rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={uploadingCompImg}
                        onClick={() => compFileRef.current?.click()}
                      >
                        <Camera size={14} aria-hidden="true" />
                        <span>{uploadingCompImg ? 'Uploading…' : 'Replace photo'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={uploadingCompImg}
                        onClick={() => void onSaveCompletionImage(task, null)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={uploadingCompImg}
                    onClick={() => compFileRef.current?.click()}
                  >
                    <Camera size={14} aria-hidden="true" />
                    <span>{uploadingCompImg ? 'Uploading photo…' : 'Attach completion photo'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="dialog-footer" style={{ justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {!isCompleted ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => runAfterClose(() => onReschedule(task))}
                >
                  <CalendarClock size={15} aria-hidden="true" />
                  <span>Reschedule</span>
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => runAfterClose(() => onEdit(task))}
              >
                <Edit3 size={15} aria-hidden="true" />
                <span>Edit</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ color: 'var(--danger-text)' }}
                onClick={() => runAfterClose(() => onRequestDelete(task))}
              >
                <Trash2 size={15} aria-hidden="true" />
                <span>Delete</span>
              </button>
            </div>

            <button type="button" className="btn btn-primary btn-sm" onClick={handleBack}>
              Back to List
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
