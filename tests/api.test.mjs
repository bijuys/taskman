import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  adoptDatabaseIfPresent,
  createDatabase,
  createDatabaseBox,
  getSchemaVersion,
  isDatabaseOutsideAppDir,
  resolveDatabasePath,
} from '../dist/db.js';
import { createS3DbCloudSync } from '../dist/dbCloudSync.js';
import { LATEST_SCHEMA_VERSION, listAppliedMigrations } from '../dist/migrations.js';
import { createS3ImageStorage } from '../dist/imageStorage.js';
import { createApp } from '../dist/routes.js';
import { addDays, getServerToday } from '../dist/date.js';

function createTestClient(dbOrBox = createDatabase(':memory:'), appOptions = undefined) {
  const db = 'db' in dbOrBox ? dbOrBox.db : dbOrBox;
  const app = createApp(dbOrBox, appOptions);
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
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/octet-stream') || contentType.startsWith('image/')) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { status: res.status, headers: res.headers, json: null, raw: '', bytes };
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
    getCookie: () => cookie,
    setCookie: (nextCookie) => {
      cookie = nextCookie;
    },
    clearCookie: () => {
      cookie = '';
    },
  };
}

test('Private area protection, single-user setup, login, and password change', async () => {
  const client = createTestClient();

  const beforeStatus = await client.req('/api/auth/status');
  assert.equal(beforeStatus.status, 200);
  assert.deepEqual(beforeStatus.json, {
    initialized: false,
    hasSuperAdmin: false,
    userCount: 0,
    authenticated: false,
    user: null,
  });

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

test('SaaS Super Admin invites, user signup, profile avatar, completion image, user management, and JSON export/import', async () => {
  const client = createTestClient();

  const adminSetup = await client.req('/api/auth/setup-super-admin', {
    method: 'POST',
    body: JSON.stringify({
      email: 'admin@mytasks.app',
      password: 'AdminPassword!1',
      displayName: 'Platform Owner',
    }),
  });
  assert.equal(adminSetup.status, 201);
  assert.equal(adminSetup.json.user.role, 'super_admin');
  const adminCookie = client.getCookie();

  // Super Admin creates a targeted invite
  const inviteRes = await client.req('/api/admin/invites', {
    method: 'POST',
    body: JSON.stringify({
      email: 'member@mytasks.app',
      note: 'Beta tester',
      maxUses: 1,
      expiresInDays: 7,
    }),
  });
  assert.equal(inviteRes.status, 201);
  const inviteToken = inviteRes.json.invite.token;

  // Validate invite as unauthenticated visitor
  client.clearCookie();
  const invCheck = await client.req(`/api/auth/invite/${inviteToken}`);
  assert.equal(invCheck.status, 200);
  assert.equal(invCheck.json.valid, true);
  assert.equal(invCheck.json.emailLocked, 'member@mytasks.app');

  // Wrong email rejected for locked invite
  const wrongSignup = await client.req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      token: inviteToken,
      email: 'intruder@mytasks.app',
      password: 'MemberPassword!1',
    }),
  });
  assert.equal(wrongSignup.status, 403);

  // Valid signup succeeds as standard user
  const signupRes = await client.req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      token: inviteToken,
      email: 'member@mytasks.app',
      password: 'MemberPassword!1',
      displayName: 'Jane Member',
    }),
  });
  assert.equal(signupRes.status, 201);
  assert.equal(signupRes.json.user.role, 'user');
  const memberId = signupRes.json.user.id;
  const memberCookie = client.getCookie();

  // Standard user cannot access Super Admin endpoints
  const forbiddenAdmin = await client.req('/api/admin/users');
  assert.equal(forbiddenAdmin.status, 403);

  // User uploads profile avatar & updates profile
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
  const avatarForm = new FormData();
  avatarForm.append('file', new File([pngBytes], 'avatar.png', { type: 'image/png' }));
  const avatarUp = await client.req('/api/images', { method: 'POST', body: avatarForm });
  assert.equal(avatarUp.status, 201);

  const profRes = await client.req('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify({ displayName: 'Jane Doe', avatarImageId: avatarUp.json.imageId }),
  });
  assert.equal(profRes.status, 200);
  assert.equal(profRes.json.user.avatarImageId, avatarUp.json.imageId);

  // User creates task, completes it with a completion proof photo, then exports & restores JSON
  const today = getServerToday();
  const createdTask = await client.req('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({ title: 'Finish mobile layout', scheduledDate: today, priority: 'high' }),
  });
  assert.equal(createdTask.status, 201);
  const taskId = createdTask.json.task.id;

  const proofForm = new FormData();
  proofForm.append('file', new File([pngBytes], 'proof.png', { type: 'image/png' }));
  const proofUp = await client.req('/api/images', { method: 'POST', body: proofForm });
  assert.equal(proofUp.status, 201);

  const completed = await client.req(`/api/tasks/${taskId}/complete`, {
    method: 'POST',
    body: JSON.stringify({
      completionNote: 'Verified on phone',
      completionImageId: proofUp.json.imageId,
    }),
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.json.task.completionImageId, proofUp.json.imageId);
  assert.equal(completed.json.task.completionImageUrl, `/api/images/${proofUp.json.imageId}`);

  const exportRes = await client.req('/api/export');
  assert.equal(exportRes.status, 200);
  assert.ok(exportRes.json.images.length >= 2);

  const importRes = await client.req('/api/import', {
    method: 'POST',
    body: JSON.stringify({ mode: 'replace', data: exportRes.json }),
  });
  assert.equal(importRes.status, 200);
  assert.equal(importRes.json.tasksImported, 1);

  // Super Admin suspends member -> member session invalidated immediately
  client.setCookie(adminCookie);
  const usersList = await client.req('/api/admin/users');
  assert.equal(usersList.status, 200);
  assert.equal(usersList.json.users.length, 2);

  const suspendRes = await client.req(`/api/admin/users/${memberId}`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive: false }),
  });
  assert.equal(suspendRes.status, 200);

  client.setCookie(memberCookie);
  const lockedOut = await client.req('/api/tasks');
  assert.equal(lockedOut.status, 401);

  const blockedLogin = await client.req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'member@mytasks.app', password: 'MemberPassword!1' }),
  });
  assert.equal(blockedLogin.status, 403);

  // Super Admin reactivates and resets member password
  client.setCookie(adminCookie);
  await client.req(`/api/admin/users/${memberId}`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive: true }),
  });
  const resetRes = await client.req(`/api/admin/users/${memberId}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword: 'ResetPassword!99' }),
  });
  assert.equal(resetRes.status, 200);

  client.clearCookie();
  const reLogin = await client.req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'member@mytasks.app', password: 'ResetPassword!99' }),
  });
  assert.equal(reLogin.status, 200);
});

test('Legacy DB retention as user, new Super Admin creation, and full SQLite backup & restore', async () => {
  const tmpFile = path.join(os.tmpdir(), `mytasks-saas-backup-${Date.now()}.db`);
  try {
    // 1. Seed a pre-SaaS single-user database (with CHECK (id = 1) constraint)
    const legacyDb = new Database(tmpFile);
    const nowIso = new Date().toISOString();
    const { hashPassword } = await import('../dist/auth.js');
    legacyDb.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, user_agent TEXT NOT NULL DEFAULT '');
      CREATE TABLE categories (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, color TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'folder', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE projects (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#6366f1', description TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE images (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, mime_type TEXT NOT NULL, filename TEXT NOT NULL, data BLOB NOT NULL, size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image_id TEXT, scheduled_date TEXT NOT NULL, deadline TEXT, priority TEXT NOT NULL DEFAULT 'medium', category_id TEXT, estimated_minutes INTEGER, auto_rollover INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending', completed_at TEXT, completion_note TEXT NOT NULL DEFAULT '', root_task_id TEXT, origin_date TEXT, carried_from_task_id TEXT, carried_to_task_id TEXT, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    `);
    legacyDb
      .prepare('INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?)')
      .run('legacy@mytasks.app', hashPassword('LegacyPass!1'), nowIso, nowIso);
    legacyDb
      .prepare('INSERT INTO categories (id, user_id, name, color, icon, sort_order, created_at) VALUES (?, 1, ?, ?, ?, 1, ?)')
      .run('cat-legacy-1', 'Work', '#2563eb', 'briefcase', nowIso);
    legacyDb
      .prepare('INSERT INTO tasks (id, user_id, title, scheduled_date, category_id, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?)')
      .run('task-legacy-1', 'Retained legacy task', getServerToday(), 'cat-legacy-1', nowIso, nowIso);
    legacyDb.close();

    // 2. Open via createDatabaseBox -> legacy user retained as role = 'user', no super_admin yet
    const box = createDatabaseBox(tmpFile);
    const client = createTestClient(box);
    const statusBefore = await client.req('/api/auth/status');
    assert.equal(statusBefore.json.hasSuperAdmin, false);
    assert.equal(statusBefore.json.userCount, 1);

    // 3. Create new Super Admin
    const adminRes = await client.req('/api/auth/setup-super-admin', {
      method: 'POST',
      body: JSON.stringify({ email: 'super@mytasks.app', password: 'SuperAdmin!1', displayName: 'Super' }),
    });
    assert.equal(adminRes.status, 201);
    assert.equal(adminRes.json.user.role, 'super_admin');
    const adminCookie = client.getCookie();

    // Verify legacy user retained with role = 'user' and their task intact
    const adminUsers = await client.req('/api/admin/users');
    const legacyRow = adminUsers.json.users.find((u) => u.email === 'legacy@mytasks.app');
    assert.ok(legacyRow);
    assert.equal(legacyRow.role, 'user');
    assert.equal(legacyRow.taskCount, 1);

    // 4. Download full SQLite binary backup
    const backupRes = await client.req('/api/admin/db/backup');
    assert.equal(backupRes.status, 200);
    assert.ok(backupRes.bytes && backupRes.bytes.byteLength > 1000);

    // 5. Log out & log back in with a fresh session, mutate DB (delete legacy user), then restore
    await client.req('/api/auth/logout', { method: 'POST' });
    const freshAdminLogin = await client.req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'super@mytasks.app', password: 'SuperAdmin!1' }),
    });
    assert.equal(freshAdminLogin.status, 200);
    const freshAdminCookie = client.getCookie();

    const delUser = await client.req(`/api/admin/users/${legacyRow.id}`, { method: 'DELETE' });
    assert.equal(delUser.status, 200);
    const afterDelete = await client.req('/api/admin/users');
    assert.equal(afterDelete.json.users.length, 1);

    const restoreForm = new FormData();
    restoreForm.append('file', new File([backupRes.bytes], 'backup.db', { type: 'application/octet-stream' }));
    const restoreRes = await client.req('/api/admin/db/restore', { method: 'POST', body: restoreForm });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.json.restoredUsers, 2);
    assert.equal(restoreRes.json.restoredTasks, 1);

    client.setCookie(freshAdminCookie);
    const afterRestoreUsers = await client.req('/api/admin/users');
    assert.equal(afterRestoreUsers.status, 200);
    assert.equal(afterRestoreUsers.json.users.length, 2);
    const restoredLegacy = afterRestoreUsers.json.users.find((u) => u.email === 'legacy@mytasks.app');
    assert.ok(restoredLegacy);
    assert.equal(restoredLegacy.taskCount, 1);

    box.db.close();
  } finally {
    fs.rmSync(tmpFile, { force: true });
    fs.rmSync(`${tmpFile}-wal`, { force: true });
    fs.rmSync(`${tmpFile}-shm`, { force: true });
    for (const f of fs.readdirSync(path.dirname(tmpFile))) {
      if (f.startsWith(path.basename(tmpFile) + '.pre-restore-')) {
        fs.rmSync(path.join(path.dirname(tmpFile), f), { force: true });
      }
    }
  }
});

test('S3 image storage converts uploads to WebP, retains legacy SQLite reads, exports/imports, and cleans up S3 objects', async () => {
  const sharp = (await import('sharp')).default;
  const pngBytes = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 37, g: 99, b: 235, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const objects = new Map();
  const s3Ops = [];
  const mockTransport = {
    async putObject({ bucket, key, body, contentType }) {
      assert.equal(bucket, 'indig-taskman');
      s3Ops.push({ op: 'put', bucket, key, contentType });
      objects.set(key, { contentType, bytes: new Uint8Array(body) });
    },
    async getObject({ bucket, key }) {
      s3Ops.push({ op: 'get', bucket, key });
      const found = objects.get(key);
      return found ? new Uint8Array(found.bytes) : null;
    },
    async deleteObject({ bucket, key }) {
      s3Ops.push({ op: 'delete', bucket, key });
      objects.delete(key);
    },
  };

  const imageStorage = createS3ImageStorage({
    bucket: 'indig-taskman',
    prefix: 'mytasks',
    transport: mockTransport,
  });

  const db = createDatabase(':memory:');
  const client = createTestClient(db, { imageStorage });

  // 1. Setup super admin & verify overview reports S3 storage mode
  const adminSetup = await client.req('/api/auth/setup-super-admin', {
    method: 'POST',
    body: JSON.stringify({ email: 's3admin@mytasks.app', password: 'AdminPassword!1', displayName: 'Admin' }),
  });
  assert.equal(adminSetup.status, 201);
  const adminCookie = client.getCookie();
  const adminId = adminSetup.json.user.id;

  const overview = await client.req('/api/admin/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.json.imageStorageMode, 's3');
  assert.equal(overview.json.s3Bucket, 'indig-taskman');

  // 2. Legacy SQLite image row should still be readable transparently
  db.prepare(
    `INSERT INTO images (id, user_id, mime_type, filename, data, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run('legacy-sqlite-img', adminId, 'image/png', 'legacy.png', pngBytes, pngBytes.byteLength, new Date().toISOString());

  const legacyFetch = await client.req('/api/images/legacy-sqlite-img');
  assert.equal(legacyFetch.status, 200);
  assert.equal(legacyFetch.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(legacyFetch.bytes), pngBytes);

  // 3. Upload PNG -> stored in S3 as WebP
  const form = new FormData();
  form.append('file', new File([pngBytes], 'photo.png', { type: 'image/png' }));
  const upload = await client.req('/api/images', { method: 'POST', body: form });
  assert.equal(upload.status, 201);
  assert.equal(upload.json.mimeType, 'image/webp');
  const imageId = upload.json.imageId;

  const dbRow = db
    .prepare('SELECT mime_type, filename, data, size_bytes, storage_backend, s3_key FROM images WHERE id = ?')
    .get(imageId);
  assert.equal(dbRow.storage_backend, 's3');
  assert.equal(dbRow.mime_type, 'image/webp');
  assert.ok(dbRow.filename.endsWith('.webp'));
  assert.equal(dbRow.data.byteLength, 0);
  assert.equal(dbRow.s3_key, `mytasks/users/${adminId}/${imageId}.webp`);
  assert.ok(objects.has(dbRow.s3_key));

  const storedObj = objects.get(dbRow.s3_key);
  assert.equal(storedObj.contentType, 'image/webp');
  assert.equal(Buffer.from(storedObj.bytes.slice(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(storedObj.bytes.slice(8, 12)).toString('ascii'), 'WEBP');

  // 4. Fetch stored WebP image back through /api/images/:id
  const fetched = await client.req(`/api/images/${imageId}`);
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get('content-type'), 'image/webp');
  assert.deepEqual(fetched.bytes, storedObj.bytes);

  // 5. Attach to task, export JSON backup (reads S3 bytes), delete task -> S3 object deleted
  const taskRes = await client.req('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({ title: 'S3 Task', imageId }),
  });
  assert.equal(taskRes.status, 201);
  const taskId = taskRes.json.task.id;

  const exported = await client.req('/api/export');
  assert.equal(exported.status, 200);
  const exportedImg = exported.json.images.find((i) => i.id === imageId);
  assert.ok(exportedImg);
  assert.equal(exportedImg.mimeType, 'image/webp');
  assert.equal(Buffer.from(exportedImg.dataBase64, 'base64').toString('ascii', 0, 4), 'RIFF');

  const delTask = await client.req(`/api/tasks/${taskId}`, { method: 'DELETE' });
  assert.equal(delTask.status, 200);
  assert.equal(objects.has(dbRow.s3_key), false);

  // 6. Re-import exported JSON backup -> re-uploads WebP to S3
  const importRes = await client.req('/api/import', {
    method: 'POST',
    body: JSON.stringify({ mode: 'replace', data: exported.json }),
  });
  assert.equal(importRes.status, 200);
  assert.ok(objects.has(dbRow.s3_key));

  // 7. Invite member, upload member avatar to S3, delete member -> S3 avatar deleted
  const inviteRes = await client.req('/api/admin/invites', {
    method: 'POST',
    body: JSON.stringify({ label: 'S3 Member' }),
  });
  assert.equal(inviteRes.status, 201);
  client.clearCookie();

  const registerRes = await client.req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      email: 's3member@mytasks.app',
      password: 'MemberPassword!1',
      displayName: 'Member',
      token: inviteRes.json.invite.token,
    }),
  });
  assert.equal(registerRes.status, 201);
  const memberId = registerRes.json.user.id;

  const avatarForm = new FormData();
  avatarForm.append('file', new File([pngBytes], 'avatar.png', { type: 'image/png' }));
  const avatarUpload = await client.req('/api/images', { method: 'POST', body: avatarForm });
  assert.equal(avatarUpload.status, 201);
  const avatarId = avatarUpload.json.imageId;

  const profileRes = await client.req('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify({ avatarImageId: avatarId }),
  });
  assert.equal(profileRes.status, 200);

  const memberAvatarRow = db.prepare('SELECT s3_key FROM images WHERE id = ?').get(avatarId);
  assert.ok(objects.has(memberAvatarRow.s3_key));

  client.setCookie(adminCookie);
  const adminAvatarFetch = await client.req(`/api/images/${avatarId}`);
  assert.equal(adminAvatarFetch.status, 200);
  assert.equal(adminAvatarFetch.headers.get('content-type'), 'image/webp');

  const delMember = await client.req(`/api/admin/users/${memberId}`, { method: 'DELETE' });
  assert.equal(delMember.status, 200);
  assert.equal(objects.has(memberAvatarRow.s3_key), false);
});

test('resolveDatabasePath handles blank env vars and directory paths safely', () => {
  const prev = process.env.MYTASKS_DB_PATH;
  try {
    process.env.MYTASKS_DB_PATH = '   ';
    assert.equal(resolveDatabasePath(), path.join(process.cwd(), 'data', 'mytasks.db'));

    process.env.MYTASKS_DB_PATH = '/tmp/mytasks-dir/';
    assert.equal(resolveDatabasePath(), path.join('/tmp/mytasks-dir/', 'mytasks.db'));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mytasks-dbdir-'));
    try {
      process.env.MYTASKS_DB_PATH = tmpDir;
      assert.equal(resolveDatabasePath(), path.join(tmpDir, 'mytasks.db'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    if (prev === undefined) {
      delete process.env.MYTASKS_DB_PATH;
    } else {
      process.env.MYTASKS_DB_PATH = prev;
    }
  }
});

test('Starter quotes seeding, Super Admin quotes CRUD, AI settings masking, and AI explanation providers', async () => {
  const client = createTestClient();

  await client.req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@mytasks.app', password: 'AdminPassword!1' }),
  });

  // 1. Starter quotes are seeded automatically
  const listRes = await client.req('/api/quotes');
  assert.equal(listRes.status, 200);
  assert.ok(listRes.json.quotes.length >= 10);
  assert.equal(listRes.json.aiConfigured, false);

  const firstRandom = await client.req('/api/quotes/random');
  assert.equal(firstRandom.status, 200);
  assert.ok(firstRandom.json.quote);
  const excludedId = firstRandom.json.quote.id;

  const secondRandom = await client.req(`/api/quotes/random?excludeId=${encodeURIComponent(excludedId)}`);
  assert.equal(secondRandom.status, 200);
  assert.notEqual(secondRandom.json.quote.id, excludedId);

  // Sync snapshot includes active quotes
  const snapshotRes = await client.req('/api/sync/snapshot');
  assert.equal(snapshotRes.status, 200);
  assert.ok(Array.isArray(snapshotRes.json.quotes));
  assert.ok(snapshotRes.json.quotes.length >= 10);

  // 2. Super Admin can add quote without meaning and edit it
  const createQuoteRes = await client.req('/api/admin/quotes', {
    method: 'POST',
    body: JSON.stringify({
      text: 'Discipline is choosing between what you want now and what you want most.',
      author: 'Abraham Lincoln',
      meaning: '',
    }),
  });
  assert.equal(createQuoteRes.status, 201);
  const customQuoteId = createQuoteRes.json.quote.id;
  assert.equal(createQuoteRes.json.quote.meaning, '');
  assert.equal(createQuoteRes.json.quote.meaningSource, 'none');

  // Calling explain without AI configured returns 503 AI_NOT_CONFIGURED
  const noAiExplain = await client.req(`/api/quotes/${customQuoteId}/explain`, { method: 'POST' });
  assert.equal(noAiExplain.status, 503);
  assert.equal(noAiExplain.json.code, 'AI_NOT_CONFIGURED');

  // 3. Super Admin configures AI provider key; API key is masked on read
  const setAiRes = await client.req('/api/admin/ai-settings', {
    method: 'PUT',
    body: JSON.stringify({
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      apiKey: 'secret-gemini-key-9876',
    }),
  });
  assert.equal(setAiRes.status, 200);
  assert.equal(setAiRes.json.settings.provider, 'gemini');
  assert.equal(setAiRes.json.settings.hasApiKey, true);
  assert.equal(setAiRes.json.settings.apiKeyHint, '••••9876');
  assert.equal(JSON.stringify(setAiRes.json).includes('secret-gemini-key-9876'), false);

  const getAiRes = await client.req('/api/admin/ai-settings');
  assert.equal(getAiRes.status, 200);
  assert.equal(getAiRes.json.settings.effectiveProvider, 'gemini');
  assert.equal(JSON.stringify(getAiRes.json).includes('secret-gemini-key-9876'), false);

  // 4. Mock fetch for Gemini, OpenAI, and Claude explanation calls
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: 'model_output',
                content: [{ type: 'text', text: 'Gemini insight: Focus on long-term priorities over short-term distractions.' }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (target.includes('api.openai.com')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'OpenAI insight: Take one disciplined step on your top task today.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (target.includes('api.anthropic.com')) {
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'Claude insight: Consistent daily execution builds lasting momentum.' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${target}`);
    };

    // User triggers explain -> calls Gemini & caches in SQLite
    const explained = await client.req(`/api/quotes/${customQuoteId}/explain`, { method: 'POST' });
    assert.equal(explained.status, 200);
    assert.equal(explained.json.cached, false);
    assert.equal(explained.json.quote.meaningSource, 'ai');
    assert.match(explained.json.quote.meaning, /Gemini insight/);

    // Subsequent explain returns cached explanation
    const cachedExplain = await client.req(`/api/quotes/${customQuoteId}/explain`, { method: 'POST' });
    assert.equal(cachedExplain.status, 200);
    assert.equal(cachedExplain.json.cached, true);

    // Switch to OpenAI and regenerate via admin endpoint
    await client.req('/api/admin/ai-settings', {
      method: 'PUT',
      body: JSON.stringify({ provider: 'openai', model: '', apiKey: 'sk-openai-1234' }),
    });
    const openAiRegen = await client.req(`/api/admin/quotes/${customQuoteId}/generate-meaning`, {
      method: 'POST',
    });
    assert.equal(openAiRegen.status, 200);
    assert.match(openAiRegen.json.quote.meaning, /OpenAI insight/);

    // Switch to Claude and regenerate via admin endpoint
    await client.req('/api/admin/ai-settings', {
      method: 'PUT',
      body: JSON.stringify({ provider: 'claude', model: '', apiKey: 'sk-ant-5678' }),
    });
    const claudeRegen = await client.req(`/api/admin/quotes/${customQuoteId}/generate-meaning`, {
      method: 'POST',
    });
    assert.equal(claudeRegen.status, 200);
    assert.match(claudeRegen.json.quote.meaning, /Claude insight/);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 5. Standard user cannot access /api/admin/quotes or /api/admin/ai-settings
  const adminCookie = client.getCookie();
  const invRes = await client.req('/api/admin/invites', {
    method: 'POST',
    body: JSON.stringify({ note: 'Member' }),
  });
  client.clearCookie();
  await client.req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      email: 'member-quotes@mytasks.app',
      password: 'MemberPassword!1',
      token: invRes.json.invite.token,
    }),
  });

  const memberAdminQuotes = await client.req('/api/admin/quotes');
  assert.equal(memberAdminQuotes.status, 403);
  const memberAdminAi = await client.req('/api/admin/ai-settings');
  assert.equal(memberAdminAi.status, 403);
  const memberUserQuotes = await client.req('/api/quotes');
  assert.equal(memberUserQuotes.status, 200);

  // Clean up test quote as admin
  client.setCookie(adminCookie);
  const delQuote = await client.req(`/api/admin/quotes/${customQuoteId}`, { method: 'DELETE' });
  assert.equal(delQuote.status, 200);
});

test('DB tilde expansion, outside-app detection, versioned migrations with .bak backup, and S3 DB cloud sync/recovery', async () => {
  // 1. Tilde path expansion and outside-app directory checks
  const prev = process.env.MYTASKS_DB_PATH;
  try {
    process.env.MYTASKS_DB_PATH = '~/mytasks-data/mytasks.db';
    const resolvedHome = resolveDatabasePath();
    assert.equal(resolvedHome, path.join(os.homedir(), 'mytasks-data', 'mytasks.db'));
    assert.equal(isDatabaseOutsideAppDir(resolvedHome), true);
    assert.equal(isDatabaseOutsideAppDir(path.join(process.cwd(), 'data', 'mytasks.db')), false);
  } finally {
    if (prev === undefined) delete process.env.MYTASKS_DB_PATH;
    else process.env.MYTASKS_DB_PATH = prev;
  }

  // 2. Simulate an older database without `schema_migrations` / `quotes`, confirm pre-upgrade .bak & data preservation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mytasks-upgrade-'));
  try {
    const legacyPath = path.join(tmpDir, 'legacy.db');
    const legacyDb = new Database(legacyPath);
    legacyDb.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE categories (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT 'folder',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#6366f1',
        description TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE images (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        filename TEXT NOT NULL,
        data BLOB NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        image_id TEXT,
        scheduled_date TEXT NOT NULL,
        deadline TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        category_id TEXT,
        estimated_minutes INTEGER,
        auto_rollover INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        completed_at TEXT,
        completion_note TEXT NOT NULL DEFAULT '',
        root_task_id TEXT,
        origin_date TEXT,
        carried_from_task_id TEXT,
        carried_to_task_id TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const now = new Date().toISOString();
    legacyDb
      .prepare('INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (1, ?, ?, ?, ?)')
      .run('existing@mytasks.app', 'hash-keep', now, now);
    legacyDb
      .prepare('INSERT INTO tasks (id, user_id, title, scheduled_date, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?)')
      .run('t-keep-1', 'Preserve me across upgrade', '2026-12-19', now, now);
    legacyDb.close();

    // Adopt into target persistent path & upgrade schema
    const targetPath = path.join(tmpDir, 'persistent', 'mytasks.db');
    assert.equal(adoptDatabaseIfPresent(legacyPath, targetPath), true);
    assert.equal(adoptDatabaseIfPresent(legacyPath, targetPath), false);

    const upgraded = createDatabase(targetPath);
    try {
      assert.equal(getSchemaVersion(upgraded), LATEST_SCHEMA_VERSION);
      assert.ok(listAppliedMigrations(upgraded).length >= 2);
      const user = upgraded.prepare('SELECT email, role FROM users WHERE id = 1').get();
      assert.equal(user.email, 'existing@mytasks.app');
      assert.equal(user.role, 'user');
      const task = upgraded.prepare('SELECT title FROM tasks WHERE id = ?').get('t-keep-1');
      assert.equal(task.title, 'Preserve me across upgrade');
      const bakFiles = fs
        .readdirSync(path.dirname(targetPath))
        .filter((f) => f.startsWith('mytasks.db.pre-v') && f.endsWith('.bak'));
      assert.equal(bakFiles.length, 1);
    } finally {
      upgraded.close();
    }

    // 3. S3 DB Cloud Sync upload, empty-DB protection, startup auto-restore, and Admin sync/restore endpoints
    const objects = new Map();
    const transport = {
      async putObject({ key, body }) {
        objects.set(key, new Uint8Array(body));
      },
      async getObject({ key }) {
        return objects.get(key) ?? null;
      },
      async deleteObject({ key }) {
        objects.delete(key);
      },
    };
    const dbCloudSync = createS3DbCloudSync({
      bucket: 'test-db-bucket',
      prefix: 'prod',
      transport,
      debounceMs: 25,
    });

    const box = createDatabaseBox(path.join(tmpDir, 'live.db'));
    const client = createTestClient(box, { dbCloudSync });

    // 0-user empty DB must never overwrite S3
    const emptySync = await dbCloudSync.syncNow(box.db);
    assert.equal(emptySync.uploaded, false);
    assert.equal(objects.size, 0);

    await client.req('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ email: 'cloud@mytasks.app', password: 'StrongPassword!1' }),
    });
    await client.req('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'Cloud Persisted Task' }),
    });

    const overviewRes = await client.req('/api/admin/overview');
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.json.schemaVersion, LATEST_SCHEMA_VERSION);
    assert.equal(overviewRes.json.s3DbSync.enabled, true);

    const syncRes = await client.req('/api/admin/db/sync-s3', { method: 'POST' });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.uploaded, true);
    assert.ok(objects.has('prod/db/mytasks-latest.db'));

    // Simulate wiped deployment directory -> fresh target path restores from S3 on startup
    const wipedTargetPath = path.join(tmpDir, 'fresh-deploy', 'mytasks.db');
    const restored = await dbCloudSync.restoreFromS3IfNeeded(wipedTargetPath);
    assert.equal(restored, true);
    const recoveredDb = createDatabase(wipedTargetPath);
    try {
      const recoveredTask = recoveredDb
        .prepare('SELECT title FROM tasks WHERE title = ?')
        .get('Cloud Persisted Task');
      assert.ok(recoveredTask);
    } finally {
      recoveredDb.close();
    }

    // Background non-blocking live restore into an empty active box
    const emptyLiveBox = createDatabaseBox(path.join(tmpDir, 'empty-live.db'));
    const liveRestored = await dbCloudSync.restoreEmptyLiveBoxFromS3IfPresent(emptyLiveBox);
    assert.equal(liveRestored, true);
    const liveRecoveredTask = emptyLiveBox.db
      .prepare('SELECT title FROM tasks WHERE title = ?')
      .get('Cloud Persisted Task');
    assert.ok(liveRecoveredTask);
    emptyLiveBox.db.close();

    // Manual restore from S3 via admin endpoint
    const restoreAdminRes = await client.req('/api/admin/db/restore-s3', { method: 'POST' });
    assert.equal(restoreAdminRes.status, 200);
    assert.equal(restoreAdminRes.json.restoredUsers, 1);
    assert.equal(restoreAdminRes.json.restoredTasks, 1);
    dbCloudSync.cancelPending();
    box.db.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
