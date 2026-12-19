import type {
  AnalyticsPeriod,
  AnalyticsReport,
  AuthStatus,
  Category,
  Project,
  Quote,
  Task,
} from '../types';

export const OFFLINE_DB_NAME = 'mytasks-offline-v1';
export const OFFLINE_DB_VERSION = 1;

export interface OfflineImageRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  filename: string;
  uploaded: boolean;
  createdAt: string;
}

export interface CachedAnalyticsRecord {
  period: AnalyticsPeriod;
  report: AnalyticsReport;
  cachedAt: string;
}

export interface SyncErrorItem {
  id: string;
  opType: string;
  message: string;
  at: string;
}

export interface CachedAuthRecord extends AuthStatus {
  cachedAt: string;
}

export interface ServerSnapshot {
  today: string;
  rolledOverThisCheck: number;
  categories: Category[];
  projects: Project[];
  tasks: Task[];
  quotes?: Quote[];
  aiConfigured?: boolean;
}

export type OutboxOp =
  | { seq?: number; id: string; createdAt: string; type: 'uploadImage'; imageId: string }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'createCategory';
      payload: { id: string; name: string; color: string; icon: string };
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'updateCategory';
      categoryId: string;
      payload: { name?: string; color?: string; icon?: string };
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'deleteCategory';
      categoryId: string;
      reassignTo?: string | null;
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'createProject';
      payload: { id: string; name: string; color: string; categoryId: string; description?: string };
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'updateProject';
      projectId: string;
      payload: { name?: string; color?: string; categoryId?: string; description?: string };
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'deleteProject';
      projectId: string;
      reassignTo?: string | null;
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'createTask';
      payload: {
        id: string;
        title: string;
        description: string;
        imageId: string | null;
        scheduledDate: string;
        deadline: string | null;
        priority: Task['priority'];
        categoryId: string | null;
        projectId: string | null;
        estimatedMinutes: number | null;
        autoRollover: boolean;
      };
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'updateTask';
      taskId: string;
      payload: Partial<{
        title: string;
        description: string;
        imageId: string | null;
        completionImageId: string | null;
        scheduledDate: string;
        deadline: string | null;
        priority: Task['priority'];
        categoryId: string | null;
        projectId: string | null;
        estimatedMinutes: number | null;
        autoRollover: boolean;
        completionNote: string;
      }>;
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'completeTask';
      taskId: string;
      completionNote?: string;
      completionImageId?: string | null;
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'undoCompleteTask';
      taskId: string;
      clearNote: boolean;
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'rescheduleTask';
      taskId: string;
      payload: { scheduledDate: string; deadline: string | null; newId?: string };
    }
  | {
      seq?: number;
      id: string;
      createdAt: string;
      type: 'deleteTask';
      taskId: string;
    };

let dbPromise: Promise<IDBDatabase> | null = null;

export function openOfflineDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('categories')) {
        db.createObjectStore('categories', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('tasks')) {
        const taskStore = db.createObjectStore('tasks', { keyPath: 'id' });
        taskStore.createIndex('scheduledDate', 'scheduledDate', { unique: false });
      }
      if (!db.objectStoreNames.contains('analytics')) {
        db.createObjectStore('analytics', { keyPath: 'period' });
      }
      if (!db.objectStoreNames.contains('images')) {
        db.createObjectStore('images', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB.'));
    };
  });

  return dbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
  });
}

export async function getMeta<T>(key: string): Promise<T | null> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('meta', 'readonly');
    const row = (await idbReq(tx.objectStore('meta').get(key))) as { key: string; value: T } | undefined;
    return row ? row.value : null;
  } catch {
    return null;
  }
}

export async function setMeta<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    await txDone(tx);
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export async function getAllCategoriesFromIdb(): Promise<Category[]> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('categories', 'readonly');
    const rows = (await idbReq(tx.objectStore('categories').getAll())) as Category[];
    return rows.toSorted(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
    );
  } catch {
    return [];
  }
}

export async function putCategoryInIdb(category: Category): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('categories', 'readwrite');
  tx.objectStore('categories').put(category);
  await txDone(tx);
}

export async function deleteCategoryFromIdb(categoryId: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('categories', 'readwrite');
  tx.objectStore('categories').delete(categoryId);
  await txDone(tx);
}

export async function getAllProjectsFromIdb(): Promise<Project[]> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('projects', 'readonly');
    const rows = (await idbReq(tx.objectStore('projects').getAll())) as Project[];
    return rows.toSorted(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name),
    );
  } catch {
    return [];
  }
}

export async function putProjectInIdb(project: Project): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('projects', 'readwrite');
  tx.objectStore('projects').put(project);
  await txDone(tx);
}

export async function deleteProjectFromIdb(projectId: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('projects', 'readwrite');
  tx.objectStore('projects').delete(projectId);
  await txDone(tx);
}

export async function getAllTasksFromIdb(): Promise<Task[]> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('tasks', 'readonly');
    return (await idbReq(tx.objectStore('tasks').getAll())) as Task[];
  } catch {
    return [];
  }
}

export async function getTaskFromIdb(taskId: string): Promise<Task | null> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('tasks', 'readonly');
    return ((await idbReq(tx.objectStore('tasks').get(taskId))) as Task | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function putTaskInIdb(task: Task): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('tasks', 'readwrite');
  tx.objectStore('tasks').put(task);
  await txDone(tx);
}

export async function putTasksInIdb(tasks: Task[]): Promise<void> {
  if (tasks.length === 0) return;
  const db = await openOfflineDb();
  const tx = db.transaction('tasks', 'readwrite');
  const store = tx.objectStore('tasks');
  for (const task of tasks) {
    store.put(task);
  }
  await txDone(tx);
}

export async function deleteTaskFromIdb(taskId: string): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('tasks', 'readwrite');
  tx.objectStore('tasks').delete(taskId);
  await txDone(tx);
}

export async function saveSnapshotToIdb(snapshot: ServerSnapshot): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction(['categories', 'projects', 'tasks', 'meta'], 'readwrite');
  const catStore = tx.objectStore('categories');
  const projStore = tx.objectStore('projects');
  const taskStore = tx.objectStore('tasks');
  const metaStore = tx.objectStore('meta');

  catStore.clear();
  for (const cat of snapshot.categories) catStore.put(cat);

  projStore.clear();
  for (const proj of snapshot.projects) projStore.put(proj);

  taskStore.clear();
  for (const task of snapshot.tasks) taskStore.put(task);

  if (Array.isArray(snapshot.quotes)) {
    metaStore.put({ key: 'quotes', value: snapshot.quotes });
  }
  if (typeof snapshot.aiConfigured === 'boolean') {
    metaStore.put({ key: 'aiConfigured', value: snapshot.aiConfigured });
  }

  const nowIso = new Date().toISOString();
  metaStore.put({ key: 'snapshotLoadedAt', value: nowIso });
  metaStore.put({ key: 'lastSyncAt', value: nowIso });
  await txDone(tx);
}

export async function getCachedAnalyticsFromIdb(
  period: AnalyticsPeriod,
): Promise<CachedAnalyticsRecord | null> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('analytics', 'readonly');
    return (
      ((await idbReq(tx.objectStore('analytics').get(period))) as CachedAnalyticsRecord | undefined) ??
      null
    );
  } catch {
    return null;
  }
}

export async function putAnalyticsInIdb(period: AnalyticsPeriod, report: AnalyticsReport): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('analytics', 'readwrite');
    tx.objectStore('analytics').put({
      period,
      report,
      cachedAt: new Date().toISOString(),
    } satisfies CachedAnalyticsRecord);
    await txDone(tx);
  } catch {
    // Ignore storage quota errors
  }
}

export async function clearAnalyticsCacheInIdb(): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('analytics', 'readwrite');
    tx.objectStore('analytics').clear();
    await txDone(tx);
  } catch {
    // Ignore
  }
}

export async function getOfflineImage(id: string): Promise<OfflineImageRecord | null> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('images', 'readonly');
    return ((await idbReq(tx.objectStore('images').get(id))) as OfflineImageRecord | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function putOfflineImage(record: OfflineImageRecord): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('images', 'readwrite');
  tx.objectStore('images').put(record);
  await txDone(tx);
}

export async function deleteOfflineImage(id: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('images', 'readwrite');
    tx.objectStore('images').delete(id);
    await txDone(tx);
  } catch {
    // Ignore
  }
}

export async function getOutboxOps(): Promise<Array<OutboxOp & { seq: number }>> {
  try {
    const db = await openOfflineDb();
    const tx = db.transaction('outbox', 'readonly');
    const ops = (await idbReq(tx.objectStore('outbox').getAll())) as Array<OutboxOp & { seq: number }>;
    return ops.toSorted((a, b) => a.seq - b.seq);
  } catch {
    return [];
  }
}

export async function addOutboxOp(op: OutboxOp): Promise<number> {
  const db = await openOfflineDb();
  const tx = db.transaction('outbox', 'readwrite');
  const key = await idbReq(tx.objectStore('outbox').add(op));
  await txDone(tx);
  return Number(key);
}

export async function getCachedQuotesFromIdb(): Promise<Quote[]> {
  const cached = await getMeta<Quote[]>('quotes');
  return Array.isArray(cached) ? cached : [];
}

export async function setCachedQuotesInIdb(quotes: Quote[], aiConfigured?: boolean): Promise<void> {
  await setMeta('quotes', quotes);
  if (typeof aiConfigured === 'boolean') {
    await setMeta('aiConfigured', aiConfigured);
  }
}

export async function updateCachedQuoteInIdb(quote: Quote): Promise<void> {
  const current = await getCachedQuotesFromIdb();
  const idx = current.findIndex((q) => q.id === quote.id);
  if (idx >= 0) {
    const next = [...current];
    next[idx] = quote;
    await setMeta('quotes', next);
  } else if (quote.isActive) {
    await setMeta('quotes', [quote, ...current]);
  }
}

export async function deleteOutboxOp(seq: number): Promise<void> {
  const db = await openOfflineDb();
  const tx = db.transaction('outbox', 'readwrite');
  tx.objectStore('outbox').delete(seq);
  await txDone(tx);
}

export async function clearAllOfflineData(): Promise<void> {
  try {
    const db = await openOfflineDb();
    const storeNames = Array.from(db.objectStoreNames);
    if (storeNames.length === 0) return;
    const tx = db.transaction(storeNames, 'readwrite');
    for (const name of storeNames) {
      tx.objectStore(name).clear();
    }
    await txDone(tx);
  } catch {
    // Ignore if unavailable
  }
}
