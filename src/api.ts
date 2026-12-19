import type {
  AdminAiSettings,
  AdminInvite,
  AdminOverview,
  AdminUser,
  AiProvider,
  AnalyticsPeriod,
  AnalyticsReport,
  AuthStatus,
  CalendarMonthResponse,
  Category,
  DayTasksResponse,
  ImportBackupResult,
  InviteValidation,
  Priority,
  Project,
  Quote,
  RestoreDbResult,
  Task,
  UserAccount,
} from './types';
import { todayPlainDateString } from './utils/dates';
import {
  clearAllOfflineData,
  deleteCategoryFromIdb,
  deleteProjectFromIdb,
  deleteTaskFromIdb,
  getAllCategoriesFromIdb,
  getAllProjectsFromIdb,
  getAllTasksFromIdb,
  getCachedAnalyticsFromIdb,
  getCachedQuotesFromIdb,
  getMeta,
  getOutboxOps,
  getTaskFromIdb,
  putAnalyticsInIdb,
  putCategoryInIdb,
  putOfflineImage,
  putProjectInIdb,
  putTaskInIdb,
  putTasksInIdb,
  setCachedQuotesInIdb,
  setMeta,
  updateCachedQuoteInIdb,
  type CachedAuthRecord,
} from './offline/db';
import {
  buildOfflineAnalyticsReport,
  buildOfflineCalendarMonth,
  buildOfflineDayResponse,
  enrichCategoryCounts,
  enrichProjectCounts,
} from './offline/localCompute';
import {
  enqueueMutation,
  isNetworkError,
  refreshSyncMetadata,
  setSyncUnauthorizedHandler,
  syncNow,
} from './offline/sync';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: () => void) {
  unauthorizedHandler = handler;
  setSyncUnauthorizedHandler(handler);
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    headers.set('X-Client-Date', todayPlainDateString());
    headers.set('X-Client-Tz', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  } catch {
    // Fallback if Temporal not yet loaded
  }

  const response = await fetch(url, {
    ...options,
    credentials: 'include',
    headers,
  });

  if (response.status === 401 && !url.startsWith('/api/auth/')) {
    unauthorizedHandler?.();
  }

  let data: Record<string, unknown> = {};
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const message = typeof data.error === 'string' ? data.error : `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }

  return data as T;
}

async function hasPendingOutbox(): Promise<boolean> {
  const ops = await getOutboxOps();
  return ops.length > 0;
}

function isOnlineAndSynced(pending: boolean): boolean {
  return (typeof navigator === 'undefined' || navigator.onLine) && !pending;
}

async function persistAuthenticatedUser(status: AuthStatus): Promise<void> {
  if (!status.authenticated || !status.user) {
    await clearAllOfflineData();
    return;
  }
  const previous = await getMeta<CachedAuthRecord>('auth');
  if (previous?.user && previous.user.id !== status.user.id) {
    await clearAllOfflineData();
  }
  await setMeta<CachedAuthRecord>('auth', {
    ...status,
    cachedAt: new Date().toISOString(),
  });
}

function requireOnline(actionDescription: string) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new ApiError(`Connect to the internet to ${actionDescription}.`, 0);
  }
}

export const api = {
  getAuthStatus: async (): Promise<AuthStatus> => {
    try {
      const status = await request<AuthStatus>('/api/auth/status');
      await persistAuthenticatedUser(status);
      return status;
    } catch (err) {
      if (isNetworkError(err)) {
        const cached = await getMeta<CachedAuthRecord>('auth');
        if (cached?.authenticated && cached.user) {
          return cached;
        }
      }
      throw err;
    }
  },

  setupSuperAdmin: async (email: string, password: string, displayName = '') => {
    requireOnline('create the Super Admin account');
    const res = await request<{ user: UserAccount }>('/api/auth/setup-super-admin', {
      method: 'POST',
      body: JSON.stringify({ email, password, displayName }),
    });
    await persistAuthenticatedUser({
      initialized: true,
      hasSuperAdmin: true,
      userCount: 1,
      authenticated: true,
      user: res.user,
    });
    return res;
  },

  validateInvite: async (token: string): Promise<InviteValidation> => {
    requireOnline('verify this invitation');
    return request<InviteValidation>(`/api/auth/invite/${encodeURIComponent(token)}`);
  },

  signupWithInvite: async (payload: {
    token: string;
    email: string;
    password: string;
    displayName?: string;
  }) => {
    requireOnline('complete your account signup');
    const res = await request<{ user: UserAccount }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    await persistAuthenticatedUser({
      initialized: true,
      hasSuperAdmin: true,
      userCount: 1,
      authenticated: true,
      user: res.user,
    });
    return res;
  },

  login: async (email: string, password: string) => {
    requireOnline('sign in');
    const res = await request<{ user: UserAccount }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    await persistAuthenticatedUser({
      initialized: true,
      hasSuperAdmin: true,
      userCount: 1,
      authenticated: true,
      user: res.user,
    });
    return res;
  },

  updateProfile: async (payload: { displayName?: string; avatarImageId?: string | null }) => {
    requireOnline('update your profile');
    const res = await request<{ user: UserAccount }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const currentAuth = await getMeta<CachedAuthRecord>('auth');
    if (currentAuth) {
      await setMeta<CachedAuthRecord>('auth', {
        ...currentAuth,
        user: res.user,
        cachedAt: new Date().toISOString(),
      });
    }
    return res;
  },

  logout: async () => {
    try {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        return await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
      }
      return { ok: true };
    } finally {
      await clearAllOfflineData();
      await refreshSyncMetadata();
    }
  },

  logoutAll: async () => {
    requireOnline('lock all devices');
    const res = await request<{ ok: boolean }>('/api/auth/logout-all', { method: 'POST' });
    await clearAllOfflineData();
    await refreshSyncMetadata();
    return res;
  },

  changePassword: (currentPassword: string, newPassword: string) => {
    requireOnline('update your password');
    return request<{ ok: boolean }>('/api/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  changeEmail: async (currentPassword: string, newEmail: string) => {
    requireOnline('update your email address');
    const res = await request<{ user: UserAccount }>('/api/auth/email', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newEmail }),
    });
    const currentAuth = await getMeta<CachedAuthRecord>('auth');
    if (currentAuth) {
      await setMeta<CachedAuthRecord>('auth', {
        ...currentAuth,
        user: res.user,
        cachedAt: new Date().toISOString(),
      });
    }
    return res;
  },

  // --- Super Admin Endpoints ---
  getAdminOverview: () => {
    requireOnline('load admin overview');
    return request<AdminOverview>('/api/admin/overview');
  },
  getAdminUsers: () => {
    requireOnline('load user accounts');
    return request<{ users: AdminUser[] }>('/api/admin/users');
  },
  updateAdminUser: (
    id: number,
    payload: { displayName?: string; email?: string; isActive?: boolean },
  ) => {
    requireOnline('update user account');
    return request<{ user: AdminUser }>(`/api/admin/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  resetAdminUserPassword: (id: number, newPassword: string) => {
    requireOnline('reset user password');
    return request<{ ok: boolean }>(`/api/admin/users/${id}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    });
  },
  revokeAdminUserSessions: (id: number) => {
    requireOnline('revoke user sessions');
    return request<{ ok: boolean }>(`/api/admin/users/${id}/revoke-sessions`, {
      method: 'POST',
    });
  },
  deleteAdminUser: (id: number) => {
    requireOnline('delete user account');
    return request<{ ok: boolean }>(`/api/admin/users/${id}`, {
      method: 'DELETE',
    });
  },
  getAdminInvites: () => {
    requireOnline('load invitations');
    return request<{ invites: AdminInvite[] }>('/api/admin/invites');
  },
  createAdminInvite: (payload: {
    email?: string;
    note?: string;
    maxUses?: number;
    expiresInDays?: number;
  }) => {
    requireOnline('create an invitation');
    return request<{ invite: AdminInvite }>('/api/admin/invites', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  revokeAdminInvite: (id: string) => {
    requireOnline('revoke invitation');
    return request<{ ok: boolean }>(`/api/admin/invites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  downloadSqliteBackup: async () => {
    requireOnline('download a database backup');
    const res = await fetch('/api/admin/db/backup', { credentials: 'include' });
    if (res.status === 401) {
      unauthorizedHandler?.();
      throw new ApiError('Authentication required.', 401);
    }
    if (!res.ok) {
      throw new ApiError('Failed to download SQLite backup.', res.status);
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : `mytasks-db-${new Date().toISOString().slice(0, 10)}.db`;
    const blob = await res.blob();
    return { blob, filename };
  },
  restoreSqliteBackup: (file: File) => {
    requireOnline('restore a SQLite database');
    const formData = new FormData();
    formData.append('file', file);
    return request<RestoreDbResult>('/api/admin/db/restore', {
      method: 'POST',
      body: formData,
    });
  },
  syncAdminDbToS3: () => {
    requireOnline('sync database snapshot to S3');
    return request<{ ok: boolean; uploaded: boolean; key: string | null; reason?: string }>(
      '/api/admin/db/sync-s3',
      { method: 'POST' },
    );
  },
  restoreAdminDbFromS3: () => {
    requireOnline('restore database snapshot from S3');
    return request<RestoreDbResult & { ok: boolean }>('/api/admin/db/restore-s3', {
      method: 'POST',
    });
  },
  getAdminAiSettings: () => {
    requireOnline('load AI provider settings');
    return request<{ settings: AdminAiSettings }>('/api/admin/ai-settings');
  },
  updateAdminAiSettings: (payload: {
    provider?: AiProvider | '';
    model?: string;
    apiKey?: string;
    clearApiKey?: boolean;
  }) => {
    requireOnline('update AI provider settings');
    return request<{ settings: AdminAiSettings }>('/api/admin/ai-settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
  getAdminQuotes: () => {
    requireOnline('load quotes');
    return request<{ quotes: Quote[]; aiConfigured: boolean }>('/api/admin/quotes');
  },
  createAdminQuote: (payload: {
    text: string;
    author?: string;
    meaning?: string;
    isActive?: boolean;
    generateAiMeaning?: boolean;
  }) => {
    requireOnline('create quote');
    return request<{ quote: Quote; aiWarning: string | null }>('/api/admin/quotes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateAdminQuote: (
    id: string,
    payload: { text?: string; author?: string; meaning?: string; isActive?: boolean },
  ) => {
    requireOnline('update quote');
    return request<{ quote: Quote }>(`/api/admin/quotes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  generateAdminQuoteMeaning: (id: string) => {
    requireOnline('generate AI quote meaning');
    return request<{ quote: Quote }>(`/api/admin/quotes/${encodeURIComponent(id)}/generate-meaning`, {
      method: 'POST',
    });
  },
  deleteAdminQuote: (id: string) => {
    requireOnline('delete quote');
    return request<{ ok: boolean }>(`/api/admin/quotes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  // --- Motivational Quotes ---
  getRandomQuote: async (
    excludeId?: string | null,
  ): Promise<{ quote: Quote | null; aiConfigured: boolean }> => {
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const query = excludeId ? `?excludeId=${encodeURIComponent(excludeId)}` : '';
        const res = await request<{ quote: Quote | null; aiConfigured: boolean }>(
          `/api/quotes/random${query}`,
        );
        if (res.quote) {
          await updateCachedQuoteInIdb(res.quote);
        }
        await setMeta('aiConfigured', res.aiConfigured);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [cached, aiConfigured] = await Promise.all([
      getCachedQuotesFromIdb(),
      getMeta<boolean>('aiConfigured'),
    ]);
    const active = cached.filter((q) => q.isActive);
    if (active.length === 0) return { quote: null, aiConfigured: Boolean(aiConfigured) };
    const pool = excludeId && active.length > 1 ? active.filter((q) => q.id !== excludeId) : active;
    const picked = pool[Math.floor(Math.random() * pool.length)] ?? active[0] ?? null;
    return { quote: picked, aiConfigured: Boolean(aiConfigured) };
  },

  getQuotes: async (): Promise<{ quotes: Quote[]; aiConfigured: boolean }> => {
    if (typeof navigator === 'undefined' || navigator.onLine) {
      try {
        const res = await request<{ quotes: Quote[]; aiConfigured: boolean }>('/api/quotes');
        await setCachedQuotesInIdb(res.quotes, res.aiConfigured);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }
    const [quotes, aiConfigured] = await Promise.all([
      getCachedQuotesFromIdb(),
      getMeta<boolean>('aiConfigured'),
    ]);
    return { quotes: quotes.filter((q) => q.isActive), aiConfigured: Boolean(aiConfigured) };
  },

  explainQuote: async (id: string): Promise<{ quote: Quote; cached: boolean }> => {
    requireOnline('generate an AI explanation');
    const res = await request<{ quote: Quote; cached: boolean }>(
      `/api/quotes/${encodeURIComponent(id)}/explain`,
      { method: 'POST' },
    );
    await updateCachedQuoteInIdb(res.quote);
    return res;
  },

  // --- Categories ---
  getCategories: async (): Promise<{ categories: Category[] }> => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ categories: Category[] }>('/api/categories');
        for (const cat of res.categories) {
          await putCategoryInIdb(cat);
        }
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }
    const [categories, tasks] = await Promise.all([
      getAllCategoriesFromIdb(),
      getAllTasksFromIdb(),
    ]);
    return { categories: enrichCategoryCounts(categories, tasks) };
  },

  createCategory: async (payload: { name: string; color: string; icon: string }) => {
    const id = crypto.randomUUID();
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ category: Category }>('/api/categories', {
          method: 'POST',
          body: JSON.stringify({ id, ...payload }),
        });
        await putCategoryInIdb(res.category);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const existing = await getAllCategoriesFromIdb();
    const trimmedName = payload.name.trim();
    if (existing.some((c) => c.name.toLowerCase() === trimmedName.toLowerCase())) {
      throw new ApiError(`Category "${trimmedName}" already exists.`, 409);
    }
    const maxOrder = existing.reduce((acc, c) => Math.max(acc, c.sortOrder ?? 0), 0);
    const category: Category = {
      id,
      name: trimmedName,
      color: payload.color,
      icon: payload.icon,
      sortOrder: maxOrder + 1,
      totalCount: 0,
      pendingCount: 0,
    };
    await putCategoryInIdb(category);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'createCategory',
      payload: { id, name: trimmedName, color: payload.color, icon: payload.icon },
    });
    return { category };
  },

  updateCategory: async (id: string, payload: { name?: string; color?: string; icon?: string }) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ category: Category }>(
          `/api/categories/${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify(payload),
          },
        );
        await putCategoryInIdb(res.category);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const allCats = await getAllCategoriesFromIdb();
    const existing = allCats.find((c) => c.id === id);
    if (!existing) throw new ApiError('Category not found.', 404);
    const updated: Category = {
      ...existing,
      name: payload.name?.trim() || existing.name,
      color: payload.color ?? existing.color,
      icon: payload.icon ?? existing.icon,
    };
    await putCategoryInIdb(updated);

    const tasks = await getAllTasksFromIdb();
    const affectedTasks = tasks
      .filter((t) => t.categoryId === id)
      .map((t) => ({
        ...t,
        category: { id: updated.id, name: updated.name, color: updated.color, icon: updated.icon },
      }));
    await putTasksInIdb(affectedTasks);

    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'updateCategory',
      categoryId: id,
      payload,
    });
    return { category: updated };
  },

  deleteCategory: async (id: string, reassignTo?: string | null) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const query = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : '';
        const res = await request<{ ok: boolean }>(
          `/api/categories/${encodeURIComponent(id)}${query}`,
          { method: 'DELETE' },
        );
        await deleteCategoryFromIdb(id);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [allCats, allProjects, allTasks] = await Promise.all([
      getAllCategoriesFromIdb(),
      getAllProjectsFromIdb(),
      getAllTasksFromIdb(),
    ]);
    const targetCat = reassignTo ? allCats.find((c) => c.id === reassignTo) ?? null : null;
    const attachedProjects = allProjects.filter((p) => p.categoryId === id);
    if (attachedProjects.length > 0 && !targetCat) {
      throw new ApiError(
        'Please choose a replacement category for projects assigned to this category.',
        400,
      );
    }

    for (const proj of attachedProjects) {
      if (targetCat) {
        await putProjectInIdb({
          ...proj,
          categoryId: targetCat.id,
          category: {
            id: targetCat.id,
            name: targetCat.name,
            color: targetCat.color,
            icon: targetCat.icon,
          },
        });
      }
    }
    await putTasksInIdb(
      allTasks
        .filter((t) => t.categoryId === id)
        .map((t) => ({
          ...t,
          categoryId: targetCat?.id ?? null,
          category: targetCat
            ? { id: targetCat.id, name: targetCat.name, color: targetCat.color, icon: targetCat.icon }
            : null,
        })),
    );
    await deleteCategoryFromIdb(id);

    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'deleteCategory',
      categoryId: id,
      reassignTo: targetCat?.id ?? null,
    });
    return { ok: true };
  },

  // --- Projects ---
  getProjects: async (): Promise<{ projects: Project[] }> => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ projects: Project[] }>('/api/projects');
        for (const proj of res.projects) {
          await putProjectInIdb(proj);
        }
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }
    const [projects, tasks] = await Promise.all([
      getAllProjectsFromIdb(),
      getAllTasksFromIdb(),
    ]);
    return { projects: enrichProjectCounts(projects, tasks) };
  },

  createProject: async (payload: {
    name: string;
    color: string;
    categoryId: string;
    description?: string;
  }) => {
    const id = crypto.randomUUID();
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ project: Project }>('/api/projects', {
          method: 'POST',
          body: JSON.stringify({ id, ...payload }),
        });
        await putProjectInIdb(res.project);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [allProjects, allCats] = await Promise.all([
      getAllProjectsFromIdb(),
      getAllCategoriesFromIdb(),
    ]);
    const trimmedName = payload.name.trim();
    if (allProjects.some((p) => p.name.toLowerCase() === trimmedName.toLowerCase())) {
      throw new ApiError(`Project "${trimmedName}" already exists.`, 409);
    }
    const cat = allCats.find((c) => c.id === payload.categoryId);
    if (!cat) throw new ApiError('Selected category was not found.', 400);
    const maxOrder = allProjects.reduce((acc, p) => Math.max(acc, p.sortOrder ?? 0), 0);

    const project: Project = {
      id,
      name: trimmedName,
      color: payload.color,
      description: payload.description?.trim() ?? '',
      categoryId: cat.id,
      category: { id: cat.id, name: cat.name, color: cat.color, icon: cat.icon },
      sortOrder: maxOrder + 1,
      totalCount: 0,
      pendingCount: 0,
    };
    await putProjectInIdb(project);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'createProject',
      payload: {
        id,
        name: trimmedName,
        color: payload.color,
        categoryId: cat.id,
        description: project.description,
      },
    });
    return { project };
  },

  updateProject: async (
    id: string,
    payload: { name?: string; color?: string; categoryId?: string; description?: string },
  ) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ project: Project }>(
          `/api/projects/${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify(payload),
          },
        );
        await putProjectInIdb(res.project);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [allProjects, allCats, allTasks] = await Promise.all([
      getAllProjectsFromIdb(),
      getAllCategoriesFromIdb(),
      getAllTasksFromIdb(),
    ]);
    const existing = allProjects.find((p) => p.id === id);
    if (!existing) throw new ApiError('Project not found.', 404);
    const nextCatId = payload.categoryId ?? existing.categoryId;
    const nextCat = nextCatId ? allCats.find((c) => c.id === nextCatId) ?? null : null;

    const updated: Project = {
      ...existing,
      name: payload.name?.trim() || existing.name,
      color: payload.color ?? existing.color,
      description:
        payload.description !== undefined ? payload.description.trim() : existing.description,
      categoryId: nextCat?.id ?? existing.categoryId,
      category: nextCat
        ? { id: nextCat.id, name: nextCat.name, color: nextCat.color, icon: nextCat.icon }
        : existing.category,
    };
    await putProjectInIdb(updated);

    await putTasksInIdb(
      allTasks
        .filter((t) => t.projectId === id)
        .map((t) => ({
          ...t,
          categoryId: updated.categoryId,
          category: updated.category,
          project: { id: updated.id, name: updated.name, color: updated.color },
        })),
    );

    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'updateProject',
      projectId: id,
      payload,
    });
    return { project: updated };
  },

  deleteProject: async (id: string, reassignTo?: string | null) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const query = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : '';
        const res = await request<{ ok: boolean }>(
          `/api/projects/${encodeURIComponent(id)}${query}`,
          { method: 'DELETE' },
        );
        await deleteProjectFromIdb(id);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [allProjects, allTasks] = await Promise.all([
      getAllProjectsFromIdb(),
      getAllTasksFromIdb(),
    ]);
    const target = reassignTo ? allProjects.find((p) => p.id === reassignTo) ?? null : null;
    await putTasksInIdb(
      allTasks
        .filter((t) => t.projectId === id)
        .map((t) => ({
          ...t,
          projectId: target?.id ?? null,
          project: target ? { id: target.id, name: target.name, color: target.color } : null,
          categoryId: target ? target.categoryId : t.categoryId,
          category: target ? target.category : t.category,
        })),
    );
    await deleteProjectFromIdb(id);

    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'deleteProject',
      projectId: id,
      reassignTo: target?.id ?? null,
    });
    return { ok: true };
  },

  // --- Images ---
  uploadImage: async (file: File) => {
    const imageId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    await putOfflineImage({
      id: imageId,
      blob: file,
      mimeType: file.type,
      filename: file.name || 'attachment.webp',
      uploaded: false,
      createdAt: nowIso,
    });

    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const formData = new FormData();
        formData.append('id', imageId);
        formData.append('file', file);
        const res = await request<{
          imageId: string;
          imageUrl: string;
          mimeType: string;
          sizeBytes: number;
        }>('/api/images', { method: 'POST', body: formData });
        await putOfflineImage({
          id: res.imageId,
          blob: file,
          mimeType: file.type,
          filename: file.name || 'attachment.webp',
          uploaded: true,
          createdAt: nowIso,
        });
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: nowIso,
      type: 'uploadImage',
      imageId,
    });

    return {
      imageId,
      imageUrl: `/api/images/${imageId}`,
      mimeType: file.type,
      sizeBytes: file.size,
    };
  },

  // --- Tasks ---
  getTasksForDate: async (date: string): Promise<DayTasksResponse> => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<DayTasksResponse>(`/api/tasks?date=${encodeURIComponent(date)}`);
        await putTasksInIdb(res.tasks);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }
    const allTasks = await getAllTasksFromIdb();
    return buildOfflineDayResponse(allTasks, date, todayPlainDateString());
  },

  createTask: async (payload: {
    title: string;
    description: string;
    imageId: string | null;
    scheduledDate: string;
    deadline: string | null;
    priority: Priority;
    categoryId: string | null;
    projectId: string | null;
    estimatedMinutes: number | null;
    autoRollover: boolean;
  }) => {
    const id = crypto.randomUUID();
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ task: Task }>('/api/tasks', {
          method: 'POST',
          body: JSON.stringify({ id, ...payload }),
        });
        await putTaskInIdb(res.task);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [cats, projects] = await Promise.all([
      getAllCategoriesFromIdb(),
      getAllProjectsFromIdb(),
    ]);
    const proj = payload.projectId ? projects.find((p) => p.id === payload.projectId) ?? null : null;
    const effectiveCategoryId = proj ? proj.categoryId : payload.categoryId;
    const cat = effectiveCategoryId
      ? cats.find((c) => c.id === effectiveCategoryId) ?? null
      : null;

    const nowIso = new Date().toISOString();
    const task: Task = {
      id,
      title: payload.title.trim(),
      description: payload.description.trim(),
      imageId: payload.imageId,
      imageUrl: payload.imageId ? `/api/images/${payload.imageId}` : null,
      completionImageId: null,
      completionImageUrl: null,
      scheduledDate: payload.scheduledDate,
      deadline: payload.deadline,
      priority: payload.priority,
      categoryId: effectiveCategoryId ?? null,
      category: cat ? { id: cat.id, name: cat.name, color: cat.color, icon: cat.icon } : null,
      projectId: proj?.id ?? null,
      project: proj ? { id: proj.id, name: proj.name, color: proj.color } : null,
      estimatedMinutes: payload.estimatedMinutes,
      autoRollover: payload.autoRollover,
      status: 'pending',
      completedAt: null,
      completionNote: '',
      rootTaskId: id,
      originDate: payload.scheduledDate,
      carriedFromTaskId: null,
      carriedToTaskId: null,
      sortOrder: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await putTaskInIdb(task);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: nowIso,
      type: 'createTask',
      payload: { id, ...payload },
    });
    return { task };
  },

  updateTask: async (
    id: string,
    payload: Partial<{
      title: string;
      description: string;
      imageId: string | null;
      completionImageId: string | null;
      scheduledDate: string;
      deadline: string | null;
      priority: Priority;
      categoryId: string | null;
      projectId: string | null;
      estimatedMinutes: number | null;
      autoRollover: boolean;
      completionNote: string;
    }>,
  ) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        await putTaskInIdb(res.task);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [existing, cats, projects] = await Promise.all([
      getTaskFromIdb(id),
      getAllCategoriesFromIdb(),
      getAllProjectsFromIdb(),
    ]);
    if (!existing) throw new ApiError('Task not found.', 404);

    const nextProjectId =
      payload.projectId !== undefined ? payload.projectId : existing.projectId;
    const proj = nextProjectId ? projects.find((p) => p.id === nextProjectId) ?? null : null;
    const nextCategoryId = proj
      ? proj.categoryId
      : payload.categoryId !== undefined
        ? payload.categoryId
        : existing.categoryId;
    const cat = nextCategoryId ? cats.find((c) => c.id === nextCategoryId) ?? null : null;
    const nextImageId = payload.imageId !== undefined ? payload.imageId : existing.imageId;
    const nextCompletionImageId =
      payload.completionImageId !== undefined
        ? payload.completionImageId
        : existing.completionImageId;

    const updated: Task = {
      ...existing,
      title: payload.title !== undefined ? payload.title.trim() : existing.title,
      description:
        payload.description !== undefined ? payload.description.trim() : existing.description,
      imageId: nextImageId,
      imageUrl: nextImageId ? `/api/images/${nextImageId}` : null,
      completionImageId: nextCompletionImageId,
      completionImageUrl: nextCompletionImageId
        ? `/api/images/${nextCompletionImageId}`
        : null,
      scheduledDate: payload.scheduledDate ?? existing.scheduledDate,
      deadline: payload.deadline !== undefined ? payload.deadline : existing.deadline,
      priority: payload.priority ?? existing.priority,
      projectId: proj?.id ?? null,
      project: proj ? { id: proj.id, name: proj.name, color: proj.color } : null,
      categoryId: nextCategoryId ?? null,
      category: cat ? { id: cat.id, name: cat.name, color: cat.color, icon: cat.icon } : null,
      estimatedMinutes:
        payload.estimatedMinutes !== undefined
          ? payload.estimatedMinutes
          : existing.estimatedMinutes,
      autoRollover: payload.autoRollover ?? existing.autoRollover,
      completionNote: payload.completionNote ?? existing.completionNote,
      updatedAt: new Date().toISOString(),
    };
    await putTaskInIdb(updated);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: updated.updatedAt,
      type: 'updateTask',
      taskId: id,
      payload,
    });
    return { task: updated };
  },

  completeTask: async (id: string, completionNote?: string, completionImageId?: string | null) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ task: Task; previousStatus: string }>(
          `/api/tasks/${encodeURIComponent(id)}/complete`,
          {
            method: 'POST',
            body: JSON.stringify({ completionNote, completionImageId }),
          },
        );
        await putTaskInIdb(res.task);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const existing = await getTaskFromIdb(id);
    if (!existing) throw new ApiError('Task not found.', 404);
    const nowIso = new Date().toISOString();
    const nextCompImg =
      completionImageId !== undefined ? completionImageId : existing.completionImageId;
    const updated: Task = {
      ...existing,
      status: 'completed',
      completedAt: existing.status === 'completed' && existing.completedAt ? existing.completedAt : nowIso,
      completionNote: completionNote !== undefined ? completionNote : existing.completionNote,
      completionImageId: nextCompImg,
      completionImageUrl: nextCompImg ? `/api/images/${nextCompImg}` : null,
      updatedAt: nowIso,
    };
    await putTaskInIdb(updated);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: nowIso,
      type: 'completeTask',
      taskId: id,
      completionNote,
      completionImageId,
    });
    return { task: updated, previousStatus: existing.status };
  },

  undoCompleteTask: async (id: string, clearNote = false) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ task: Task }>(
          `/api/tasks/${encodeURIComponent(id)}/undo-complete`,
          {
            method: 'POST',
            body: JSON.stringify({ clearNote }),
          },
        );
        await putTaskInIdb(res.task);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const existing = await getTaskFromIdb(id);
    if (!existing) throw new ApiError('Task not found.', 404);
    const nowIso = new Date().toISOString();
    const updated: Task = {
      ...existing,
      status: existing.carriedToTaskId ? 'rolled_over' : 'pending',
      completedAt: null,
      completionNote: clearNote ? '' : existing.completionNote,
      updatedAt: nowIso,
    };
    await putTaskInIdb(updated);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: nowIso,
      type: 'undoCompleteTask',
      taskId: id,
      clearNote,
    });
    return { task: updated };
  },

  rescheduleTask: async (
    id: string,
    payload: { scheduledDate: string; deadline: string | null },
  ) => {
    const newId = crypto.randomUUID();
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ task: Task; mode: string }>(
          `/api/tasks/${encodeURIComponent(id)}/reschedule`,
          {
            method: 'POST',
            body: JSON.stringify({ ...payload, newId }),
          },
        );
        await putTaskInIdb(res.task);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const existing = await getTaskFromIdb(id);
    if (!existing) throw new ApiError('Task not found.', 404);
    const nowIso = new Date().toISOString();

    if (existing.status === 'pending') {
      const moved: Task = {
        ...existing,
        scheduledDate: payload.scheduledDate,
        deadline: payload.deadline,
        updatedAt: nowIso,
      };
      await putTaskInIdb(moved);
      await enqueueMutation({
        id: crypto.randomUUID(),
        createdAt: nowIso,
        type: 'rescheduleTask',
        taskId: id,
        payload,
      });
      return { task: moved, mode: 'moved' };
    }

    const allTasks = await getAllTasksFromIdb();
    const rootId = existing.rootTaskId ?? existing.id;
    const activeDescendant = allTasks
      .filter((t) => t.rootTaskId === rootId && t.status === 'pending')
      .toSorted((a, b) => b.scheduledDate.localeCompare(a.scheduledDate))[0];

    if (activeDescendant) {
      const movedDesc: Task = {
        ...activeDescendant,
        scheduledDate: payload.scheduledDate,
        deadline: payload.deadline,
        updatedAt: nowIso,
      };
      await putTaskInIdb(movedDesc);
      await enqueueMutation({
        id: crypto.randomUUID(),
        createdAt: nowIso,
        type: 'rescheduleTask',
        taskId: id,
        payload,
      });
      return { task: movedDesc, mode: 'moved_active' };
    }

    const created: Task = {
      ...existing,
      id: newId,
      scheduledDate: payload.scheduledDate,
      deadline: payload.deadline,
      status: 'pending',
      completedAt: null,
      completionNote: '',
      completionImageId: null,
      completionImageUrl: null,
      rootTaskId: rootId,
      originDate: existing.originDate ?? existing.scheduledDate,
      carriedFromTaskId: existing.id,
      carriedToTaskId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    await putTaskInIdb(created);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: nowIso,
      type: 'rescheduleTask',
      taskId: id,
      payload: { ...payload, newId },
    });
    return { task: created, mode: 'created' };
  },

  deleteTask: async (id: string) => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const res = await request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        await deleteTaskFromIdb(id);
        return res;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    await deleteTaskFromIdb(id);
    await enqueueMutation({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      type: 'deleteTask',
      taskId: id,
    });
    return { ok: true };
  },

  getCalendarMonth: async (month: string): Promise<CalendarMonthResponse> => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        return await request<CalendarMonthResponse>(
          `/api/calendar?month=${encodeURIComponent(month)}`,
        );
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }
    const allTasks = await getAllTasksFromIdb();
    return buildOfflineCalendarMonth(allTasks, month, todayPlainDateString());
  },

  getAnalytics: async (period: AnalyticsPeriod): Promise<AnalyticsReport> => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        const report = await request<AnalyticsReport>(
          `/api/analytics?period=${encodeURIComponent(period)}`,
        );
        await putAnalyticsInIdb(period, report);
        return report;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    if (!pending) {
      const cached = await getCachedAnalyticsFromIdb(period);
      if (cached) return cached.report;
    }

    const [allTasks, categories, projects] = await Promise.all([
      getAllTasksFromIdb(),
      getAllCategoriesFromIdb(),
      getAllProjectsFromIdb(),
    ]);
    return buildOfflineAnalyticsReport(
      allTasks,
      categories,
      projects,
      period,
      todayPlainDateString(),
    );
  },

  exportBackup: async (): Promise<Record<string, unknown>> => {
    const pending = await hasPendingOutbox();
    if (isOnlineAndSynced(pending)) {
      try {
        return await request<Record<string, unknown>>('/api/export');
      } catch (err) {
        if (!isNetworkError(err)) throw err;
      }
    }

    const [categories, projects, tasks] = await Promise.all([
      getAllCategoriesFromIdb(),
      getAllProjectsFromIdb(),
      getAllTasksFromIdb(),
    ]);
    return {
      exportedAt: new Date().toISOString(),
      app: 'MyTasks',
      offlineSnapshot: true,
      categories,
      projects,
      tasks,
    };
  },

  importBackup: async (data: unknown, mode: 'merge' | 'replace' = 'merge') => {
    requireOnline('restore a JSON backup');
    return request<ImportBackupResult>('/api/import', {
      method: 'POST',
      body: JSON.stringify({ data, mode }),
    });
  },

  syncNow: () => syncNow({ pullSnapshot: true, notify: true }),
};
