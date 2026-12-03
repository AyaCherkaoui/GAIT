/**
 * Guards the database: the course-policy migration (per-tutor rows -> one shared row per course, old rows archived,
 * safe to run twice) and the retention purge. Usage: npm run db-check. Uses throwaway database files only.
 */
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decryptName } from "../lib/data-key";

process.env.INK_DATA_KEY = Buffer.alloc(32, 9).toString("base64");

// Child mode: open the app's database the way the app does (runs every migration), then exit.
if (process.argv[2] === "init") {
  process.env.INK_DB = process.argv[3];
  import("../lib/db").then(({ getDb }) => {
    getDb();
    process.exit(0);
  });
} else if (process.argv[2] === "tutee") {
  // Child mode: print the tutee id the app finds or creates for this user and first name.
  process.env.INK_DB = process.argv[3];
  import("../lib/tutees").then(({ findOrCreateTutee }) => {
    console.log(findOrCreateTutee(Number(process.argv[4]), process.argv[5]));
    process.exit(0);
  });
} else if (process.argv[2] === "applied") {
  // Child mode: print the policy a new session for this course code would get.
  process.env.INK_DB = process.argv[3];
  import("../lib/policies").then(({ appliedPolicy }) => {
    console.log(appliedPolicy(process.argv[4], process.argv[5] as "unknown"));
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
  const applied = (file: string, code: string, chosen = "unknown") =>
    execFileSync(process.execPath, [...process.execArgv, process.argv[1], "applied", file, code, chosen], { encoding: "utf8" }).trim();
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
    const meta = rows(perTutor, "SELECT course_code, updated_by, confirmed FROM course_policies ORDER BY course_code");
    check("migration: updated_by is the tutor who saved the winning row (NULL when ownerless)",
      meta.find((r) => r.course_code === "ENGL 101")?.updated_by === 2 && meta.find((r) => r.course_code === "BIOL 120")?.updated_by === 1 && meta.find((r) => r.course_code === "HIST 210")?.updated_by === null, JSON.stringify(meta));
    check("migration: every migrated row is unconfirmed", meta.length === 3 && meta.every((r) => r.confirmed === 0), JSON.stringify(meta));
    check("an unconfirmed policy is not applied to a new session", applied(perTutor, "ENGL 101") === "unknown");
    check("a tutor's own choice still wins over an unconfirmed policy", applied(perTutor, "ENGL 101", "banned") === "banned");
    const arch = rows(perTutor, "SELECT user_id, course_code, details FROM course_policies_archive ORDER BY id");
    check("migration: the archive holds all 4 old rows", arch.length === 4 && arch.filter((r) => r.user_id === null).length === 1, JSON.stringify(arch));
    const before = JSON.stringify([rows(perTutor, "SELECT * FROM course_policies ORDER BY id"), rows(perTutor, "SELECT * FROM course_policies_archive ORDER BY id")]);
    init(perTutor);
    const after = JSON.stringify([rows(perTutor, "SELECT * FROM course_policies ORDER BY id"), rows(perTutor, "SELECT * FROM course_policies_archive ORDER BY id")]);
    check("migration: running it twice changes nothing", before === after);

    {
      const c = new DatabaseSync(perTutor);
      c.exec("UPDATE course_policies SET confirmed = 1 WHERE course_code = 'ENGL 101'");
      c.close();
    }
    check("once the director confirms it, the policy is applied", applied(perTutor, "ENGL 101") === "allowed");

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

    // 3b. A leftover course_policies_old table (older schema) next to a current table that already holds a confirmed row.
    const leftover = path.join(dir, "leftover.db");
    init(leftover);
    d = new DatabaseSync(leftover);
    d.exec(`
      INSERT INTO users (google_sub, email) VALUES ('d', 'd@example.test');
      INSERT INTO course_policies (course_code, policy, details, updated_at, updated_by, confirmed) VALUES ('ENGL 101', 'banned', 'director saved', '2026-01-01 00:00:00', 1, 1);
      CREATE TABLE course_policies_old (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, course_code TEXT NOT NULL, professor TEXT DEFAULT '',
        policy TEXT NOT NULL DEFAULT 'unknown', details TEXT DEFAULT '', source TEXT DEFAULT '', updated_at TEXT);
      INSERT INTO course_policies_old (user_id, course_code, policy, details, updated_at) VALUES
        (1, 'ENGL 101', 'allowed', 'leftover, newer', '2026-06-01 00:00:00'), (1, 'BIOL 120', 'limited', 'leftover only', '2026-02-01 00:00:00');
    `);
    d.close();
    let leftoverOk = true;
    try { init(leftover); } catch { leftoverOk = false; }
    check("leftover course_policies_old: startup still works", leftoverOk);
    check("leftover course_policies_old: archived and removed, a confirmed row is not overwritten",
      rows(leftover, "SELECT name FROM sqlite_master WHERE name = 'course_policies_old'").length === 0 &&
      rows(leftover, "SELECT count(*) AS n FROM course_policies_archive")[0].n === 2 &&
      rows(leftover, "SELECT details, confirmed FROM course_policies WHERE course_code = 'ENGL 101'")[0].details === "director saved" &&
      rows(leftover, "SELECT confirmed FROM course_policies WHERE course_code = 'BIOL 120'")[0].confirmed === 0);

    // 4. Retention purge, on the fresh database.
    d = new DatabaseSync(fresh);
    d.exec(`
      INSERT INTO users (google_sub, email) VALUES ('t', 't@example.test');
      INSERT INTO tutees (user_id, first_name, created_at) VALUES (1, 'Old', datetime('now', '-400 days')), (1, 'Kept', datetime('now', '-400 days')), (1, 'New', datetime('now'));
      INSERT INTO sessions (created_at, student_name, course, notes, outputs, user_id, tutee_id) VALUES
        (datetime('now', '-400 days'), 'Old', 'X', '{"w":"PURGEMARKER-text-that-must-leave-the-file"}', '{}', 1, 1),
        (datetime('now', '-1 days'), 'Kept', 'X', '{}', '{}', 1, 2),
        (datetime('now', '-30 days', '+1 minute'), 'Kept', 'just inside', '{}', '{}', 1, 2),
        (datetime('now', '-30 days', '-1 minute'), 'Kept', 'just outside', '{}', '{}', 1, 2),
        (NULL, 'Kept', 'no date', '{}', '{}', 1, 2);
      INSERT INTO tasks (created_at, title, description, user_id) VALUES
        (datetime('now', '-400 days'), 'old', 'free text', 1), (datetime('now'), 'new', 'free text', 1), (NULL, 'undated', 'free text', 1);
      INSERT INTO debriefs (created_at, drain, user_id) VALUES (datetime('now', '-400 days'), 1, 1), (datetime('now'), 1, 1);
      INSERT INTO usage_events (kind, at, user_id) VALUES ('session', datetime('now', '-400 days'), 1), ('session', datetime('now'), 1);
    `);
    d.close();
    execFileSync(process.execPath, [...process.execArgv, path.join(import.meta.dirname, "purge.ts")], { env: { ...process.env, INK_DB: fresh, INK_RETENTION_DAYS: "0" }, stdio: "pipe" });
    check("purge: INK_RETENTION_DAYS=0 deletes nothing", rows(fresh, "SELECT count(*) AS n FROM sessions")[0].n === 5 && rows(fresh, "SELECT count(*) AS n FROM tasks")[0].n === 3);
    const out = execFileSync(process.execPath, [...process.execArgv, path.join(import.meta.dirname, "purge.ts")], { env: { ...process.env, INK_DB: fresh, INK_RETENTION_DAYS: "30" }, encoding: "utf8" });
    check("purge: old rows go, recent rows stay", rows(fresh, "SELECT id FROM sessions").length === 2 && rows(fresh, "SELECT id FROM debriefs").length === 1 && rows(fresh, "SELECT id FROM usage_events").length === 1);
    check("purge: boundary (30 days minus a minute stays, plus a minute goes) and an undated row goes",
      JSON.stringify(rows(fresh, "SELECT course FROM sessions ORDER BY id").map((r) => r.course)) === '["X","just inside"]', JSON.stringify(rows(fresh, "SELECT course FROM sessions")));
    check("purge: old and undated tasks go, a new one stays", JSON.stringify(rows(fresh, "SELECT title FROM tasks").map((r) => r.title)) === '["new"]');
    const onDisk = [fresh, `${fresh}-wal`].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString("latin1")).join("");
    check("purge: deleted text is gone from the database file and its log", !onDisk.includes("PURGEMARKER"));
    check("purge: a student with no sessions left goes, one with a session stays", JSON.stringify(rows(fresh, "SELECT first_name FROM tutees ORDER BY id").map((r) => decryptName(r.first_name as string))) === '["Kept","New"]');
    check("purge: prints counts only", /3 sessions, 1 debriefs, 1 usage events, 2 tasks, 1 students/.test(out) && !out.includes("Old"), out);

    // 5. Student names at rest: old plaintext rows become ciphertext, a second run changes nothing, lookups still work.
    const enc = path.join(dir, "enc.db");
    init(enc);
    d = new DatabaseSync(enc);
    d.exec(`
      INSERT INTO users (google_sub, email) VALUES ('e', 'e@example.test');
      INSERT INTO tutees (user_id, first_name) VALUES (1, 'Zebediah');
      INSERT INTO sessions (student_name, course, notes, outputs, user_id, tutee_id) VALUES ('Zebediah', 'X', 'n', '{}', 1, 1), ('Quillfeather Jr', 'X', 'n', '{}', 1, NULL);
    `);
    d.close();
    init(enc);
    const onDisk2 = [enc, `${enc}-wal`].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString("latin1")).join("");
    check("names: plaintext is gone from the database file and its log", !onDisk2.includes("Zebediah") && !onDisk2.includes("Quillfeather"));
    check("names: stored names are ciphertext and decrypt to the original",
      rows(enc, "SELECT student_name FROM sessions ORDER BY id").every((r) => String(r.student_name).startsWith("enc1:")) &&
      decryptName(rows(enc, "SELECT first_name FROM tutees")[0].first_name as string) === "Zebediah");
    check("names: the unlinked session got a tutee", rows(enc, "SELECT count(*) AS n FROM sessions WHERE tutee_id IS NULL")[0].n === 0);
    const dump = () => JSON.stringify([rows(enc, "SELECT * FROM tutees ORDER BY id"), rows(enc, "SELECT * FROM sessions ORDER BY id")]);
    const first = dump();
    init(enc);
    check("names: running the migration twice changes nothing", first === dump());
    const tuteeId = (name: string) => execFileSync(process.execPath, [...process.execArgv, process.argv[1], "tutee", enc, "1", name], { encoding: "utf8" }).trim();
    check("names: a lookup finds the same tutee (any case), a new name makes a new one",
      tuteeId("zebediah") === String(rows(enc, "SELECT id FROM tutees ORDER BY id")[0].id) && rows(enc, "SELECT count(*) AS n FROM tutees")[0].n === 2 && tuteeId("Newname") !== tuteeId("zebediah"));

    // 6. Non-ASCII duplicates: the old index folded case with SQLite lower() (ASCII only), so "Émile" and "émile" could both exist. The migration merges them instead of failing to start.
    const uni = path.join(dir, "uni.db");
    init(uni);
    d = new DatabaseSync(uni);
    d.exec(`
      DROP INDEX IF EXISTS tutees_user_hash; -- the state of a database from before this migration
      INSERT INTO users (google_sub, email) VALUES ('u', 'u@example.test');
      INSERT INTO tutees (user_id, first_name) VALUES (1, 'Émile'), (1, 'émile');
      INSERT INTO sessions (student_name, course, notes, outputs, user_id, tutee_id) VALUES ('Émile', 'X', 'n', '{}', 1, 1), ('émile', 'X', 'n', '{}', 1, 2);
    `);
    d.close();
    let uniOk = true;
    try {
      init(uni);
    } catch {
      uniOk = false;
    }
    check("names: a non-ASCII duplicate does not stop the app from starting", uniOk);
    check("names: the duplicate tutees became one, and both sessions point at it",
      rows(uni, "SELECT count(*) AS n FROM tutees")[0].n === 1 && rows(uni, "SELECT count(DISTINCT tutee_id) AS n FROM sessions WHERE tutee_id IN (SELECT id FROM tutees)")[0].n === 1 && rows(uni, "SELECT count(*) AS n FROM sessions WHERE tutee_id IS NULL")[0].n === 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll db checks passed");
  process.exit(failures ? 1 : 0);
}
