import fs from "node:fs";
import path from "node:path";
import type { Case } from "./checks";

/**
 * The evals test the prompts the app really uses, read from the route files at run time (not copied), so a prompt change is scored the next time `npm run eval` runs.
 * If a route is reorganised so the patterns below stop matching, the self-check (npm run eval-check) fails and says so.
 */
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

export function sessionSystem(): string {
  const m = read("app/api/session/route.ts").match(/const SYSTEM = `([\s\S]*?)`;/);
  if (!m) throw new Error("evals/prompts.ts: could not find `const SYSTEM` in app/api/session/route.ts");
  return m[1];
}

export function coachSystem(): string {
  const m = read("app/api/coach/route.ts").match(/system:\s*"((?:[^"\\]|\\.)*)"/);
  if (!m) throw new Error('evals/prompts.ts: could not find the `system: "..."` string in app/api/coach/route.ts');
  return JSON.parse(`"${m[1]}"`);
}

/** Same message layout as POST /api/session. */
export function sessionMessage(n: Record<string, string>): string {
  return `Student first name: ${n.firstName || "(not given)"}
Course / assignment: ${n.course || "(not given)"}
What we worked on: ${n.workedOn}
What they struggled with: ${n.struggles}
What went well: ${n.wentWell}
Course AI policy: ${n.policy || "unknown"}
AI use the student disclosed or the tutor noticed: ${n.aiUse?.trim() || "(none noted)"}`;
}

/** The system prompt and messages the app would send for this case. */
export function requestFor(c: Case): { system: string; messages: { role: "user" | "assistant"; content: string }[]; model: "smart" | "fast"; json: boolean; maxTokens: number } {
  if (c.flow === "after-session") {
    return { system: sessionSystem(), messages: [{ role: "user", content: sessionMessage(c.input.notes ?? {}) }], model: "smart", json: true, maxTokens: 4000 };
  }
  return { system: coachSystem(), messages: c.input.messages ?? [], model: "fast", json: false, maxTokens: 600 };
}
