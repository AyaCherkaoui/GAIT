import { handle, readJson, str } from "@/lib/api";
import { UserFacingError } from "@/lib/claude";
import { getDb } from "@/lib/db";
import { listSessions } from "@/lib/sessions";
import { tryGenerate } from "@/lib/session-ai";
import { appliedPolicy } from "@/lib/policies";
import { isFocus, isSessionType } from "@/lib/session-types";
import { encryptName } from "@/lib/data-key";
import { firstNameOf } from "@/lib/names";
import { findOrCreateTutee, getTutee } from "@/lib/tutees";
import { logUsage } from "@/lib/usage";
import { AI_POLICIES, type AiPolicy, type SessionNotes } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return handle(req, async (user) => {
    return { sessions: listSessions(user.id) };
  });
}

export async function POST(req: Request) {
  return handle(req, async (user) => {
    const body = await readJson(req);
    const raw = (body.notes && typeof body.notes === "object" ? body.notes : {}) as Record<string, unknown>;
    const notes: SessionNotes = { workedOn: str(raw.workedOn, 8000), struggles: str(raw.struggles, 8000), wentWell: str(raw.wentWell, 8000) };
    const courseCode = str(raw.courseCode, 40);
    if (courseCode) notes.courseCode = courseCode;
    const aiUse = str(raw.aiUse, 2000);
    if (aiUse) notes.aiUse = aiUse;
    // Type, focus and minutes come from the live session starter; anything unexpected is dropped.
    if (isSessionType(raw.type)) notes.type = raw.type;
    if (Array.isArray(raw.focus)) {
      const focus = raw.focus.filter(isFocus);
      if (focus.length) notes.focus = focus;
    }
    if (typeof raw.minutes === "number" && Number.isInteger(raw.minutes) && raw.minutes >= 1 && raw.minutes <= 600) notes.minutes = raw.minutes;
    // The private concern is saved for the tutor only; it is deliberately left out of the prompt and every student-facing output.
    const privateConcern = str(raw.privateConcern, 4000);
    if (privateConcern) notes.privateConcern = privateConcern;
    // The tutor's choice wins; "unknown" means no choice was made, so the policy saved for the course code (if any) is used.
    const chosen: AiPolicy = AI_POLICIES.includes(raw.aiPolicy as AiPolicy) ? (raw.aiPolicy as AiPolicy) : "unknown";
    // A policy the director has not confirmed (moved over from an older per-tutor copy) counts as unknown.
    const policy = appliedPolicy(notes.courseCode, chosen);
    notes.aiPolicy = policy;
    body.studentName = str(body.studentName, 200);
    const typedName = body.studentName as string;
    body.course = str(body.course, 300);
    // The tutee: a picked one must be the tutor's own (404 otherwise); otherwise the first name finds or makes one.
    let tuteeId: number | null = null;
    if (body.tuteeId !== undefined && body.tuteeId !== null && body.tuteeId !== "") {
      const t = getTutee(Number(body.tuteeId), user.id);
      tuteeId = t.id;
      if (!typedName.trim()) body.studentName = t.first_name;
    } else if (firstNameOf(typedName)) {
      tuteeId = findOrCreateTutee(user.id, firstNameOf(typedName));
    }
    // The name never goes to the model; worked out after the tutee is picked, so a name that came from the picked tutee is scrubbed too.
    const fullName = body.studentName as string;
    if (tuteeId) notes.tutee_id = tuteeId;
    if (body.voice === true) notes.voice = true;
    if (!notes.workedOn.trim() && !notes.struggles.trim()) {
      throw new UserFacingError("Add at least what you worked on or what the student struggled with.");
    }
    // Save first: the notes are stored before the AI is asked, so an AI failure never loses them.
    const info = getDb()
      .prepare("INSERT INTO sessions (student_name, course, notes, outputs, user_id, tutee_id) VALUES (?, ?, ?, NULL, ?, ?)")
      .run(encryptName(fullName), body.course as string, JSON.stringify(notes), user.id, tuteeId);
    const id = Number(info.lastInsertRowid);
    logUsage("session", user.id);
    const outputs = await tryGenerate(id, user.id, fullName, body.course as string, notes);
    return outputs ? { id, outputs } : { id, outputs: null, aiUnavailable: true };
  }, { ai: true });
}
