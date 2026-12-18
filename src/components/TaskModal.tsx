import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { api, ApiError } from '../api';
import { useOfflineImageUrl } from '../hooks/useOfflineImageUrl';
import type { Category, Priority, Project, Task } from '../types';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';
import { prepareImageForUpload } from '../utils/image';

interface TaskModalProps {
  open: boolean;
  editingTask: Task | null;
  defaultDate: string;
  categories: Category[];
  projects: Project[];
  onClose: () => void;
  onSaved: (task: Task, isEdit: boolean) => void;
  onCategoryCreated: (category: Category) => void;
  onProjectCreated: (project: Project) => void;
}

const PRIORITY_OPTIONS: Array<{ value: Priority; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];

const QUICK_CATEGORY_COLORS = ['#2563eb', '#7c3aed', '#059669', '#d97706', '#db2777', '#0891b2'];

export function TaskModal({
  open,
  editingTask,
  defaultDate,
  categories,
  projects,
  onClose,
  onSaved,
  onCategoryCreated,
  onProjectCreated,
}: TaskModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [scheduledDate, setScheduledDate] = useState(defaultDate);
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [estimatedMinutes, setEstimatedMinutes] = useState('');
  const [autoRollover, setAutoRollover] = useState(true);
  const [imageId, setImageId] = useState<string | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const resolvedPreviewUrl = useOfflineImageUrl(imagePreviewUrl);

  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState('#2563eb');
  const [creatingCat, setCreatingCat] = useState(false);

  const [showNewProj, setShowNewProj] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjColor, setNewProjColor] = useState('#7c3aed');
  const [newProjCategoryId, setNewProjCategoryId] = useState('');
  const [creatingProj, setCreatingProj] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selectedProject = projects.find((p) => p.id === projectId) ?? null;
  const effectiveCategoryId = selectedProject ? (selectedProject.categoryId ?? '') : categoryId;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setError(null);
      setShowNewCat(false);
      setNewCatName('');
      setShowNewProj(false);
      setNewProjName('');
      setNewProjCategoryId(categories[0]?.id ?? '');
      if (editingTask) {
        setTitle(editingTask.title);
        setDescription(editingTask.description);
        setScheduledDate(editingTask.scheduledDate);
        if (editingTask.deadline) {
          const [dPart, tPart] = editingTask.deadline.split('T');
          setDeadlineDate(dPart || '');
          setDeadlineTime(tPart ? tPart.slice(0, 5) : '');
        } else {
          setDeadlineDate('');
          setDeadlineTime('');
        }
        setPriority(editingTask.priority);
        setCategoryId(editingTask.categoryId ?? '');
        setProjectId(editingTask.projectId ?? '');
        setEstimatedMinutes(editingTask.estimatedMinutes ? String(editingTask.estimatedMinutes) : '');
        setAutoRollover(editingTask.autoRollover);
        setImageId(editingTask.imageId);
        setImagePreviewUrl(editingTask.imageUrl);
      } else {
        formRef.current?.reset();
        setTitle('');
        setDescription('');
        setScheduledDate(defaultDate);
        setDeadlineDate('');
        setDeadlineTime('');
        setPriority('medium');
        setCategoryId(categories[0]?.id ?? '');
        setProjectId('');
        setEstimatedMinutes('');
        setAutoRollover(true);
        setImageId(null);
        setImagePreviewUrl(null);
      }
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [open, editingTask, defaultDate]);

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
      if (open) onClose();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanupLightDismiss();
    };
  }, [onClose, open]);

  const requestDismiss = () => {
    void closeDialogAnimated(dialogRef.current).then(() => onClose());
  };

  const handleImageFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploadingImage(true);
    try {
      const prepared = await prepareImageForUpload(file);
      const uploaded = await api.uploadImage(prepared);
      setImageId(uploaded.imageId);
      setImagePreviewUrl(uploaded.imageUrl);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload image.');
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleQuickCreateCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    setCreatingCat(true);
    setError(null);
    try {
      const res = await api.createCategory({
        name: trimmed,
        color: newCatColor,
        icon: 'folder',
      });
      onCategoryCreated(res.category);
      setCategoryId(res.category.id);
      setNewCatName('');
      setShowNewCat(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create category.');
    } finally {
      setCreatingCat(false);
    }
  };

  const handleProjectChange = (nextProjectId: string) => {
    setProjectId(nextProjectId);
    if (nextProjectId) {
      const matched = projects.find((p) => p.id === nextProjectId);
      if (matched?.categoryId) {
        setCategoryId(matched.categoryId);
      }
      setShowNewCat(false);
    }
  };

  const handleQuickCreateProject = async () => {
    const trimmed = newProjName.trim();
    const targetCategoryId = newProjCategoryId || categories[0]?.id || '';
    if (!trimmed || !targetCategoryId) {
      setError('Please enter a project name and select a category.');
      return;
    }
    setCreatingProj(true);
    setError(null);
    try {
      const res = await api.createProject({
        name: trimmed,
        color: newProjColor,
        categoryId: targetCategoryId,
      });
      onProjectCreated(res.project);
      setProjectId(res.project.id);
      setCategoryId(res.project.categoryId ?? targetCategoryId);
      setShowNewCat(false);
      setNewProjName('');
      setShowNewProj(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create project.');
    } finally {
      setCreatingProj(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Please enter a task title.');
      return;
    }

    let deadline: string | null = null;
    if (deadlineDate) {
      deadline = deadlineTime ? `${deadlineDate}T${deadlineTime}` : deadlineDate;
    }

    const parsedMinutes = estimatedMinutes.trim() ? Number(estimatedMinutes) : null;
    const validMinutes =
      parsedMinutes !== null && Number.isFinite(parsedMinutes) && parsedMinutes >= 1
        ? Math.min(1440, Math.round(parsedMinutes))
        : null;

    setSaving(true);
    try {
      if (editingTask) {
        const res = await api.updateTask(editingTask.id, {
          title: trimmedTitle,
          description: description.trim(),
          imageId,
          scheduledDate,
          deadline,
          priority,
          categoryId: effectiveCategoryId || null,
          projectId: projectId || null,
          estimatedMinutes: validMinutes,
          autoRollover,
        });
        await closeDialogAnimated(dialogRef.current);
        onSaved(res.task, true);
      } else {
        const res = await api.createTask({
          title: trimmedTitle,
          description: description.trim(),
          imageId,
          scheduledDate,
          deadline,
          priority,
          categoryId: effectiveCategoryId || null,
          projectId: projectId || null,
          estimatedMinutes: validMinutes,
          autoRollover,
        });
        await closeDialogAnimated(dialogRef.current);
        onSaved(res.task, false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save task.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="sheet-mobile"
      aria-labelledby={titleId}
      closedby="any"
    >
      <form ref={formRef} onSubmit={handleSubmit} noValidate>
        <div className="dialog-header">
          <h1 id={titleId} className="dialog-title">
            {editingTask ? 'Edit Task' : 'New Daily Task'}
          </h1>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="Close dialog"
            onClick={requestDismiss}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="dialog-body">
          {error ? (
            <div className="alert-banner alert-danger" role="alert">
              <span>{error}</span>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="task-title-input">
              Title <span aria-hidden="true">*</span>
            </label>
            <input
              id="task-title-input"
              name="title"
              type="text"
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Review weekly project milestones"
              maxLength={200}
              required
              autoFocus
            />
          </div>

          <div className="two-col">
            <div className="field">
              <label htmlFor="task-date-input">Scheduled Day</label>
              <input
                id="task-date-input"
                name="scheduledDate"
                type="date"
                className="input"
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="task-est-input">Estimated Minutes (Optional)</label>
              <input
                id="task-est-input"
                name="estimatedMinutes"
                type="number"
                min={1}
                max={1440}
                inputMode="numeric"
                className="input"
                value={estimatedMinutes}
                onChange={(e) => setEstimatedMinutes(e.target.value)}
                placeholder="e.g., 30"
              />
            </div>
          </div>

          <div className="two-col">
            <div className="field">
              <label htmlFor="task-deadline-date">Deadline Date (Optional)</label>
              <div style={{ display: 'flex', gap: '0.375rem' }}>
                <input
                  id="task-deadline-date"
                  name="deadlineDate"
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
              <label htmlFor="task-deadline-time">Deadline Time (Optional)</label>
              <input
                id="task-deadline-time"
                name="deadlineTime"
                type="time"
                className="input"
                value={deadlineTime}
                disabled={!deadlineDate}
                onChange={(e) => setDeadlineTime(e.target.value)}
              />
            </div>
          </div>

          <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
            <legend style={{ fontSize: '0.875rem', fontWeight: 600, marginBlockEnd: '0.5rem' }}>
              Priority
            </legend>
            <div className="chip-row">
              {PRIORITY_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className="filter-chip"
                  style={{
                    cursor: 'pointer',
                    backgroundColor: priority === opt.value ? 'var(--accent-soft)' : undefined,
                    borderColor: priority === opt.value ? 'var(--accent)' : undefined,
                    color: priority === opt.value ? 'var(--accent-text)' : undefined,
                  }}
                >
                  <input
                    type="radio"
                    name="priority"
                    value={opt.value}
                    checked={priority === opt.value}
                    onChange={() => setPriority(opt.value)}
                    style={{ margin: 0 }}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="task-project-select">Project (Optional)</label>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setNewProjCategoryId(effectiveCategoryId || categories[0]?.id || '');
                  setShowNewProj((prev) => !prev);
                }}
              >
                <Plus size={14} aria-hidden="true" />
                <span>{showNewProj ? 'Cancel' : 'New project'}</span>
              </button>
            </div>
            <select
              id="task-project-select"
              name="projectId"
              className="select"
              value={projectId}
              onChange={(e) => handleProjectChange(e.target.value)}
            >
              <option value="">No Project (Optional)</option>
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.category ? `${proj.name} (${proj.category.name})` : proj.name}
                </option>
              ))}
            </select>

            {showNewProj ? (
              <div className="card" style={{ padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.625rem', marginTop: '0.35rem' }}>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    className="input"
                    style={{ flex: '1 1 11rem', minBlockSize: 40 }}
                    placeholder="Project name"
                    value={newProjName}
                    onChange={(e) => setNewProjName(e.target.value)}
                    maxLength={60}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={creatingProj || !newProjName.trim() || categories.length === 0}
                    onClick={handleQuickCreateProject}
                  >
                    {creatingProj ? 'Adding…' : 'Add'}
                  </button>
                </div>
                <div className="field">
                  <label htmlFor="quick-proj-category" style={{ fontSize: '0.8125rem' }}>
                    Assigned Category <span aria-hidden="true">*</span>
                  </label>
                  <select
                    id="quick-proj-category"
                    className="select"
                    style={{ minBlockSize: 40 }}
                    value={newProjCategoryId}
                    onChange={(e) => setNewProjCategoryId(e.target.value)}
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="swatch-grid">
                  {QUICK_CATEGORY_COLORS.map((hex) => (
                    <button
                      key={`proj-${hex}`}
                      type="button"
                      className="swatch-btn"
                      style={{ backgroundColor: hex, inlineSize: 28, blockSize: 28 }}
                      aria-label={`Select project color ${hex}`}
                      aria-pressed={newProjColor === hex}
                      onClick={() => setNewProjColor(hex)}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          <div className="field">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label htmlFor="task-category-select">Category</label>
              {!selectedProject ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowNewCat((prev) => !prev)}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{showNewCat ? 'Cancel' : 'New category'}</span>
                </button>
              ) : null}
            </div>
            {selectedProject ? (
              <span id="task-category-locked-hint" className="field-hint">
                Auto-selected from project &ldquo;{selectedProject.name}&rdquo;
              </span>
            ) : null}
            <select
              id="task-category-select"
              name="categoryId"
              className="select"
              value={effectiveCategoryId}
              disabled={Boolean(selectedProject)}
              aria-describedby={selectedProject ? 'task-category-locked-hint' : undefined}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              <option value="">General (Uncategorized)</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>

            {showNewCat && !selectedProject ? (
              <div className="card" style={{ padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.625rem', marginTop: '0.35rem' }}>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    className="input"
                    style={{ flex: '1 1 11rem', minBlockSize: 40 }}
                    placeholder="Category name"
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    maxLength={40}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={creatingCat || !newCatName.trim()}
                    onClick={handleQuickCreateCategory}
                  >
                    {creatingCat ? 'Adding…' : 'Add'}
                  </button>
                </div>
                <div className="swatch-grid">
                  {QUICK_CATEGORY_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className="swatch-btn"
                      style={{ backgroundColor: hex, inlineSize: 28, blockSize: 28 }}
                      aria-label={`Select color ${hex}`}
                      aria-pressed={newCatColor === hex}
                      onClick={() => setNewCatColor(hex)}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="task-desc-input">Description (Optional)</label>
            <textarea
              id="task-desc-input"
              name="description"
              className="textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Context, checklist notes, links, or deliverables…"
              maxLength={4000}
            />
          </div>

          <div className="field">
            <label htmlFor="task-image-input">Attachment Image (Optional)</label>
            <input
              ref={fileInputRef}
              id="task-image-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="visually-hidden"
              onChange={handleImageFile}
            />
            {imagePreviewUrl ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                {resolvedPreviewUrl ? (
                  <img
                    src={resolvedPreviewUrl}
                    alt="Task attachment preview"
                    style={{
                      inlineSize: 120,
                      blockSize: 80,
                      objectFit: 'cover',
                      borderRadius: 10,
                      border: '1px solid var(--border-subtle)',
                    }}
                  />
                ) : (
                  <span className="badge badge-neutral">Image attached (available online)</span>
                )}
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingImage}
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setImageId(null);
                      setImagePreviewUrl(null);
                    }}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="dropzone"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingImage}
              >
                <ImagePlus size={22} aria-hidden="true" />
                <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>
                  {uploadingImage ? 'Compressing & uploading…' : 'Tap to attach or take a photo'}
                </span>
                <span className="field-hint">PNG, JPEG, WebP or GIF (auto-optimized)</span>
              </button>
            )}
          </div>

          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={autoRollover}
              onChange={(e) => setAutoRollover(e.target.checked)}
            />
            <span>Automatically recreate for next day if left pending</span>
          </label>
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" onClick={requestDismiss}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || uploadingImage}>
            {saving ? 'Saving…' : editingTask ? 'Save Changes' : 'Create Task'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
