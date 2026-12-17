import type { DatabaseSync } from 'node:sqlite';
import type { DbTask } from './db.js';
import { addDays, daysBetween } from './date.js';

const MAX_DAILY_CHAIN_GAP = 31;

/**
 * Automatically recreates pending tasks from earlier days onto the next day
 * up to `targetToday`. Idempotent because each rolled-over task records
 * `carried_to_task_id` and transitions to `status = 'rolled_over'`.
 */
export function ensureRolloverForDate(db: DatabaseSync, userId: number, targetToday: string): number {
  const pendingToRoll = db
    .prepare(
      `SELECT * FROM tasks
       WHERE user_id = ?
         AND status = 'pending'
         AND auto_rollover = 1
         AND carried_to_task_id IS NULL
         AND scheduled_date < ?
       ORDER BY scheduled_date ASC, sort_order ASC, created_at ASC`,
    )
    .all(userId, targetToday) as unknown as DbTask[];

  if (pendingToRoll.length === 0) return 0;

  const nowIso = new Date().toISOString();
  const insertStmt = db.prepare(
    `INSERT INTO tasks (
      id, user_id, title, description, image_id, scheduled_date, deadline,
      priority, category_id, project_id, estimated_minutes, auto_rollover, status,
      completed_at, completion_note, root_task_id, origin_date,
      carried_from_task_id, carried_to_task_id, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', ?, ?, ?, NULL, ?, ?, ?)`,
  );

  const markRolledStmt = db.prepare(
    `UPDATE tasks
     SET status = 'rolled_over',
         carried_to_task_id = ?,
         updated_at = ?
     WHERE id = ? AND user_id = ?`,
  );

  let createdCount = 0;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const task of pendingToRoll) {
      const gap = daysBetween(task.scheduled_date, targetToday);
      if (gap <= 0) continue;

      const rootTaskId = task.root_task_id ?? task.id;
      const originDate = task.origin_date ?? task.scheduled_date;

      // Avoid inflating hundreds of rows if user was away for more than a month.
      if (gap > MAX_DAILY_CHAIN_GAP) {
        const newId = crypto.randomUUID();
        insertStmt.run(
          newId,
          userId,
          task.title,
          task.description,
          task.image_id,
          targetToday,
          task.deadline,
          task.priority,
          task.category_id,
          task.project_id,
          task.estimated_minutes,
          task.auto_rollover,
          'pending',
          rootTaskId,
          originDate,
          task.id,
          task.sort_order,
          nowIso,
          nowIso,
        );
        markRolledStmt.run(newId, nowIso, task.id, userId);
        createdCount += 1;
        continue;
      }

      let currentId = task.id;
      let currentDate = task.scheduled_date;

      while (currentDate < targetToday) {
        const nextDate = addDays(currentDate, 1);
        const isFinalDay = nextDate === targetToday;
        const newId = crypto.randomUUID();

        insertStmt.run(
          newId,
          userId,
          task.title,
          task.description,
          task.image_id,
          nextDate,
          task.deadline,
          task.priority,
          task.category_id,
          task.project_id,
          task.estimated_minutes,
          task.auto_rollover,
          isFinalDay ? 'pending' : 'rolled_over',
          rootTaskId,
          originDate,
          currentId,
          task.sort_order,
          nowIso,
          nowIso,
        );

        markRolledStmt.run(newId, nowIso, currentId, userId);
        createdCount += 1;
        currentId = newId;
        currentDate = nextDate;
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return createdCount;
}
