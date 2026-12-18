const CACHE_NAME = '__MYTASKS_CACHE_NAME__'.includes('__MYTASKS_')
  ? 'mytasks-shell-dev'
  : '__MYTASKS_CACHE_NAME__';

const RAW_PRECACHE = ['__MYTASKS_PRECACHE__'];
const PRECACHE_ASSETS = RAW_PRECACHE.filter((item) => !item.includes('__MYTASKS_'));

const OFFLINE_DB_NAME = 'mytasks-offline-v1';
const OFFLINE_DB_VERSION = 1;
const SYNC_LOCK_NAME = 'mytasks-sync-lock';
const SYNC_CHANNEL_NAME = 'mytasks-sync';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      if (PRECACHE_ASSETS.length === 0) return undefined;
      return cache.addAll(PRECACHE_ASSETS);
    }),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Never cache private /api/* responses or images in shared service worker CacheStorage
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/sw.js') return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          return (await caches.match('/index.html')) || (await caches.match('/'));
        }),
    );
    return;
  }

  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/manifest.webmanifest' ||
    /\.(?:js|css|png|svg|webp|woff2|ico)$/i.test(url.pathname);

  if (isStaticAsset) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          return res;
        });
      }),
    );
  }
});

function openOfflineDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('tasks')) {
        const taskStore = db.createObjectStore('tasks', { keyPath: 'id' });
        taskStore.createIndex('scheduledDate', 'scheduledDate', { unique: false });
      }
      if (!db.objectStoreNames.contains('analytics')) db.createObjectStore('analytics', { keyPath: 'period' });
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

function buildSyncHeaders(hasJson) {
  const headers = new Headers();
  if (hasJson) headers.set('Content-Type', 'application/json');
  try {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    headers.set('X-Client-Date', `${yyyy}-${mm}-${dd}`);
    headers.set('X-Client-Tz', Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  } catch {
    // Ignore Intl errors
  }
  return headers;
}

async function executeOutboxOp(db, op) {
  switch (op.type) {
    case 'uploadImage': {
      const tx = db.transaction('images', 'readonly');
      const record = await idbReq(tx.objectStore('images').get(op.imageId));
      if (!record) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      const form = new FormData();
      form.append('id', record.id);
      form.append('file', new File([record.blob], record.filename, { type: record.mimeType }));
      return fetch('/api/images', {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(false),
        body: form,
      });
    }
    case 'createCategory':
      return fetch('/api/categories', {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'updateCategory':
      return fetch(`/api/categories/${encodeURIComponent(op.categoryId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'deleteCategory': {
      const query = op.reassignTo ? `?reassignTo=${encodeURIComponent(op.reassignTo)}` : '';
      return fetch(`/api/categories/${encodeURIComponent(op.categoryId)}${query}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildSyncHeaders(false),
      });
    }
    case 'createProject':
      return fetch('/api/projects', {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'updateProject':
      return fetch(`/api/projects/${encodeURIComponent(op.projectId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'deleteProject': {
      const query = op.reassignTo ? `?reassignTo=${encodeURIComponent(op.reassignTo)}` : '';
      return fetch(`/api/projects/${encodeURIComponent(op.projectId)}${query}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildSyncHeaders(false),
      });
    }
    case 'createTask':
      return fetch('/api/tasks', {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'updateTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'completeTask': {
      const body = {};
      if (op.completionNote !== undefined) body.completionNote = op.completionNote;
      if (op.completionImageId !== undefined) body.completionImageId = op.completionImageId;
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}/complete`, {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(body),
      });
    }
    case 'undoCompleteTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}/undo-complete`, {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify({ clearNote: op.clearNote }),
      });
    case 'rescheduleTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}/reschedule`, {
        method: 'POST',
        credentials: 'include',
        headers: buildSyncHeaders(true),
        body: JSON.stringify(op.payload),
      });
    case 'deleteTask':
      return fetch(`/api/tasks/${encodeURIComponent(op.taskId)}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: buildSyncHeaders(false),
      });
    default:
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }
}

async function notifyClients(payload) {
  if (typeof BroadcastChannel !== 'undefined') {
    const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
    ch.postMessage(payload);
    ch.close();
  }
  const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clientsList) {
    client.postMessage(payload);
  }
}

async function replayOutboxInSw() {
  const run = async () => {
    const db = await openOfflineDb();
    try {
      const readTx = db.transaction('outbox', 'readonly');
      const ops = (await idbReq(readTx.objectStore('outbox').getAll())).sort((a, b) => a.seq - b.seq);
      if (ops.length === 0) return;

      let synced = 0;
      for (const op of ops) {
        const res = await executeOutboxOp(db, op);
        if (res.status === 401) {
          await notifyClients({ type: 'SYNC_UNAUTHORIZED', unauthorized: true });
          return;
        }
        if (res.status >= 500) {
          throw new Error(`Server temporarily unavailable (${res.status})`);
        }
        if (res.ok || (res.status === 404 && op.type.startsWith('delete'))) {
          const delTx = db.transaction('outbox', 'readwrite');
          delTx.objectStore('outbox').delete(op.seq);
          await txDone(delTx);
          if (op.type === 'uploadImage') {
            const imgRead = db.transaction('images', 'readonly');
            const imgRec = await idbReq(imgRead.objectStore('images').get(op.imageId));
            if (imgRec) {
              const imgWrite = db.transaction('images', 'readwrite');
              imgWrite.objectStore('images').put({ ...imgRec, uploaded: true });
              await txDone(imgWrite);
            }
          }
          synced += 1;
          continue;
        }

        let message = `Sync rejected (${res.status})`;
        try {
          const body = await res.json();
          if (body && typeof body.error === 'string') message = body.error;
        } catch {
          // Ignore JSON parse error
        }
        const errTx = db.transaction(['outbox', 'meta'], 'readwrite');
        errTx.objectStore('outbox').delete(op.seq);
        const existingRow = await idbReq(errTx.objectStore('meta').get('syncErrors'));
        const existingErrors = (existingRow && existingRow.value) || [];
        errTx.objectStore('meta').put({
          key: 'syncErrors',
          value: [
            ...existingErrors.slice(-9),
            {
              id: crypto.randomUUID(),
              opType: op.type,
              message,
              at: new Date().toISOString(),
            },
          ],
        });
        await txDone(errTx);
      }

      if (synced > 0) {
        const metaTx = db.transaction('meta', 'readwrite');
        metaTx.objectStore('meta').put({ key: 'lastSyncAt', value: new Date().toISOString() });
        await txDone(metaTx);
        await notifyClients({ type: 'SYNC_COMPLETED', synced });
      }
    } finally {
      db.close();
    }
  };

  if (self.navigator && self.navigator.locks && self.navigator.locks.request) {
    return self.navigator.locks.request(SYNC_LOCK_NAME, run);
  }
  return run();
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'mytasks-sync') {
    event.waitUntil(replayOutboxInSw());
  }
});
