import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../dist/db.js';
import { createApp } from '../dist/routes.js';
import { addDays, getServerToday } from '../dist/date.js';

function createTestClient() {
  const db = createDatabase(':memory:');
  const app = createApp(db);
  let cookie = '';

  async function req(path, options = {}) {
    const headers = new Headers(options.headers);
    if (cookie) headers.set('Cookie', cookie);
    if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await app.fetch(new Request(`http://localhost${path}`, { ...options, headers }));
    const setCookieHeader = res.headers.get('set-cookie');
    if (setCookieHeader) {
      const firstPair = setCookieHeader.split(';')[0];
      if (firstPair.startsWith('mytasks_session=')) {
        const val = firstPair.slice('mytasks_session='.length);
        cookie = val ? firstPair : '';
      }
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, headers: res.headers, json, raw: text };
  }

  return {
    db,
    req,
    clearCookie: () => {
      cookie = '';
    },
  };
}

test('Private area protection, single-user setup, login, and password change', async () => {
  const client = createTestClient();

  const beforeStatus = await client.req('/api/auth/status');
  assert.equal(beforeStatus.status, 200);
  assert.deepEqual(beforeStatus.json, { initialized: false, authenticated: false, user: null });

  const unauthTasks = await client.req('/api/tasks');
  assert.equal(unauthTasks.status, 401);

  const unauthImg = await client.req('/api/images/nonexistent');
  assert.equal(unauthImg.status, 401);

  const setupRes = await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'owner@mytasks.local', password: 'InitialPassword!1' }),
  });
  assert.equal(setupRes.status, 201);
  assert.equal(setupRes.json.user.email, 'owner@mytasks.local');

  // Second setup must be rejected (single-user invariant)
  const secondSetup = await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'other@mytasks.local', password: 'AnotherPassword!2' }),
  });
  assert.equal(secondSetup.status, 403);

  // Change password inside private area
  const badPwChange = await client.req('/api/auth/password', {
    method: 'PUT',
    body: JSON.stringify({ currentPassword: 'WrongPassword', newPassword: 'UpdatedPassword!2' }),
  });
  assert.equal(badPwChange.status, 400);

  const okPwChange = await client.req('/api/auth/password', {
    method: 'PUT',
    body: JSON.stringify({ currentPassword: 'InitialPassword!1', newPassword: 'UpdatedPassword!2' }),
  });
  assert.equal(okPwChange.status, 200);

  // Logout & verify old password fails, new password succeeds
  await client.req('/api/auth/logout', { method: 'POST' });
  const lockedRes = await client.req('/api/tasks');
  assert.equal(lockedRes.status, 401);

  const oldLogin = await client.req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'owner@mytasks.local', password: 'InitialPassword!1' }),
  });
  assert.equal(oldLogin.status, 401);

  const newLogin = await client.req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'owner@mytasks.local', password: 'UpdatedPassword!2' }),
  });
  assert.equal(newLogin.status, 200);
  assert.equal(newLogin.json.user.email, 'owner@mytasks.local');
});

test('Categories CRUD and safe reassignment on delete', async () => {
  const client = createTestClient();
  await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'user@mytasks.local', password: 'StrongPassword!1' }),
  });

  const catsRes = await client.req('/api/categories');
  assert.equal(catsRes.status, 200);
  assert.ok(catsRes.json.categories.length >= 5);

  const createCat = await client.req('/api/categories', {
    method: 'POST',
    body: JSON.stringify({ name: 'Deep Focus', color: '#0891b2', icon: 'folder' }),
  });
  assert.equal(createCat.status, 201);
  const focusId = createCat.json.category.id;

  const dupCat = await client.req('/api/categories', {
    method: 'POST',
    body: JSON.stringify({ name: 'deep focus', color: '#0891b2', icon: 'folder' }),
  });
  assert.equal(dupCat.status, 409);

  const today = getServerToday();
  const taskRes = await client.req('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({
      title: 'Categorized task',
      description: 'Test category assignment',
      scheduledDate: today,
      priority: 'high',
      categoryId: focusId,
      autoRollover: true,
    }),
  });
  assert.equal(taskRes.status, 201);
  assert.equal(taskRes.json.task.category.name, 'Deep Focus');

  const workCat = catsRes.json.categories.find((c) => c.name === 'Work');
  const delCat = await client.req(`/api/categories/${focusId}?reassignTo=${workCat.id}`, {
    method: 'DELETE',
  });
  assert.equal(delCat.status, 200);

  const dayRes = await client.req(`/api/tasks?date=${today}`);
  assert.equal(dayRes.json.tasks[0].categoryId, workCat.id);
});

test('Task image upload, completion details, undo completion, rollover, and reschedule', async () => {
  const client = createTestClient();
  await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'user@mytasks.local', password: 'StrongPassword!1' }),
  });

  const today = getServerToday();
  const twoDaysAgo = addDays(today, -2);

  // Upload a tiny PNG image
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const form = new FormData();
  form.append('file', new File([pngBytes], 'sketch.png', { type: 'image/png' }));
  const uploadRes = await client.req('/api/images', { method: 'POST', body: form });
  assert.equal(uploadRes.status, 201);
  const { imageId, imageUrl } = uploadRes.json;

  // Authenticated fetch succeeds
  const imgGet = await client.req(imageUrl);
  assert.equal(imgGet.status, 200);

  // Create 6 tasks on twoDaysAgo: complete 3, leave 3 pending
  const createdIds = [];
  for (let i = 1; i <= 6; i += 1) {
    const res = await client.req('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({
        title: `Day-2 Task ${i}`,
        description: `Description ${i}`,
        imageId: i === 1 ? imageId : null,
        scheduledDate: twoDaysAgo,
        deadline: `${twoDaysAgo}T17:00`,
        priority: i === 1 ? 'urgent' : 'medium',
        autoRollover: true,
      }),
    });
    assert.equal(res.status, 201);
    createdIds.push(res.json.task.id);
  }

  for (let i = 0; i < 3; i += 1) {
    const comp = await client.req(`/api/tasks/${createdIds[i]}/complete`, {
      method: 'POST',
      body: JSON.stringify({ completionNote: `Completed step ${i + 1}` }),
    });
    assert.equal(comp.status, 200);
    assert.equal(comp.json.task.status, 'completed');
    assert.equal(comp.json.task.completionNote, `Completed step ${i + 1}`);
  }

  // Test Undo completion on task 3 then complete again so 3/6 stays accurate
  const undoRes = await client.req(`/api/tasks/${createdIds[2]}/undo-complete`, {
    method: 'POST',
    body: JSON.stringify({ clearNote: false }),
  });
  assert.equal(undoRes.status, 200);
  assert.equal(undoRes.json.task.status, 'pending');
  assert.equal(undoRes.json.task.completedAt, null);

  await client.req(`/api/tasks/${createdIds[2]}/complete`, {
    method: 'POST',
    body: JSON.stringify({ completionNote: 'Re-completed after undo test' }),
  });

  // Trigger rollover by querying today's tasks
  const todayTasksRes = await client.req(`/api/tasks?date=${today}`);
  assert.equal(todayTasksRes.status, 200);
  assert.equal(todayTasksRes.json.summary.total, 3);
  assert.equal(todayTasksRes.json.summary.pending, 3);
  assert.equal(todayTasksRes.json.tasks[0].originDate, twoDaysAgo);

  // Idempotency check: querying again does not create duplicate copies
  const todayTasksRes2 = await client.req(`/api/tasks?date=${today}`);
  assert.equal(todayTasksRes2.json.summary.total, 3);
  assert.equal(todayTasksRes2.json.rolledOverThisCheck, 0);

  // Calendar check on twoDaysAgo month: must show 3/6 done (50% incompletion)
  const calRes = await client.req(`/api/calendar?month=${twoDaysAgo.slice(0, 7)}`);
  assert.equal(calRes.status, 200);
  const dayStat = calRes.json.days[twoDaysAgo];
  assert.equal(dayStat.total, 6);
  assert.equal(dayStat.completed, 3);
  assert.equal(dayStat.pending, 3);
  assert.equal(dayStat.incompletionPct, 50);

  // Manual reschedule of one pending task to future date + new deadline
  const futureDate = addDays(today, 3);
  const taskToMove = todayTasksRes.json.tasks[0];
  const reschedRes = await client.req(`/api/tasks/${taskToMove.id}/reschedule`, {
    method: 'POST',
    body: JSON.stringify({ scheduledDate: futureDate, deadline: `${futureDate}T19:30` }),
  });
  assert.equal(reschedRes.status, 200);
  assert.equal(reschedRes.json.task.scheduledDate, futureDate);
  assert.equal(reschedRes.json.task.deadline, `${futureDate}T19:30`);

  // Analytics across all 4 periods
  for (const period of ['day', 'week', 'month', 'year']) {
    const rep = await client.req(`/api/analytics?period=${period}`);
    assert.equal(rep.status, 200);
    assert.equal(rep.json.period, period);
    assert.ok(Array.isArray(rep.json.buckets) && rep.json.buckets.length > 0);
    assert.ok(typeof rep.json.growth.headline === 'string' && rep.json.growth.headline.length > 0);
  }
});

test('Projects CRUD, category binding, optional task assignment, rollover preservation, analytics, and migration', async () => {
  const client = createTestClient();
  await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'user@mytasks.local', password: 'StrongPassword!1' }),
  });

  const catsRes = await client.req('/api/categories');
  const workCat = catsRes.json.categories.find((c) => c.name === 'Work');
  const personalCat = catsRes.json.categories.find((c) => c.name === 'Personal');
  assert.ok(workCat && personalCat);

  // Project requires an assigned category
  const missingCatProj = await client.req('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Orphan Project', color: '#7c3aed' }),
  });
  assert.equal(missingCatProj.status, 400);

  const proj1 = await client.req('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Website Launch',
      color: '#7c3aed',
      categoryId: workCat.id,
      description: 'Q4 launch deliverables',
    }),
  });
  assert.equal(proj1.status, 201);
  assert.equal(proj1.json.project.categoryId, workCat.id);
  const launchId = proj1.json.project.id;

  const dupProj = await client.req('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'website launch', color: '#7c3aed', categoryId: workCat.id }),
  });
  assert.equal(dupProj.status, 409);

  const proj2 = await client.req('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Mobile App', color: '#0891b2', categoryId: personalCat.id }),
  });
  assert.equal(proj2.status, 201);
  const mobileId = proj2.json.project.id;

  const today = getServerToday();
  const yesterday = addDays(today, -1);

  // Task with optional project omitted uses chosen category
  const noProjTask = await client.req('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({
      title: 'Quick errand',
      scheduledDate: today,
      priority: 'low',
      categoryId: personalCat.id,
    }),
  });
  assert.equal(noProjTask.status, 201);
  assert.equal(noProjTask.json.task.projectId, null);
  assert.equal(noProjTask.json.task.project, null);
  assert.equal(noProjTask.json.task.categoryId, personalCat.id);

  // Task WITH project forces categoryId to the project's category (even if another categoryId is passed)
  const projTask = await client.req('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({
      title: 'Deploy landing page',
      scheduledDate: yesterday,
      priority: 'high',
      projectId: launchId,
      categoryId: personalCat.id,
      autoRollover: true,
    }),
  });
  assert.equal(projTask.status, 201);
  assert.equal(projTask.json.task.project.name, 'Website Launch');
  assert.equal(projTask.json.task.categoryId, workCat.id);

  const todayTasks = await client.req(`/api/tasks?date=${today}`);
  assert.equal(todayTasks.status, 200);
  const rolledCopy = todayTasks.json.tasks.find((t) => t.title === 'Deploy landing page');
  assert.ok(rolledCopy);
  assert.equal(rolledCopy.projectId, launchId);
  assert.equal(rolledCopy.categoryId, workCat.id);

  // Analytics includes project breakdown
  const rep = await client.req('/api/analytics?period=day');
  assert.equal(rep.status, 200);
  assert.ok(rep.json.projects.some((p) => p.name === 'Website Launch' && p.total >= 1));

  // Deleting a category with projects requires a replacement category, then moves projects too
  const blockedCatDel = await client.req(`/api/categories/${workCat.id}`, { method: 'DELETE' });
  assert.equal(blockedCatDel.status, 400);

  // Deleting project with reassignTo moves tasks and syncs category to target project's category
  const delProj = await client.req(`/api/projects/${launchId}?reassignTo=${mobileId}`, {
    method: 'DELETE',
  });
  assert.equal(delProj.status, 200);

  const afterDelTasks = await client.req(`/api/tasks?date=${today}`);
  const movedCopy = afterDelTasks.json.tasks.find((t) => t.title === 'Deploy landing page');
  assert.equal(movedCopy.projectId, mobileId);
  assert.equal(movedCopy.project.name, 'Mobile App');
  assert.equal(movedCopy.categoryId, personalCat.id);

  // Legacy DB migration check (existing tasks without project_id and projects without category_id)
  const tmpFile = path.join(os.tmpdir(), `mytasks-mig-${Date.now()}.db`);
  try {
    const legacyDb = new Database(tmpFile);
    legacyDb.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE categories (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'folder', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE projects (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#6366f1', description TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE images (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, mime_type TEXT NOT NULL, filename TEXT NOT NULL, data BLOB NOT NULL, size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image_id TEXT, scheduled_date TEXT NOT NULL, deadline TEXT, priority TEXT NOT NULL DEFAULT 'medium', category_id TEXT, estimated_minutes INTEGER, auto_rollover INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending', completed_at TEXT, completion_note TEXT NOT NULL DEFAULT '', root_task_id TEXT, origin_date TEXT, carried_from_task_id TEXT, carried_to_task_id TEXT, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    `);
    legacyDb.close();

    const migratedDb = createDatabase(tmpFile);
    const taskCols = migratedDb.prepare('PRAGMA table_info(tasks)').all();
    assert.ok(taskCols.some((c) => c.name === 'project_id'));
    const projCols = migratedDb.prepare('PRAGMA table_info(projects)').all();
    assert.ok(projCols.some((c) => c.name === 'category_id'));
    migratedDb.close();
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('Offline sync snapshot and idempotent client UUID creation', async () => {
  const client = createTestClient();
  await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'sync@mytasks.local', password: 'StrongPassword!1' }),
  });

  const catId = crypto.randomUUID();
  const catPayload = { id: catId, name: 'Offline Sync', color: '#059669', icon: 'folder' };
  const cat1 = await client.req('/api/categories', { method: 'POST', body: JSON.stringify(catPayload) });
  assert.equal(cat1.status, 201);
  assert.equal(cat1.json.category.id, catId);

  // Replaying same category creation with identical client UUID must be idempotent
  const cat2 = await client.req('/api/categories', { method: 'POST', body: JSON.stringify(catPayload) });
  assert.equal(cat2.status, 200);
  assert.equal(cat2.json.category.id, catId);

  const projId = crypto.randomUUID();
  const projPayload = { id: projId, name: 'Mobile PWA', color: '#2563eb', categoryId: catId };
  const proj1 = await client.req('/api/projects', { method: 'POST', body: JSON.stringify(projPayload) });
  assert.equal(proj1.status, 201);
  assert.equal(proj1.json.project.id, projId);

  const proj2 = await client.req('/api/projects', { method: 'POST', body: JSON.stringify(projPayload) });
  assert.equal(proj2.status, 200);
  assert.equal(proj2.json.project.id, projId);

  const imgId = crypto.randomUUID();
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const form1 = new FormData();
  form1.append('id', imgId);
  form1.append('file', new File([pngBytes], 'offline.png', { type: 'image/png' }));
  const img1 = await client.req('/api/images', { method: 'POST', body: form1 });
  assert.equal(img1.status, 201);
  assert.equal(img1.json.imageId, imgId);

  const form2 = new FormData();
  form2.append('id', imgId);
  form2.append('file', new File([pngBytes], 'offline.png', { type: 'image/png' }));
  const img2 = await client.req('/api/images', { method: 'POST', body: form2 });
  assert.equal(img2.status, 200);
  assert.equal(img2.json.imageId, imgId);

  const today = getServerToday();
  const taskId = crypto.randomUUID();
  const taskPayload = {
    id: taskId,
    title: 'Offline queued task',
    description: 'Created without internet',
    imageId: imgId,
    scheduledDate: today,
    priority: 'high',
    projectId: projId,
    autoRollover: true,
  };
  const task1 = await client.req('/api/tasks', { method: 'POST', body: JSON.stringify(taskPayload) });
  assert.equal(task1.status, 201);
  assert.equal(task1.json.task.id, taskId);
  assert.equal(task1.json.task.categoryId, catId);

  const task2 = await client.req('/api/tasks', { method: 'POST', body: JSON.stringify(taskPayload) });
  assert.equal(task2.status, 200);
  assert.equal(task2.json.task.id, taskId);

  const snapshot = await client.req('/api/sync/snapshot');
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.json.today, today);
  assert.ok(snapshot.json.categories.some((c) => c.id === catId));
  assert.ok(snapshot.json.projects.some((p) => p.id === projId));
  assert.equal(snapshot.json.tasks.filter((t) => t.id === taskId).length, 1);
});
