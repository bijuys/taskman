import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Flame,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type { Category, DayTasksResponse, Priority, Project, Quote, Task } from '../types';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';
import {
  formatDeadlineInfo,
  formatReadableDate,
  formatShortDate,
  shiftPlainDate,
} from '../utils/dates';
import { QuoteBanner } from './QuoteBanner';
import { TaskDetailModal } from './TaskDetailModal';

interface TaskViewProps {
  selectedDate: string;
  onChangeDate: (date: string) => void;
  dayData: DayTasksResponse | null;
  loading: boolean;
  categories: Category[];
  projects: Project[];
  quote: Quote | null;
  quoteDismissed: boolean;
  aiConfigured: boolean;
  onDismissQuote: () => void;
  onExplainQuote: (quoteId: string) => Promise<void>;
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
  onToggleComplete: (task: Task) => void;
  onOpenDetail: (task: Task) => void;
}

function TaskRow({
  task,
  onToggleComplete,
  onOpenDetail,
}: TaskRowProps) {
  const isCompleted = task.status === 'completed';
  const isRolled = task.status === 'rolled_over';
  const deadlineInfo = formatDeadlineInfo(task.deadline, task.status);
  const hasNotes = task.description.trim().length > 0 || task.completionNote.trim().length > 0;
  const hasImages = Boolean(task.imageUrl || task.completionImageUrl);
  const isCarried = Boolean(
    task.carriedFromTaskId && task.originDate && task.originDate !== task.scheduledDate,
  );

  return (
    <li className={`task-card task-card-compact ${isCompleted ? 'is-completed' : ''} ${isRolled ? 'is-rolled' : ''}`}>
      <div className="task-check-wrap">
        <input
          type="checkbox"
          className="task-checkbox"
          checked={isCompleted}
          onChange={() => onToggleComplete(task)}
          aria-label={`Mark "${task.title}" as ${isCompleted ? 'pending' : 'completed'}`}
        />
      </div>

      <button
        type="button"
        className="task-row-trigger"
        onClick={() => onOpenDetail(task)}
        aria-label={`Open details for "${task.title}"`}
      >
        <div className="task-row-main">
          <div className="task-row-title-line">
            <h2 className="task-title">{task.title}</h2>
            <div className="task-row-indicators">
              {hasNotes ? <FileText size={13} aria-hidden="true" /> : null}
              {hasImages ? <ImageIcon size={13} aria-hidden="true" /> : null}
              {isCarried ? <RefreshCw size={13} aria-hidden="true" /> : null}
              <ChevronRight size={16} className="task-row-chevron" aria-hidden="true" />
            </div>
          </div>

          <div className="task-meta-row task-meta-compact">
            <span className={`badge badge-priority-${task.priority}`}>
              {task.priority === 'urgent' ? (
                <Flame size={11} aria-hidden="true" />
              ) : task.priority === 'high' ? (
                <AlertTriangle size={11} aria-hidden="true" />
              ) : null}
              <span>{PRIORITY_LABELS[task.priority]}</span>
            </span>

            {task.category ? (
              <span className="badge badge-neutral">
                <span className="cat-dot" style={{ backgroundColor: task.category.color }} aria-hidden="true" />
                <span>{task.category.name}</span>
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
                <Clock size={11} aria-hidden="true" />
                <span>{deadlineInfo.text}</span>
              </span>
            ) : null}
          </div>
        </div>
      </button>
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
  quote,
  quoteDismissed,
  aiConfigured,
  onDismissQuote,
  onExplainQuote,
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
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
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
  const detailTask = detailTaskId ? tasks.find((t) => t.id === detailTaskId) ?? null : null;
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

        {quote && !quoteDismissed ? (
          <QuoteBanner
            quote={quote}
            aiConfigured={aiConfigured}
            onDismiss={onDismissQuote}
            onExplainQuote={onExplainQuote}
          />
        ) : null}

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
          <ul className="task-list task-list-compact">
            {filteredTasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                onToggleComplete={handleToggleComplete}
                onOpenDetail={(t) => setDetailTaskId(t.id)}
              />
            ))}
          </ul>
        )}
      </section>

      <TaskDetailModal
        task={detailTask}
        todayStr={todayStr}
        onClose={() => setDetailTaskId(null)}
        onToggleComplete={handleToggleComplete}
        onSaveCompletionNote={handleSaveCompletionNote}
        onSaveCompletionImage={handleSaveCompletionImage}
        onEdit={onEditTask}
        onReschedule={onRescheduleTask}
        onRequestDelete={(t) => setDeleteTarget(t)}
        onPreviewImage={onPreviewImage}
      />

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
