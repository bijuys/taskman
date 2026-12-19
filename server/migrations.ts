import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

export type DatabaseSync = Database.Database;

export interface MigrationDefinition {
  version: number;
  name: string;
  disableForeignKeys?: boolean;
  up: (db: DatabaseSync) => void;
}

export interface AppliedMigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
}

const MAX_PRE_MIGRATE_BACKUPS = 5;

const DEFAULT_STARTER_QUOTES: Array<{ text: string; author: string; meaning: string }> = [
  {
    text: 'Action is the foundational key to all success.',
    author: 'Pablo Picasso',
    meaning:
      'Plans and intentions only turn into real progress when you take concrete action. Pick the smallest next step on today’s list and start moving.',
  },
  {
    text: 'You do not rise to the level of your goals. You fall to the level of your systems.',
    author: 'James Clear',
    meaning:
      'Big ambitions are easy to set, but consistent daily execution comes from reliable routines and clear task lists. Trust your daily system and finish one block at a time.',
  },
  {
    text: 'The secret of getting ahead is getting started.',
    author: 'Mark Twain',
    meaning:
      'Most procrastination disappears once you break inertia. Commit just five focused minutes to your top priority and momentum will carry you forward.',
  },
  {
    text: 'Amateurs sit and wait for inspiration, the rest of us just get up and go to work.',
    author: 'Stephen King',
    meaning:
      'Motivation often follows action rather than preceding it. Show up for your scheduled work even when you do not feel inspired yet.',
  },
  {
    text: 'Well done is better than well said.',
    author: 'Benjamin Franklin',
    meaning:
      'Completed tasks speak louder than detailed plans. Focus on shipping finished outcomes today rather than over-polishing intentions.',
  },
  {
    text: 'Do the hard jobs first. The easy jobs will take care of themselves.',
    author: 'Dale Carnegie',
    meaning:
      'Tackling your highest-friction or urgent task early frees up mental energy and makes the rest of your day feel noticeably lighter.',
  },
  {
    text: 'Waste no more time arguing about what a good person should be. Be one.',
    author: 'Marcus Aurelius',
    meaning:
      'Stop overthinking what your ideal productive day looks like and embody it through what you check off next.',
  },
  {
    text: 'A year from now you may wish you had started today.',
    author: 'Karen Lamb',
    meaning:
      'Small efforts compound quietly over time. Crossing off today’s tasks builds the future results you will be grateful for later.',
  },
  {
    text: 'Small deeds done are better than great deeds planned.',
    author: 'Peter Marshall',
    meaning:
      'A modest completed task beats an ambitious backlog item that keeps rolling over. Aim for steady, finished wins today.',
  },
  {
    text: 'Focus on being productive instead of busy.',
    author: 'Tim Ferriss',
    meaning:
      'Being busy fills hours; being productive moves the needle on what matters most. Check your priorities before diving into low-impact errands.',
  },
];

export function seedDefaultQuotes(db: DatabaseSync): void {
  const seededRow = db
    .prepare("SELECT value FROM app_settings WHERE key = 'quotes_seeded'")
    .get() as { value: string } | undefined;
  if (seededRow?.value === '1') return;

  const existingCount = (db.prepare('SELECT COUNT(*) AS cnt FROM quotes').get() as { cnt: number }).cnt;
  const nowIso = new Date().toISOString();

  if (existingCount === 0) {
    const insertStmt = db.prepare(
      `INSERT INTO quotes (id, text, author, meaning, meaning_source, is_active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'manual', 1, NULL, ?, ?)`,
    );
    for (const q of DEFAULT_STARTER_QUOTES) {
      insertStmt.run(crypto.randomUUID(), q.text, q.author, q.meaning, nowIso, nowIso);
    }
  }

  db.prepare(
    `INSERT OR REPLACE INTO app_settings (key, value, updated_at)
     VALUES ('quotes_seeded', '1', ?)`,
  ).run(nowIso);
}

/**
 * Ordered, immutable schema migrations.
 * For every future feature that modifies SQLite schema, append a new migration
 * with the next integer `version`. Never edit already-shipped migrations.
 */
export const MIGRATIONS: MigrationDefinition[] = [
  {
    version: 1,
    name: 'core_tables_and_legacy_upgrades',
    disableForeignKeys: true,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('super_admin', 'user')),
          display_name TEXT NOT NULL DEFAULT '',
          avatar_image_id TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          user_agent TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS invites (
          id TEXT PRIMARY KEY,
          token TEXT NOT NULL UNIQUE,
          email TEXT,
          note TEXT NOT NULL DEFAULT '',
          max_uses INTEGER NOT NULL DEFAULT 1,
          uses_count INTEGER NOT NULL DEFAULT 0,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          revoked_at TEXT,
          last_used_by_email TEXT,
          last_used_at TEXT
        );

        CREATE TABLE IF NOT EXISTS categories (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          color TEXT NOT NULL,
          icon TEXT NOT NULL DEFAULT 'folder',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_user_name
          ON categories(user_id, lower(name));

        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          color TEXT NOT NULL DEFAULT '#6366f1',
          description TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_user_name
          ON projects(user_id, lower(name));

        CREATE TABLE IF NOT EXISTS images (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          mime_type TEXT NOT NULL,
          filename TEXT NOT NULL,
          data BLOB NOT NULL,
          size_bytes INTEGER NOT NULL,
          storage_backend TEXT NOT NULL DEFAULT 'sqlite',
          s3_key TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          image_id TEXT REFERENCES images(id) ON DELETE SET NULL,
          completion_image_id TEXT REFERENCES images(id) ON DELETE SET NULL,
          scheduled_date TEXT NOT NULL,
          deadline TEXT,
          priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
          category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
          project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
          estimated_minutes INTEGER,
          auto_rollover INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'rolled_over')),
          completed_at TEXT,
          completion_note TEXT NOT NULL DEFAULT '',
          root_task_id TEXT,
          origin_date TEXT,
          carried_from_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
          carried_to_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_tasks_user_date
          ON tasks(user_id, scheduled_date);

        CREATE INDEX IF NOT EXISTS idx_tasks_user_status_date
          ON tasks(user_id, status, scheduled_date);

        CREATE INDEX IF NOT EXISTS idx_tasks_user_category
          ON tasks(user_id, category_id);
      `);

      // Upgrade legacy single-user `users` table if present
      const userTableMeta = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
        .get() as { sql: string } | undefined;
      const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
      const hasSingleUserCheck = Boolean(
        userTableMeta?.sql && /CHECK\s*\(\s*id\s*=\s*1\s*\)/i.test(userTableMeta.sql),
      );
      const missingUserCols =
        !userCols.some((c) => c.name === 'role') ||
        !userCols.some((c) => c.name === 'display_name') ||
        !userCols.some((c) => c.name === 'avatar_image_id') ||
        !userCols.some((c) => c.name === 'is_active');

      if (hasSingleUserCheck || missingUserCols) {
        const hasRoleCol = userCols.some((c) => c.name === 'role');
        const hasNameCol = userCols.some((c) => c.name === 'display_name');
        const hasAvatarCol = userCols.some((c) => c.name === 'avatar_image_id');
        const hasActiveCol = userCols.some((c) => c.name === 'is_active');

        db.exec(`
          CREATE TABLE users_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('super_admin', 'user')),
            display_name TEXT NOT NULL DEFAULT '',
            avatar_image_id TEXT REFERENCES images(id) ON DELETE SET NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO users_migrated (
            id, email, password_hash, role, display_name, avatar_image_id, is_active, created_at, updated_at
          )
          SELECT
            id,
            email,
            password_hash,
            ${hasRoleCol ? "CASE WHEN role IN ('super_admin', 'user') THEN role ELSE 'user' END" : "'user'"},
            ${hasNameCol ? "COALESCE(display_name, '')" : "''"},
            ${hasAvatarCol ? 'avatar_image_id' : 'NULL'},
            ${hasActiveCol ? 'COALESCE(is_active, 1)' : '1'},
            created_at,
            updated_at
          FROM users;
          DROP TABLE users;
          ALTER TABLE users_migrated RENAME TO users;
        `);
      }

      // Upgrade legacy `tasks`, `images`, and `projects` columns
      const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
      if (!taskCols.some((col) => col.name === 'project_id')) {
        db.exec('ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL');
      }
      if (!taskCols.some((col) => col.name === 'completion_image_id')) {
        db.exec(
          'ALTER TABLE tasks ADD COLUMN completion_image_id TEXT REFERENCES images(id) ON DELETE SET NULL',
        );
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_user_project ON tasks(user_id, project_id)');

      const imageCols = db.prepare('PRAGMA table_info(images)').all() as Array<{ name: string }>;
      if (!imageCols.some((col) => col.name === 'storage_backend')) {
        db.exec("ALTER TABLE images ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'sqlite'");
      }
      if (!imageCols.some((col) => col.name === 's3_key')) {
        db.exec('ALTER TABLE images ADD COLUMN s3_key TEXT');
      }

      const projCols = db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>;
      if (!projCols.some((col) => col.name === 'category_id')) {
        db.exec(
          'ALTER TABLE projects ADD COLUMN category_id TEXT REFERENCES categories(id) ON DELETE SET NULL',
        );
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_projects_user_category ON projects(user_id, category_id)');
      db.exec(`
        UPDATE projects
        SET category_id = (
          SELECT c.id FROM categories c
          WHERE c.user_id = projects.user_id
          ORDER BY c.sort_order ASC, lower(c.name) ASC
          LIMIT 1
        )
        WHERE category_id IS NULL
          AND EXISTS (SELECT 1 FROM categories c WHERE c.user_id = projects.user_id);
      `);
    },
  },
  {
    version: 2,
    name: 'quotes_and_app_settings',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS quotes (
          id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          author TEXT NOT NULL DEFAULT '',
          meaning TEXT NOT NULL DEFAULT '',
          meaning_source TEXT NOT NULL DEFAULT 'none' CHECK (meaning_source IN ('none', 'manual', 'ai')),
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      seedDefaultQuotes(db);
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

function pruneOldPreMigrateBackups(dbFilePath: string): void {
  try {
    const dir = path.dirname(dbFilePath);
    const base = path.basename(dbFilePath);
    const prefix = `${base}.pre-v`;
    const candidates = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.bak'))
      .sort()
      .reverse();
    for (const oldFile of candidates.slice(MAX_PRE_MIGRATE_BACKUPS)) {
      fs.rmSync(path.join(dir, oldFile), { force: true });
    }
  } catch {
    // Non-fatal cleanup error
  }
}

function createPreMigrationSafetyBackup(
  db: DatabaseSync,
  dbFilePath: string,
  fromVersion: number,
  toVersion: number,
): string | null {
  if (!dbFilePath || dbFilePath === ':memory:' || !fs.existsSync(dbFilePath)) {
    return null;
  }
  const hasExistingData = (() => {
    try {
      const tableCount = (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'",
          )
          .get() as { cnt: number }
      ).cnt;
      if (tableCount === 0) return false;
      const hasUsers = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'")
        .get();
      if (!hasUsers) return tableCount > 0;
      const userCnt = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
      return userCnt > 0;
    } catch {
      return false;
    }
  })();

  if (!hasExistingData) return null;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${dbFilePath}.pre-v${fromVersion}-to-v${toVersion}-${stamp}.bak`;
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Ignore if WAL is not active yet
  }
  try {
    fs.copyFileSync(dbFilePath, backupPath);
    pruneOldPreMigrateBackups(dbFilePath);
    return backupPath;
  } catch (err) {
    console.warn(`[MyTasks] Could not write pre-upgrade backup "${backupPath}":`, err);
    return null;
  }
}

export function getSchemaVersion(db: DatabaseSync): number {
  const userVersion = Number(db.pragma('user_version', { simple: true }) ?? 0);
  const hasMigrationsTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get(),
  );
  if (!hasMigrationsTable) return userVersion;
  const row = db
    .prepare('SELECT MAX(version) AS max_ver FROM schema_migrations')
    .get() as { max_ver: number | null } | undefined;
  return Math.max(userVersion, row?.max_ver ?? 0);
}

export function listAppliedMigrations(db: DatabaseSync): AppliedMigrationRecord[] {
  const hasMigrationsTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get(),
  );
  if (!hasMigrationsTable) return [];
  const rows = db
    .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number; name: string; applied_at: string }>;
  return rows.map((r) => ({
    version: r.version,
    name: r.name,
    appliedAt: r.applied_at,
  }));
}

export function runDatabaseMigrations(
  db: DatabaseSync,
  resolvedPath: string,
): { fromVersion: number; toVersion: number; appliedCount: number; backupPath: string | null } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const appliedSet = new Set(appliedRows.map((r) => r.version));
  const currentUserVersion = Number(db.pragma('user_version', { simple: true }) ?? 0);
  const fromVersion = Math.max(
    currentUserVersion,
    appliedRows.reduce((max, r) => Math.max(max, r.version), 0),
  );

  const pending = MIGRATIONS.filter((m) => !appliedSet.has(m.version));
  if (pending.length === 0) {
    if (currentUserVersion < fromVersion) {
      db.pragma(`user_version = ${fromVersion}`);
    }
    return { fromVersion, toVersion: fromVersion, appliedCount: 0, backupPath: null };
  }

  const targetVersion = pending.at(-1)!.version;
  const backupPath = createPreMigrationSafetyBackup(db, resolvedPath, fromVersion, targetVersion);
  if (backupPath) {
    console.log(`[MyTasks] Created pre-upgrade safety backup: ${backupPath}`);
  }

  for (const migration of pending) {
    const needsFkOff = Boolean(migration.disableForeignKeys);
    if (needsFkOff) {
      db.pragma('foreign_keys = OFF');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.prepare(
        `INSERT OR REPLACE INTO schema_migrations (version, name, applied_at)
         VALUES (?, ?, ?)`,
      ).run(migration.version, migration.name, new Date().toISOString());
      db.pragma(`user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      if (needsFkOff) {
        db.pragma('foreign_keys = ON');
      }
      throw err;
    }
    if (needsFkOff) {
      db.pragma('foreign_keys = ON');
    }
  }

  return {
    fromVersion,
    toVersion: targetVersion,
    appliedCount: pending.length,
    backupPath,
  };
}
