import { handle, readJson, str } from "@/lib/api";
import { askJson, UserFacingError } from "@/lib/claude";
import { getDb } from "@/lib/db";
import { listSessions } from "@/lib/sessions";
import { appliedPolicy } from "@/lib/policies";
import { isFocus, isSessionType } from "@/lib/session-types";
import { encryptName } from "@/lib/data-key";
import { firstNameOf, withoutName } from "@/lib/names";
import { findOrCreateTutee, getTutee } from "@/lib/tutees";
import { logUsage } from "@/lib/usage";
import { AI_POLICIES, type AiPolicy, type SessionNotes, type SessionOutputs } from "@/lib/types";

export const dynamic = "force-dynamic";

const SYSTEM = `You help a writing-center tutor prepare a follow-up for a student after a tutoring session.
Use only what is in the tutor's notes; do not invent details. Return:
{
  "email": "a warm, short plain-text email from the tutor to the student: greeting 'Hi [First name],', 2-3 sentence recap, what they did well, the focus areas, next steps, an invitation to come back to the RWC. Sign it 'Your RWC tutor'.",
  "nextSteps": ["3-5 concrete actions the student does on their own, each starting with a verb"],
  "focusAreas": [{"skill": "a named writing skill", "why": "why it matters for this assignment, based on the notes", "miniLesson": "3-5 sentences explaining the skill, with one short example on a different topic than the student's paper"}],
  "aiPrompts": [{"prompt": "a prompt the student can paste into any AI tool so the AI coaches them (asks questions, quizzes, explains, or points out patterns) without rewriting their work. Use placeholders like [paste one paragraph] for the student's own text, and include 'Don't rewrite it for me.'", "whyItHelps": "one line"}],
  "sessionNote": "a plain-text session note for the center's records, organized by the RWC rubric with these headings, in this order: Purpose, Focus, Organization & Development, Source Use & Citation, Grammar & Voice. Leave out any heading that was not discussed. Use only the notes; 1-3 sentences per heading",
  "voiceFlags": ["only in voice-first mode: short warnings about any suggestion in this output that only standardizes the student's English instead of serving their meaning; otherwise []"],
  "dontAskAi": ["3 example requests to avoid, each followed by a short reason, e.g. 'Write my conclusion' — you lose the chance to practice the skill your professor is grading"]
}
Give 2-3 focusAreas and 4-6 aiPrompts tied to the focus areas.

The course AI policy is given in the notes. Never say or imply that the student used AI improperly, and never judge who wrote the text.
- If the policy is "banned": aiPrompts must be [] and the next steps must say to check the syllabus and the professor's rules before using any AI tool. dontAskAi should say that any AI use may break the course rules.
- If the policy is "unknown": one of the next steps must be to ask the professor whether and how AI may be used.
- If the policy is "limited": keep the prompts to the uses the policy details allow, and say to disclose the use.
- If the tutor noted AI use, add a next step about disclosing or citing it as the course asks.`;

const VOICE_RULES = `\n\nVoice-first mode is ON. Keep suggestions in the writer's own phrasing and dialect; do not steer toward a "standard" register for its own sake. Fill voiceFlags with any feedback here that mainly standardizes English rather than clarifying meaning (else []).`;

const MAX_ITEMS = 8;
/** A non-empty string cut to max characters, or null. */
function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}
function strList(v: unknown, max: number): string[] {
  return (Array.isArray(v) ? v : []).map((x) => text(x, max)).filter((x): x is string => x !== null).slice(0, MAX_ITEMS);
}
/** Keeps only the items that have the expected shape; bad ones are dropped, long text is cut. */
function items<T>(v: unknown, keep: (x: Record<string, unknown>) => T | null): T[] {
  return (Array.isArray(v) ? v : [])
    .map((x) => (x && typeof x === "object" && !Array.isArray(x) ? keep(x as Record<string, unknown>) : null))
    .filter((x): x is T => x !== null)
    .slice(0, MAX_ITEMS);
}

/** Makes the output safe to show the student: every item has the right shape, and the policy rules hold even if the model slips. */
function sanitizeOutputs(o: SessionOutputs, policy: AiPolicy): SessionOutputs {
  const out: SessionOutputs = {
    ...o,
    nextSteps: strList(o.nextSteps, 500),
    focusAreas: items(o.focusAreas, (x) => {
      const skill = text(x.skill, 120), why = text(x.why, 600), miniLesson = text(x.miniLesson, 1500);
      return skill && why && miniLesson ? { skill, why, miniLesson } : null;
    }),
    aiPrompts: items(o.aiPrompts, (x) => {
      const prompt = text(x.prompt, 1500);
      return prompt && typeof x.whyItHelps === "string" ? { prompt, whyItHelps: x.whyItHelps.trim().slice(0, 400) } : null;
    }),
    dontAskAi: strList(o.dontAskAi, 500),
    voiceFlags: strList(o.voiceFlags, 500),
    email: typeof o.email === "string" ? o.email : "",
    sessionNote: typeof o.sessionNote === "string" ? o.sessionNote : "",
  };
  if (policy === "banned") {
    out.aiPrompts = [];
    if (!out.nextSteps.some((s) => /syllabus/i.test(s)))
      out.nextSteps.push("Check your syllabus and ask your professor before using any AI tool on this assignment.");
  }
  if (policy === "unknown" && !out.nextSteps.some((s) => /professor|instructor/i.test(s)))
    out.nextSteps.push("Ask your professor whether and how AI tools may be used on this assignment.");
  return out;
}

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
    // The name never goes to the model: the prompt says "the student" and the email greeting is filled in here, after the reply.
    // Worked out after the tutee is picked, so a name that came from the picked tutee is scrubbed too.
    const fullName = body.studentName as string;
    const firstName = firstNameOf(fullName);
    const anon = (t: string) => withoutName(t, fullName);
    if (tuteeId) notes.tutee_id = tuteeId;
    if (!notes.workedOn.trim() && !notes.struggles.trim()) {
      throw new UserFacingError("Add at least what you worked on or what the student struggled with.");
    }
    const generated = await askJson<SessionOutputs>({
      system: SYSTEM + (body.voice === true ? VOICE_RULES : ""),
      messages: [
        {
          role: "user",
          content: `Student: the student (name not shared)
Course / assignment: ${anon((body.course as string) || "(not given)")}
What we worked on: ${anon(notes.workedOn)}
What they struggled with: ${anon(notes.struggles)}
What went well: ${anon(notes.wentWell)}
Course AI policy: ${policy}
AI use the student disclosed or the tutor noticed: ${anon(notes.aiUse?.trim() || "(none noted)")}`,
        },
      ],
    });
    const outputs = sanitizeOutputs(generated, policy);
    outputs.email = outputs.email.replaceAll("[First name]", firstName || "there");
    const info = getDb()
      .prepare("INSERT INTO sessions (student_name, course, notes, outputs, user_id, tutee_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(encryptName(body.studentName as string), body.course as string, JSON.stringify(notes), JSON.stringify(outputs), user.id, tuteeId);
    logUsage("session", user.id);
    return { id: Number(info.lastInsertRowid), outputs };
  }, { ai: true });
}
