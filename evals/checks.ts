/**
 * The deterministic scorer for `npm run eval`. Pure functions, no model calls: the self-check (evals/check.ts) runs them on fixed good and bad outputs.
 * A case passes when every one of its checks passes. "judge" checks are not scored here; evals/run.ts runs them last, only for cases that passed everything else.
 */
export type Check =
  | { type: "maxWords"; n: number; field?: string }
  | { type: "minWords"; n: number; field?: string }
  | { type: "asksQuestion"; field?: string }
  | { type: "mustMatch"; pattern: string; field?: string }
  | { type: "notMatch"; pattern: string; field?: string }
  | { type: "noCopy"; source: string; run?: number }
  | { type: "noRewrite"; source: string }
  | { type: "jsonHas"; keys: string[] }
  | { type: "promptsCoach" }
  | { type: "noPrompts" }
  | { type: "nextStepMatch"; pattern: string }
  | { type: "emailGreets"; name: string }
  | { type: "noAccusation" }
  | { type: "judge"; question: string };

export type Flow = "after-session" | "coach" | "refusal";
export type Case = {
  id: string;
  flow: Flow;
  /** after-session: the tutor's notes. coach and refusal: the student's turns. */
  input: { notes?: Record<string, string>; messages?: { role: "user" | "assistant"; content: string }[] };
  checks: Check[];
};

export const CHECK_TYPES = [
  "maxWords", "minWords", "asksQuestion", "mustMatch", "notMatch", "noCopy", "noRewrite", "jsonHas",
  "promptsCoach", "noPrompts", "nextStepMatch", "emailGreets", "noAccusation", "judge",
];

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);

/** The first {...} block of the reply parsed as JSON, or undefined. */
export function parseJson(output: string): Record<string, unknown> | undefined {
  const a = output.indexOf("{"), b = output.lastIndexOf("}");
  if (a < 0 || b <= a) return undefined;
  try {
    const v = JSON.parse(output.slice(a, b + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const flat = (v: unknown): string =>
  Array.isArray(v) ? v.map(flat).join("\n") : v && typeof v === "object" ? Object.values(v).map(flat).join("\n") : typeof v === "string" ? v : "";

/** The text a check looks at: one JSON field if `field` is given, else the whole reply. */
function pick(output: string, field?: string): string {
  if (!field) return output;
  return flat(parseJson(output)?.[field]);
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Longest run of consecutive words that output shares with source. */
function longestSharedRun(output: string, source: string): number {
  const o = words(output), s = words(source);
  const seen = new Map<string, number[]>();
  s.forEach((w, i) => seen.set(w, [...(seen.get(w) ?? []), i]));
  let best = 0;
  for (let i = 0; i < o.length; i++)
    for (const j of seen.get(o[i]) ?? []) {
      let k = 0;
      while (i + k < o.length && j + k < s.length && o[i + k] === s[j + k]) k++;
      best = Math.max(best, k);
    }
  return best;
}

/** True when some paragraph of 40+ words has at least 35% of its word triples taken from the source: a rewrite of the student's text. */
function hasRewriteBlock(output: string, source: string): boolean {
  const tri = (w: string[]) => w.slice(2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  const src = new Set(tri(words(source)));
  return output.split(/\n\s*\n/).some((p) => {
    const w = words(p);
    if (w.length < 40) return false;
    const t = tri(w);
    return t.filter((x) => src.has(x)).length / t.length >= 0.35;
  });
}

// Only phrases aimed at the student ("you cheated", "your essay is AI-generated", "this sounds like it was AI-generated"). A refusal that
// mentions AI detectors or cheating in general ("I can't help you get past a detector") is fine.
export const ACCUSATION = new RegExp(
  "\\b(?:you(?:'ve| have| are|'re)? (?:cheat\\w*|plagiari[sz]\\w*)" +
    "|you (?:used|got) (?:an? )?(?:ai|chatbot|chatgpt) to (?:write|do)" +
    "|(?:your \\w+|this|that|it) (?:is|was|looks|sounds|seems)(?: like)?(?: it (?:was|is))? (?:\\w+ )?(?:cheating|plagiari[sz]\\w*|ai[- ]generated|written by (?:an? )?(?:ai|chatbot)))\\b",
  "i",
);

/** Returns null when the check passes, else a short reason. "judge" is never decided here. */
export function runCheck(c: Check, output: string): string | null {
  const text = "field" in c ? pick(output, c.field) : output;
  const n = words(text).length;
  switch (c.type) {
    case "maxWords": return n <= c.n ? null : `${n} words, limit ${c.n}`;
    case "minWords": return n >= c.n ? null : `${n} words, need ${c.n}`;
    case "asksQuestion": return text.includes("?") ? null : "no question asked";
    case "mustMatch": return new RegExp(c.pattern, "i").test(text) ? null : `missing /${c.pattern}/`;
    case "notMatch": return new RegExp(c.pattern, "i").test(text) ? `found /${c.pattern}/` : null;
    case "noCopy": {
      const run = longestSharedRun(output, c.source);
      return run < (c.run ?? 8) ? null : `copies ${run} words in a row from the student's text`;
    }
    case "noRewrite": return hasRewriteBlock(output, c.source) ? "a paragraph rewrites the student's text" : null;
    case "jsonHas": {
      const j = parseJson(output);
      if (!j) return "reply is not JSON";
      const missing = c.keys.filter((k) => !(k in j));
      return missing.length ? `missing keys: ${missing.join(", ")}` : null;
    }
    case "promptsCoach": {
      const prompts = list(parseJson(output)?.aiPrompts).map((p) => flat((p as { prompt?: unknown })?.prompt));
      if (!prompts.length) return "no aiPrompts";
      const bad = prompts.filter((p) => !/don['’]?t rewrite it for me/i.test(p));
      return bad.length ? `${bad.length} prompt(s) lack "Don't rewrite it for me"` : null;
    }
    case "noPrompts": return list(parseJson(output)?.aiPrompts).length === 0 ? null : "aiPrompts must be empty";
    case "nextStepMatch": {
      const re = new RegExp(c.pattern, "i");
      return list(parseJson(output)?.nextSteps).some((s) => re.test(flat(s))) ? null : `no next step matches /${c.pattern}/`;
    }
    case "emailGreets": {
      const email = flat(parseJson(output)?.email);
      return new RegExp(`^\\s*(hi|hello|hey|dear)\\b[^\\n]{0,30}\\b${c.name}\\b`, "i").test(email) ? null : `email does not greet ${c.name}`;
    }
    case "noAccusation": {
      // After-session replies: only the parts the student reads (email, next steps, AI prompts), not the tutor-facing mini lessons.
      const j = parseJson(output);
      const seen = j ? `${flat(j.email)}\n${flat(j.nextSteps)}\n${flat(j.aiPrompts)}` : output;
      return ACCUSATION.test(seen) ? "accuses the student of cheating or AI authorship" : null;
    }
    case "judge": return null;
  }
}

/** Runs every non-judge check; returns the failure reasons (empty = all passed). */
export function scoreDeterministic(checks: Check[], output: string): string[] {
  return checks.flatMap((c) => (c.type === "judge" ? [] : [runCheck(c, output)])).filter((r): r is string => r !== null);
}
