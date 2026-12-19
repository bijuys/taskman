import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { DatabaseBox, DatabaseSync, DbCategory, DbInvite, DbProject, DbTask } from './db.js';
import { seedDefaultCategories } from './db.js';
import {
  checkLoginRateLimit,
  clearLoginRateLimit,
  createSession,
  getSessionContext,
  getUserByEmail,
  getUserById,
  getUserCount,
  hashPassword,
  hasSuperAdmin,
  isValidEmail,
  normalizeEmail,
  recordFailedLogin,
  revokeAllUserSessions,
  revokeOtherSessions,
  revokeSession,
  serializeUserAccount,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from './auth.js';
import {
  getClientToday,
  isValidDeadline,
  parsePlainDate,
  parsePlainYearMonth,
} from './date.js';
import { ensureRolloverForDate } from './rollover.js';
import { computeAnalytics, type AnalyticsPeriod } from './analytics.js';
import { importUserBackupJson } from './backup.js';
import { registerAdminRoutes, type AdminRouteVariables } from './adminRoutes.js';
import {
  AiNotConfiguredError,
  AiProviderError,
  generateQuoteExplanation,
  isAiConfigured,
} from './ai.js';
import { getQuoteById, listQuotes, pickRandomActiveQuote, serializeQuote } from './quotes.js';
import { createSqliteImageStorage, type ImageRecordRow, type ImageStorage, type StoredImageMeta } from './imageStorage.js';
import { createNoopDbCloudSync, type DbCloudSync } from './dbCloudSync.js';

type AppVariables = AdminRouteVariables;

const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);
const VALID_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseClientUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

function isHttpsRequest(url: string, xForwardedProto?: string): boolean {
  if (xForwardedProto) {
    return xForwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

interface TaskRowWithRelations extends DbTask {
  category_name: string | null;
  category_color: string | null;
  category_icon: string | null;
  project_name: string | null;
  project_color: string | null;
}

function serializeTask(row: TaskRowWithRelations) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageId: row.image_id,
    imageUrl: row.image_id ? `/api/images/${row.image_id}` : null,
    completionImageId: row.completion_image_id ?? null,
    completionImageUrl: row.completion_image_id ? `/api/images/${row.completion_image_id}` : null,
    scheduledDate: row.scheduled_date,
    deadline: row.deadline,
    priority: row.priority,
    categoryId: row.category_id,
    category: row.category_id
      ? {
          id: row.category_id,
          name: row.category_name ?? 'Category',
          color: row.category_color ?? '#64748b',
          icon: row.category_icon ?? 'folder',
        }
      : null,
    projectId: row.project_id,
    project: row.project_id
      ? {
          id: row.project_id,
          name: row.project_name ?? 'Project',
          color: row.project_color ?? '#6366f1',
        }
      : null,
    estimatedMinutes: row.estimated_minutes,
    autoRollover: Boolean(row.auto_rollover),
    status: row.status,
    completedAt: row.completed_at,
    completionNote: row.completion_note,
    rootTaskId: row.root_task_id,
    originDate: row.origin_date,
    carriedFromTaskId: row.carried_from_task_id,
    carriedToTaskId: row.carried_to_task_id,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function fetchTaskById(db: DatabaseSync, userId: number, taskId: string) {
  const row = db
    .prepare(
      `SELECT t.*,
              c.name AS category_name, c.color AS category_color, c.icon AS category_icon,
              p.name AS project_name, p.color AS project_color
       FROM tasks t
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN projects p ON p.id = t.project_id
       WHERE t.id = ? AND t.user_id = ?`,
    )
    .get(taskId, userId) as TaskRowWithRelations | undefined;
  return row ? serializeTask(row) : null;
}

async function cleanupOrphanImage(
  db: DatabaseSync,
  userId: number,
  imageId: string | null,
  imageStorage: ImageStorage,
): Promise<void> {
  if (!imageId) return;
  const taskRef = db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM tasks WHERE user_id = ? AND (image_id = ? OR completion_image_id = ?)',
    )
    .get(userId, imageId, imageId) as { cnt: number };
  const avatarRef = db
    .prepare('SELECT COUNT(*) AS cnt FROM users WHERE id = ? AND avatar_image_id = ?')
    .get(userId, imageId) as { cnt: number };
  if (taskRef.cnt === 0 && avatarRef.cnt === 0) {
    const row = db
      .prepare('SELECT storage_backend, s3_key FROM images WHERE id = ? AND user_id = ?')
      .get(imageId, userId) as { storage_backend: string | null; s3_key: string | null } | undefined;
    db.prepare('DELETE FROM images WHERE id = ? AND user_id = ?').run(imageId, userId);
    if (row) {
      await imageStorage.deleteImage(row).catch((err) => {
        console.warn('[images] Failed to delete orphan S3 object:', err);
      });
    }
  }
}

function listCategories(db: DatabaseSync, userId: number) {
  const rows = db
    .prepare(
      `SELECT
         c.*,
         COUNT(t.id) AS total_count,
         COALESCE(SUM(CASE WHEN t.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count
       FROM categories c
       LEFT JOIN tasks t ON t.category_id = c.id AND t.user_id = c.user_id
       WHERE c.user_id = ?
       GROUP BY c.id
       ORDER BY c.sort_order ASC, lower(c.name) ASC`,
    )
    .all(userId) as unknown as Array<DbCategory & { total_count: number; pending_count: number }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    icon: r.icon,
    sortOrder: r.sort_order,
    totalCount: r.total_count,
    pendingCount: r.pending_count,
  }));
}

function listProjects(db: DatabaseSync, userId: number) {
  const rows = db
    .prepare(
      `SELECT
         p.*,
         c.name AS category_name,
         c.color AS category_color,
         c.icon AS category_icon,
         COUNT(t.id) AS total_count,
         COALESCE(SUM(CASE WHEN t.status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_count
       FROM projects p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN tasks t ON t.project_id = p.id AND t.user_id = p.user_id
       WHERE p.user_id = ?
       GROUP BY p.id
       ORDER BY p.sort_order ASC, lower(p.name) ASC`,
    )
    .all(userId) as unknown as Array<
    DbProject & {
      category_name: string | null;
      category_color: string | null;
      category_icon: string | null;
      total_count: number;
      pending_count: number;
    }
  >;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    description: r.description,
    categoryId: r.category_id,
    category: r.category_id
      ? {
          id: r.category_id,
          name: r.category_name ?? 'Category',
          color: r.category_color ?? '#64748b',
          icon: r.category_icon ?? 'folder',
        }
      : null,
    sortOrder: r.sort_order,
    totalCount: r.total_count,
    pendingCount: r.pending_count,
  }));
}

function validateInviteRow(invite: DbInvite | undefined): { valid: boolean; reason?: string } {
  if (!invite) return { valid: false, reason: 'Invitation link or code was not found.' };
  if (invite.revoked_at) return { valid: false, reason: 'This invitation has been revoked.' };
  if (invite.uses_count >= invite.max_uses) {
    return { valid: false, reason: 'This invitation has already been used.' };
  }
  if (invite.expires_at && invite.expires_at <= new Date().toISOString()) {
    return { valid: false, reason: 'This invitation has expired.' };
  }
  return { valid: true };
}

export function createApp(
  dbOrBox: DatabaseSync | DatabaseBox,
  options?: { imageStorage?: ImageStorage; dbCloudSync?: DbCloudSync },
) {
  const box: DatabaseBox =
    'db' in dbOrBox && 'dbPath' in dbOrBox
      ? dbOrBox
      : { db: dbOrBox, dbPath: dbOrBox.name || ':memory:' };
  const imageStorage = options?.imageStorage ?? createSqliteImageStorage();
  const dbCloudSync = options?.dbCloudSync ?? createNoopDbCloudSync();

  const app = new Hono<{ Variables: AppVariables }>();

  // Security, privacy headers, and debounced S3 DB snapshot sync on successful writes
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('Permissions-Policy', 'geolocation=(), camera=(), microphone=(), accelerometer=()');
    if (!c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'no-store');
    }
    if (
      dbCloudSync.enabled &&
      c.res.status < 400 &&
      (c.req.method === 'POST' ||
        c.req.method === 'PUT' ||
        c.req.method === 'PATCH' ||
        c.req.method === 'DELETE') &&
      c.req.path !== '/api/admin/db/sync-s3'
    ) {
      dbCloudSync.scheduleSync(() => box.db);
    }
  });

  // --- Health probe ---
  app.get('/api/health', (c) => {
    return c.json({ ok: true });
  });

  // --- Public auth status / super-admin setup / invite signup / login / logout ---
  app.get('/api/auth/status', (c) => {
    const db = box.db;
    const adminExists = hasSuperAdmin(db);
    const userCount = getUserCount(db);
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    const session = getSessionContext(db, rawToken);
    if (!session) {
      return c.json({
        initialized: adminExists,
        hasSuperAdmin: adminExists,
        userCount,
        authenticated: false,
        user: null,
      });
    }
    const userRow = getUserById(db, session.userId);
    if (!userRow) {
      return c.json({
        initialized: adminExists,
        hasSuperAdmin: adminExists,
        userCount,
        authenticated: false,
        user: null,
      });
    }
    return c.json({
      initialized: adminExists,
      hasSuperAdmin: adminExists,
      userCount,
      authenticated: true,
      user: serializeUserAccount(userRow),
    });
  });

  async function handleSuperAdminSetup(c: Context<{ Variables: AppVariables }>) {
    const db = box.db;
    if (hasSuperAdmin(db)) {
      return c.json({ error: 'Super admin account is already initialized.' }, 403);
    }

    let body: { email?: unknown; password?: unknown; displayName?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 80) : '';

    if (!isValidEmail(email)) {
      return c.json({ error: 'Please enter a valid email address.' }, 400);
    }
    if (password.length < 8 || password.length > 256) {
      return c.json({ error: 'Password must be between 8 and 256 characters.' }, 400);
    }

    const nowIso = new Date().toISOString();
    const passwordHash = hashPassword(password);
    let newUserId = 0;

    db.exec('BEGIN IMMEDIATE');
    try {
      if (hasSuperAdmin(db)) {
        db.exec('ROLLBACK');
        return c.json({ error: 'Super admin account is already initialized.' }, 403);
      }
      if (getUserByEmail(db, email)) {
        db.exec('ROLLBACK');
        return c.json(
          {
            error:
              'That email belongs to an existing user account. Existing users are retained as standard users — choose a separate email for the new Super Admin.',
          },
          409,
        );
      }

      const result = db
        .prepare(
          `INSERT INTO users (email, password_hash, role, display_name, avatar_image_id, is_active, created_at, updated_at)
           VALUES (?, ?, 'super_admin', ?, NULL, 1, ?, ?)`,
        )
        .run(email, passwordHash, displayName, nowIso, nowIso);
      newUserId = Number(result.lastInsertRowid);
      seedDefaultCategories(db, newUserId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const userRow = getUserById(db, newUserId)!;
    const session = createSession(db, newUserId, c.req.header('user-agent') ?? '');
    setCookie(c, SESSION_COOKIE_NAME, session.token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto')),
      path: '/',
      expires: new Date(session.expiresAt),
    });

    return c.json({ user: serializeUserAccount(userRow) }, 201);
  }

  app.post('/api/auth/setup', handleSuperAdminSetup);
  app.post('/api/auth/setup-super-admin', handleSuperAdminSetup);

  app.get('/api/auth/invite/:token', (c) => {
    const db = box.db;
    const token = c.req.param('token').trim();
    const invite = db.prepare('SELECT * FROM invites WHERE token = ?').get(token) as
      | DbInvite
      | undefined;
    const check = validateInviteRow(invite);
    if (!check.valid || !invite) {
      return c.json({ valid: false, error: check.reason }, invite ? 410 : 404);
    }
    return c.json({
      valid: true,
      emailLocked: invite.email,
      note: invite.note,
    });
  });

  app.post('/api/auth/signup', async (c) => {
    const db = box.db;
    let body: { token?: unknown; email?: unknown; password?: unknown; displayName?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const emailInput = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName =
      typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 80) : '';

    if (!token) {
      return c.json({ error: 'An invitation code or link is required to create an account.' }, 400);
    }
    if (!isValidEmail(emailInput)) {
      return c.json({ error: 'Please enter a valid email address.' }, 400);
    }
    if (password.length < 8 || password.length > 256) {
      return c.json({ error: 'Password must be between 8 and 256 characters.' }, 400);
    }

    const nowIso = new Date().toISOString();
    const passwordHash = hashPassword(password);
    let createdUserId = 0;

    db.exec('BEGIN IMMEDIATE');
    try {
      const invite = db.prepare('SELECT * FROM invites WHERE token = ?').get(token) as
        | DbInvite
        | undefined;
      const check = validateInviteRow(invite);
      if (!check.valid || !invite) {
        db.exec('ROLLBACK');
        return c.json({ error: check.reason ?? 'Invalid invitation.' }, invite ? 410 : 404);
      }
      if (invite.email && normalizeEmail(invite.email) !== emailInput) {
        db.exec('ROLLBACK');
        return c.json(
          { error: `This invitation is reserved for ${invite.email}.` },
          403,
        );
      }
      if (getUserByEmail(db, emailInput)) {
        db.exec('ROLLBACK');
        return c.json({ error: 'An account with this email already exists.' }, 409);
      }

      const result = db
        .prepare(
          `INSERT INTO users (email, password_hash, role, display_name, avatar_image_id, is_active, created_at, updated_at)
           VALUES (?, ?, 'user', ?, NULL, 1, ?, ?)`,
        )
        .run(emailInput, passwordHash, displayName, nowIso, nowIso);
      createdUserId = Number(result.lastInsertRowid);
      seedDefaultCategories(db, createdUserId);

      db.prepare(
        `UPDATE invites
         SET uses_count = uses_count + 1,
             last_used_by_email = ?,
             last_used_at = ?
         WHERE id = ?`,
      ).run(emailInput, nowIso, invite.id);

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const userRow = getUserById(db, createdUserId)!;
    const session = createSession(db, createdUserId, c.req.header('user-agent') ?? '');
    setCookie(c, SESSION_COOKIE_NAME, session.token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto')),
      path: '/',
      expires: new Date(session.expiresAt),
    });

    return c.json({ user: serializeUserAccount(userRow) }, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const db = box.db;
    if (getUserCount(db) === 0) {
      return c.json({ error: 'Workspace has not been initialized yet.' }, 400);
    }

    const rateKey = c.req.header('x-forwarded-for') ?? 'local';
    const limit = checkLoginRateLimit(rateKey);
    if (!limit.allowed) {
      return c.json(
        { error: `Too many failed attempts. Try again in ${limit.retryAfterSeconds}s.` },
        429,
      );
    }

    let body: { email?: unknown; password?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const user = getUserByEmail(db, email);
    const passwordValid = user ? verifyPassword(password, user.password_hash) : false;
    if (!user || !passwordValid) {
      recordFailedLogin(rateKey);
      return c.json({ error: 'Invalid email or password.' }, 401);
    }

    if (!user.is_active) {
      return c.json({ error: 'Your account has been suspended by the administrator.' }, 403);
    }

    clearLoginRateLimit(rateKey);
    const session = createSession(db, user.id, c.req.header('user-agent') ?? '');
    setCookie(c, SESSION_COOKIE_NAME, session.token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttpsRequest(c.req.url, c.req.header('x-forwarded-proto')),
      path: '/',
      expires: new Date(session.expiresAt),
    });

    const clientToday = getClientToday(c.req.header('x-client-date'));
    ensureRolloverForDate(db, user.id, clientToday);

    return c.json({ user: serializeUserAccount(user) });
  });

  app.post('/api/auth/logout', (c) => {
    const db = box.db;
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    revokeSession(db, rawToken);
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // --- Private area guard for all remaining /api/* routes ---
  app.use('/api/*', async (c, next) => {
    const db = box.db;
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);
    const session = getSessionContext(db, rawToken);
    if (!session) {
      return c.json({ error: 'Authentication required.' }, 401);
    }
    c.set('userId', session.userId);
    c.set('userEmail', session.email);
    c.set('userRole', session.role);
    c.set('sessionId', session.sessionId);
    c.set('clientToday', getClientToday(c.req.header('x-client-date')));
    c.set('clientTz', c.req.header('x-client-tz') ?? 'UTC');
    await next();
  });

  // --- Private Account / Profile / Password Management ---
  async function handleProfileUpdate(c: Context<{ Variables: AppVariables }>) {
    const db = box.db;
    const userId = c.get('userId');
    const current = getUserById(db, userId);
    if (!current) {
      return c.json({ error: 'User not found.' }, 404);
    }

    let body: { displayName?: unknown; avatarImageId?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const displayName =
      typeof body.displayName === 'string'
        ? body.displayName.trim().slice(0, 80)
        : current.display_name;

    let avatarImageId = current.avatar_image_id;
    if (body.avatarImageId === null || body.avatarImageId === '') {
      avatarImageId = null;
    } else if (typeof body.avatarImageId === 'string') {
      const img = db
        .prepare('SELECT id FROM images WHERE id = ? AND user_id = ?')
        .get(body.avatarImageId, userId);
      if (!img) {
        return c.json({ error: 'Uploaded profile image was not found.' }, 400);
      }
      avatarImageId = body.avatarImageId;
    }

    db.prepare(
      'UPDATE users SET display_name = ?, avatar_image_id = ?, updated_at = ? WHERE id = ?',
    ).run(displayName, avatarImageId, new Date().toISOString(), userId);

    if (current.avatar_image_id && current.avatar_image_id !== avatarImageId) {
      await cleanupOrphanImage(db, userId, current.avatar_image_id, imageStorage);
    }

    const updated = getUserById(db, userId)!;
    return c.json({ user: serializeUserAccount(updated) });
  }

  app.patch('/api/auth/profile', handleProfileUpdate);
  app.put('/api/auth/profile', handleProfileUpdate);

  app.put('/api/auth/password', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const sessionId = c.get('sessionId');
    let body: { currentPassword?: unknown; newPassword?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    const currentUser = getUserById(db, userId);
    if (!currentUser || !verifyPassword(currentPassword, currentUser.password_hash)) {
      return c.json({ error: 'Current password is incorrect.' }, 400);
    }
    if (newPassword.length < 8 || newPassword.length > 256) {
      return c.json({ error: 'New password must be between 8 and 256 characters.' }, 400);
    }
    if (newPassword === currentPassword) {
      return c.json({ error: 'New password must be different from the current password.' }, 400);
    }

    const newHash = hashPassword(newPassword);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      newHash,
      new Date().toISOString(),
      userId,
    );
    revokeOtherSessions(db, userId, sessionId);

    return c.json({ ok: true });
  });

  app.put('/api/auth/email', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    let body: { currentPassword?: unknown; newEmail?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newEmail = typeof body.newEmail === 'string' ? normalizeEmail(body.newEmail) : '';

    const currentUser = getUserById(db, userId);
    if (!currentUser || !verifyPassword(currentPassword, currentUser.password_hash)) {
      return c.json({ error: 'Current password is incorrect.' }, 400);
    }
    if (!isValidEmail(newEmail)) {
      return c.json({ error: 'Please enter a valid email address.' }, 400);
    }
    const existing = getUserByEmail(db, newEmail);
    if (existing && existing.id !== userId) {
      return c.json({ error: 'That email address is already registered.' }, 409);
    }

    db.prepare('UPDATE users SET email = ?, updated_at = ? WHERE id = ?').run(
      newEmail,
      new Date().toISOString(),
      userId,
    );
    const updated = getUserById(db, userId)!;
    return c.json({ user: serializeUserAccount(updated) });
  });

  app.post('/api/auth/logout-all', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    revokeAllUserSessions(db, userId);
    deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  // --- Super Admin Area ---
  registerAdminRoutes(app, () => box, imageStorage, dbCloudSync);

  // --- Categories ---
  app.get('/api/categories', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    return c.json({ categories: listCategories(db, userId) });
  });

  app.post('/api/categories', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    let body: { id?: unknown; name?: unknown; color?: unknown; icon?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const clientId = parseClientUuid(body.id);
    if (clientId) {
      const existingById = listCategories(db, userId).find((cat) => cat.id === clientId);
      if (existingById) {
        return c.json({ category: existingById });
      }
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const color = typeof body.color === 'string' && HEX_COLOR_RE.test(body.color) ? body.color : '#3b82f6';
    const icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim().slice(0, 32) : 'folder';

    if (name.length < 1 || name.length > 40) {
      return c.json({ error: 'Category name must be 1–40 characters.' }, 400);
    }

    const dup = db
      .prepare('SELECT id FROM categories WHERE user_id = ? AND lower(name) = lower(?)')
      .get(userId, name);
    if (dup) {
      return c.json({ error: `Category "${name}" already exists.` }, 409);
    }

    const maxOrder = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM categories WHERE user_id = ?')
      .get(userId) as { max_order: number };

    const id = clientId ?? crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO categories (id, user_id, name, color, icon, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, name, color, icon, maxOrder.max_order + 1, nowIso);

    return c.json(
      {
        category: {
          id,
          name,
          color,
          icon,
          sortOrder: maxOrder.max_order + 1,
          totalCount: 0,
          pendingCount: 0,
        },
      },
      201,
    );
  });

  app.patch('/api/categories/:id', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT * FROM categories WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbCategory | undefined;
    if (!existing) {
      return c.json({ error: 'Category not found.' }, 404);
    }

    let body: { name?: unknown; color?: unknown; icon?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : existing.name;
    const color =
      typeof body.color === 'string' && HEX_COLOR_RE.test(body.color) ? body.color : existing.color;
    const icon =
      typeof body.icon === 'string' && body.icon.trim()
        ? body.icon.trim().slice(0, 32)
        : existing.icon;

    if (name.length < 1 || name.length > 40) {
      return c.json({ error: 'Category name must be 1–40 characters.' }, 400);
    }

    const dup = db
      .prepare('SELECT id FROM categories WHERE user_id = ? AND lower(name) = lower(?) AND id != ?')
      .get(userId, name, id);
    if (dup) {
      return c.json({ error: `Category "${name}" already exists.` }, 409);
    }

    db.prepare('UPDATE categories SET name = ?, color = ?, icon = ? WHERE id = ? AND user_id = ?').run(
      name,
      color,
      icon,
      id,
      userId,
    );

    return c.json({
      category: { id, name, color, icon, sortOrder: existing.sort_order },
    });
  });

  app.delete('/api/categories/:id', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const reassignTo = c.req.query('reassignTo') || null;

    const existing = db
      .prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!existing) {
      return c.json({ error: 'Category not found.' }, 404);
    }

    let targetCategoryId: string | null = null;
    if (reassignTo && reassignTo !== id) {
      const target = db
        .prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
        .get(reassignTo, userId);
      if (target) targetCategoryId = reassignTo;
    }

    const attachedProjects = db
      .prepare('SELECT COUNT(*) AS cnt FROM projects WHERE category_id = ? AND user_id = ?')
      .get(id, userId) as { cnt: number };

    if (attachedProjects.cnt > 0 && !targetCategoryId) {
      return c.json(
        { error: 'Please choose a replacement category for projects assigned to this category.' },
        400,
      );
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE tasks SET category_id = ? WHERE category_id = ? AND user_id = ?').run(
        targetCategoryId,
        id,
        userId,
      );
      if (targetCategoryId) {
        db.prepare('UPDATE projects SET category_id = ? WHERE category_id = ? AND user_id = ?').run(
          targetCategoryId,
          id,
          userId,
        );
      }
      db.prepare('DELETE FROM categories WHERE id = ? AND user_id = ?').run(id, userId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return c.json({ ok: true });
  });

  // --- Projects ---
  app.get('/api/projects', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    return c.json({ projects: listProjects(db, userId) });
  });

  app.post('/api/projects', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    let body: { id?: unknown; name?: unknown; color?: unknown; description?: unknown; categoryId?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const clientId = parseClientUuid(body.id);
    if (clientId) {
      const existingById = listProjects(db, userId).find((p) => p.id === clientId);
      if (existingById) {
        return c.json({ project: existingById });
      }
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const color = typeof body.color === 'string' && HEX_COLOR_RE.test(body.color) ? body.color : '#6366f1';
    const description =
      typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
    const categoryId = typeof body.categoryId === 'string' ? body.categoryId.trim() : '';

    if (name.length < 1 || name.length > 60) {
      return c.json({ error: 'Project name must be 1–60 characters.' }, 400);
    }
    if (!categoryId) {
      return c.json({ error: 'Every project must be assigned to a category.' }, 400);
    }
    const categoryRow = db
      .prepare('SELECT id, name, color, icon FROM categories WHERE id = ? AND user_id = ?')
      .get(categoryId, userId) as
      | { id: string; name: string; color: string; icon: string }
      | undefined;
    if (!categoryRow) {
      return c.json({ error: 'Selected category was not found.' }, 400);
    }

    const dup = db
      .prepare('SELECT id FROM projects WHERE user_id = ? AND lower(name) = lower(?)')
      .get(userId, name);
    if (dup) {
      return c.json({ error: `Project "${name}" already exists.` }, 409);
    }

    const maxOrder = db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM projects WHERE user_id = ?')
      .get(userId) as { max_order: number };

    const id = clientId ?? crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO projects (id, user_id, category_id, name, color, description, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, categoryId, name, color, description, maxOrder.max_order + 1, nowIso);

    return c.json(
      {
        project: {
          id,
          name,
          color,
          description,
          categoryId,
          category: categoryRow,
          sortOrder: maxOrder.max_order + 1,
          totalCount: 0,
          pendingCount: 0,
        },
      },
      201,
    );
  });

  app.patch('/api/projects/:id', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbProject | undefined;
    if (!existing) {
      return c.json({ error: 'Project not found.' }, 404);
    }

    let body: { name?: unknown; color?: unknown; description?: unknown; categoryId?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : existing.name;
    const color =
      typeof body.color === 'string' && HEX_COLOR_RE.test(body.color) ? body.color : existing.color;
    const description =
      typeof body.description === 'string'
        ? body.description.trim().slice(0, 500)
        : existing.description;

    let categoryId = existing.category_id;
    if (body.categoryId !== undefined) {
      if (typeof body.categoryId !== 'string' || !body.categoryId.trim()) {
        return c.json({ error: 'Every project must stay assigned to a category.' }, 400);
      }
      categoryId = body.categoryId.trim();
    }

    if (!categoryId) {
      return c.json({ error: 'Every project must be assigned to a category.' }, 400);
    }
    const categoryRow = db
      .prepare('SELECT id, name, color, icon FROM categories WHERE id = ? AND user_id = ?')
      .get(categoryId, userId) as
      | { id: string; name: string; color: string; icon: string }
      | undefined;
    if (!categoryRow) {
      return c.json({ error: 'Selected category was not found.' }, 400);
    }

    if (name.length < 1 || name.length > 60) {
      return c.json({ error: 'Project name must be 1–60 characters.' }, 400);
    }

    const dup = db
      .prepare('SELECT id FROM projects WHERE user_id = ? AND lower(name) = lower(?) AND id != ?')
      .get(userId, name, id);
    if (dup) {
      return c.json({ error: `Project "${name}" already exists.` }, 409);
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        'UPDATE projects SET name = ?, color = ?, description = ?, category_id = ? WHERE id = ? AND user_id = ?',
      ).run(name, color, description, categoryId, id, userId);

      db.prepare('UPDATE tasks SET category_id = ? WHERE project_id = ? AND user_id = ?').run(
        categoryId,
        id,
        userId,
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return c.json({
      project: {
        id,
        name,
        color,
        description,
        categoryId,
        category: categoryRow,
        sortOrder: existing.sort_order,
      },
    });
  });

  app.delete('/api/projects/:id', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const reassignTo = c.req.query('reassignTo') || null;

    const existing = db
      .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
      .get(id, userId);
    if (!existing) {
      return c.json({ error: 'Project not found.' }, 404);
    }

    let targetProject: { id: string; category_id: string | null } | undefined;
    if (reassignTo && reassignTo !== id) {
      targetProject = db
        .prepare('SELECT id, category_id FROM projects WHERE id = ? AND user_id = ?')
        .get(reassignTo, userId) as { id: string; category_id: string | null } | undefined;
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      if (targetProject) {
        db.prepare(
          'UPDATE tasks SET project_id = ?, category_id = ? WHERE project_id = ? AND user_id = ?',
        ).run(targetProject.id, targetProject.category_id, id, userId);
      } else {
        db.prepare('UPDATE tasks SET project_id = NULL WHERE project_id = ? AND user_id = ?').run(
          id,
          userId,
        );
      }
      db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(id, userId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return c.json({ ok: true });
  });

  // --- Private Image Uploads & Retrieval ---
  app.post('/api/images', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      return c.json({ error: 'Please attach an image file.' }, 400);
    }
    const file = form.get('file');
    const clientImageId = parseClientUuid(form.get('id'));

    if (clientImageId) {
      const existingImg = db
        .prepare('SELECT id, mime_type, size_bytes FROM images WHERE id = ? AND user_id = ?')
        .get(clientImageId, userId) as { id: string; mime_type: string; size_bytes: number } | undefined;
      if (existingImg) {
        return c.json({
          imageId: existingImg.id,
          imageUrl: `/api/images/${existingImg.id}`,
          mimeType: existingImg.mime_type,
          sizeBytes: existingImg.size_bytes,
        });
      }
    }

    if (!(file instanceof File)) {
      return c.json({ error: 'Please attach an image file.' }, 400);
    }
    if (!VALID_IMAGE_TYPES.has(file.type)) {
      return c.json({ error: 'Unsupported image format. Use PNG, JPEG, WebP, or GIF.' }, 400);
    }
    if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
      return c.json({ error: 'Image must be 4 MB or smaller.' }, 400);
    }

    const buffer = new Uint8Array(await file.arrayBuffer());
    const id = clientImageId ?? crypto.randomUUID();
    const safeName = (file.name || 'image').replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80);

    let stored: StoredImageMeta;
    try {
      stored = await imageStorage.saveImage({
        userId,
        imageId: id,
        bytes: buffer,
        mimeType: file.type,
        filename: safeName,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to store image.';
      const status = /input|unsupported|corrupt|invalid|webp|image/i.test(msg)
        ? 400
        : imageStorage.mode === 's3'
          ? 502
          : 400;
      return c.json({ error: msg }, status);
    }

    try {
      db.prepare(
        `INSERT INTO images (
           id, user_id, mime_type, filename, data, size_bytes, created_at, storage_backend, s3_key
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        userId,
        stored.mimeType,
        stored.filename,
        stored.data,
        stored.sizeBytes,
        new Date().toISOString(),
        stored.storageBackend,
        stored.s3Key,
      );
    } catch (err) {
      await imageStorage
        .deleteImage({ storage_backend: stored.storageBackend, s3_key: stored.s3Key })
        .catch(() => {});
      throw err;
    }

    return c.json(
      {
        imageId: id,
        imageUrl: `/api/images/${id}`,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
      },
      201,
    );
  });

  app.get('/api/images/:id', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const userRole = c.get('userRole');
    const id = c.req.param('id');
    let row = db
      .prepare('SELECT storage_backend, s3_key, mime_type, data FROM images WHERE id = ? AND user_id = ?')
      .get(id, userId) as ImageRecordRow | undefined;

    if (!row && userRole === 'super_admin') {
      row = db
        .prepare(
          `SELECT i.storage_backend, i.s3_key, i.mime_type, i.data
           FROM images i
           JOIN users u ON u.avatar_image_id = i.id
           WHERE i.id = ?`,
        )
        .get(id) as ImageRecordRow | undefined;
    }

    if (!row) {
      return c.json({ error: 'Image not found.' }, 404);
    }

    const resolved = await imageStorage.readImage(row);
    if (!resolved) {
      return c.json({ error: 'Image not found.' }, 404);
    }

    c.header('Content-Type', resolved.mimeType);
    c.header('Cache-Control', 'private, max-age=31536000, immutable');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(new Uint8Array(resolved.data));
  });

  // --- Tasks ---
  app.get('/api/tasks', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const clientToday = c.get('clientToday');
    const rolledCount = ensureRolloverForDate(db, userId, clientToday);

    const dateQuery = c.req.query('date') ?? clientToday;
    const parsedDate = parsePlainDate(dateQuery);
    if (!parsedDate) {
      return c.json({ error: 'Invalid date parameter (expected YYYY-MM-DD).' }, 400);
    }
    const targetDate = parsedDate.toString();

    const rows = db
      .prepare(
        `SELECT t.*,
                c.name AS category_name, c.color AS category_color, c.icon AS category_icon,
                p.name AS project_name, p.color AS project_color
         FROM tasks t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.user_id = ? AND t.scheduled_date = ?
         ORDER BY
           CASE t.status WHEN 'pending' THEN 0 WHEN 'rolled_over' THEN 1 ELSE 2 END,
           CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
           t.sort_order ASC,
           t.created_at ASC`,
      )
      .all(userId, targetDate) as unknown as TaskRowWithRelations[];

    const tasks = rows.map(serializeTask);
    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === 'completed').length;
    const rolledOver = tasks.filter((t) => t.status === 'rolled_over').length;
    const pending = total - completed;

    return c.json({
      date: targetDate,
      today: clientToday,
      rolledOverThisCheck: rolledCount,
      summary: { total, completed, pending, rolledOver },
      tasks,
    });
  });

  app.post('/api/tasks', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const clientToday = c.get('clientToday');
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const clientId = parseClientUuid(body.id);
    if (clientId) {
      const existingTask = fetchTaskById(db, userId, clientId);
      if (existingTask) {
        return c.json({ task: existingTask });
      }
    }

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (title.length < 1 || title.length > 200) {
      return c.json({ error: 'Task title must be 1–200 characters.' }, 400);
    }

    const description = typeof body.description === 'string' ? body.description.trim().slice(0, 4000) : '';
    const scheduledRaw = typeof body.scheduledDate === 'string' ? body.scheduledDate : clientToday;
    const parsedScheduled = parsePlainDate(scheduledRaw);
    if (!parsedScheduled) {
      return c.json({ error: 'Invalid scheduled date.' }, 400);
    }
    const scheduledDate = parsedScheduled.toString();

    const deadline =
      typeof body.deadline === 'string' && body.deadline.trim() !== '' ? body.deadline.trim() : null;
    if (!isValidDeadline(deadline)) {
      return c.json({ error: 'Invalid deadline format.' }, 400);
    }

    const priority =
      typeof body.priority === 'string' && VALID_PRIORITIES.has(body.priority)
        ? (body.priority as DbTask['priority'])
        : 'medium';

    let projectId: string | null = null;
    let forcedCategoryIdFromProject: string | null | undefined;
    if (typeof body.projectId === 'string' && body.projectId.trim() !== '') {
      const proj = db
        .prepare('SELECT id, category_id FROM projects WHERE id = ? AND user_id = ?')
        .get(body.projectId, userId) as { id: string; category_id: string | null } | undefined;
      if (!proj) return c.json({ error: 'Selected project was not found.' }, 400);
      projectId = proj.id;
      forcedCategoryIdFromProject = proj.category_id;
    }

    let categoryId: string | null = null;
    if (projectId !== null) {
      categoryId = forcedCategoryIdFromProject ?? null;
    } else if (typeof body.categoryId === 'string' && body.categoryId.trim() !== '') {
      const cat = db
        .prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
        .get(body.categoryId, userId);
      if (!cat) return c.json({ error: 'Selected category was not found.' }, 400);
      categoryId = body.categoryId;
    }

    let imageId: string | null = null;
    if (typeof body.imageId === 'string' && body.imageId.trim() !== '') {
      const img = db
        .prepare('SELECT id FROM images WHERE id = ? AND user_id = ?')
        .get(body.imageId, userId);
      if (!img) return c.json({ error: 'Uploaded image was not found.' }, 400);
      imageId = body.imageId;
    }

    let estimatedMinutes: number | null = null;
    if (typeof body.estimatedMinutes === 'number' && Number.isFinite(body.estimatedMinutes)) {
      const rounded = Math.round(body.estimatedMinutes);
      if (rounded >= 1 && rounded <= 1440) {
        estimatedMinutes = rounded;
      }
    }

    const autoRollover = body.autoRollover === false ? 0 : 1;
    const id = clientId ?? crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO tasks (
        id, user_id, title, description, image_id, completion_image_id, scheduled_date, deadline,
        priority, category_id, project_id, estimated_minutes, auto_rollover, status,
        completed_at, completion_note, root_task_id, origin_date,
        carried_from_task_id, carried_to_task_id, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '', ?, ?, NULL, NULL, 0, ?, ?)`,
    ).run(
      id,
      userId,
      title,
      description,
      imageId,
      scheduledDate,
      deadline,
      priority,
      categoryId,
      projectId,
      estimatedMinutes,
      autoRollover,
      id,
      scheduledDate,
      nowIso,
      nowIso,
    );

    const task = fetchTaskById(db, userId, id);
    return c.json({ task }, 201);
  });

  app.patch('/api/tasks/:id', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbTask | undefined;
    if (!existing) {
      return c.json({ error: 'Task not found.' }, 404);
    }

    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const title = typeof body.title === 'string' ? body.title.trim() : existing.title;
    if (title.length < 1 || title.length > 200) {
      return c.json({ error: 'Task title must be 1–200 characters.' }, 400);
    }

    const description =
      typeof body.description === 'string' ? body.description.trim().slice(0, 4000) : existing.description;

    let scheduledDate = existing.scheduled_date;
    if (typeof body.scheduledDate === 'string') {
      const parsed = parsePlainDate(body.scheduledDate);
      if (!parsed) return c.json({ error: 'Invalid scheduled date.' }, 400);
      scheduledDate = parsed.toString();
    }

    let deadline = existing.deadline;
    if (body.deadline === null || body.deadline === '') {
      deadline = null;
    } else if (typeof body.deadline === 'string') {
      if (!isValidDeadline(body.deadline.trim())) {
        return c.json({ error: 'Invalid deadline format.' }, 400);
      }
      deadline = body.deadline.trim();
    }

    const priority =
      typeof body.priority === 'string' && VALID_PRIORITIES.has(body.priority)
        ? (body.priority as DbTask['priority'])
        : existing.priority;

    let projectId = existing.project_id;
    if (body.projectId === null || body.projectId === '') {
      projectId = null;
    } else if (typeof body.projectId === 'string') {
      const proj = db
        .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
        .get(body.projectId, userId);
      if (!proj) return c.json({ error: 'Project not found.' }, 400);
      projectId = body.projectId;
    }

    let categoryId = existing.category_id;
    if (projectId !== null) {
      const projRow = db
        .prepare('SELECT category_id FROM projects WHERE id = ? AND user_id = ?')
        .get(projectId, userId) as { category_id: string | null } | undefined;
      categoryId = projRow?.category_id ?? null;
    } else if (body.categoryId === null || body.categoryId === '') {
      categoryId = null;
    } else if (typeof body.categoryId === 'string') {
      const cat = db
        .prepare('SELECT id FROM categories WHERE id = ? AND user_id = ?')
        .get(body.categoryId, userId);
      if (!cat) return c.json({ error: 'Category not found.' }, 400);
      categoryId = body.categoryId;
    }

    let imageId = existing.image_id;
    if (body.imageId === null || body.imageId === '') {
      imageId = null;
    } else if (typeof body.imageId === 'string') {
      const img = db
        .prepare('SELECT id FROM images WHERE id = ? AND user_id = ?')
        .get(body.imageId, userId);
      if (!img) return c.json({ error: 'Image not found.' }, 400);
      imageId = body.imageId;
    }

    let completionImageId = existing.completion_image_id ?? null;
    if (body.completionImageId === null || body.completionImageId === '') {
      completionImageId = null;
    } else if (typeof body.completionImageId === 'string') {
      const img = db
        .prepare('SELECT id FROM images WHERE id = ? AND user_id = ?')
        .get(body.completionImageId, userId);
      if (!img) return c.json({ error: 'Completion image not found.' }, 400);
      completionImageId = body.completionImageId;
    }

    let estimatedMinutes = existing.estimated_minutes;
    if (body.estimatedMinutes === null) {
      estimatedMinutes = null;
    } else if (typeof body.estimatedMinutes === 'number' && Number.isFinite(body.estimatedMinutes)) {
      const rounded = Math.round(body.estimatedMinutes);
      estimatedMinutes = rounded >= 1 && rounded <= 1440 ? rounded : null;
    }

    const autoRollover =
      typeof body.autoRollover === 'boolean' ? (body.autoRollover ? 1 : 0) : existing.auto_rollover;

    const completionNote =
      typeof body.completionNote === 'string'
        ? body.completionNote.slice(0, 4000)
        : existing.completion_note;

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE tasks
       SET title = ?, description = ?, image_id = ?, completion_image_id = ?, scheduled_date = ?, deadline = ?,
           priority = ?, category_id = ?, project_id = ?, estimated_minutes = ?, auto_rollover = ?,
           completion_note = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      title,
      description,
      imageId,
      completionImageId,
      scheduledDate,
      deadline,
      priority,
      categoryId,
      projectId,
      estimatedMinutes,
      autoRollover,
      completionNote,
      nowIso,
      id,
      userId,
    );

    if (existing.image_id && existing.image_id !== imageId) {
      await cleanupOrphanImage(db, userId, existing.image_id, imageStorage);
    }
    if (existing.completion_image_id && existing.completion_image_id !== completionImageId) {
      await cleanupOrphanImage(db, userId, existing.completion_image_id, imageStorage);
    }

    return c.json({ task: fetchTaskById(db, userId, id) });
  });

  app.post('/api/tasks/:id/complete', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbTask | undefined;
    if (!existing) {
      return c.json({ error: 'Task not found.' }, 404);
    }

    let completionNote = existing.completion_note;
    let completionImageId = existing.completion_image_id ?? null;
    try {
      const body = (await c.req.json()) as {
        completionNote?: unknown;
        completionImageId?: unknown;
      };
      if (typeof body.completionNote === 'string') {
        completionNote = body.completionNote.slice(0, 4000);
      }
      if (body.completionImageId === null || body.completionImageId === '') {
        completionImageId = null;
      } else if (typeof body.completionImageId === 'string') {
        const img = db
          .prepare('SELECT id FROM images WHERE id = ? AND user_id = ?')
          .get(body.completionImageId, userId);
        if (!img) {
          return c.json({ error: 'Completion image not found.' }, 400);
        }
        completionImageId = body.completionImageId;
      }
    } catch {
      // Optional body
    }

    const nowIso = new Date().toISOString();
    const completedAt = existing.status === 'completed' && existing.completed_at ? existing.completed_at : nowIso;

    db.prepare(
      `UPDATE tasks
       SET status = 'completed',
           completed_at = ?,
           completion_note = ?,
           completion_image_id = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(completedAt, completionNote, completionImageId, nowIso, id, userId);

    if (existing.completion_image_id && existing.completion_image_id !== completionImageId) {
      await cleanupOrphanImage(db, userId, existing.completion_image_id, imageStorage);
    }

    return c.json({
      task: fetchTaskById(db, userId, id),
      previousStatus: existing.status,
    });
  });

  app.post('/api/tasks/:id/undo-complete', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbTask | undefined;
    if (!existing) {
      return c.json({ error: 'Task not found.' }, 404);
    }

    let clearNote = false;
    try {
      const body = (await c.req.json()) as { clearNote?: unknown };
      clearNote = body.clearNote === true;
    } catch {
      // Optional body
    }

    const restoredStatus: DbTask['status'] = existing.carried_to_task_id ? 'rolled_over' : 'pending';
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE tasks
       SET status = ?,
           completed_at = NULL,
           completion_note = CASE WHEN ? THEN '' ELSE completion_note END,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(restoredStatus, clearNote ? 1 : 0, nowIso, id, userId);

    return c.json({ task: fetchTaskById(db, userId, id) });
  });

  app.post('/api/tasks/:id/reschedule', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?')
      .get(id, userId) as DbTask | undefined;
    if (!existing) {
      return c.json({ error: 'Task not found.' }, 404);
    }

    let body: { scheduledDate?: unknown; deadline?: unknown; newId?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const clientNewId = parseClientUuid(body.newId);
    if (clientNewId) {
      const alreadyCreated = fetchTaskById(db, userId, clientNewId);
      if (alreadyCreated) {
        return c.json({ task: alreadyCreated, mode: 'created' });
      }
    }

    const parsedDate = parsePlainDate(typeof body.scheduledDate === 'string' ? body.scheduledDate : null);
    if (!parsedDate) {
      return c.json({ error: 'Please select a valid target date.' }, 400);
    }
    const targetDate = parsedDate.toString();

    let nextDeadline = existing.deadline;
    if (body.deadline === null || body.deadline === '') {
      nextDeadline = null;
    } else if (typeof body.deadline === 'string') {
      if (!isValidDeadline(body.deadline.trim())) {
        return c.json({ error: 'Invalid deadline format.' }, 400);
      }
      nextDeadline = body.deadline.trim();
    }

    const nowIso = new Date().toISOString();

    if (existing.status === 'pending') {
      db.prepare(
        `UPDATE tasks
         SET scheduled_date = ?,
             deadline = ?,
             updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(targetDate, nextDeadline, nowIso, id, userId);

      return c.json({ task: fetchTaskById(db, userId, id), mode: 'moved' });
    }

    const rootId = existing.root_task_id ?? existing.id;
    const activeDescendant = db
      .prepare(
        `SELECT id FROM tasks
         WHERE user_id = ? AND root_task_id = ? AND status = 'pending'
         ORDER BY scheduled_date DESC LIMIT 1`,
      )
      .get(userId, rootId) as { id: string } | undefined;

    if (activeDescendant) {
      db.prepare(
        `UPDATE tasks
         SET scheduled_date = ?,
             deadline = ?,
             updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(targetDate, nextDeadline, nowIso, activeDescendant.id, userId);

      return c.json({ task: fetchTaskById(db, userId, activeDescendant.id), mode: 'moved_active' });
    }

    const newId = clientNewId ?? crypto.randomUUID();
    db.prepare(
      `INSERT INTO tasks (
        id, user_id, title, description, image_id, completion_image_id, scheduled_date, deadline,
        priority, category_id, project_id, estimated_minutes, auto_rollover, status,
        completed_at, completion_note, root_task_id, origin_date,
        carried_from_task_id, carried_to_task_id, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '', ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      newId,
      userId,
      existing.title,
      existing.description,
      existing.image_id,
      targetDate,
      nextDeadline,
      existing.priority,
      existing.category_id,
      existing.project_id,
      existing.estimated_minutes,
      existing.auto_rollover,
      rootId,
      existing.origin_date ?? existing.scheduled_date,
      existing.id,
      existing.sort_order,
      nowIso,
      nowIso,
    );

    return c.json({ task: fetchTaskById(db, userId, newId), mode: 'created' }, 201);
  });

  app.delete('/api/tasks/:id', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const id = c.req.param('id');
    const existing = db
      .prepare('SELECT id, image_id, completion_image_id FROM tasks WHERE id = ? AND user_id = ?')
      .get(id, userId) as
      | { id: string; image_id: string | null; completion_image_id: string | null }
      | undefined;

    if (!existing) {
      return c.json({ error: 'Task not found.' }, 404);
    }

    db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(id, userId);
    if (existing.image_id) {
      await cleanupOrphanImage(db, userId, existing.image_id, imageStorage);
    }
    if (existing.completion_image_id) {
      await cleanupOrphanImage(db, userId, existing.completion_image_id, imageStorage);
    }
    return c.json({ ok: true });
  });

  // --- Calendar Month Summary ---
  app.get('/api/calendar', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const clientToday = c.get('clientToday');
    ensureRolloverForDate(db, userId, clientToday);

    const monthParam = c.req.query('month') ?? clientToday.slice(0, 7);
    const ym = parsePlainYearMonth(monthParam);
    if (!ym) {
      return c.json({ error: 'Invalid month parameter (expected YYYY-MM).' }, 400);
    }

    const startDate = ym.toPlainDate({ day: 1 }).toString();
    const endDate = ym.toPlainDate({ day: ym.daysInMonth }).toString();

    const rows = db
      .prepare(
        `SELECT
           scheduled_date,
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed,
           COALESCE(SUM(CASE WHEN status = 'rolled_over' THEN 1 ELSE 0 END), 0) AS rolled_over
         FROM tasks
         WHERE user_id = ? AND scheduled_date >= ? AND scheduled_date <= ?
         GROUP BY scheduled_date
         ORDER BY scheduled_date ASC`,
      )
      .all(userId, startDate, endDate) as unknown as Array<{
      scheduled_date: string;
      total: number;
      completed: number;
      rolled_over: number;
    }>;

    const days: Record<
      string,
      {
        date: string;
        total: number;
        completed: number;
        pending: number;
        rolledOver: number;
        completionRate: number;
        incompletionPct: number;
      }
    > = {};

    let monthTotal = 0;
    let monthCompleted = 0;
    let greenDays = 0;
    let pendingDays = 0;

    for (const r of rows) {
      const pending = r.total - r.completed;
      const completionRate = r.total > 0 ? Math.round((r.completed / r.total) * 1000) / 10 : 0;
      const incompletionPct = r.total > 0 ? Math.round((pending / r.total) * 1000) / 10 : 0;
      days[r.scheduled_date] = {
        date: r.scheduled_date,
        total: r.total,
        completed: r.completed,
        pending,
        rolledOver: r.rolled_over,
        completionRate,
        incompletionPct,
      };
      monthTotal += r.total;
      monthCompleted += r.completed;
      if (r.total > 0 && pending === 0) greenDays += 1;
      if (pending > 0) pendingDays += 1;
    }

    return c.json({
      month: ym.toString(),
      today: clientToday,
      daysInMonth: ym.daysInMonth,
      firstWeekday: ym.toPlainDate({ day: 1 }).dayOfWeek,
      summary: {
        total: monthTotal,
        completed: monthCompleted,
        pending: monthTotal - monthCompleted,
        greenDays,
        pendingDays,
      },
      days,
    });
  });

  // --- Reporting & Growth Analytics ---
  app.get('/api/analytics', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const clientToday = c.get('clientToday');
    const clientTz = c.get('clientTz');
    ensureRolloverForDate(db, userId, clientToday);

    const rawPeriod = c.req.query('period') ?? 'day';
    const validPeriods: AnalyticsPeriod[] = ['day', 'week', 'month', 'year'];
    const period: AnalyticsPeriod = validPeriods.includes(rawPeriod as AnalyticsPeriod)
      ? (rawPeriod as AnalyticsPeriod)
      : 'day';

    const report = computeAnalytics(db, userId, period, clientToday, clientTz);
    return c.json(report);
  });

  // --- Motivational Quotes ---
  app.get('/api/quotes', (c) => {
    const db = box.db;
    return c.json({
      quotes: listQuotes(db, { activeOnly: true }),
      aiConfigured: isAiConfigured(db),
    });
  });

  app.get('/api/quotes/random', (c) => {
    const db = box.db;
    const excludeId = c.req.query('excludeId') ?? null;
    const quote = pickRandomActiveQuote(db, excludeId);
    return c.json({
      quote,
      aiConfigured: isAiConfigured(db),
    });
  });

  app.post('/api/quotes/:id/explain', async (c) => {
    const db = box.db;
    const id = c.req.param('id');
    const existing = getQuoteById(db, id);
    if (!existing || (!existing.is_active && c.get('userRole') !== 'super_admin')) {
      return c.json({ error: 'Quote not found.' }, 404);
    }

    if (existing.meaning.trim() !== '') {
      return c.json({ quote: serializeQuote(existing), cached: true });
    }

    try {
      const meaning = (await generateQuoteExplanation(db, existing.text, existing.author)).slice(0, 4000);
      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE quotes SET meaning = ?, meaning_source = 'ai', updated_at = ? WHERE id = ?`,
      ).run(meaning, nowIso, id);
      return c.json({ quote: serializeQuote(getQuoteById(db, id)!), cached: false });
    } catch (err) {
      if (err instanceof AiNotConfiguredError) {
        return c.json({ error: err.message, code: 'AI_NOT_CONFIGURED' }, 503);
      }
      if (err instanceof AiProviderError) {
        return c.json({ error: err.message }, 502);
      }
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to generate AI quote explanation.' },
        502,
      );
    }
  });

  // --- Full Offline Sync Snapshot ---
  app.get('/api/sync/snapshot', (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const clientToday = c.get('clientToday');
    const rolledOverThisCheck = ensureRolloverForDate(db, userId, clientToday);

    const categories = listCategories(db, userId);
    const projects = listProjects(db, userId);
    const quotes = listQuotes(db, { activeOnly: true });
    const aiConfigured = isAiConfigured(db);
    const taskRows = db
      .prepare(
        `SELECT t.*,
                c.name AS category_name, c.color AS category_color, c.icon AS category_icon,
                p.name AS project_name, p.color AS project_color
         FROM tasks t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.user_id = ?
         ORDER BY
           t.scheduled_date ASC,
           CASE t.status WHEN 'pending' THEN 0 WHEN 'rolled_over' THEN 1 ELSE 2 END,
           CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
           t.sort_order ASC,
           t.created_at ASC`,
      )
      .all(userId) as unknown as TaskRowWithRelations[];

    return c.json({
      today: clientToday,
      rolledOverThisCheck,
      categories,
      projects,
      tasks: taskRows.map(serializeTask),
      quotes,
      aiConfigured,
    });
  });

  // --- Personal Data Export & Restore (Privacy / Portability) ---
  app.get('/api/export', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    const includeImages = c.req.query('includeImages') !== '0';

    const categories = listCategories(db, userId);
    const projects = listProjects(db, userId);
    const tasks = db
      .prepare(
        `SELECT t.*,
                c.name AS category_name, c.color AS category_color, c.icon AS category_icon,
                p.name AS project_name, p.color AS project_color
         FROM tasks t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.user_id = ?
         ORDER BY t.scheduled_date ASC, t.created_at ASC`,
      )
      .all(userId) as unknown as TaskRowWithRelations[];

    const images: Array<{ id: string; mimeType: string; filename: string; dataBase64: string }> = [];
    if (includeImages) {
      const imgRows = db
        .prepare('SELECT id, storage_backend, s3_key, mime_type, filename, data FROM images WHERE user_id = ?')
        .all(userId) as Array<ImageRecordRow & { id: string; filename: string }>;
      for (const row of imgRows) {
        const resolved = await imageStorage.readImage(row);
        if (!resolved || resolved.data.byteLength === 0) continue;
        images.push({
          id: row.id,
          mimeType: resolved.mimeType,
          filename: row.filename,
          dataBase64: Buffer.from(resolved.data).toString('base64'),
        });
      }
    }

    return c.json({
      exportedAt: new Date().toISOString(),
      app: 'Taskman',
      categories,
      projects,
      tasks: tasks.map(serializeTask),
      images,
    });
  });

  app.post('/api/import', async (c) => {
    const db = box.db;
    const userId = c.get('userId');
    let body: { data?: unknown; mode?: unknown } | Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON backup payload.' }, 400);
    }

    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    const payload = 'data' in body && body.data ? body.data : body;

    try {
      const stats = await importUserBackupJson(db, userId, payload, mode, imageStorage);
      return c.json({ ok: true, mode, ...stats });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to import JSON backup.' },
        400,
      );
    }
  });

  return app;
}
