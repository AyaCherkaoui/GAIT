import { getDb } from "./db";
import type { AiPolicy, CoursePolicy } from "./policy-types";
import { AI_POLICIES } from "./policy-types";

/** "engl  101" -> "ENGL 101" so lookups ignore case and spacing. */
export function normalizeCode(code: string): string {
  return code.trim().replace(/\s+/g, " ").toUpperCase();
}

const COLS = "course_code, professor, policy, details, source, updated_at, confirmed";

/** One policy per course, the same for every tutor. Only the director writes them (see the policies route). */
export function getPolicy(code: string): CoursePolicy | null {
  const c = normalizeCode(code);
  if (!c) return null;
  const row = getDb().prepare(`SELECT ${COLS} FROM course_policies WHERE course_code = ?`).get(c);
  return (row as CoursePolicy | undefined) ?? null;
}

/** The AI policy a new session gets: the tutor's own choice wins; otherwise the director-confirmed policy for the course code; an unconfirmed one counts as unknown. */
export function appliedPolicy(courseCode: string | undefined, chosen: AiPolicy): AiPolicy {
  if (chosen !== "unknown") return chosen;
  const saved = courseCode ? getPolicy(courseCode) : null;
  return saved?.confirmed ? saved.policy : "unknown";
}

/** What was saved for this course in the older per-tutor copies and differs from the shared row (for the director's review). */
export function withArchived(p: CoursePolicy): CoursePolicy {
  if (p.confirmed) return p;
  const archived = getDb()
    .prepare("SELECT DISTINCT policy, details, updated_at FROM course_policies_archive WHERE course_code = ? ORDER BY updated_at DESC")
    .all(p.course_code) as unknown as NonNullable<CoursePolicy["archived"]>;
  return { ...p, archived: archived.filter((a) => a.policy !== p.policy || a.details !== p.details) };
}

export function searchPolicies(q: string): CoursePolicy[] {
  const like = `%${normalizeCode(q)}%`;
  return getDb()
    .prepare(`SELECT ${COLS} FROM course_policies WHERE course_code LIKE ? OR UPPER(professor) LIKE ? ORDER BY course_code LIMIT 100`)
    .all(like, like) as unknown as CoursePolicy[];
}

/** Callers must check the director role first. */
export function savePolicy(p: { courseCode: string; professor?: string; policy?: string; details?: string; source?: string }, userId: number): CoursePolicy {
  const code = normalizeCode(p.courseCode ?? "");
  if (!code) throw new Error("Add a course code, like ENGL 101.");
  const policy: AiPolicy = AI_POLICIES.includes(p.policy as AiPolicy) ? (p.policy as AiPolicy) : "unknown";
  getDb()
    .prepare(
      `INSERT INTO course_policies (course_code, professor, policy, details, source, updated_at, updated_by, confirmed)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?, 1)
       ON CONFLICT(course_code) DO UPDATE SET professor = excluded.professor, policy = excluded.policy,
         details = excluded.details, source = excluded.source, updated_at = datetime('now'), updated_by = excluded.updated_by, confirmed = 1`,
    )
    .run(code, p.professor ?? "", policy, p.details ?? "", p.source ?? "", userId);
  return getPolicy(code)!;
}
