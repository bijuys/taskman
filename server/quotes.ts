import type { DatabaseSync, DbQuote } from './db.js';

export interface SerializedQuote {
  id: string;
  text: string;
  author: string;
  meaning: string;
  meaningSource: 'none' | 'manual' | 'ai';
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export function serializeQuote(row: DbQuote): SerializedQuote {
  return {
    id: row.id,
    text: row.text,
    author: row.author,
    meaning: row.meaning,
    meaningSource: row.meaning_source,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listQuotes(db: DatabaseSync, options: { activeOnly?: boolean } = {}): SerializedQuote[] {
  const sql = options.activeOnly
    ? 'SELECT * FROM quotes WHERE is_active = 1 ORDER BY created_at DESC'
    : 'SELECT * FROM quotes ORDER BY is_active DESC, created_at DESC';
  const rows = db.prepare(sql).all() as unknown as DbQuote[];
  return rows.map(serializeQuote);
}

export function getQuoteById(db: DatabaseSync, id: string): DbQuote | null {
  const row = db
    .prepare('SELECT * FROM quotes WHERE id = ?')
    .get(id) as DbQuote | undefined;
  return row ?? null;
}

export function pickRandomActiveQuote(
  db: DatabaseSync,
  excludeId?: string | null,
): SerializedQuote | null {
  const active = listQuotes(db, { activeOnly: true });
  if (active.length === 0) return null;
  const candidates =
    excludeId && active.length > 1 ? active.filter((q) => q.id !== excludeId) : active;
  const pool = candidates.length > 0 ? candidates : active;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] ?? null;
}
