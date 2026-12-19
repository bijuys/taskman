import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase, type DatabaseBox, type DatabaseSync, type DbUser } from './db.js';
import { isValidDeadline, parsePlainDate } from './date.js';
import { createSqliteImageStorage, type ImageStorage, type StoredImageMeta } from './imageStorage.js';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf-8');
const VALID_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);
const VALID_STATUSES = new Set(['pending', 'completed', 'rolled_over']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export async function createSqliteBinaryBackup(db: DatabaseSync): Promise<Uint8Array> {
  const tmpFile = path.join(os.tmpdir(), `mytasks-backup-${Date.now()}-${crypto.randomUUID()}.db`);
  try {
    await db.backup(tmpFile);
    return new Uint8Array(fs.readFileSync(tmpFile));
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

export interface RestoreDbResult {
  restoredUsers: number;
  restoredTasks: number;
  preservedCurrentAdmin: boolean;
  safetyBackupPath: string | null;
}

function preserveSessionForUser(
  db: DatabaseSync,
  session:
    | {
        id: string;
        user_id: number;
        created_at: string;
        expires_at: string;
        user_agent: string;
      }
    | undefined,
  targetUserId: number,
) {
  if (!session) return;
  db.prepare(
    `INSERT OR REPLACE INTO sessions (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(session.id, targetUserId, session.created_at, session.expires_at, session.user_agent);
}

export async function restoreSqliteDatabaseFromBuffer(
  box: DatabaseBox,
  bytes: Uint8Array,
  currentContext: { userId: number; sessionId: string },
): Promise<RestoreDbResult> {
  if (bytes.byteLength < 100 || !Buffer.from(bytes.subarray(0, 16)).equals(SQLITE_HEADER)) {
    throw new Error('Invalid SQLite database file (missing SQLite format 3 header).');
  }

  const stagedPath = path.join(
    os.tmpdir(),
    `mytasks-restore-${Date.now()}-${crypto.randomUUID()}.db`,
  );

  try {
    fs.writeFileSync(stagedPath, bytes);

    // 1. Validate integrity and required core tables before migrating
    const probe = new Database(stagedPath);
    try {
      const integrity = probe.pragma('quick_check', { simple: true });
      if (integrity !== 'ok') {
        throw new Error(`SQLite integrity check failed: ${String(integrity)}`);
      }
      const tables = probe
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const names = new Set(tables.map((t) => t.name));
      if (!names.has('users') || !names.has('tasks') || !names.has('categories')) {
        throw new Error('Uploaded database does not contain Taskman tables (users, categories, tasks).');
      }
    } finally {
      probe.close();
    }

    // Capture current super admin & session before replacing DB
    const currentAdmin = box.db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(currentContext.userId) as DbUser | undefined;
    const currentSession = box.db
      .prepare('SELECT * FROM sessions WHERE id = ? AND user_id = ?')
      .get(currentContext.sessionId, currentContext.userId) as
      | {
          id: string;
          user_id: number;
          created_at: string;
          expires_at: string;
          user_agent: string;
        }
      | undefined;

    // 2. Run schema migration on staged DB (retains legacy users as `role = 'user'`)
    const migrated = createDatabase(stagedPath);
    let preservedCurrentAdmin = false;
    let restoredUsers = 0;
    let restoredTasks = 0;

    try {
      const existingAdmin = migrated
        .prepare("SELECT id, email FROM users WHERE role = 'super_admin' LIMIT 1")
        .get() as { id: number; email: string } | undefined;

      if (existingAdmin && currentAdmin && existingAdmin.email.toLowerCase() === currentAdmin.email.toLowerCase()) {
        preserveSessionForUser(migrated, currentSession, existingAdmin.id);
      } else if (!existingAdmin && currentAdmin) {
        const sameEmailUser = migrated
          .prepare('SELECT id FROM users WHERE lower(email) = lower(?)')
          .get(currentAdmin.email) as { id: number } | undefined;

        if (sameEmailUser) {
          migrated
            .prepare("UPDATE users SET role = 'super_admin', is_active = 1 WHERE id = ?")
            .run(sameEmailUser.id);
          preserveSessionForUser(migrated, currentSession, sameEmailUser.id);
        } else {
          const insertResult = migrated
            .prepare(
              `INSERT INTO users (
                 email, password_hash, role, display_name, avatar_image_id, is_active, created_at, updated_at
               ) VALUES (?, ?, 'super_admin', ?, NULL, 1, ?, ?)`,
            )
            .run(
              currentAdmin.email,
              currentAdmin.password_hash,
              currentAdmin.display_name,
              currentAdmin.created_at,
              new Date().toISOString(),
            );
          const newAdminId = Number(insertResult.lastInsertRowid);
          preserveSessionForUser(migrated, currentSession, newAdminId);
        }
        preservedCurrentAdmin = true;
      }

      const userRow = migrated.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
      const taskRow = migrated.prepare('SELECT COUNT(*) AS cnt FROM tasks').get() as { cnt: number };
      restoredUsers = userRow.cnt;
      restoredTasks = taskRow.cnt;
    } finally {
      migrated.close();
    }

    // 3. Create pre-restore safety backup and swap database cleanly
    let safetyBackupPath: string | null = null;
    if (box.dbPath === ':memory:') {
      throw new Error('Cannot replace an in-memory database file directly.');
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    safetyBackupPath = `${box.dbPath}.pre-restore-${stamp}.bak`;
    await box.db.backup(safetyBackupPath);

    box.db.close();
    fs.rmSync(`${box.dbPath}-wal`, { force: true });
    fs.rmSync(`${box.dbPath}-shm`, { force: true });
    fs.copyFileSync(stagedPath, box.dbPath);
    box.db = createDatabase(box.dbPath);

    return {
      restoredUsers,
      restoredTasks,
      preservedCurrentAdmin,
      safetyBackupPath,
    };
  } finally {
    fs.rmSync(stagedPath, { force: true });
  }
}

export interface ImportedBackupStats {
  categoriesImported: number;
  projectsImported: number;
  tasksImported: number;
  imagesImported: number;
}

export async function importUserBackupJson(
  db: DatabaseSync,
  userId: number,
  rawPayload: unknown,
  mode: 'merge' | 'replace' = 'merge',
  imageStorage: ImageStorage = createSqliteImageStorage(),
): Promise<ImportedBackupStats> {
  if (!rawPayload || typeof rawPayload !== 'object') {
    throw new Error('Invalid JSON backup structure.');
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawCategories = Array.isArray(payload.categories) ? payload.categories : [];
  const rawProjects = Array.isArray(payload.projects) ? payload.projects : [];
  const rawTasks = Array.isArray(payload.tasks) ? payload.tasks : [];
  const rawImages = Array.isArray(payload.images) ? payload.images : [];

  if (rawTasks.length === 0 && rawCategories.length === 0 && rawProjects.length === 0) {
    throw new Error('Backup file does not contain any categories, projects, or tasks.');
  }

  let categoriesImported = 0;
  let projectsImported = 0;
  let tasksImported = 0;
  let imagesImported = 0;

  const nowIso = new Date().toISOString();
  const imageIdMap = new Map<string, string>();
  const preparedImages: Array<{ targetId: string; meta: StoredImageMeta }> = [];
  const checkImageOwner = db.prepare('SELECT user_id FROM images WHERE id = ?');

  // Pre-convert and upload any S3 images before opening SQLite's write transaction.
  try {
    for (const item of rawImages) {
      if (!item || typeof item !== 'object') continue;
      const img = item as Record<string, unknown>;
      const oldId = typeof img.id === 'string' ? img.id : '';
      const mimeType = typeof img.mimeType === 'string' ? img.mimeType : '';
      const b64 = typeof img.dataBase64 === 'string' ? img.dataBase64 : '';
      if (!oldId || !VALID_IMAGE_TYPES.has(mimeType) || !b64 || imageIdMap.has(oldId)) continue;

      const bytes = Buffer.from(b64, 'base64');
      if (bytes.byteLength === 0 || bytes.byteLength > 4 * 1024 * 1024) continue;

      const ownerRow = checkImageOwner.get(oldId) as { user_id: number } | undefined;
      if (ownerRow && ownerRow.user_id === userId) {
        imageIdMap.set(oldId, oldId);
        continue;
      }

      const targetId = ownerRow ? crypto.randomUUID() : oldId;
      imageIdMap.set(oldId, targetId);

      const filename =
        typeof img.filename === 'string' && img.filename.trim()
          ? img.filename.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80)
          : 'restored-image.webp';
      const meta = await imageStorage.saveImage({
        userId,
        imageId: targetId,
        bytes,
        mimeType,
        filename,
      });
      preparedImages.push({ targetId, meta });
    }
  } catch (err) {
    for (const prepared of preparedImages) {
      await imageStorage
        .deleteImage({ storage_backend: prepared.meta.storageBackend, s3_key: prepared.meta.s3Key })
        .catch(() => {});
    }
    throw err;
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    if (mode === 'replace') {
      db.prepare('DELETE FROM tasks WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM projects WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM categories WHERE user_id = ?').run(userId);
    }

    const categoryIdMap = new Map<string, string>();
    const projectIdMap = new Map<string, string>();
    const taskIdMap = new Map<string, string>();

    const insertImage = db.prepare(
      `INSERT OR IGNORE INTO images (
         id, user_id, mime_type, filename, data, size_bytes, created_at, storage_backend, s3_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const { targetId, meta } of preparedImages) {
      const result = insertImage.run(
        targetId,
        userId,
        meta.mimeType,
        meta.filename,
        meta.data,
        meta.sizeBytes,
        nowIso,
        meta.storageBackend,
        meta.s3Key,
      );
      if (result.changes > 0) {
        imagesImported += 1;
      }
    }

    const findCatByName = db.prepare(
      'SELECT id FROM categories WHERE user_id = ? AND lower(name) = lower(?)',
    );
    const checkCatOwner = db.prepare('SELECT user_id FROM categories WHERE id = ?');
    const insertCat = db.prepare(
      `INSERT INTO categories (id, user_id, name, color, icon, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const item of rawCategories) {
      if (!item || typeof item !== 'object') continue;
      const cat = item as Record<string, unknown>;
      const oldId = typeof cat.id === 'string' ? cat.id : '';
      const name = typeof cat.name === 'string' ? cat.name.trim().slice(0, 40) : '';
      if (!name) continue;

      const existingByName = findCatByName.get(userId, name) as { id: string } | undefined;
      if (existingByName) {
        if (oldId) categoryIdMap.set(oldId, existingByName.id);
        continue;
      }

      const ownerRow = oldId
        ? (checkCatOwner.get(oldId) as { user_id: number } | undefined)
        : undefined;
      const newId = !oldId || ownerRow ? crypto.randomUUID() : oldId;
      if (oldId) categoryIdMap.set(oldId, newId);

      const color =
        typeof cat.color === 'string' && HEX_COLOR_RE.test(cat.color) ? cat.color : '#3b82f6';
      const icon = typeof cat.icon === 'string' && cat.icon.trim() ? cat.icon.trim().slice(0, 32) : 'folder';
      const sortOrderRaw = cat.sortOrder ?? cat.sort_order;
      const sortOrder = typeof sortOrderRaw === 'number' && Number.isFinite(sortOrderRaw) ? sortOrderRaw : 0;
      const createdAt =
        typeof cat.createdAt === 'string'
          ? cat.createdAt
          : typeof cat.created_at === 'string'
            ? cat.created_at
            : nowIso;

      insertCat.run(newId, userId, name, color, icon, sortOrder, createdAt);
      categoriesImported += 1;
    }

    const findProjByName = db.prepare(
      'SELECT id FROM projects WHERE user_id = ? AND lower(name) = lower(?)',
    );
    const checkProjOwner = db.prepare('SELECT user_id FROM projects WHERE id = ?');
    const insertProj = db.prepare(
      `INSERT INTO projects (id, user_id, category_id, name, color, description, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const item of rawProjects) {
      if (!item || typeof item !== 'object') continue;
      const proj = item as Record<string, unknown>;
      const oldId = typeof proj.id === 'string' ? proj.id : '';
      const name = typeof proj.name === 'string' ? proj.name.trim().slice(0, 60) : '';
      if (!name) continue;

      const existingByName = findProjByName.get(userId, name) as { id: string } | undefined;
      if (existingByName) {
        if (oldId) projectIdMap.set(oldId, existingByName.id);
        continue;
      }

      const ownerRow = oldId
        ? (checkProjOwner.get(oldId) as { user_id: number } | undefined)
        : undefined;
      const newId = !oldId || ownerRow ? crypto.randomUUID() : oldId;
      if (oldId) projectIdMap.set(oldId, newId);

      const rawCatId =
        typeof proj.categoryId === 'string'
          ? proj.categoryId
          : typeof proj.category_id === 'string'
            ? proj.category_id
            : null;
      const mappedCatId = rawCatId ? categoryIdMap.get(rawCatId) ?? null : null;
      const color =
        typeof proj.color === 'string' && HEX_COLOR_RE.test(proj.color) ? proj.color : '#6366f1';
      const description =
        typeof proj.description === 'string' ? proj.description.trim().slice(0, 500) : '';
      const sortOrderRaw = proj.sortOrder ?? proj.sort_order;
      const sortOrder = typeof sortOrderRaw === 'number' && Number.isFinite(sortOrderRaw) ? sortOrderRaw : 0;
      const createdAt =
        typeof proj.createdAt === 'string'
          ? proj.createdAt
          : typeof proj.created_at === 'string'
            ? proj.created_at
            : nowIso;

      insertProj.run(newId, userId, mappedCatId, name, color, description, sortOrder, createdAt);
      projectsImported += 1;
    }

    const checkTaskOwner = db.prepare('SELECT id, user_id FROM tasks WHERE id = ?');
    const normalizedTasks: Array<{ newId: string; raw: Record<string, unknown> }> = [];

    for (const item of rawTasks) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const oldId = typeof t.id === 'string' ? t.id : '';
      const title = typeof t.title === 'string' ? t.title.trim().slice(0, 200) : '';
      const schedRaw =
        typeof t.scheduledDate === 'string'
          ? t.scheduledDate
          : typeof t.scheduled_date === 'string'
            ? t.scheduled_date
            : '';
      const parsedDate = parsePlainDate(schedRaw);
      if (!title || !parsedDate) continue;

      const existingTask = oldId
        ? (checkTaskOwner.get(oldId) as { id: string; user_id: number } | undefined)
        : undefined;
      if (existingTask && existingTask.user_id === userId && mode === 'merge') {
        taskIdMap.set(oldId, oldId);
        continue;
      }

      const newId = !oldId || existingTask ? crypto.randomUUID() : oldId;
      if (oldId) taskIdMap.set(oldId, newId);
      normalizedTasks.push({ newId, raw: t });
    }

    const insertTask = db.prepare(
      `INSERT INTO tasks (
         id, user_id, title, description, image_id, completion_image_id, scheduled_date, deadline,
         priority, category_id, project_id, estimated_minutes, auto_rollover, status,
         completed_at, completion_note, root_task_id, origin_date,
         carried_from_task_id, carried_to_task_id, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
    );

    const validImageExists = db.prepare('SELECT id FROM images WHERE id = ? AND user_id = ?');
    const linkTask = db.prepare(
      `UPDATE tasks
       SET root_task_id = ?, carried_from_task_id = ?, carried_to_task_id = ?
       WHERE id = ? AND user_id = ?`,
    );

    for (const { newId, raw: t } of normalizedTasks) {
      const title = String(t.title).trim().slice(0, 200);
      const description = typeof t.description === 'string' ? t.description.trim().slice(0, 4000) : '';
      const rawImgId =
        typeof t.imageId === 'string'
          ? t.imageId
          : typeof t.image_id === 'string'
            ? t.image_id
            : null;
      const mappedImgId = rawImgId ? imageIdMap.get(rawImgId) ?? rawImgId : null;
      const imageId =
        mappedImgId && validImageExists.get(mappedImgId, userId) ? mappedImgId : null;

      const rawCompImgId =
        typeof t.completionImageId === 'string'
          ? t.completionImageId
          : typeof t.completion_image_id === 'string'
            ? t.completion_image_id
            : null;
      const mappedCompImgId = rawCompImgId ? imageIdMap.get(rawCompImgId) ?? rawCompImgId : null;
      const completionImageId =
        mappedCompImgId && validImageExists.get(mappedCompImgId, userId) ? mappedCompImgId : null;

      const scheduledDate = parsePlainDate(
        typeof t.scheduledDate === 'string' ? t.scheduledDate : String(t.scheduled_date),
      )!.toString();
      const rawDeadline = typeof t.deadline === 'string' ? t.deadline.trim() : null;
      const deadline = rawDeadline && isValidDeadline(rawDeadline) ? rawDeadline : null;
      const priority =
        typeof t.priority === 'string' && VALID_PRIORITIES.has(t.priority) ? t.priority : 'medium';

      const rawProjId =
        typeof t.projectId === 'string'
          ? t.projectId
          : typeof t.project_id === 'string'
            ? t.project_id
            : null;
      const projectId = rawProjId ? projectIdMap.get(rawProjId) ?? null : null;

      const rawCatId =
        typeof t.categoryId === 'string'
          ? t.categoryId
          : typeof t.category_id === 'string'
            ? t.category_id
            : null;
      const categoryId = rawCatId ? categoryIdMap.get(rawCatId) ?? null : null;

      const estRaw = t.estimatedMinutes ?? t.estimated_minutes;
      const estimatedMinutes =
        typeof estRaw === 'number' && Number.isFinite(estRaw) && estRaw >= 1 && estRaw <= 1440
          ? Math.round(estRaw)
          : null;

      const autoRollRaw = t.autoRollover ?? t.auto_rollover;
      const autoRollover = autoRollRaw === false || autoRollRaw === 0 ? 0 : 1;
      const status =
        typeof t.status === 'string' && VALID_STATUSES.has(t.status) ? t.status : 'pending';
      const completedAt =
        typeof t.completedAt === 'string'
          ? t.completedAt
          : typeof t.completed_at === 'string'
            ? t.completed_at
            : null;
      const completionNote =
        typeof t.completionNote === 'string'
          ? t.completionNote.slice(0, 4000)
          : typeof t.completion_note === 'string'
            ? t.completion_note.slice(0, 4000)
            : '';
      const originDate =
        typeof t.originDate === 'string'
          ? t.originDate
          : typeof t.origin_date === 'string'
            ? t.origin_date
            : scheduledDate;
      const sortOrderRaw = t.sortOrder ?? t.sort_order;
      const sortOrder = typeof sortOrderRaw === 'number' && Number.isFinite(sortOrderRaw) ? sortOrderRaw : 0;
      const createdAt =
        typeof t.createdAt === 'string'
          ? t.createdAt
          : typeof t.created_at === 'string'
            ? t.created_at
            : nowIso;
      const updatedAt =
        typeof t.updatedAt === 'string'
          ? t.updatedAt
          : typeof t.updated_at === 'string'
            ? t.updated_at
            : nowIso;

      insertTask.run(
        newId,
        userId,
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
        status,
        completedAt,
        completionNote,
        newId,
        originDate,
        sortOrder,
        createdAt,
        updatedAt,
      );
      tasksImported += 1;
    }

    // Pass 2: restore rollover links safely
    for (const { newId, raw: t } of normalizedTasks) {
      const rawRoot =
        typeof t.rootTaskId === 'string'
          ? t.rootTaskId
          : typeof t.root_task_id === 'string'
            ? t.root_task_id
            : null;
      const rawFrom =
        typeof t.carriedFromTaskId === 'string'
          ? t.carriedFromTaskId
          : typeof t.carried_from_task_id === 'string'
            ? t.carried_from_task_id
            : null;
      const rawTo =
        typeof t.carriedToTaskId === 'string'
          ? t.carriedToTaskId
          : typeof t.carried_to_task_id === 'string'
            ? t.carried_to_task_id
            : null;

      const rootId = (rawRoot ? taskIdMap.get(rawRoot) : null) ?? newId;
      const fromId = rawFrom ? taskIdMap.get(rawFrom) ?? null : null;
      const toId = rawTo ? taskIdMap.get(rawTo) ?? null : null;
      linkTask.run(rootId, fromId, toId, newId, userId);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    for (const prepared of preparedImages) {
      await imageStorage
        .deleteImage({ storage_backend: prepared.meta.storageBackend, s3_key: prepared.meta.s3Key })
        .catch(() => {});
    }
    throw err;
  }

  return {
    categoriesImported,
    projectsImported,
    tasksImported,
    imagesImported,
  };
}
