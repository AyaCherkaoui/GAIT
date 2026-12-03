import { getDb } from "./db";
import { ink } from "./env";

/** INK_RETENTION_DAYS: how many days to keep sessions, debriefs and usage counts. Unset or 0 means keep everything. */
export function retentionDays(): number {
  const raw = ink("RETENTION_DAYS")?.trim();
  if (!raw) return 0;
  if (!/^\d+$/.test(raw)) throw new Error("INK_RETENTION_DAYS must be a whole number of days (0 or empty keeps everything).");
  return Number(raw);
}

export type PurgeCounts = { sessions: number; debriefs: number; usage_events: number; tasks: number; tutees: number };

/** Deletes rows older than `days` days (strictly older; a row with no date counts as old) in one transaction and returns counts only. Students (tutees) left with no session go too. */
export function purgeOlderThan(days: number): PurgeCounts {
  if (!Number.isInteger(days) || days < 1) throw new Error("Give a whole number of days, 1 or more.");
  const db = getDb();
  const cutoff = `-${days} days`;
  const del = (sql: string) => Number(db.prepare(sql).run(cutoff).changes);
  db.exec("PRAGMA secure_delete = ON"); // overwrite deleted text instead of leaving it in free pages
  db.exec("BEGIN IMMEDIATE");
  try {
    const counts = {
      sessions: del("DELETE FROM sessions WHERE created_at IS NULL OR created_at < datetime('now', ?)"),
      debriefs: del("DELETE FROM debriefs WHERE created_at IS NULL OR created_at < datetime('now', ?)"),
      usage_events: del("DELETE FROM usage_events WHERE at IS NULL OR at < datetime('now', ?)"),
      tasks: del("DELETE FROM tasks WHERE created_at IS NULL OR created_at < datetime('now', ?)"),
      // A student row is only a first name for one tutor's timeline: once none of their sessions are left (and the row itself is old), it goes too.
      tutees: del("DELETE FROM tutees WHERE (created_at IS NULL OR created_at < datetime('now', ?)) AND id NOT IN (SELECT tutee_id FROM sessions WHERE tutee_id IS NOT NULL)"),
    };
    db.exec("COMMIT");
    return counts;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * After a purge: fold the write-ahead log into the main file and rebuild it, so the deleted text is not left in free pages or the WAL.
 * Returns false when another connection (the running app) kept the checkpoint from finishing, so deleted text may remain.
 */
export function compact(): boolean {
  const db = getDb();
  const done = (r: unknown) => (r as { busy: number }).busy === 0;
  const first = done(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get());
  db.exec("VACUUM");
  return first && done(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get());
}
