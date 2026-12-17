import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DatabaseSync = Database.Database;

export interface DbUser {
  id: number;
  email: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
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

export function createDatabase(dbPath?: string): DatabaseSync {
  const resolvedPath = dbPath ?? process.env.MYTASKS_DB_PATH ?? path.join(process.cwd(), 'data', 'mytasks.db');

  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(resolvedPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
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
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      image_id TEXT REFERENCES images(id) ON DELETE SET NULL,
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

  const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
  if (!taskCols.some((col) => col.name === 'project_id')) {
    db.exec('ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_user_project ON tasks(user_id, project_id)');

  const projCols = db.prepare('PRAGMA table_info(projects)').all() as Array<{ name: string }>;
  if (!projCols.some((col) => col.name === 'category_id')) {
    db.exec('ALTER TABLE projects ADD COLUMN category_id TEXT REFERENCES categories(id) ON DELETE SET NULL');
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
