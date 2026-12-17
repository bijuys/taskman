import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Briefcase, Check, Edit3, FolderKanban, Plus, Trash2, X } from 'lucide-react';
import { api, ApiError } from '../api';
import type { Category, Project } from '../types';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';

interface CategoriesViewProps {
  categories: Category[];
  projects: Project[];
  onRefresh: () => void;
  onNotify: (message: string) => void;
}

const COLOR_PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#059669',
  '#d97706',
  '#db2777',
  '#0891b2',
  '#dc2626',
  '#4f46e5',
  '#65a30d',
  '#475569',
];

export function CategoriesView({ categories, projects, onRefresh, onNotify }: CategoriesViewProps) {
  const [subTab, setSubTab] = useState<'categories' | 'projects'>('categories');

  // Category state
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLOR_PALETTE[0]);
  const [editing, setEditing] = useState<Category | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deletingCat, setDeletingCat] = useState<Category | null>(null);
  const [reassignCatTo, setReassignCatTo] = useState<string>('');
  const [deletingCatBusy, setDeletingCatBusy] = useState(false);

  // Project state
  const [projName, setProjName] = useState('');
  const [projDesc, setProjDesc] = useState('');
  const [projColor, setProjColor] = useState(COLOR_PALETTE[1]);
  const [projCategoryId, setProjCategoryId] = useState(() => categories[0]?.id ?? '');
  const [editingProj, setEditingProj] = useState<Project | null>(null);
  const [submittingProj, setSubmittingProj] = useState(false);

  const [deletingProj, setDeletingProj] = useState<Project | null>(null);
  const [reassignProjTo, setReassignProjTo] = useState<string>('');
  const [deletingProjBusy, setDeletingProjBusy] = useState(false);

  const catFormRef = useRef<HTMLFormElement>(null);
  const projFormRef = useRef<HTMLFormElement>(null);
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const deleteTitleId = useId();

  useEffect(() => {
    if (!projCategoryId && categories.length > 0) {
      setProjCategoryId(categories[0].id);
    }
  }, [categories, projCategoryId]);

  const deleteTarget = deletingCat
    ? { kind: 'category' as const, item: deletingCat }
    : deletingProj
      ? { kind: 'project' as const, item: deletingProj }
      : null;

  const attachedProjectsCount = deletingCat
    ? projects.filter((p) => p.categoryId === deletingCat.id).length
    : 0;
  const otherCategories = deletingCat
    ? categories.filter((c) => c.id !== deletingCat.id)
    : [];

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    if (deleteTarget && !dialog.open) {
      if (deletingCat) {
        const hasProjs = projects.some((p) => p.categoryId === deletingCat.id);
        const firstOther = categories.find((c) => c.id !== deletingCat.id)?.id ?? '';
        setReassignCatTo(hasProjs ? firstOther : '');
      } else {
        setReassignCatTo('');
      }
      setReassignProjTo('');
      dialog.showModal();
    } else if (!deleteTarget && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [Boolean(deleteTarget)]);

  useEffect(() => {
    const dialog = deleteDialogRef.current;
    if (!dialog) return;
    const clearTarget = () => {
      setDeletingCat(null);
      setDeletingProj(null);
    };
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogAnimated(dialog).then(clearTarget);
    };
    const cleanup = attachLightDismissFallback(dialog, () => {
      void closeDialogAnimated(dialog).then(clearTarget);
    });
    const handleClose = () => {
      dialog.returnValue = '';
      if (deleteTarget) clearTarget();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanup();
    };
  }, [Boolean(deleteTarget)]);

  const startEditCategory = (cat: Category) => {
    setEditing(cat);
    setName(cat.name);
    setColor(cat.color);
  };

  const resetCategoryForm = () => {
    setEditing(null);
    setName('');
    setColor(COLOR_PALETTE[0]);
    catFormRef.current?.reset();
  };

  const handleCategorySubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      if (editing) {
        await api.updateCategory(editing.id, { name: trimmed, color, icon: 'folder' });
        onNotify(`Updated category "${trimmed}".`);
      } else {
        await api.createCategory({ name: trimmed, color, icon: 'folder' });
        onNotify(`Created category "${trimmed}".`);
      }
      resetCategoryForm();
      onRefresh();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not save category.');
    } finally {
      setSubmitting(false);
    }
  };

  const startEditProject = (proj: Project) => {
    setEditingProj(proj);
    setProjName(proj.name);
    setProjDesc(proj.description ?? '');
    setProjColor(proj.color);
    setProjCategoryId(proj.categoryId ?? categories[0]?.id ?? '');
  };

  const resetProjectForm = () => {
    setEditingProj(null);
    setProjName('');
    setProjDesc('');
    setProjColor(COLOR_PALETTE[1]);
    projFormRef.current?.reset();
    setProjCategoryId(categories[0]?.id ?? '');
  };

  const handleProjectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = projName.trim();
    const targetCategoryId = projCategoryId || categories[0]?.id || '';
    if (!trimmed || !targetCategoryId) {
      onNotify('Please create a category first and assign one to this project.');
      return;
    }
    setSubmittingProj(true);
    try {
      if (editingProj) {
        await api.updateProject(editingProj.id, {
          name: trimmed,
          color: projColor,
          categoryId: targetCategoryId,
          description: projDesc.trim(),
        });
        onNotify(`Updated project "${trimmed}".`);
      } else {
        await api.createProject({
          name: trimmed,
          color: projColor,
          categoryId: targetCategoryId,
          description: projDesc.trim(),
        });
        onNotify(`Created project "${trimmed}".`);
      }
      resetProjectForm();
      onRefresh();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Could not save project.');
    } finally {
      setSubmittingProj(false);
    }
  };

  const confirmDelete = async () => {
    if (deletingCat) {
      setDeletingCatBusy(true);
      try {
        await api.deleteCategory(deletingCat.id, reassignCatTo || null);
        await closeDialogAnimated(deleteDialogRef.current);
        setDeletingCat(null);
        onRefresh();
        onNotify(`Deleted category "${deletingCat.name}".`);
      } catch (err) {
        onNotify(err instanceof ApiError ? err.message : 'Could not delete category.');
      } finally {
        setDeletingCatBusy(false);
      }
      return;
    }

    if (deletingProj) {
      setDeletingProjBusy(true);
      try {
        await api.deleteProject(deletingProj.id, reassignProjTo || null);
        await closeDialogAnimated(deleteDialogRef.current);
        setDeletingProj(null);
        onRefresh();
        onNotify(`Deleted project "${deletingProj.name}".`);
      } catch (err) {
        onNotify(err instanceof ApiError ? err.message : 'Could not delete project.');
      } finally {
        setDeletingProjBusy(false);
      }
    }
  };

  return (
    <>
      <section aria-labelledby="categories-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        <div className="page-header">
          <div>
            <h1 id="categories-heading" className="page-title">
              Categories &amp; Projects
            </h1>
            <p className="page-subtitle">
              Organize tasks by category and optionally group multi-step efforts under projects.
            </p>
          </div>

          <div className="segmented-tabs" role="tablist" aria-label="Manage categories or projects">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'categories'}
              className="segmented-tab"
              onClick={() => setSubTab('categories')}
            >
              Categories ({categories.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'projects'}
              className="segmented-tab"
              onClick={() => setSubTab('projects')}
            >
              Projects ({projects.length})
            </button>
          </div>
        </div>

        {subTab === 'categories' ? (
          <>
            <form
              ref={catFormRef}
              className="card"
              style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}
              onSubmit={handleCategorySubmit}
            >
              <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>
                {editing ? `Editing "${editing.name}"` : 'Create a New Category'}
              </h2>

              <div className="two-col" style={{ alignItems: 'end' }}>
                <div className="field">
                  <label htmlFor="cat-name-input">Category Name</label>
                  <input
                    id="cat-name-input"
                    type="text"
                    className="input"
                    placeholder="e.g., Fitness, Finance, Deep Work"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={40}
                    required
                  />
                </div>

                <div className="field">
                  <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>Color Accent</span>
                  <div className="swatch-grid">
                    {COLOR_PALETTE.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className="swatch-btn"
                        style={{ backgroundColor: hex }}
                        aria-label={`Color ${hex}`}
                        aria-pressed={color === hex}
                        onClick={() => setColor(hex)}
                      >
                        {color === hex ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : null}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button type="submit" className="btn btn-primary" disabled={submitting || !name.trim()}>
                  <Plus size={17} aria-hidden="true" />
                  <span>{submitting ? 'Saving…' : editing ? 'Save Category' : 'Add Category'}</span>
                </button>
                {editing ? (
                  <button type="button" className="btn btn-secondary" onClick={resetCategoryForm}>
                    <X size={16} aria-hidden="true" />
                    <span>Cancel Edit</span>
                  </button>
                ) : null}
              </div>
            </form>

            <div className="category-grid">
              {categories.map((cat) => (
                <article key={cat.id} className="card category-card">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', minInlineSize: 0 }}>
                      <span
                        className="cat-dot"
                        style={{ backgroundColor: cat.color, inlineSize: 16, blockSize: 16 }}
                        aria-hidden="true"
                      />
                      <h3 style={{ margin: 0, fontSize: '1.0625rem', overflowWrap: 'anywhere' }}>{cat.name}</h3>
                    </div>
                    <div style={{ display: 'flex', gap: '0.25rem' }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`Edit ${cat.name}`}
                        onClick={() => startEditCategory(cat)}
                      >
                        <Edit3 size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`Delete ${cat.name}`}
                        onClick={() => setDeletingCat(cat)}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span className="badge badge-neutral">
                      <FolderKanban size={12} aria-hidden="true" />
                      <span>{cat.totalCount ?? 0} total tasks</span>
                    </span>
                    <span className="badge badge-neutral">{cat.pendingCount ?? 0} active pending</span>
                  </div>
                </article>
              ))}
            </div>
          </>
        ) : (
          <>
            <form
              ref={projFormRef}
              className="card"
              style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}
              onSubmit={handleProjectSubmit}
            >
              <h2 style={{ margin: 0, fontSize: '1.0625rem' }}>
                {editingProj ? `Editing "${editingProj.name}"` : 'Create a New Project'}
              </h2>

              <div className="two-col" style={{ alignItems: 'end' }}>
                <div className="field">
                  <label htmlFor="proj-name-input">Project Name</label>
                  <input
                    id="proj-name-input"
                    type="text"
                    className="input"
                    placeholder="e.g., Website Redesign, Home Renovation"
                    value={projName}
                    onChange={(e) => setProjName(e.target.value)}
                    maxLength={60}
                    required
                  />
                </div>

                <div className="field">
                  <label htmlFor="proj-category-select">
                    Assigned Category <span aria-hidden="true">*</span>
                  </label>
                  <select
                    id="proj-category-select"
                    className="select"
                    value={projCategoryId}
                    onChange={(e) => setProjCategoryId(e.target.value)}
                    required
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="two-col" style={{ alignItems: 'end' }}>
                <div className="field">
                  <label htmlFor="proj-desc-input">Description (Optional)</label>
                  <input
                    id="proj-desc-input"
                    type="text"
                    className="input"
                    placeholder="Short scope or goal for this project…"
                    value={projDesc}
                    onChange={(e) => setProjDesc(e.target.value)}
                    maxLength={500}
                  />
                </div>

                <div className="field">
                  <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>Color Accent</span>
                  <div className="swatch-grid">
                    {COLOR_PALETTE.map((hex) => (
                      <button
                        key={`p-${hex}`}
                        type="button"
                        className="swatch-btn"
                        style={{ backgroundColor: hex }}
                        aria-label={`Project color ${hex}`}
                        aria-pressed={projColor === hex}
                        onClick={() => setProjColor(hex)}
                      >
                        {projColor === hex ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : null}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submittingProj || !projName.trim() || categories.length === 0}
                >
                  <Plus size={17} aria-hidden="true" />
                  <span>{submittingProj ? 'Saving…' : editingProj ? 'Save Project' : 'Add Project'}</span>
                </button>
                {editingProj ? (
                  <button type="button" className="btn btn-secondary" onClick={resetProjectForm}>
                    <X size={16} aria-hidden="true" />
                    <span>Cancel Edit</span>
                  </button>
                ) : null}
              </div>
            </form>

            {projects.length === 0 ? (
              <div className="card empty-state">
                <div className="empty-state-icon" aria-hidden="true">
                  <Briefcase size={26} />
                </div>
                <h3 style={{ margin: 0, fontSize: '1.0625rem' }}>No projects yet</h3>
                <p className="page-subtitle" style={{ margin: 0 }}>
                  Projects are optional — create one above or directly from the New Task dialog whenever you want to group related tasks.
                </p>
              </div>
            ) : (
              <div className="category-grid">
                {projects.map((proj) => (
                  <article key={proj.id} className="card category-card">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', minInlineSize: 0 }}>
                        <Briefcase size={17} style={{ color: proj.color, flexShrink: 0 }} aria-hidden="true" />
                        <h3 style={{ margin: 0, fontSize: '1.0625rem', overflowWrap: 'anywhere' }}>{proj.name}</h3>
                      </div>
                      <div style={{ display: 'flex', gap: '0.25rem' }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          aria-label={`Edit ${proj.name}`}
                          onClick={() => startEditProject(proj)}
                        >
                          <Edit3 size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          aria-label={`Delete ${proj.name}`}
                          onClick={() => setDeletingProj(proj)}
                        >
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {proj.description ? (
                      <p className="field-hint" style={{ margin: 0 }}>
                        {proj.description}
                      </p>
                    ) : null}

                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {proj.category ? (
                        <span className="badge badge-neutral">
                          <span className="cat-dot" style={{ backgroundColor: proj.category.color }} aria-hidden="true" />
                          <span>{proj.category.name}</span>
                        </span>
                      ) : null}
                      <span className="badge badge-neutral">
                        <FolderKanban size={12} aria-hidden="true" />
                        <span>{proj.totalCount ?? 0} total tasks</span>
                      </span>
                      <span className="badge badge-neutral">{proj.pendingCount ?? 0} active pending</span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      <dialog ref={deleteDialogRef} aria-labelledby={deleteTitleId} closedby="any">
        <div className="dialog-header">
          <h1 id={deleteTitleId} className="dialog-title">
            {deletingProj ? 'Delete project?' : 'Delete category?'}
          </h1>
        </div>
        <div className="dialog-body">
          <p style={{ margin: 0 }}>
            {deletingCat
              ? `Choose what happens to tasks currently assigned to "${deletingCat.name}":`
              : deletingProj
                ? `Choose what happens to tasks currently assigned to project "${deletingProj.name}":`
                : ''}
          </p>
          <div className="field">
            <label htmlFor="reassign-target-select">Reassign tasks to</label>
            {deletingCat ? (
              <select
                id="reassign-target-select"
                className="select"
                value={reassignCatTo}
                onChange={(e) => setReassignCatTo(e.target.value)}
              >
                {attachedProjectsCount === 0 ? (
                  <option value="">General (Uncategorized)</option>
                ) : null}
                {otherCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <select
                id="reassign-target-select"
                className="select"
                value={reassignProjTo}
                onChange={(e) => setReassignProjTo(e.target.value)}
              >
                <option value="">No Project</option>
                {projects
                  .filter((p) => p.id !== deletingProj?.id)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            )}
          </div>
        </div>
        <div className="dialog-footer">
          <button
            type="button"
            className="btn btn-secondary"
            autoFocus
            onClick={() =>
              void closeDialogAnimated(deleteDialogRef.current).then(() => {
                setDeletingCat(null);
                setDeletingProj(null);
              })
            }
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={
              deletingCatBusy ||
              deletingProjBusy ||
              (Boolean(deletingCat) && attachedProjectsCount > 0 && !reassignCatTo)
            }
            onClick={confirmDelete}
          >
            {deletingCatBusy || deletingProjBusy
              ? 'Deleting…'
              : deletingProj
                ? 'Delete Project'
                : 'Delete Category'}
          </button>
        </div>
      </dialog>
    </>
  );
}
