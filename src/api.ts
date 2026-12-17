import type {
  AnalyticsPeriod,
  AnalyticsReport,
  AuthStatus,
  CalendarMonthResponse,
  Category,
  DayTasksResponse,
  Priority,
  Project,
  Task,
} from './types';
import { todayPlainDateString } from './utils/dates';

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

export const api = {
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),
  setupAccount: (email: string, password: string) =>
    request<{ user: { email: string } }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  login: (email: string, password: string) =>
    request<{ user: { email: string } }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  logoutAll: () => request<{ ok: boolean }>('/api/auth/logout-all', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  changeEmail: (currentPassword: string, newEmail: string) =>
    request<{ user: { email: string } }>('/api/auth/email', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newEmail }),
    }),

  getCategories: () => request<{ categories: Category[] }>('/api/categories'),
  createCategory: (payload: { name: string; color: string; icon: string }) =>
    request<{ category: Category }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCategory: (id: string, payload: { name?: string; color?: string; icon?: string }) =>
    request<{ category: Category }>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteCategory: (id: string, reassignTo?: string | null) => {
    const query = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : '';
    return request<{ ok: boolean }>(`/api/categories/${encodeURIComponent(id)}${query}`, {
      method: 'DELETE',
    });
  },

  getProjects: () => request<{ projects: Project[] }>('/api/projects'),
  createProject: (payload: { name: string; color: string; categoryId: string; description?: string }) =>
    request<{ project: Project }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProject: (
    id: string,
    payload: { name?: string; color?: string; categoryId?: string; description?: string },
  ) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteProject: (id: string, reassignTo?: string | null) => {
    const query = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : '';
    return request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}${query}`, {
      method: 'DELETE',
    });
  },

  uploadImage: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return request<{ imageId: string; imageUrl: string; mimeType: string; sizeBytes: number }>(
      '/api/images',
      { method: 'POST', body: formData },
    );
  },

  getTasksForDate: (date: string) =>
    request<DayTasksResponse>(`/api/tasks?date=${encodeURIComponent(date)}`),
  createTask: (payload: {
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
  }) =>
    request<{ task: Task }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTask: (
    id: string,
    payload: Partial<{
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
      completionNote: string;
    }>,
  ) =>
    request<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  completeTask: (id: string, completionNote?: string) =>
    request<{ task: Task; previousStatus: string }>(
      `/api/tasks/${encodeURIComponent(id)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({ completionNote }),
      },
    ),
  undoCompleteTask: (id: string, clearNote = false) =>
    request<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}/undo-complete`, {
      method: 'POST',
      body: JSON.stringify({ clearNote }),
    }),
  rescheduleTask: (id: string, payload: { scheduledDate: string; deadline: string | null }) =>
    request<{ task: Task; mode: string }>(`/api/tasks/${encodeURIComponent(id)}/reschedule`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteTask: (id: string) =>
    request<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getCalendarMonth: (month: string) =>
    request<CalendarMonthResponse>(`/api/calendar?month=${encodeURIComponent(month)}`),
  getAnalytics: (period: AnalyticsPeriod) =>
    request<AnalyticsReport>(`/api/analytics?period=${encodeURIComponent(period)}`),
  exportBackup: () => request<Record<string, unknown>>('/api/export'),
};
