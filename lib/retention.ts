import { getDb } from "./db";
import { ink } from "./env";

/** INK_RETENTION_DAYS: how many days to keep sessions, debriefs and usage counts. Unset or 0 means keep everything. */
export function retentionDays(): number {
  const raw = ink("RETENTION_DAYS")?.trim();
  if (!raw) return 0;
  if (!/^\d+$/.test(raw)) throw new Error("INK_RETENTION_DAYS must be a whole number of days (0 or empty keeps everything).");
  return Number(raw);
}

export type PurgeCounts = { sessions: number; debriefs: number; usage_events: number; tutees: number };

/** Deletes rows older than `days` days in one transaction and returns counts only. Students (tutees) left with no session go too. */
export function purgeOlderThan(days: number): PurgeCounts {
  if (!Number.isInteger(days) || days < 1) throw new Error("Give a whole number of days, 1 or more.");
  const db = getDb();
  const cutoff = `-${days} days`;
  const del = (sql: string) => Number(db.prepare(sql).run(cutoff).changes);
  db.exec("BEGIN IMMEDIATE");
  try {
    const counts = {
      sessions: del("DELETE FROM sessions WHERE created_at < datetime('now', ?)"),
      debriefs: del("DELETE FROM debriefs WHERE created_at < datetime('now', ?)"),
      usage_events: del("DELETE FROM usage_events WHERE at < datetime('now', ?)"),
      // A student row is only a first name for one tutor's timeline: once none of their sessions are left (and the row itself is old), it goes too.
      tutees: del("DELETE FROM tutees WHERE created_at < datetime('now', ?) AND id NOT IN (SELECT tutee_id FROM sessions WHERE tutee_id IS NOT NULL)"),
    };
    db.exec("COMMIT");
    return counts;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
