import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getSchemaVersion,
  LATEST_SCHEMA_VERSION,
  listAppliedMigrations,
  runDatabaseMigrations,
  seedDefaultQuotes,
} from './migrations.js';

export type DatabaseSync = Database.Database;
export { getSchemaVersion, LATEST_SCHEMA_VERSION, listAppliedMigrations, seedDefaultQuotes };

export interface DatabaseBox {
  db: DatabaseSync;
  dbPath: string;
}

export type UserRole = 'super_admin' | 'user';

export interface DbUser {
  id: number;
  email: string;
  password_hash: string;
  role: UserRole;
  display_name: string;
  avatar_image_id: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface DbInvite {
  id: string;
  token: string;
  email: string | null;
  note: string;
  max_uses: number;
  uses_count: number;
  created_by: number | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_by_email: string | null;
  last_used_at: string | null;
}

export interface DbCategory {
  id: string;
  user_id: number;
  name: string;
  color: string;
  icon: string;
  sort_order: number;
  created_at: string;
}

export interface DbProject {
  id: string;
  user_id: number;
  category_id: string | null;
  name: string;
  color: string;
  description: string;
  sort_order: number;
  created_at: string;
}

export interface DbTask {
  id: string;
  user_id: number;
  title: string;
  description: string;
  image_id: string | null;
  completion_image_id: string | null;
  scheduled_date: string;
  deadline: string | null;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  category_id: string | null;
  project_id: string | null;
  estimated_minutes: number | null;
  auto_rollover: number;
  status: 'pending' | 'completed' | 'rolled_over';
  completed_at: string | null;
  completion_note: string;
  root_task_id: string | null;
  origin_date: string | null;
  carried_from_task_id: string | null;
  carried_to_task_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface DbQuote {
  id: string;
  text: string;
  author: string;
  meaning: string;
  meaning_source: 'none' | 'manual' | 'ai';
  is_active: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

function expandHomeDir(rawPath: string): string {
  if (rawPath === '~') return os.homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

export function isPathInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function isDatabaseOutsideAppDir(dbPath: string, appDir = process.cwd()): boolean {
  if (!dbPath || dbPath === ':memory:') return false;
  return !isPathInsideDir(dbPath, appDir);
}

export function getHomePersistentDatabasePath(): string {
  return path.join(os.homedir(), 'mytasks-data', 'mytasks.db');
}

export function resolveDatabasePath(dbPath?: string): string {
  const explicit = dbPath?.trim();
  const envVal = process.env.MYTASKS_DB_PATH?.trim();
  const raw = expandHomeDir(explicit || envVal || path.join(process.cwd(), 'data', 'mytasks.db'));
  if (raw === ':memory:') return ':memory:';
  if (raw.endsWith('/') || raw.endsWith('\\')) {
    return path.join(raw, 'mytasks.db');
  }
  try {
    if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) {
      return path.join(raw, 'mytasks.db');
    }
  } catch {
    // Directory/file stat errors are handled when opening SQLite below.
  }
  return raw;
}

export function resolveRuntimeDatabasePath(): string {
  const explicitEnv = process.env.MYTASKS_DB_PATH?.trim();
  if (explicitEnv) {
    return resolveDatabasePath();
  }

  const localDefault = path.join(process.cwd(), 'data', 'mytasks.db');
  const homeDefault = getHomePersistentDatabasePath();

  // If an external ~/mytasks-data/mytasks.db already exists, always prefer it over the repo folder.
  if (fs.existsSync(homeDefault)) {
    return homeDefault;
  }

  // On Linux/Unix hosting (e.g., Hostinger shared hosting) when running outside dev mode,
  // default to ~/mytasks-data/mytasks.db outside the git auto-deploy folder so pushes never wipe data.
  const isDevRuntime = process.env.MYTASKS_DEV === '1' || process.env.NODE_ENV === 'development';
  const isProductionEntry =
    process.env.NODE_ENV === 'production' ||
    (typeof process.argv[1] === 'string' && /[\\/]dist[\\/]index\.js$/i.test(process.argv[1]));

  if (!isDevRuntime && (process.platform !== 'win32' || isProductionEntry)) {
    try {
      const home = os.homedir();
      if (home && !isPathInsideDir(homeDefault, process.cwd())) {
        fs.mkdirSync(path.dirname(homeDefault), { recursive: true });
        fs.accessSync(path.dirname(homeDefault), fs.constants.W_OK);
        return homeDefault;
      }
    } catch {
      // Fall through to local path if home directory is not writable
    }
  }

  return localDefault;
}

export function adoptDatabaseIfPresent(sourcePath: string, targetPath: string): boolean {
  if (
    !sourcePath ||
    !targetPath ||
    sourcePath === ':memory:' ||
    targetPath === ':memory:' ||
    path.resolve(sourcePath) === path.resolve(targetPath)
  ) {
    return false;
  }
  if (!fs.existsSync(sourcePath) || fs.existsSync(targetPath)) {
    return false;
  }
  try {
    const srcStat = fs.statSync(sourcePath);
    if (srcStat.size === 0) return false;
    const probe = new Database(sourcePath);
    try {
      try {
        probe.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // Ignore if WAL is inactive
      }
    } finally {
      probe.close();
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.copyFileSync(sourcePath, targetPath);
    console.log(`[MyTasks] Migrated existing database from "${sourcePath}" to persistent path "${targetPath}".`);
    return true;
  } catch (err) {
    console.warn(`[MyTasks] Could not adopt existing database from "${sourcePath}":`, err);
    return false;
  }
}

function openSqliteConnection(resolvedPath: string, allowEnvFallback: boolean): DatabaseSync {
  if (resolvedPath === ':memory:') {
    return new Database(':memory:');
  }
  try {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    return new Database(resolvedPath);
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    const isRecoverableFsErr =
      code === 'EACCES' ||
      code === 'EPERM' ||
      code === 'EROFS' ||
      code === 'ENOENT' ||
      code === 'SQLITE_CANTOPEN';

    if (allowEnvFallback && isRecoverableFsErr) {
      const homeFallback = getHomePersistentDatabasePath();
      if (path.resolve(resolvedPath) !== path.resolve(homeFallback)) {
        try {
          fs.mkdirSync(path.dirname(homeFallback), { recursive: true });
          const homeDb = new Database(homeFallback);
          console.error(
            `[MyTasks] Cannot open MYTASKS_DB_PATH="${resolvedPath}" (${code || 'error'}); falling back to persistent home path "${homeFallback}".`,
          );
          return homeDb;
        } catch {
          // Try workspace fallback next
        }
      }

      const cwdFallback = path.join(process.cwd(), 'data', 'mytasks.db');
      if (path.resolve(resolvedPath) !== path.resolve(cwdFallback)) {
        console.error(
          `[MyTasks] Cannot open MYTASKS_DB_PATH="${resolvedPath}" (${code || 'error'}); falling back to "${cwdFallback}" (WARNING: inside deploy directory).`,
        );
        fs.mkdirSync(path.dirname(cwdFallback), { recursive: true });
        return new Database(cwdFallback);
      }
    }
    throw err;
  }
}

export function createDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath = resolveDatabasePath(dbPath);
  const db = openSqliteConnection(resolvedPath, dbPath === undefined);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  runDatabaseMigrations(db, resolvedPath);

  return db;
}

export function createDatabaseBox(dbPath?: string): DatabaseBox {
  const db = createDatabase(dbPath);
  const resolved = resolveDatabasePath(dbPath);
  const activePath = resolved === ':memory:' ? ':memory:' : db.name || resolved;
  return { db, dbPath: activePath };
}

export function seedDefaultCategories(db: DatabaseSync, userId: number): void {
  const defaults = [
    { name: 'Work', color: '#3b82f6', icon: 'briefcase', sortOrder: 1 },
    { name: 'Personal', color: '#8b5cf6', icon: 'user', sortOrder: 2 },
    { name: 'Health', color: '#10b981', icon: 'heart', sortOrder: 3 },
    { name: 'Learning', color: '#f59e0b', icon: 'book', sortOrder: 4 },
    { name: 'Errands', color: '#ec4899', icon: 'shopping-bag', sortOrder: 5 },
  ];

  const stmt = db.prepare(
    `INSERT OR IGNORE INTO categories (id, user_id, name, color, icon, sort_order, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  for (const item of defaults) {
    stmt.run(crypto.randomUUID(), userId, item.name, item.color, item.icon, item.sortOrder, now);
  }
}
