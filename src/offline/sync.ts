import { useSyncExternalStore } from 'react';
import { todayPlainDateString } from '../utils/dates';
import {
  addOutboxOp,
  clearAnalyticsCacheInIdb,
  deleteOfflineImage,
  deleteOutboxOp,
  getAllTasksFromIdb,
  getMeta,
  getOfflineImage,
  getOutboxOps,
  putOfflineImage,
  saveSnapshotToIdb,
  setMeta,
  type OutboxOp,
  type ServerSnapshot,
  type SyncErrorItem,
} from './db';

export interface SyncStatus {
  online: boolean;
  syncing: boolean;
  pendingCount: number;
  lastSyncAt: string | null;
  errors: SyncErrorItem[];
}

export type SyncListener = () => void;

const SYNC_CHANNEL_NAME = 'mytasks-sync';
const SYNC_LOCK_NAME = 'mytasks-sync-lock';
const SYNC_TAG = 'mytasks-sync';

let statusSnapshot: SyncStatus = {
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  syncing: false,
  pendingCount: 0,
  lastSyncAt: null,
  errors: [],
};

const listeners = new Set<SyncListener>();
const syncCompletedCallbacks = new Set<(info: { synced: number; fromBackground: boolean }) => void>();
let unauthorizedCallback: (() => void) | null = null;
let inMemorySyncLock: Promise<unknown> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let initialized = false;
let broadcastChannel: BroadcastChannel | null = null;

function emitStatus() {
  for (const listener of listeners) {
    listener();
  }
}

function updateStatus(partial: Partial<SyncStatus>) {
  statusSnapshot = { ...statusSnapshot, ...partial };
  emitStatus();
}

export function getSyncStatus(): SyncStatus {
  return statusSnapshot;
}

export function subscribeSyncStatus(listener: SyncListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
}

export function onSyncCompleted(
  cb: (info: { synced: number; fromBackground: boolean }) => void,
): () => void {
  syncCompletedCallbacks.add(cb);
  return () => {
    syncCompletedCallbacks.delete(cb);
  };
}

export function setSyncUnauthorizedHandler(handler: () => void) {
  unauthorizedCallback = handler;
}

export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof DOMException && err.name === 'NetworkError') return true;
  if (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    typeof (err as { status: unknown }).status === 'number'
  ) {
    const status = (err as { status: number }).status;
    return status === 502 || status === 503 || status === 504;
  }
  return false;
}

function buildApiHeaders(hasJsonBody: boolean): Headers {
  const headers = new Headers();
  if (hasJsonBody) {
    headers.set('Content-Type', 'application/json');
  }
  try {
    headers.set('X-Client-Date', todayPlainDateString());
    headers.set('X-Client-Tz', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  } catch {
    // Temporal may still be initializing
  }
  return headers;
}

async function runWithSyncLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(SYNC_LOCK_NAME, fn);
  }
  while (inMemorySyncLock) {
    await inMemorySyncLock.catch(() => {});
  }
  const p = fn();
  inMemorySyncLock = p;
  try {
    return await p;
  } finally {
    inMemorySyncLock = null;
  }
}

export async function refreshSyncMetadata(): Promise<void> {
  const [ops, lastSyncAt, errors] = await Promise.all([
    getOutboxOps(),
    getMeta<string>('lastSyncAt'),
    getMeta<SyncErrorItem[]>('syncErrors'),
  ]);
  updateStatus({
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    pendingCount: ops.length,
    lastSyncAt,
    errors: errors ?? [],
  });
}

export async function clearSyncErrors(): Promise<void> {
  await setMeta('syncErrors', []);
  updateStatus({ errors: [] });
}

async function registerBackgroundSync(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const syncReg = reg as ServiceWorkerRegistration & {
      sync?: { register(tag: string): Promise<void> };
    };
    if (syncReg.sync) {
      await syncReg.sync.register(SYNC_TAG);
    }
  } catch {
    // Background Sync API is optional (unsupported in iOS Safari / Firefox)
  }
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void syncNow({ pullSnapshot: true, notify: true });
    }
  }, 15_000);
}

async function appendSyncError(opType: string, message: string): Promise<void> {
  const current = (await getMeta<SyncErrorItem[]>('syncErrors')) ?? [];
  const next: SyncErrorItem[] = [
    ...current.slice(-9),
    {
      id: crypto.randomUUID(),
      opType,
      message,
      at: new Date().toISOString(),
    },
  ];
  await setMeta('syncErrors', next);
  updateStatus({ errors: next });
}

async function sendOutboxOp(op: OutboxOp): Promise<Response> {
  switch (op.type) {
    case 'uploadImage': {
      const record = await getOfflineImage(op.imageId);
      if (!record) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      const form = new FormData();
      form.append('id', record.id);
      form.append('file', new File([record.blob], record.filename, { type: record.mimeType }));
      return fetch('/api/images', {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(false),
        body: form,
      });
    }
    case 'createCategory':
      return fetch('/api/categories', {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'updateCategory':
      return fetch(`/api/categories/${encodeURIComponent(op.categoryId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'deleteCategory': {
      const query = op.reassignTo ? `?reassignTo=${encodeURIComponent(op.reassignTo)}` : '';
      return fetch(`/api/categories/${encodeURIComponent(op.categoryId)}${query}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildApiHeaders(false),
      });
    }
    case 'createProject':
      return fetch('/api/projects', {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'updateProject':
      return fetch(`/api/projects/${encodeURIComponent(op.projectId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'deleteProject': {
      const query = op.reassignTo ? `?reassignTo=${encodeURIComponent(op.reassignTo)}` : '';
      return fetch(`/api/projects/${encodeURIComponent(op.projectId)}${query}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildApiHeaders(false),
      });
    }
    case 'createTask':
      return fetch('/api/tasks', {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'updateTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'completeTask': {
      const body: Record<string, unknown> = {};
      if (op.completionNote !== undefined) body.completionNote = op.completionNote;
      if (op.completionImageId !== undefined) body.completionImageId = op.completionImageId;
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}/complete`, {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(body),
      });
    }
    case 'undoCompleteTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}/undo-complete`, {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify({ clearNote: op.clearNote }),
      });
    case 'rescheduleTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}/reschedule`, {
        method: 'POST',
        credentials: 'include',
        headers: buildApiHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'deleteTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildApiHeaders(false),
      });
  }
}

export async function pullServerSnapshot(): Promise<ServerSnapshot | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;

  const remaining = await getOutboxOps();
  if (remaining.length > 0) return null;

  const res = await fetch('/api/sync/snapshot', {
    credentials: 'include',
    headers: buildApiHeaders(false),
  });

  if (res.status === 401) {
    unauthorizedCallback?.();
    return null;
  }
  if (!res.ok) return null;

  const snapshot = (await res.json()) as ServerSnapshot;
  // Re-verify outbox stayed empty during the fetch so newer local edits are never overwritten
  const afterFetchOps = await getOutboxOps();
  if (afterFetchOps.length === 0) {
    await saveSnapshotToIdb(snapshot);
    await clearAnalyticsCacheInIdb();
    updateStatus({ lastSyncAt: new Date().toISOString() });
  }
  return snapshot;
}

export async function syncNow(options: {
  pullSnapshot?: boolean;
  notify?: boolean;
} = {}): Promise<{ synced: number; remaining: number; skippedOffline: boolean }> {
  const { pullSnapshot = true, notify = true } = options;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    await refreshSyncMetadata();
    await registerBackgroundSync();
    return { synced: 0, remaining: statusSnapshot.pendingCount, skippedOffline: true };
  }

  return runWithSyncLock(async () => {
    const ops = await getOutboxOps();
    updateStatus({ syncing: true, pendingCount: ops.length });

    let synced = 0;
    let haltedByNetwork = false;
    let haltedByAuth = false;

    try {
      for (const op of ops) {
        let res: Response;
        try {
          res = await sendOutboxOp(op);
        } catch {
          haltedByNetwork = true;
          break;
        }

        if (res.status === 401) {
          haltedByAuth = true;
          unauthorizedCallback?.();
          break;
        }

        if (res.status >= 500) {
          haltedByNetwork = true;
          break;
        }

        if (res.ok || (res.status === 404 && op.type.startsWith('delete'))) {
          await deleteOutboxOp(op.seq);
          if (op.type === 'uploadImage') {
            const img = await getOfflineImage(op.imageId);
            if (img) {
              await putOfflineImage({ ...img, uploaded: true });
            }
          }
          synced += 1;
          continue;
        }

        // Permanent 4xx validation / conflict error: record and drop so the queue can advance
        let message = `Sync rejected (${res.status})`;
        try {
          const data = (await res.json()) as { error?: unknown };
          if (typeof data.error === 'string') message = data.error;
        } catch {
          // Ignore malformed error body
        }
        await deleteOutboxOp(op.seq);
        await appendSyncError(op.type, message);
      }

      const remainingOps = await getOutboxOps();
      if (!haltedByNetwork && !haltedByAuth && remainingOps.length === 0 && pullSnapshot) {
        try {
          await pullServerSnapshot();
        } catch {
          haltedByNetwork = true;
        }
      }

      if (haltedByNetwork && remainingOps.length > 0) {
        await registerBackgroundSync();
        scheduleRetry();
      }

      const lastSyncAt = await getMeta<string>('lastSyncAt');
      updateStatus({
        online: haltedByNetwork ? false : typeof navigator !== 'undefined' ? navigator.onLine : true,
        syncing: false,
        pendingCount: remainingOps.length,
        lastSyncAt,
      });

      if (notify && (synced > 0 || (!haltedByNetwork && !haltedByAuth && pullSnapshot))) {
        for (const cb of syncCompletedCallbacks) {
          cb({ synced, fromBackground: false });
        }
      }

      return { synced, remaining: remainingOps.length, skippedOffline: haltedByNetwork };
    } catch {
      await refreshSyncMetadata();
      updateStatus({ syncing: false });
      return { synced, remaining: statusSnapshot.pendingCount, skippedOffline: true };
    }
  });
}

export async function enqueueMutation(op: OutboxOp): Promise<{ coalescedLocalOnly: boolean }> {
  // Coalesce local deleteTask when the task was created offline and never synced
  if (op.type === 'deleteTask') {
    const ops = await getOutboxOps();
    const createOp = ops.find((item) => item.type === 'createTask' && item.payload.id === op.taskId);
    const hasChildReschedule = ops.some(
      (item) => item.type === 'rescheduleTask' && item.taskId === op.taskId && item.payload.newId,
    );

    if (createOp && !hasChildReschedule) {
      for (const item of ops) {
        if (
          (item.type === 'createTask' && item.payload.id === op.taskId) ||
          ('taskId' in item && item.taskId === op.taskId)
        ) {
          await deleteOutboxOp(item.seq);
        }
      }

      const imageId = createOp.type === 'createTask' ? createOp.payload.imageId : null;
      if (imageId) {
        const allTasks = await getAllTasksFromIdb();
        const stillReferenced = allTasks.some((t) => t.id !== op.taskId && t.imageId === imageId);
        if (!stillReferenced) {
          const remainingOps = await getOutboxOps();
          for (const item of remainingOps) {
            if (item.type === 'uploadImage' && item.imageId === imageId) {
              await deleteOutboxOp(item.seq);
            }
          }
          await deleteOfflineImage(imageId);
        }
      }

      await refreshSyncMetadata();
      return { coalescedLocalOnly: true };
    }
  }

  await addOutboxOp(op);
  await refreshSyncMetadata();
  await registerBackgroundSync();
  if (typeof navigator !== 'undefined' && navigator.onLine) {
    scheduleRetry();
  }
  return { coalescedLocalOnly: false };
}

export function initSyncListeners(): () => void {
  if (initialized) return () => {};
  initialized = true;

  void refreshSyncMetadata();

  const onOnline = () => {
    updateStatus({ online: true });
    void syncNow({ pullSnapshot: true, notify: true });
  };

  const onOffline = () => {
    updateStatus({ online: false });
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible' && navigator.onLine) {
      void syncNow({ pullSnapshot: true, notify: true });
    }
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  document.addEventListener('visibilitychange', onVisibility);

  if (typeof BroadcastChannel !== 'undefined') {
    broadcastChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    broadcastChannel.onmessage = (event) => {
      const data = event.data as { type?: string; synced?: number } | null;
      if (data?.type === 'SYNC_COMPLETED') {
        void pullServerSnapshot().then(() => {
          void refreshSyncMetadata();
          for (const cb of syncCompletedCallbacks) {
            cb({ synced: data.synced ?? 0, fromBackground: true });
          }
        });
      }
    };
  }

  const onSwMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; synced?: number; unauthorized?: boolean } | null;
    if (data?.type === 'SYNC_UNAUTHORIZED' || data?.unauthorized) {
      unauthorizedCallback?.();
      return;
    }
    if (data?.type === 'SYNC_COMPLETED') {
      void pullServerSnapshot().then(() => {
        void refreshSyncMetadata();
        for (const cb of syncCompletedCallbacks) {
          cb({ synced: data.synced ?? 0, fromBackground: true });
        }
      });
    }
  };

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', onSwMessage);
  }

  const pollTimer = setInterval(() => {
    if (navigator.onLine && statusSnapshot.pendingCount > 0 && !statusSnapshot.syncing) {
      void syncNow({ pullSnapshot: true, notify: true });
    }
  }, 30_000);

  return () => {
    initialized = false;
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    document.removeEventListener('visibilitychange', onVisibility);
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    }
    broadcastChannel?.close();
    broadcastChannel = null;
    clearInterval(pollTimer);
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };
}
