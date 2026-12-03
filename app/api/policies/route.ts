import { handle, readJson, requireDirector, str } from "@/lib/api";
import { UserFacingError } from "@/lib/claude";
import type { CoursePolicy } from "@/lib/policy-types";
import { getPolicy, savePolicy, searchPolicies, withArchived } from "@/lib/policies";

export const dynamic = "force-dynamic";

/** GET /api/policies?code=ENGL 101 looks one course up; ?q=text searches (empty lists all). Every tutor sees the same policies. */
export async function GET(req: Request) {
  return handle(req, async (user) => {
    const url = new URL(req.url);
    const code = url.searchParams.get("code");
    // Only the director sees an unconfirmed row's values (and the older per-tutor values behind it); for everyone else they are blanked here, not just hidden in the page.
    const extra = (p: CoursePolicy): CoursePolicy =>
      user.role === "director" ? withArchived(p) : p.confirmed ? p : { ...p, professor: "", policy: "unknown", details: "", source: "" };
    if (code !== null) {
      const p = getPolicy(code.slice(0, 40));
      return { policy: p && extra(p) };
    }
    return { policies: searchPolicies((url.searchParams.get("q") ?? "").slice(0, 100)).map(extra) };
  });
}

/** Only the director creates or edits a policy (403 for a tutor). */
export async function POST(req: Request) {
  return handle(req, async (user) => {
    requireDirector(user, "Only the director can add or change course policies. Ask the director to update this one.");
    const body = await readJson(req);
    const courseCode = str(body.courseCode, 40);
    if (!courseCode.trim()) throw new UserFacingError("Add a course code, like ENGL 101.");
    return {
      policy: savePolicy(
        { courseCode, professor: str(body.professor, 200), policy: str(body.policy, 20), details: str(body.details, 2000), source: str(body.source, 500) },
        user.id,
      ),
    };
  });
}
