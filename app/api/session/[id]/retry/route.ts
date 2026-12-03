import { handle } from "@/lib/api";
import { NotFoundError } from "@/lib/claude";
import { getSession } from "@/lib/sessions";
import { tryGenerate } from "@/lib/session-ai";

export const dynamic = "force-dynamic";

/** Owner only: writes the follow-up for a saved session that has none yet (the AI was down when it was saved). Anyone else gets a 404. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(req, async (user) => {
    const id = Number((await params).id);
    const s = Number.isInteger(id) ? getSession(id, user.id) : null;
    if (!s) throw new NotFoundError("Session not found.");
    if (s.outputs) return { id, outputs: s.outputs };
    const outputs = await tryGenerate(id, user.id, s.student_name, s.course, s.notes);
    return outputs ? { id, outputs } : { id, outputs: null, aiUnavailable: true };
  }, { ai: true });
}
