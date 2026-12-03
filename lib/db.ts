import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { ink } from "./env";
import { decryptName, encryptName, isEncrypted, nameHash, requireDataKey } from "./data-key";
import { firstNameOf } from "./names";

let cached: DatabaseSync | undefined;

// ink.db is the default; an install that already has gait.db keeps using it (no data moved).
function dbPath(): string {
  const explicit = ink("DB") || ink("DB_PATH");
  if (explicit) return explicit;
  const fresh = path.join(process.cwd(), "ink.db");
  const legacy = path.join(process.cwd(), "gait.db");
  return !fs.existsSync(fresh) && fs.existsSync(legacy) ? legacy : fresh;
}

/**
 * Course AI policies: one row per course, set by the director and read by every tutor (updated_by = who saved it last).
 * A database from before this change has one row per tutor (or, before sign-in, a table with no user_id): those rows are
 * copied whole into course_policies_archive (kept, never dropped) and the newest row per course becomes the shared one,
 * marked confirmed = 0 because no director vetted it: it is not applied to sessions until the director saves it (confirmed = 1).
 * The new table is recognised by its updated_by column, so running this again changes nothing.
 * A leftover course_policies_old table (from an interrupted older run) is absorbed the same way.
 */
function migrateCoursePolicies(db: DatabaseSync) {
  db.exec("BEGIN IMMEDIATE"); // the check and the move happen under one write lock, so two processes starting together cannot both migrate
  try {
    const colsOf = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    const cols = colsOf("course_policies");
    if (cols.length > 0 && !cols.includes("updated_by")) db.exec("ALTER TABLE course_policies RENAME TO course_policies_pre");
    db.exec(`CREATE TABLE IF NOT EXISTS course_policies_archive (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, course_code TEXT, professor TEXT, policy TEXT, details TEXT, source TEXT,
      updated_at TEXT, archived_at TEXT DEFAULT (datetime('now'))
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS course_policies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      course_code TEXT NOT NULL UNIQUE,
      professor TEXT DEFAULT '',
      policy TEXT NOT NULL DEFAULT 'unknown',
      details TEXT DEFAULT '',
      source TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      updated_by INTEGER REFERENCES users(id),
      confirmed INTEGER NOT NULL DEFAULT 0
    )`);
    if (!colsOf("course_policies").includes("confirmed")) db.exec("ALTER TABLE course_policies ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 0");
    for (const t of ["course_policies_old", "course_policies_pre"]) {
      const c = colsOf(t);
      if (c.length === 0) continue;
      const who = c.includes("user_id") ? "user_id" : "NULL";
      db.exec(`INSERT INTO course_policies_archive (user_id, course_code, professor, policy, details, source, updated_at)
               SELECT ${who}, course_code, professor, policy, details, source, updated_at FROM ${t} ORDER BY rowid;
               INSERT INTO course_policies (course_code, professor, policy, details, source, updated_at, updated_by, confirmed)
               SELECT course_code, professor, policy, details, source, updated_at, ${who}, 0 FROM ${t} WHERE true ORDER BY updated_at ASC, rowid ASC
               ON CONFLICT(course_code) DO UPDATE SET professor = excluded.professor, policy = excluded.policy, details = excluded.details,
                 source = excluded.source, updated_at = excluded.updated_at, updated_by = excluded.updated_by
                 WHERE course_policies.confirmed = 0;
               DROP TABLE ${t};`);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Student names at rest: sessions.student_name and tutees.first_name hold AES-256-GCM ciphertext (lib/data-key.ts); tutees are found
 * by name_hash (HMAC), never by the name. One transaction, and each step skips rows already done, so running it twice changes nothing:
 * 1. encrypt and hash old plaintext tutees, 2. link sessions saved before tutees existed (same name split as lib/names.ts; rows with no
 * owner are skipped), 3. encrypt old plaintext session names. When it changed anything, the old plaintext is wiped from free pages and the log.
 */
function migrateStudentNames(db: DatabaseSync) {
  let changed = 0;
  db.exec("PRAGMA secure_delete = ON");
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("DROP INDEX IF EXISTS tutees_user_name");
    const setTutee = db.prepare("UPDATE tutees SET first_name = ?, name_hash = ? WHERE id = ?");
    for (const t of db.prepare("SELECT id, first_name FROM tutees").all() as { id: number; first_name: string }[]) {
      if (isEncrypted(t.first_name)) continue;
      setTutee.run(encryptName(t.first_name), nameHash(t.first_name), t.id);
      changed++;
    }
    // The old unique index folded case with SQLite lower() (ASCII only), so "Émile" and "émile" could both exist: merge such pairs into the oldest row.
    db.exec(`
      UPDATE sessions SET tutee_id = (SELECT MIN(b.id) FROM tutees a JOIN tutees b ON b.user_id = a.user_id AND b.name_hash = a.name_hash WHERE a.id = sessions.tutee_id)
        WHERE tutee_id IN (SELECT id FROM tutees);
      DELETE FROM tutees WHERE id NOT IN (SELECT MIN(id) FROM tutees GROUP BY user_id, name_hash);
    `);
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tutees_user_hash ON tutees (user_id, name_hash)");
    const add = db.prepare("INSERT OR IGNORE INTO tutees (user_id, first_name, name_hash) VALUES (?, ?, ?)");
    const find = db.prepare("SELECT id FROM tutees WHERE user_id = ? AND name_hash = ?");
    const link = db.prepare("UPDATE sessions SET tutee_id = ? WHERE id = ?");
    for (const r of db.prepare("SELECT id, user_id, student_name FROM sessions WHERE tutee_id IS NULL AND user_id IS NOT NULL AND trim(student_name) != ''").all() as { id: number; user_id: number; student_name: string }[]) {
      const first = firstNameOf(decryptName(r.student_name));
      if (!first) continue;
      add.run(r.user_id, encryptName(first), nameHash(first));
      link.run((find.get(r.user_id, nameHash(first)) as { id: number }).id, r.id);
    }
    const setSession = db.prepare("UPDATE sessions SET student_name = ? WHERE id = ?");
    for (const r of db.prepare("SELECT id, student_name FROM sessions WHERE student_name IS NOT NULL AND student_name != '' AND student_name NOT LIKE 'enc1:%'").all() as { id: number; student_name: string }[]) {
      setSession.run(encryptName(r.student_name), r.id);
      changed++;
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  if (changed) {
    const busy = () => (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number }).busy !== 0;
    const first = busy();
    db.exec("VACUUM");
    if (first || busy()) console.warn("[ink] warning: another connection kept the log from being emptied, so old plaintext names may remain in ink.db-wal. Stop the app and start it again.");
  }
}

/** The handle is cached only after every migration succeeded, so a failed start is retried instead of leaving a half-migrated database in use. */
export function getDb(): DatabaseSync {
  if (cached) return cached;
  const opened = openDb();
  cached = opened;
  return opened;
}

function openDb(): DatabaseSync {
  const db = new DatabaseSync(dbPath());
  try {
    return migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
}

function migrate(db: DatabaseSync): DatabaseSync {
  requireDataKey(); // fail closed before any student name is read or written
  db.exec("PRAGMA busy_timeout = 30000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;"); // deleted text is overwritten, not left in free pages
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      google_sub TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL, name TEXT, picture TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      last_login TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS allowed_users (
      email TEXT PRIMARY KEY,
      name TEXT,
      role TEXT NOT NULL DEFAULT 'tutor' CHECK (role IN ('tutor', 'director')),
      active INTEGER NOT NULL DEFAULT 1,
      added_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now')),
      student_name TEXT, course TEXT, notes TEXT, outputs TEXT
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now')),
      title TEXT, description TEXT, plan TEXT, related TEXT
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS aria_docs USING fts5(
      drive_id UNINDEXED, name, mime UNINDEXED, url UNINDEXED, modified UNINDEXED, text,
      tokenize = 'porter unicode61'
    );
    CREATE TABLE IF NOT EXISTS quiz_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now')),
      score INTEGER, total INTEGER, topic TEXT
    );
  `);
  const hasColumn = (table: string, column: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
  if (!hasColumn("sessions", "reflection")) db.exec("ALTER TABLE sessions ADD COLUMN reflection TEXT");
  // Each tutor sees only their own rows. Rows from before sign-in existed keep user_id NULL until the director signs in and takes them over (lib/auth.ts).
  for (const table of ["sessions", "tasks", "quiz_results"]) {
    if (!hasColumn(table, "user_id")) db.exec(`ALTER TABLE ${table} ADD COLUMN user_id INTEGER REFERENCES users(id)`);
  }
  // Role chooser: people who existed before it count as onboarded. requested_role is only a request; access comes from allowed_users.
  if (!hasColumn("users", "onboarded")) {
    // One transaction: a crash between the two statements must not leave the column added with everyone not onboarded.
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("ALTER TABLE users ADD COLUMN onboarded INTEGER NOT NULL DEFAULT 0");
      db.exec("UPDATE users SET onboarded = 1");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  if (!hasColumn("users", "requested_role")) db.exec("ALTER TABLE users ADD COLUMN requested_role TEXT CHECK (requested_role IN ('tutor', 'director'))");
  db.exec(`
    CREATE TABLE IF NOT EXISTS rate_hits (key TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS rate_hits_key_at ON rate_hits (key, at);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id, id);
    CREATE INDEX IF NOT EXISTS tasks_user ON tasks (user_id, id);
    CREATE INDEX IF NOT EXISTS quiz_results_user ON quiz_results (user_id, id);
  `);
  // Counts of feature use: kind, time and who. No names, no text.
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      at TEXT DEFAULT (datetime('now')),
      user_id INTEGER REFERENCES users(id)
    );
  `);
  // Debrief: a private shift check-in, read only by its owner. Director note: what the director wrote on a session, shown to its tutor.
  db.exec(`
    CREATE TABLE IF NOT EXISTS debriefs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT (datetime('now')),
      drain INTEGER NOT NULL,
      note TEXT DEFAULT '',
      user_id INTEGER REFERENCES users(id)
    );
  `);
  if (!hasColumn("sessions", "director_note")) db.exec("ALTER TABLE sessions ADD COLUMN director_note TEXT");
  if (!hasColumn("sessions", "director_note_at")) db.exec("ALTER TABLE sessions ADD COLUMN director_note_at TEXT");
  migrateCoursePolicies(db);
  // Tables that existed before sign-in lack user_id; the director takes the old rows over (lib/auth.ts).
  for (const table of ["debriefs", "usage_events"]) {
    if (!hasColumn(table, "user_id")) db.exec(`ALTER TABLE ${table} ADD COLUMN user_id INTEGER REFERENCES users(id)`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS debriefs_user ON debriefs (user_id, id)");
  // English 101: one shared course row (id 1) the director sets; units are JSON [{title, goal, minutes}].
  db.exec(`
    CREATE TABLE IF NOT EXISTS courses (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      syllabus_text TEXT NOT NULL DEFAULT '',
      units TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);
  // Tutees: one row per student first name per tutor (first names only). Sessions point at them through tutee_id.
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      first_name TEXT NOT NULL,
      name_hash TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);
  if (!hasColumn("tutees", "name_hash")) db.exec("ALTER TABLE tutees ADD COLUMN name_hash TEXT");
  if (!hasColumn("sessions", "tutee_id")) db.exec("ALTER TABLE sessions ADD COLUMN tutee_id INTEGER REFERENCES tutees(id)");
  db.exec("CREATE INDEX IF NOT EXISTS sessions_tutee ON sessions (tutee_id)");
  migrateStudentNames(db);
  // Task forces: one membership per person; ARIA file tags (source: folder, ai or director); the task force a task belongs to.
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_force_members (
      user_id INTEGER PRIMARY KEY REFERENCES users(id),
      task_force_key TEXT NOT NULL,
      joined_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS aria_doc_tags (
      drive_id TEXT PRIMARY KEY,
      task_force_key TEXT,
      source TEXT NOT NULL
    );
  `);
  if (!hasColumn("tasks", "task_force")) db.exec("ALTER TABLE tasks ADD COLUMN task_force TEXT");
  if (!hasColumn("users", "session_version")) db.exec("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0");
  return db;
}
