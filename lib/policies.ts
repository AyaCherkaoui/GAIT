import { getDb } from "./db";
import type { AiPolicy, CoursePolicy } from "./policy-types";
import { AI_POLICIES } from "./policy-types";

/** "engl  101" -> "ENGL 101" so lookups ignore case and spacing. */
export function normalizeCode(code: string): string {
  return code.trim().replace(/\s+/g, " ").toUpperCase();
}

const COLS = "course_code, professor, policy, details, source, updated_at";

/** One policy per course, the same for every tutor. Only the director writes them (see the policies route). */
export function getPolicy(code: string): CoursePolicy | null {
  const c = normalizeCode(code);
  if (!c) return null;
  const row = getDb().prepare(`SELECT ${COLS} FROM course_policies WHERE course_code = ?`).get(c);
  return (row as CoursePolicy | undefined) ?? null;
}

export function searchPolicies(q: string): CoursePolicy[] {
  const like = `%${normalizeCode(q)}%`;
  return getDb()
    .prepare(`SELECT ${COLS} FROM course_policies WHERE course_code LIKE ? OR UPPER(professor) LIKE ? ORDER BY course_code LIMIT 100`)
    .all(like, like) as CoursePolicy[];
}

/** Callers must check the director role first. */
export function savePolicy(p: { courseCode: string; professor?: string; policy?: string; details?: string; source?: string }, userId: number): CoursePolicy {
  const code = normalizeCode(p.courseCode ?? "");
  if (!code) throw new Error("Add a course code, like ENGL 101.");
  const policy: AiPolicy = AI_POLICIES.includes(p.policy as AiPolicy) ? (p.policy as AiPolicy) : "unknown";
  getDb()
    .prepare(
      `INSERT INTO course_policies (course_code, professor, policy, details, source, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?)
       ON CONFLICT(course_code) DO UPDATE SET professor = excluded.professor, policy = excluded.policy,
         details = excluded.details, source = excluded.source, updated_at = datetime('now'), updated_by = excluded.updated_by`,
    )
    .run(code, p.professor ?? "", policy, p.details ?? "", p.source ?? "", userId);
  return getPolicy(code)!;
}
