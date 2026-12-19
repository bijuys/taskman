import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseBox, DatabaseSync } from './db.js';
import { createSqliteBinaryBackup, restoreSqliteDatabaseFromBuffer, type RestoreDbResult } from './backup.js';
import { createAwsS3Transport, resolveS3ConfigFromEnv, type S3Transport } from './imageStorage.js';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf-8');

export interface DbCloudSyncStatus {
  enabled: boolean;
  bucketName: string | null;
  latestKey: string | null;
  lastSyncAt: string | null;
  lastRestoreAt: string | null;
  lastError: string | null;
}

export interface DbCloudSync {
  readonly enabled: boolean;
  getStatus(): DbCloudSyncStatus;
  restoreFromS3IfNeeded(targetDbPath: string): Promise<boolean>;
  restoreEmptyLiveBoxFromS3IfPresent(box: DatabaseBox): Promise<boolean>;
  syncNow(db: DatabaseSync, options?: { tag?: string; allowEmpty?: boolean }): Promise<{ uploaded: boolean; key: string | null; reason?: string }>;
  scheduleSync(getDb: () => DatabaseSync): void;
  cancelPending(): void;
  flush(getDb: () => DatabaseSync): Promise<void>;
  restoreLatestIntoBox(
    box: DatabaseBox,
    context: { userId: number; sessionId: string },
  ): Promise<RestoreDbResult>;
}

function inspectSqliteUserCountOnDisk(filePath: string): number {
  if (!fs.existsSync(filePath)) return 0;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size < 100) return 0;
    const probe = new Database(filePath, { readonly: true });
    try {
      const hasUsers = probe
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")
        .get();
      if (!hasUsers) return 0;
      const row = probe.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
      return row.cnt;
    } finally {
      probe.close();
    }
  } catch {
    return 0;
  }
}

function countUsersInOpenDb(db: DatabaseSync): number {
  try {
    const hasUsers = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get();
    if (!hasUsers) return 0;
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return row.cnt;
  } catch {
    return 0;
  }
}

function validateSqliteSnapshotBytes(bytes: Uint8Array): { valid: boolean; userCount: number } {
  if (bytes.byteLength < 100 || !Buffer.from(bytes.subarray(0, 16)).equals(SQLITE_HEADER)) {
    return { valid: false, userCount: 0 };
  }
  const tmpPath = path.join(os.tmpdir(), `mytasks-s3-probe-${Date.now()}-${crypto.randomUUID()}.db`);
  try {
    fs.writeFileSync(tmpPath, bytes);
    const probe = new Database(tmpPath);
    try {
      const integrity = probe.pragma('quick_check', { simple: true });
      if (integrity !== 'ok') {
        return { valid: false, userCount: 0 };
      }
      const hasUsers = probe
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")
        .get();
      const hasTasks = probe
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'")
        .get();
      if (!hasUsers || !hasTasks) {
        return { valid: false, userCount: 0 };
      }
      const row = probe.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
      return { valid: true, userCount: row.cnt };
    } finally {
      probe.close();
    }
  } catch {
    return { valid: false, userCount: 0 };
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

export function shouldEnableS3DbSync(): boolean {
  const flag = (process.env.MYTASKS_S3_DB_SYNC || '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off' || flag === 'no') {
    return false;
  }
  if (!resolveS3ConfigFromEnv()) {
    return false;
  }
  if (flag === '1' || flag === 'true' || flag === 'on' || flag === 'yes') {
    return true;
  }
  // Auto mode: activate on Linux/Unix hosting runtimes outside dev scripts so local Windows dev
  // sharing production S3 credentials never overwrites cloud database snapshots.
  const isDev = process.env.MYTASKS_DEV === '1' || process.env.NODE_ENV === 'development';
  return !isDev && process.platform !== 'win32';
}

export function createNoopDbCloudSync(): DbCloudSync {
  return {
    enabled: false,
    getStatus: () => ({
      enabled: false,
      bucketName: null,
      latestKey: null,
      lastSyncAt: null,
      lastRestoreAt: null,
      lastError: null,
    }),
    async restoreFromS3IfNeeded() {
      return false;
    },
    async restoreEmptyLiveBoxFromS3IfPresent() {
      return false;
    },
    async syncNow() {
      return { uploaded: false, key: null, reason: 'disabled' };
    },
    scheduleSync() {
      // No-op
    },
    cancelPending() {
      // No-op
    },
    async flush() {
      // No-op
    },
    async restoreLatestIntoBox() {
      throw new Error('S3 database sync is not enabled.');
    },
  };
}

export function createS3DbCloudSync(options: {
  bucket: string;
  prefix?: string;
  transport: S3Transport;
  debounceMs?: number;
}): DbCloudSync {
  const prefix = (options.prefix ?? 'mytasks').replace(/^\/+|\/+$/g, '');
  const keyPrefix = prefix ? `${prefix}/` : '';
  const latestKey = `${keyPrefix}db/mytasks-latest.db`;
  const debounceMs = options.debounceMs ?? 5000;

  let lastSyncAt: string | null = null;
  let lastRestoreAt: string | null = null;
  let lastError: string | null = null;
  let lastDailyArchiveDate: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<{ uploaded: boolean; key: string | null; reason?: string }> | null = null;
  let dirtyDuringInFlight = false;

  const syncNow = async (
    db: DatabaseSync,
    syncOpts: { tag?: string; allowEmpty?: boolean } = {},
  ): Promise<{ uploaded: boolean; key: string | null; reason?: string }> => {
    if (inFlight) {
      dirtyDuringInFlight = true;
      return inFlight;
    }

    const task = (async () => {
      if (!db.open) {
        return { uploaded: false, key: null, reason: 'db_closed' };
      }
      const userCount = countUsersInOpenDb(db);
      if (userCount === 0 && !syncOpts.allowEmpty) {
        return { uploaded: false, key: null, reason: 'empty_db_skipped' };
      }

      const bytes = await createSqliteBinaryBackup(db);
      await options.transport.putObject({
        bucket: options.bucket,
        key: latestKey,
        body: bytes,
        contentType: 'application/octet-stream',
        cacheControl: 'no-store',
      });

      const todayDay = new Date().toISOString().slice(0, 10);
      if (lastDailyArchiveDate !== todayDay) {
        const dailyKey = `${keyPrefix}db/daily/mytasks-${todayDay}.db`;
        await options.transport.putObject({
          bucket: options.bucket,
          key: dailyKey,
          body: bytes,
          contentType: 'application/octet-stream',
          cacheControl: 'no-store',
        });
        lastDailyArchiveDate = todayDay;
      }

      if (syncOpts.tag) {
        const safeTag = syncOpts.tag.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80);
        const taggedKey = `${keyPrefix}db/pre-upgrade/mytasks-${safeTag}.db`;
        await options.transport.putObject({
          bucket: options.bucket,
          key: taggedKey,
          body: bytes,
          contentType: 'application/octet-stream',
          cacheControl: 'no-store',
        });
      }

      lastSyncAt = new Date().toISOString();
      lastError = null;
      return { uploaded: true, key: latestKey };
    })();

    inFlight = task;
    try {
      const result = await task;
      return result;
    } catch (err) {
      if (!db.open) {
        return { uploaded: false, key: null, reason: 'db_closed' };
      }
      lastError = err instanceof Error ? err.message : 'S3 DB sync failed.';
      console.warn('[Taskman] S3 DB sync error:', lastError);
      throw err;
    } finally {
      inFlight = null;
      if (dirtyDuringInFlight) {
        dirtyDuringInFlight = false;
        void syncNow(db).catch(() => {});
      }
    }
  };

  return {
    enabled: true,
    getStatus: () => ({
      enabled: true,
      bucketName: options.bucket,
      latestKey,
      lastSyncAt,
      lastRestoreAt,
      lastError,
    }),
    async restoreFromS3IfNeeded(targetDbPath: string) {
      if (!targetDbPath || targetDbPath === ':memory:') return false;
      const localUsers = inspectSqliteUserCountOnDisk(targetDbPath);
      if (localUsers > 0) {
        return false;
      }

      const bytes = await options.transport.getObject({ bucket: options.bucket, key: latestKey });
      if (!bytes) return false;

      const check = validateSqliteSnapshotBytes(bytes);
      if (!check.valid || check.userCount === 0) {
        return false;
      }

      fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
      const tmpRestorePath = `${targetDbPath}.s3-restore-${Date.now()}.tmp`;
      fs.writeFileSync(tmpRestorePath, bytes);
      fs.rmSync(`${targetDbPath}-wal`, { force: true });
      fs.rmSync(`${targetDbPath}-shm`, { force: true });
      fs.renameSync(tmpRestorePath, targetDbPath);

      lastRestoreAt = new Date().toISOString();
      lastError = null;
      console.log(
        `[Taskman] Auto-restored SQLite database (${check.userCount} user(s)) from s3://${options.bucket}/${latestKey} -> ${targetDbPath}.`,
      );
      return true;
    },
    async restoreEmptyLiveBoxFromS3IfPresent(box: DatabaseBox) {
      if (!box.dbPath || box.dbPath === ':memory:') return false;
      if (countUsersInOpenDb(box.db) > 0) return false;

      const bytes = await options.transport.getObject({ bucket: options.bucket, key: latestKey });
      if (!bytes) return false;

      const check = validateSqliteSnapshotBytes(bytes);
      if (!check.valid || check.userCount === 0) return false;

      // Re-check right before swapping in case a user completed initial setup during S3 fetch
      if (countUsersInOpenDb(box.db) > 0) return false;

      const { createDatabase } = await import('./db.js');
      const tmpRestorePath = `${box.dbPath}.s3-restore-${Date.now()}.tmp`;
      fs.writeFileSync(tmpRestorePath, bytes);
      const migrated = createDatabase(tmpRestorePath);
      migrated.close();

      box.db.close();
      fs.rmSync(`${box.dbPath}-wal`, { force: true });
      fs.rmSync(`${box.dbPath}-shm`, { force: true });
      fs.renameSync(tmpRestorePath, box.dbPath);
      box.db = createDatabase(box.dbPath);

      lastRestoreAt = new Date().toISOString();
      lastError = null;
      console.log(
        `[Taskman] Auto-restored SQLite database (${check.userCount} user(s)) from s3://${options.bucket}/${latestKey} into active runtime.`,
      );
      return true;
    },
    syncNow,
    scheduleSync(getDb: () => DatabaseSync) {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        const db = getDb();
        if (!db.open) return;
        void syncNow(db).catch(() => {});
      }, debounceMs);
    },
    cancelPending() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    },
    async flush(getDb: () => DatabaseSync) {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (inFlight) {
        await inFlight.catch(() => {});
      }
      await syncNow(getDb()).catch(() => {});
    },
    async restoreLatestIntoBox(
      box: DatabaseBox,
      context: { userId: number; sessionId: string },
    ): Promise<RestoreDbResult> {
      const bytes = await options.transport.getObject({ bucket: options.bucket, key: latestKey });
      if (!bytes) {
        throw new Error(`No SQLite cloud snapshot found in S3 (${latestKey}).`);
      }
      const res = await restoreSqliteDatabaseFromBuffer(box, bytes, context);
      lastRestoreAt = new Date().toISOString();
      lastError = null;
      return res;
    },
  };
}

export function createDbCloudSyncFromEnv(): DbCloudSync {
  if (!shouldEnableS3DbSync()) {
    return createNoopDbCloudSync();
  }
  const cfg = resolveS3ConfigFromEnv();
  if (!cfg) {
    return createNoopDbCloudSync();
  }
  return createS3DbCloudSync({
    bucket: cfg.bucket,
    prefix: cfg.prefix,
    transport: createAwsS3Transport({
      region: cfg.region,
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
      endpoint: cfg.endpoint,
    }),
  });
}
