import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Hono } from 'hono';
import {
  getSchemaVersion,
  isDatabaseOutsideAppDir,
  type DatabaseBox,
  type DbInvite,
  type DbUser,
  type UserRole,
} from './db.js';
import { createNoopDbCloudSync, type DbCloudSync } from './dbCloudSync.js';
import {
  getUserByEmail,
  getUserById,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  revokeAllUserSessions,
} from './auth.js';
import { createSqliteBinaryBackup, restoreSqliteDatabaseFromBuffer } from './backup.js';
import { createSqliteImageStorage, type ImageStorage } from './imageStorage.js';
import {
  AiNotConfiguredError,
  AiProviderError,
  generateQuoteExplanation,
  getPublicAiSettings,
  isAiConfigured,
  updateAiSettings,
} from './ai.js';
import { getQuoteById, listQuotes, serializeQuote } from './quotes.js';

export type AdminRouteVariables = {
  userId: number;
  userEmail: string;
  userRole: UserRole;
  sessionId: string;
  clientToday: string;
  clientTz: string;
};

const MAX_DB_UPLOAD_BYTES = 100 * 1024 * 1024;

export function registerAdminRoutes(
  app: Hono<{ Variables: AdminRouteVariables }>,
  getBox: () => DatabaseBox,
  imageStorage: ImageStorage = createSqliteImageStorage(),
  dbCloudSync: DbCloudSync = createNoopDbCloudSync(),
) {
  app.use('/api/admin/*', async (c, next) => {
    if (c.get('userRole') !== 'super_admin') {
      return c.json({ error: 'Super admin privileges required.' }, 403);
    }
    await next();
  });

  app.get('/api/admin/overview', (c) => {
    const box = getBox();
    const db = box.db;

    const totalUsers = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
    const activeUsers = (
      db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1').get() as { cnt: number }
    ).cnt;
    const totalTasks = (db.prepare('SELECT COUNT(*) AS cnt FROM tasks').get() as { cnt: number }).cnt;
    const totalImages = (db.prepare('SELECT COUNT(*) AS cnt FROM images').get() as { cnt: number }).cnt;
    const nowIso = new Date().toISOString();
    const activeInvites = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM invites
           WHERE revoked_at IS NULL
             AND uses_count < max_uses
             AND (expires_at IS NULL OR expires_at > ?)`,
        )
        .get(nowIso) as { cnt: number }
    ).cnt;

    let dbSizeBytes = 0;
    if (box.dbPath !== ':memory:' && fs.existsSync(box.dbPath)) {
      dbSizeBytes = fs.statSync(box.dbPath).size;
      const walPath = `${box.dbPath}-wal`;
      if (fs.existsSync(walPath)) {
        dbSizeBytes += fs.statSync(walPath).size;
      }
    }

    return c.json({
      totalUsers,
      activeUsers,
      totalTasks,
      totalImages,
      activeInvites,
      dbSizeBytes,
      dbPath: box.dbPath === ':memory:' ? ':memory:' : box.dbPath,
      dbOutsideAppDir: isDatabaseOutsideAppDir(box.dbPath),
      schemaVersion: getSchemaVersion(db),
      imageStorageMode: imageStorage.mode,
      s3Bucket: imageStorage.bucketName,
      s3DbSync: dbCloudSync.getStatus(),
    });
  });

  app.get('/api/admin/users', (c) => {
    const db = getBox().db;
    const nowIso = new Date().toISOString();
    const rows = db
      .prepare(
        `SELECT
           u.id,
           u.email,
           u.role,
           u.display_name,
           u.avatar_image_id,
           u.is_active,
           u.created_at,
           u.updated_at,
           (SELECT COUNT(*) FROM tasks t WHERE t.user_id = u.id) AS task_count,
           (SELECT COUNT(*) FROM tasks t WHERE t.user_id = u.id AND t.status = 'completed') AS completed_count,
           (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions
         FROM users u
         ORDER BY CASE u.role WHEN 'super_admin' THEN 0 ELSE 1 END, u.id ASC`,
      )
      .all(nowIso) as Array<
      DbUser & {
        task_count: number;
        completed_count: number;
        active_sessions: number;
      }
    >;

    return c.json({
      users: rows.map((u) => ({
        id: u.id,
        email: u.email,
        displayName: u.display_name,
        role: u.role,
        isActive: Boolean(u.is_active),
        avatarImageId: u.avatar_image_id,
        avatarUrl: u.avatar_image_id ? `/api/images/${u.avatar_image_id}` : null,
        taskCount: u.task_count,
        completedCount: u.completed_count,
        activeSessionsCount: u.active_sessions,
        createdAt: u.created_at,
        updatedAt: u.updated_at,
      })),
    });
  });

  app.patch('/api/admin/users/:id', async (c) => {
    const db = getBox().db;
    const targetId = Number(c.req.param('id'));
    const currentUserId = c.get('userId');
    if (!Number.isInteger(targetId) || targetId < 1) {
      return c.json({ error: 'Invalid user ID.' }, 400);
    }

    const target = getUserById(db, targetId);
    if (!target) {
      return c.json({ error: 'User not found.' }, 404);
    }

    let body: { displayName?: unknown; email?: unknown; isActive?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const displayName =
      typeof body.displayName === 'string'
        ? body.displayName.trim().slice(0, 80)
        : target.display_name;

    let email = target.email;
    if (typeof body.email === 'string') {
      const normalized = normalizeEmail(body.email);
      if (!isValidEmail(normalized)) {
        return c.json({ error: 'Please enter a valid email address.' }, 400);
      }
      const existingEmail = getUserByEmail(db, normalized);
      if (existingEmail && existingEmail.id !== target.id) {
        return c.json({ error: 'That email address is already in use.' }, 409);
      }
      email = normalized;
    }

    let isActive = target.is_active;
    if (typeof body.isActive === 'boolean') {
      if (target.id === currentUserId && !body.isActive) {
        return c.json({ error: 'Super admin cannot suspend their own account.' }, 400);
      }
      isActive = body.isActive ? 1 : 0;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      'UPDATE users SET display_name = ?, email = ?, is_active = ?, updated_at = ? WHERE id = ?',
    ).run(displayName, email, isActive, nowIso, target.id);

    if (!isActive) {
      revokeAllUserSessions(db, target.id);
    }

    const updated = getUserById(db, target.id)!;
    return c.json({
      user: {
        id: updated.id,
        email: updated.email,
        displayName: updated.display_name,
        role: updated.role,
        isActive: Boolean(updated.is_active),
        avatarImageId: updated.avatar_image_id,
        avatarUrl: updated.avatar_image_id ? `/api/images/${updated.avatar_image_id}` : null,
        createdAt: updated.created_at,
        updatedAt: updated.updated_at,
      },
    });
  });

  app.post('/api/admin/users/:id/reset-password', async (c) => {
    const db = getBox().db;
    const targetId = Number(c.req.param('id'));
    if (!Number.isInteger(targetId) || targetId < 1) {
      return c.json({ error: 'Invalid user ID.' }, 400);
    }

    const target = getUserById(db, targetId);
    if (!target) {
      return c.json({ error: 'User not found.' }, 404);
    }

    let body: { newPassword?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (newPassword.length < 8 || newPassword.length > 256) {
      return c.json({ error: 'New password must be between 8 and 256 characters.' }, 400);
    }

    const hash = hashPassword(newPassword);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hash,
      new Date().toISOString(),
      target.id,
    );
    revokeAllUserSessions(db, target.id);
    return c.json({ ok: true });
  });

  app.post('/api/admin/users/:id/revoke-sessions', (c) => {
    const db = getBox().db;
    const targetId = Number(c.req.param('id'));
    if (!Number.isInteger(targetId) || targetId < 1) {
      return c.json({ error: 'Invalid user ID.' }, 400);
    }
    const target = getUserById(db, targetId);
    if (!target) {
      return c.json({ error: 'User not found.' }, 404);
    }
    revokeAllUserSessions(db, target.id);
    return c.json({ ok: true });
  });

  app.delete('/api/admin/users/:id', async (c) => {
    const db = getBox().db;
    const targetId = Number(c.req.param('id'));
    const currentUserId = c.get('userId');
    if (!Number.isInteger(targetId) || targetId < 1) {
      return c.json({ error: 'Invalid user ID.' }, 400);
    }
    if (targetId === currentUserId) {
      return c.json({ error: 'Super admin cannot delete their own account.' }, 400);
    }

    const target = getUserById(db, targetId);
    if (!target) {
      return c.json({ error: 'User not found.' }, 404);
    }
    if (target.role === 'super_admin') {
      return c.json({ error: 'Cannot delete a super admin account.' }, 400);
    }

    const s3Images = db
      .prepare("SELECT storage_backend, s3_key FROM images WHERE user_id = ? AND storage_backend = 's3'")
      .all(targetId) as Array<{ storage_backend: string; s3_key: string | null }>;

    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);

    for (const img of s3Images) {
      await imageStorage.deleteImage(img).catch((err) => {
        console.warn('[admin] Failed to delete S3 image on user removal:', err);
      });
    }

    return c.json({ ok: true });
  });

  // --- Invitations ---
  app.get('/api/admin/invites', (c) => {
    const db = getBox().db;
    const rows = db
      .prepare('SELECT * FROM invites ORDER BY created_at DESC')
      .all() as unknown as DbInvite[];

    return c.json({
      invites: rows.map((inv) => ({
        id: inv.id,
        token: inv.token,
        email: inv.email,
        note: inv.note,
        maxUses: inv.max_uses,
        usesCount: inv.uses_count,
        createdAt: inv.created_at,
        expiresAt: inv.expires_at,
        revokedAt: inv.revoked_at,
        lastUsedByEmail: inv.last_used_by_email,
        lastUsedAt: inv.last_used_at,
      })),
    });
  });

  app.post('/api/admin/invites', async (c) => {
    const db = getBox().db;
    const adminId = c.get('userId');
    let body: { email?: unknown; note?: unknown; maxUses?: unknown; expiresInDays?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    let email: string | null = null;
    if (typeof body.email === 'string' && body.email.trim() !== '') {
      const normalized = normalizeEmail(body.email);
      if (!isValidEmail(normalized)) {
        return c.json({ error: 'Please enter a valid invited email address.' }, 400);
      }
      if (getUserByEmail(db, normalized)) {
        return c.json({ error: `A user with email "${normalized}" already exists.` }, 409);
      }
      email = normalized;
    }

    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 120) : '';
    const maxUsesRaw = typeof body.maxUses === 'number' ? Math.round(body.maxUses) : 1;
    const maxUses = Number.isFinite(maxUsesRaw) ? Math.max(1, Math.min(100, maxUsesRaw)) : 1;

    let expiresAt: string | null = null;
    if (typeof body.expiresInDays === 'number' && Number.isFinite(body.expiresInDays) && body.expiresInDays > 0) {
      const days = Math.min(365, Math.round(body.expiresInDays));
      expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    }

    const id = crypto.randomUUID();
    const token = crypto.randomBytes(18).toString('base64url');
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO invites (id, token, email, note, max_uses, uses_count, created_by, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(id, token, email, note, maxUses, adminId, nowIso, expiresAt);

    return c.json(
      {
        invite: {
          id,
          token,
          email,
          note,
          maxUses,
          usesCount: 0,
          createdAt: nowIso,
          expiresAt,
          revokedAt: null,
          lastUsedByEmail: null,
          lastUsedAt: null,
        },
      },
      201,
    );
  });

  app.delete('/api/admin/invites/:id', (c) => {
    const db = getBox().db;
    const id = c.req.param('id');
    const existing = db.prepare('SELECT id FROM invites WHERE id = ?').get(id);
    if (!existing) {
      return c.json({ error: 'Invite not found.' }, 404);
    }
    db.prepare('UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(
      new Date().toISOString(),
      id,
    );
    return c.json({ ok: true });
  });

  // --- Full SQLite Database Backup & Restore ---
  app.get('/api/admin/db/backup', async (c) => {
    const db = getBox().db;
    const bytes = await createSqliteBinaryBackup(db);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
    c.header('Content-Type', 'application/octet-stream');
    c.header('Content-Disposition', `attachment; filename="mytasks-db-${stamp}.db"`);
    c.header('Cache-Control', 'no-store');
    return c.body(new Uint8Array(bytes));
  });

  app.post('/api/admin/db/restore', async (c) => {
    const box = getBox();
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      return c.json({ error: 'Please upload a SQLite .db file.' }, 400);
    }

    const file = form.get('file');
    if (!(file instanceof File)) {
      return c.json({ error: 'Please attach a SQLite .db backup file.' }, 400);
    }
    if (file.size === 0 || file.size > MAX_DB_UPLOAD_BYTES) {
      return c.json({ error: 'Database file must be between 1 byte and 100 MB.' }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      const result = await restoreSqliteDatabaseFromBuffer(box, bytes, {
        userId: c.get('userId'),
        sessionId: c.get('sessionId'),
      });
      return c.json({
        ok: true,
        ...result,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to restore SQLite database.' },
        400,
      );
    }
  });

  app.post('/api/admin/db/sync-s3', async (c) => {
    if (!dbCloudSync.enabled) {
      return c.json(
        { error: 'S3 database cloud sync is not active on this environment.' },
        400,
      );
    }
    const box = getBox();
    try {
      const result = await dbCloudSync.syncNow(box.db, { allowEmpty: false });
      return c.json({
        ok: true,
        ...result,
        status: dbCloudSync.getStatus(),
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to sync database to S3.' },
        502,
      );
    }
  });

  app.post('/api/admin/db/restore-s3', async (c) => {
    if (!dbCloudSync.enabled) {
      return c.json(
        { error: 'S3 database cloud sync is not active on this environment.' },
        400,
      );
    }
    const box = getBox();
    try {
      const result = await dbCloudSync.restoreLatestIntoBox(box, {
        userId: c.get('userId'),
        sessionId: c.get('sessionId'),
      });
      return c.json({
        ok: true,
        ...result,
        status: dbCloudSync.getStatus(),
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to restore database from S3.' },
        400,
      );
    }
  });

  // --- AI Provider Settings (for Quote Explanations) ---
  app.get('/api/admin/ai-settings', (c) => {
    const db = getBox().db;
    return c.json({ settings: getPublicAiSettings(db) });
  });

  app.put('/api/admin/ai-settings', async (c) => {
    const db = getBox().db;
    let body: { provider?: unknown; model?: unknown; apiKey?: unknown; clearApiKey?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const settings = updateAiSettings(db, body);
    return c.json({ settings });
  });

  // --- Motivational Quotes Management ---
  app.get('/api/admin/quotes', (c) => {
    const db = getBox().db;
    return c.json({
      quotes: listQuotes(db, { activeOnly: false }),
      aiConfigured: isAiConfigured(db),
    });
  });

  app.post('/api/admin/quotes', async (c) => {
    const db = getBox().db;
    const adminId = c.get('userId');
    let body: {
      text?: unknown;
      author?: unknown;
      meaning?: unknown;
      isActive?: unknown;
      generateAiMeaning?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (text.length < 3 || text.length > 500) {
      return c.json({ error: 'Quote text must be between 3 and 500 characters.' }, 400);
    }

    const author = typeof body.author === 'string' ? body.author.trim().slice(0, 120) : '';
    let meaning = typeof body.meaning === 'string' ? body.meaning.trim().slice(0, 4000) : '';
    let meaningSource: 'none' | 'manual' | 'ai' = meaning ? 'manual' : 'none';
    const isActive = body.isActive === false ? 0 : 1;

    let aiWarning: string | null = null;
    if (!meaning && body.generateAiMeaning === true) {
      try {
        meaning = (await generateQuoteExplanation(db, text, author)).slice(0, 4000);
        meaningSource = meaning ? 'ai' : 'none';
      } catch (err) {
        aiWarning = err instanceof Error ? err.message : 'Could not generate AI meaning.';
      }
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO quotes (id, text, author, meaning, meaning_source, is_active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, text, author, meaning, meaningSource, isActive, adminId, nowIso, nowIso);

    const created = getQuoteById(db, id)!;
    return c.json({ quote: serializeQuote(created), aiWarning }, 201);
  });

  app.patch('/api/admin/quotes/:id', async (c) => {
    const db = getBox().db;
    const id = c.req.param('id');
    const existing = getQuoteById(db, id);
    if (!existing) {
      return c.json({ error: 'Quote not found.' }, 404);
    }

    let body: { text?: unknown; author?: unknown; meaning?: unknown; isActive?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }

    const text = typeof body.text === 'string' ? body.text.trim() : existing.text;
    if (text.length < 3 || text.length > 500) {
      return c.json({ error: 'Quote text must be between 3 and 500 characters.' }, 400);
    }

    const author =
      typeof body.author === 'string' ? body.author.trim().slice(0, 120) : existing.author;

    let meaning = existing.meaning;
    let meaningSource = existing.meaning_source;
    if (typeof body.meaning === 'string') {
      meaning = body.meaning.trim().slice(0, 4000);
      meaningSource = meaning ? (meaning !== existing.meaning ? 'manual' : existing.meaning_source) : 'none';
    }

    const isActive =
      typeof body.isActive === 'boolean' ? (body.isActive ? 1 : 0) : existing.is_active;

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE quotes
       SET text = ?, author = ?, meaning = ?, meaning_source = ?, is_active = ?, updated_at = ?
       WHERE id = ?`,
    ).run(text, author, meaning, meaningSource, isActive, nowIso, id);

    return c.json({ quote: serializeQuote(getQuoteById(db, id)!) });
  });

  app.post('/api/admin/quotes/:id/generate-meaning', async (c) => {
    const db = getBox().db;
    const id = c.req.param('id');
    const existing = getQuoteById(db, id);
    if (!existing) {
      return c.json({ error: 'Quote not found.' }, 404);
    }

    try {
      const meaning = (await generateQuoteExplanation(db, existing.text, existing.author)).slice(0, 4000);
      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE quotes SET meaning = ?, meaning_source = 'ai', updated_at = ? WHERE id = ?`,
      ).run(meaning, nowIso, id);
      return c.json({ quote: serializeQuote(getQuoteById(db, id)!) });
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

  app.delete('/api/admin/quotes/:id', (c) => {
    const db = getBox().db;
    const id = c.req.param('id');
    const existing = getQuoteById(db, id);
    if (!existing) {
      return c.json({ error: 'Quote not found.' }, 404);
    }
    db.prepare('DELETE FROM quotes WHERE id = ?').run(id);
    return c.json({ ok: true });
  });
}
