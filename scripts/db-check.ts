/**
 * Guards the database: the course-policy migration (per-tutor rows -> one shared row per course, old rows archived,
 * safe to run twice) and the retention purge. Usage: npm run db-check. Uses throwaway database files only.
 */
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Child mode: open the app's database the way the app does (runs every migration), then exit.
if (process.argv[2] === "init") {
  process.env.INK_DB = process.argv[3];
  import("../lib/db").then(({ getDb }) => {
    getDb();
    process.exit(0);
  });
} else {
  void main();
}

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ink-dbcheck-"));
  let failures = 0;
  const check = (name: string, ok: boolean, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
    if (!ok) failures++;
  };
  const init = (file: string) => execFileSync(process.execPath, [...process.execArgv, process.argv[1], "init", file], { stdio: "inherit" });
  const rows = (file: string, sql: string) => {
    const d = new DatabaseSync(file);
    try {
      return d.prepare(sql).all() as Record<string, unknown>[];
    } finally {
      d.close();
    }
  };
  try {
    // 1. A database from before this change: per-tutor rows, two tutors disagreeing, plus a row with no owner.
    const perTutor = path.join(dir, "per-tutor.db");
    let d = new DatabaseSync(perTutor);
    d.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL, name TEXT, picture TEXT, created_at TEXT, last_login TEXT);
      INSERT INTO users (google_sub, email) VALUES ('a', 'a@example.test'), ('b', 'b@example.test');
      CREATE TABLE course_policies (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id), course_code TEXT NOT NULL, professor TEXT DEFAULT '',
        policy TEXT NOT NULL DEFAULT 'unknown', details TEXT DEFAULT '', source TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE (user_id, course_code)
      );
      INSERT INTO course_policies (user_id, course_code, policy, details, updated_at) VALUES
        (1, 'ENGL 101', 'banned',  'older, tutor 1', '2026-01-01 10:00:00'),
        (2, 'ENGL 101', 'allowed', 'newest, tutor 2', '2026-03-01 10:00:00'),
        (1, 'BIOL 120', 'limited', 'only one', '2026-02-01 10:00:00'),
        (NULL, 'HIST 210', 'allowed', 'pre-sign-in, no owner', '2025-12-01 10:00:00');
    `);
    d.close();
    init(perTutor);
    const shared = rows(perTutor, "SELECT course_code, policy, details FROM course_policies ORDER BY course_code");
    check("migration: one shared row per course", shared.length === 3, JSON.stringify(shared));
    check("migration: the newest row wins when tutors disagree", shared.find((r) => r.course_code === "ENGL 101")?.details === "newest, tutor 2");
    check("migration: the ownerless row is kept", shared.some((r) => r.course_code === "HIST 210"));
    const arch = rows(perTutor, "SELECT user_id, course_code, details FROM course_policies_archive ORDER BY id");
    check("migration: the archive holds all 4 old rows", arch.length === 4 && arch.filter((r) => r.user_id === null).length === 1, JSON.stringify(arch));
    const before = JSON.stringify([rows(perTutor, "SELECT * FROM course_policies ORDER BY id"), rows(perTutor, "SELECT * FROM course_policies_archive ORDER BY id")]);
    init(perTutor);
    const after = JSON.stringify([rows(perTutor, "SELECT * FROM course_policies ORDER BY id"), rows(perTutor, "SELECT * FROM course_policies_archive ORDER BY id")]);
    check("migration: running it twice changes nothing", before === after);

    // 2. A database from before sign-in: course_policies has no user_id at all.
    const preSignIn = path.join(dir, "pre-sign-in.db");
    d = new DatabaseSync(preSignIn);
    d.exec(`
      CREATE TABLE course_policies (course_code TEXT PRIMARY KEY, professor TEXT DEFAULT '', policy TEXT NOT NULL DEFAULT 'unknown',
        details TEXT DEFAULT '', source TEXT DEFAULT '', updated_at TEXT DEFAULT (datetime('now')));
      INSERT INTO course_policies (course_code, policy, details) VALUES ('ENGL 101', 'limited', 'from before sign-in');
    `);
    d.close();
    init(preSignIn);
    check("pre-sign-in database: row moves to the shared table and the archive",
      rows(preSignIn, "SELECT 1 FROM course_policies WHERE details = 'from before sign-in'").length === 1 &&
      rows(preSignIn, "SELECT 1 FROM course_policies_archive WHERE details = 'from before sign-in' AND user_id IS NULL").length === 1);

    // 3. A fresh database: shared table, empty archive, nothing to move.
    const fresh = path.join(dir, "fresh.db");
    init(fresh);
    const cols = rows(fresh, "PRAGMA table_info(course_policies)").map((c) => c.name);
    check("fresh database: shared table has no user_id", cols.includes("updated_by") && !cols.includes("user_id"), cols.join(","));
    check("fresh database: archive exists and is empty", rows(fresh, "SELECT count(*) AS n FROM course_policies_archive")[0].n === 0);

    // 4. Retention purge, on the fresh database.
    d = new DatabaseSync(fresh);
    d.exec(`
      INSERT INTO users (google_sub, email) VALUES ('t', 't@example.test');
      INSERT INTO tutees (user_id, first_name, created_at) VALUES (1, 'Old', datetime('now', '-400 days')), (1, 'Kept', datetime('now', '-400 days')), (1, 'New', datetime('now'));
      INSERT INTO sessions (created_at, student_name, course, notes, outputs, user_id, tutee_id) VALUES
        (datetime('now', '-400 days'), 'Old', 'X', '{}', '{}', 1, 1),
        (datetime('now', '-1 days'), 'Kept', 'X', '{}', '{}', 1, 2);
      INSERT INTO debriefs (created_at, drain, user_id) VALUES (datetime('now', '-400 days'), 1, 1), (datetime('now'), 1, 1);
      INSERT INTO usage_events (kind, at, user_id) VALUES ('session', datetime('now', '-400 days'), 1), ('session', datetime('now'), 1);
    `);
    d.close();
    execFileSync(process.execPath, [...process.execArgv, path.join(import.meta.dirname, "purge.ts")], { env: { ...process.env, INK_DB: fresh, INK_RETENTION_DAYS: "0" }, stdio: "pipe" });
    check("purge: INK_RETENTION_DAYS=0 deletes nothing", rows(fresh, "SELECT count(*) AS n FROM sessions")[0].n === 2);
    const out = execFileSync(process.execPath, [...process.execArgv, path.join(import.meta.dirname, "purge.ts")], { env: { ...process.env, INK_DB: fresh, INK_RETENTION_DAYS: "30" }, encoding: "utf8" });
    check("purge: old rows go, recent rows stay", rows(fresh, "SELECT id FROM sessions").length === 1 && rows(fresh, "SELECT id FROM debriefs").length === 1 && rows(fresh, "SELECT id FROM usage_events").length === 1);
    check("purge: a student with no sessions left goes, one with a session stays", JSON.stringify(rows(fresh, "SELECT first_name FROM tutees ORDER BY id").map((r) => r.first_name)) === '["Kept","New"]');
    check("purge: prints counts only", /1 sessions, 1 debriefs, 1 usage events, 1 students/.test(out) && !out.includes("Old"), out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll db checks passed");
  process.exit(failures ? 1 : 0);
}
