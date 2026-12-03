/** Client-safe types for course AI policies (lib/policies.ts uses the database). */
export type AiPolicy = "allowed" | "limited" | "banned" | "unknown";
export const AI_POLICIES: AiPolicy[] = ["allowed", "limited", "banned", "unknown"];
/** confirmed 0 = moved from an older per-tutor copy and not yet vetted by the director. archived (director only) = what other tutors had saved for that course. */
export type CoursePolicy = {
  course_code: string; professor: string; policy: AiPolicy; details: string; source: string; updated_at: string;
  confirmed: number; archived?: { policy: AiPolicy; details: string; updated_at: string }[];
};
