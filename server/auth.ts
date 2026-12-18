import crypto from 'node:crypto';
import type { DatabaseSync, DbUser, UserRole } from './db.js';

const SESSION_TTL_DAYS = 30;
export const SESSION_COOKIE_NAME = 'mytasks_session';

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalized) && normalized.length <= 254;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, derivedHex] = parts;
  if (!saltHex || !derivedHex) return false;
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(derivedHex, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length, { N: 16384, r: 8, p: 1 });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function getUserById(db: DatabaseSync, userId: number): DbUser | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUser | undefined;
  return row ?? null;
}

export function getUserByEmail(db: DatabaseSync, email: string): DbUser | null {
  const row = db
    .prepare('SELECT * FROM users WHERE lower(email) = lower(?)')
    .get(normalizeEmail(email)) as DbUser | undefined;
  return row ?? null;
}

export function hasSuperAdmin(db: DatabaseSync): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM users WHERE role = 'super_admin' LIMIT 1")
    .get() as { found: number } | undefined;
  return Boolean(row?.found);
}

export function getUserCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  return row.cnt;
}

export function serializeUserAccount(user: DbUser) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    avatarImageId: user.avatar_image_id,
    avatarUrl: user.avatar_image_id ? `/api/images/${user.avatar_image_id}` : null,
  };
}

export function createSession(
  db: DatabaseSync,
  userId: number,
  userAgent = '',
): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const sessionId = hashSessionToken(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
  const expiresAt = expires.toISOString();

  db.prepare(
    `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(sessionId, userId, now.toISOString(), expiresAt, userAgent.slice(0, 250));

  return { token, expiresAt };
}

export function getSessionContext(
  db: DatabaseSync,
  rawToken: string | undefined,
): {
  userId: number;
  email: string;
  displayName: string;
  role: UserRole;
  avatarImageId: string | null;
  sessionId: string;
} | null {
  if (!rawToken) return null;
  const sessionId = hashSessionToken(rawToken);
  const nowIso = new Date().toISOString();

  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);

  const row = db
    .prepare(
      `SELECT
         s.id AS session_id,
         u.id AS user_id,
         u.email AS email,
         u.display_name AS display_name,
         u.role AS role,
         u.avatar_image_id AS avatar_image_id
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND s.expires_at > ? AND u.is_active = 1`,
    )
    .get(sessionId, nowIso) as
    | {
        session_id: string;
        user_id: number;
        email: string;
        display_name: string;
        role: UserRole;
        avatar_image_id: string | null;
      }
    | undefined;

  if (!row) return null;
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name ?? '',
    role: row.role,
    avatarImageId: row.avatar_image_id ?? null,
    sessionId: row.session_id,
  };
}

export function revokeSession(db: DatabaseSync, rawToken: string | undefined): void {
  if (!rawToken) return;
  const sessionId = hashSessionToken(rawToken);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
}

export function revokeOtherSessions(db: DatabaseSync, userId: number, keepSessionId: string): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
}

export function revokeAllUserSessions(db: DatabaseSync, userId: number): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function checkLoginRateLimit(key: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= 10) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordFailedLogin(key: string): void {
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const existing = loginAttempts.get(key);
  if (!existing || existing.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + windowMs });
  } else {
    existing.count += 1;
  }
}

export function clearLoginRateLimit(key: string): void {
  loginAttempts.delete(key);
}
