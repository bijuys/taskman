import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  FileText,
  Flame,
  FolderKanban,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
} from 'lucide-react';
import { api, ApiError } from '../api';
import { useOfflineImageUrl } from '../hooks/useOfflineImageUrl';
import type { Category, DayTasksResponse, Priority, Project, Task } from '../types';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';
import { prepareImageForUpload } from '../utils/image';
import {
  formatDeadlineInfo,
  formatReadableDate,
  formatShortDate,
  formatTimeFromIso,
  shiftPlainDate,
} from '../utils/dates';

interface TaskViewProps {
  selectedDate: string;
  onChangeDate: (date: string) => void;
  dayData: DayTasksResponse | null;
  loading: boolean;
  categories: Category[];
  projects: Project[];
  onRefresh: () => void;
  onNewTask: (date: string) => void;
  onEditTask: (task: Task) => void;
  onRescheduleTask: (task: Task) => void;
  onPreviewImage: (url: string, title: string) => void;
  onNotify: (msg: string, action?: { label: string; run: () => void }) => void;
}

const PRIORITY_LABELS: Record<Priority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

interface TaskRowProps {
  task: Task;
  todayStr: string;
  onToggleComplete: (task: Task) => void;
  onSaveCompletionNote: (task: Task, note: string) => Promise<void>;
  onSaveCompletionImage: (task: Task, imageId: string | null) => Promise<void>;
  onEdit: (task: Task) => void;
  onReschedule: (task: Task) => void;
  onRequestDelete: (task: Task) => void;
  onPreviewImage: (url: string, title: string) => void;
}

function TaskRow({
  task,
  todayStr,
  onToggleComplete,
  onSaveCompletionNote,
  onSaveCompletionImage,
  onEdit,
  onReschedule,
  onRequestDelete,
  onPreviewImage,
}: TaskRowProps) {
  const isCompleted = task.status === 'completed';
  const isRolled = task.status === 'rolled_over';
  const [noteOpen, setNoteOpen] = useState(
    isCompleted || task.completionNote.length > 0 || Boolean(task.completionImageUrl),
  );
  const [noteDraft, setNoteDraft] = useState(task.completionNote);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [uploadingCompImg, setUploadingCompImg] = useState(false);
  const checkboxId = useId();
  const noteId = useId();
  const compFileRef = useRef<HTMLInputElement>(null);
  const resolvedImageUrl = useOfflineImageUrl(task.imageUrl);
  const resolvedCompletionImageUrl = useOfflineImageUrl(task.completionImageUrl);

  useEffect(() => {
    setNoteDraft(task.completionNote);
    if (task.status === 'completed' || task.completionImageUrl) {
      setNoteOpen(true);
    } else if (!task.completionNote.trim()) {
      setNoteOpen(false);
    }
  }, [task.id, task.status, task.completionNote, task.completionImageUrl]);

  const deadlineInfo = formatDeadlineInfo(task.deadline, task.status);
  const carriedOrigin =
    task.carriedFromTaskId && task.originDate && task.originDate !== task.scheduledDate
      ? formatShortDate(task.originDate)
      : null;

  const handleSaveNote = async () => {
    if (noteDraft === task.completionNote) return;
    setSaveState('saving');
    await onSaveCompletionNote(task, noteDraft);
    setSaveState('saved');
    setTimeout(() => setSaveState('idle'), 1800);
  };

  const handleCompletionImageSelect = async (e: ChangeEvent<HTMLInputElement>) => {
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

  return (
    <li className={`task-card ${isCompleted ? 'is-completed' : ''} ${isRolled ? 'is-rolled' : ''}`}>
      <div className="task-check-wrap">
        <input
          id={checkboxId}
          type="checkbox"
          className="task-checkbox"
          checked={isCompleted}
          onChange={() => onToggleComplete(task)}
          aria-label={`Mark "${task.title}" as ${isCompleted ? 'pending' : 'completed'}`}
        />
      </div>

      <div className="task-body">
        <div className="task-top-row">
          <div style={{ minInlineSize: 0, flex: '1 1 14rem' }}>
            <h2 className="task-title">
              <label htmlFor={checkboxId} style={{ cursor: 'pointer' }}>
                {task.title}
              </label>
            </h2>
          </div>

          <div className="task-actions">
            {isCompleted ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onToggleComplete(task)}
              >
                <Undo2 size={14} aria-hidden="true" />
                <span>Undo</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onReschedule(task)}
                title="Set another date and new deadline"
              >
                <CalendarClock size={14} aria-hidden="true" />
                <span>Reschedule</span>
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={`Edit ${task.title}`}
              onClick={() => onEdit(task)}
            >
              <Edit3 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              aria-label={`Delete ${task.title}`}
              onClick={() => onRequestDelete(task)}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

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
              <span className="cat-dot" style={{ backgroundColor: task.category.color }} aria-hidden="true" />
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
            <span className="badge badge-neutral">{task.estimatedMinutes}m</span>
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
        </div>

        {task.description ? <p className="task-desc">{task.description}</p> : null}

        {task.imageUrl ? (
          resolvedImageUrl ? (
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
            <span className="badge badge-neutral">Image cached on server (connect to view)</span>
          )
        ) : null}

        {!noteOpen ? (
          <div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setNoteOpen(true)}
            >
              <FileText size={14} aria-hidden="true" />
              <span>Add completion details</span>
            </button>
          </div>
        ) : (
          <div className="completion-box">
            <div className="completion-box-header">
              <label htmlFor={noteId} className="completion-box-label">
                Completion details
              </label>
              {!isCompleted ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setNoteOpen(false)}
                >
                  Hide
                </button>
              ) : null}
            </div>
            <textarea
              id={noteId}
              className="completion-textarea"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={handleSaveNote}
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
                  onClick={handleSaveNote}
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
        )}
      </div>
    </li>
  );
}

export function TaskView({
  selectedDate,
  onChangeDate,
  dayData,
  loading,
  categories,
  projects,
  onRefresh,
  onNewTask,
  onEditTask,
  onRescheduleTask,
  onPreviewImage,
  onNotify,
}: TaskViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'completed'>('all');
  const [deleteTarget, setDeleteTarget] = useState<Task | null>(null);
  const [deleting, setDeleting] = useState(false);

  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const deleteTitleId = useId();

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (deleteTarget && !dialog.open) {
      dialog.showModal();
    } else if (!deleteTarget && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [deleteTarget]);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogAnimated(dialog).then(() => setDeleteTarget(null));
    };
    const cleanup = attachLightDismissFallback(dialog, () => {
      void closeDialogAnimated(dialog).then(() => setDeleteTarget(null));
    });
    const handleClose = () => {
      dialog.returnValue = '';
      if (deleteTarget) setDeleteTarget(null);
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanup();
    };
  }, [deleteTarget]);

  const todayStr = dayData?.today ?? selectedDate;
  const tasks = dayData?.tasks ?? [];
  const total = dayData?.summary.total ?? 0;
  const completed = dayData?.summary.completed ?? 0;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  const filteredTasks = tasks.filter((task) => {
    if (categoryFilter === 'uncategorized' && task.categoryId !== null) return false;
    if (categoryFilter !== 'all' && categoryFilter !== 'uncategorized' && task.categoryId !== categoryFilter) {
      return false;
    }
    if (projectFilter === 'none' && task.projectId !== null) return false;
    if (projectFilter !== 'all' && projectFilter !== 'none' && task.projectId !== projectFilter) {
      return false;
    }
    if (statusFilter === 'pending' && task.status === 'completed') return false;
    if (statusFilter === 'completed' && task.status !== 'completed') return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${task.title} ${task.description} ${task.completionNote} ${task.category?.name ?? ''} ${task.project?.name ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const handleToggleComplete = async (task: Task) => {
    try {
      if (task.status === 'completed') {
        await api.undoCompleteTask(task.id);
        onRefresh();
        onNotify(`Reopened "${task.title}"`);
      } else {
        await api.completeTask(task.id);
        onRefresh();
        onNotify(`Completed "${task.title}"`, {
          label: 'Undo',
          run: async () => {
            try {
              await api.undoCompleteTask(task.id);
              onRefresh();
            } catch {
              onNotify('Could not undo completion.');
            }
          },
        });
      }
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to update task.');
    }
  };

  const handleSaveCompletionNote = async (task: Task, note: string) => {
    try {
      await api.updateTask(task.id, { completionNote: note });
      onRefresh();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not save completion details.');
    }
  };

  const handleSaveCompletionImage = async (task: Task, completionImageId: string | null) => {
    try {
      await api.updateTask(task.id, { completionImageId });
      onRefresh();
      onNotify(completionImageId ? 'Completion photo saved.' : 'Completion photo removed.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not update completion photo.');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteTask(deleteTarget.id);
      await closeDialogAnimated(deleteDialogRef.current);
      setDeleteTarget(null);
      onRefresh();
      onNotify('Task deleted.');
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Failed to delete task.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <section aria-labelledby="tasks-page-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.125rem' }}>
        <div className="page-header">
          <div>
            <h1 id="tasks-page-heading" className="page-title">
              {formatReadableDate(selectedDate, todayStr)}
            </h1>
            <p className="page-subtitle">
              {dayData?.rolledOverThisCheck
                ? `${dayData.rolledOverThisCheck} pending task${dayData.rolledOverThisCheck === 1 ? '' : 's'} automatically carried over for today.`
                : 'Daily tasks, completion notes & auto-rollover.'}
            </p>
          </div>

          <div className="date-nav">
            <div className="date-pill-row">
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Previous day"
                onClick={() => onChangeDate(shiftPlainDate(selectedDate, -1))}
              >
                <ChevronLeft size={18} aria-hidden="true" />
              </button>
              <input
                type="date"
                aria-label="Jump to date"
                className="input"
                style={{ minBlockSize: 38, border: 0, paddingBlock: '0.25rem', inlineSize: 'auto' }}
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) onChangeDate(e.target.value);
                }}
              />
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label="Next day"
                onClick={() => onChangeDate(shiftPlainDate(selectedDate, 1))}
              >
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </div>
            {selectedDate !== todayStr ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onChangeDate(todayStr)}
              >
                Today
              </button>
            ) : null}
            <button type="button" className="btn btn-primary" onClick={() => onNewTask(selectedDate)}>
              <Plus size={18} aria-hidden="true" />
              <span>Add Task</span>
            </button>
          </div>
        </div>

        <div className="card day-progress-card">
          <div className="progress-meta">
            <span className="progress-ratio">
              {completed}/{total} done
            </span>
            <span className={`badge ${total > 0 && completed === total ? 'badge-success' : 'badge-neutral'}`}>
              {total === 0 ? 'No tasks yet' : `${pct}% complete`}
            </span>
          </div>
          <div className="progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Daily task completion progress">
            <div
              className={`progress-fill ${total > 0 && completed === total ? 'is-complete' : ''}`}
              style={{ inlineSize: `${pct}%` }}
            />
          </div>
        </div>

        <search className="filter-bar">
          <div className="filter-controls">
            <div className="search-box">
              <Search size={17} className="search-box-icon" aria-hidden="true" />
              <input
                type="search"
                className="input"
                aria-label="Search tasks"
                placeholder="Search tasks, notes, categories, or projects…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            {projects.length > 0 ? (
              <select
                aria-label="Filter by project"
                className="select"
                style={{ inlineSize: 'auto', minInlineSize: '10.5rem', minBlockSize: 44 }}
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
              >
                <option value="all">All Projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="none">No Project</option>
              </select>
            ) : null}

            <div className="segmented-tabs" role="group" aria-label="Filter by status">
              {(['all', 'pending', 'completed'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  className="segmented-tab"
                  aria-pressed={statusFilter === status}
                  style={{
                    backgroundColor: statusFilter === status ? 'var(--accent)' : undefined,
                    color: statusFilter === status ? 'var(--accent-contrast)' : undefined,
                  }}
                  onClick={() => setStatusFilter(status)}
                >
                  {status === 'all' ? 'All' : status === 'pending' ? 'Pending' : 'Done'}
                </button>
              ))}
            </div>
          </div>

          <div className="chip-row" role="group" aria-label="Filter by category">
            <button
              type="button"
              className="filter-chip"
              aria-pressed={categoryFilter === 'all'}
              onClick={() => setCategoryFilter('all')}
            >
              All Categories
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className="filter-chip"
                aria-pressed={categoryFilter === cat.id}
                onClick={() => setCategoryFilter(cat.id)}
              >
                <span className="cat-dot" style={{ backgroundColor: cat.color }} aria-hidden="true" />
                <span>{cat.name}</span>
              </button>
            ))}
            <button
              type="button"
              className="filter-chip"
              aria-pressed={categoryFilter === 'uncategorized'}
              onClick={() => setCategoryFilter('uncategorized')}
            >
              General
            </button>
          </div>
        </search>

        {loading && !dayData ? (
          <div className="card empty-state">
            <p className="page-subtitle">Loading tasks…</p>
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="card empty-state">
            <div className="empty-state-icon" aria-hidden="true">
              <CheckCircle2 size={26} />
            </div>
            <h2 style={{ margin: 0, fontSize: '1.125rem' }}>
              {tasks.length === 0 ? 'No tasks scheduled for this day' : 'No matching tasks'}
            </h2>
            <p className="page-subtitle" style={{ maxWidth: '30rem', margin: 0 }}>
              {tasks.length === 0
                ? 'Add your first task with priority, category, deadline, or optional image.'
                : 'Try clearing your search or category filters.'}
            </p>
            {tasks.length === 0 ? (
              <button type="button" className="btn btn-primary" onClick={() => onNewTask(selectedDate)}>
                <Plus size={18} aria-hidden="true" />
                <span>Create Task</span>
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="task-list">
            {filteredTasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                todayStr={todayStr}
                onToggleComplete={handleToggleComplete}
                onSaveCompletionNote={handleSaveCompletionNote}
                onSaveCompletionImage={handleSaveCompletionImage}
                onEdit={onEditTask}
                onReschedule={onRescheduleTask}
                onRequestDelete={(t) => setDeleteTarget(t)}
                onPreviewImage={onPreviewImage}
              />
            ))}
          </ul>
        )}
      </section>

      <dialog ref={deleteDialogRef} aria-labelledby={deleteTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={deleteTitleId} className="dialog-title">
            Delete this task?
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            {deleteTarget
              ? `Remove "${deleteTarget.title}" from ${formatShortDate(deleteTarget.scheduledDate)}? This cannot be undone.`
              : ''}
          </p>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() => void closeDialogAnimated(deleteDialogRef.current).then(() => setDeleteTarget(null))}
          >
            Cancel
          </button>
          <button type="button" className="btn btn-danger" disabled={deleting} onClick={confirmDelete}>
            {deleting ? 'Deleting…' : 'Delete Task'}
          </button>
        </div>
      </dialog>
    </>
  );
}
