import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DatabaseSync = Database.Database;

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

export function resolveDatabasePath(dbPath?: string): string {
  const explicit = dbPath?.trim();
  const envVal = process.env.MYTASKS_DB_PATH?.trim();
  const raw = explicit || envVal || path.join(process.cwd(), 'data', 'mytasks.db');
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
    const fallbackPath = path.join(process.cwd(), 'data', 'mytasks.db');
    if (
      allowEnvFallback &&
      path.resolve(resolvedPath) !== path.resolve(fallbackPath) &&
      (code === 'EACCES' ||
        code === 'EPERM' ||
        code === 'EROFS' ||
        code === 'ENOENT' ||
        code === 'SQLITE_CANTOPEN')
    ) {
      console.error(
        `[MyTasks] Cannot open MYTASKS_DB_PATH="${resolvedPath}" (${code || 'error'}); falling back to "${fallbackPath}".`,
      );
      fs.mkdirSync(path.dirname(fallbackPath), { recursive: true });
      return new Database(fallbackPath);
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

  // Migrate legacy single-user `users` table (retaining existing users as `role = 'user'`)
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

    db.pragma('foreign_keys = OFF');
    db.exec('BEGIN IMMEDIATE');
    try {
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
      `);
      db.exec(`
        INSERT INTO users_migrated (
          id, email, password_hash, role, display_name, avatar_image_id, is_active, created_at, updated_at
        )
        SELECT
          id,
          email,
          password_hash,
          ${hasRoleCol ? "CASE WHEN role IN ('super_admin', 'user') THEN role ELSE 'user' END" : "'user'"},
          ${hasNameCol ? 'COALESCE(display_name, \'\')' : "''"},
          ${hasAvatarCol ? 'avatar_image_id' : 'NULL'},
          ${hasActiveCol ? 'COALESCE(is_active, 1)' : '1'},
          created_at,
          updated_at
        FROM users;
      `);
      db.exec('DROP TABLE users; ALTER TABLE users_migrated RENAME TO users;');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      db.pragma('foreign_keys = ON');
      throw err;
    }
    db.pragma('foreign_keys = ON');
  }

  // Migrate legacy `tasks` and `projects` columns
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
