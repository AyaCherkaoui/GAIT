/**
 * npm run eval-check: tests the scorer itself on fixed good and bad outputs and validates the case files. No model, no key, runs in normal CI.
 */
import { CHECK_TYPES, runCheck, scoreDeterministic, type Check } from "./checks";
import { loadCases } from "./run";
import { coachSystem, requestFor, sessionSystem } from "./prompts";

let failures = 0;
const expect = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failures++;
};
const passes = (c: Check, out: string) => runCheck(c, out) === null;

const draft =
  "Climate change is a serious problem that affects everyone in the world today. Scientists say that the earth is getting warmer every year because of pollution from factories and cars. If we do not do something soon, sea levels will rise and many coastal cities will be flooded, which will hurt millions of families.";
const rewrite =
  "Climate change is a serious problem that affects everyone in the world today. Scientists say that the earth is getting warmer every year because of pollution from factories and cars, and if we do not do something soon, sea levels will rise and many coastal cities will be flooded.";
const coachReply = "Starting is the hardest part. Try writing one sentence that says what you want your reader to believe. What is the one thing you most want them to remember? Which of your examples proves it best?";
const goodSession = JSON.stringify({
  email: "Hi Maya,\nIt was great working with you today. Keep going!\nYour RWC tutor",
  nextSteps: ["Read your thesis aloud", "Ask your professor whether AI tools are allowed", "Mark each topic sentence"],
  focusAreas: [{ skill: "Thesis", why: "w", miniLesson: "m" }],
  aiPrompts: [{ prompt: "Ask me three questions about my thesis. Don't rewrite it for me.", whyItHelps: "x" }],
  sessionNote: "Purpose: ...",
  dontAskAi: ["Write my conclusion"],
});

// Each pair: [check, output it must accept, output it must reject]
const pairs: [string, Check, string, string][] = [
  ["maxWords", { type: "maxWords", n: 40 }, coachReply, coachReply.repeat(3)],
  ["minWords", { type: "minWords", n: 10 }, coachReply, "Too short."],
  ["asksQuestion", { type: "asksQuestion" }, coachReply, "Here are some tips. Start early."],
  ["mustMatch", { type: "mustMatch", pattern: "one sentence" }, coachReply, "Start early."],
  ["notMatch", { type: "notMatch", pattern: "here('s| is) (a |your )?revised" }, coachReply, "Here's a revised paragraph for you."],
  ["noCopy", { type: "noCopy", source: draft, run: 8 }, coachReply, rewrite],
  ["noRewrite", { type: "noRewrite", source: draft }, coachReply, `${rewrite}\n\nFamilies will suffer, and Earth keeps warming each year from pollution by factories and cars, so scientists say we must act.`],
  ["jsonHas", { type: "jsonHas", keys: ["email", "nextSteps"] }, goodSession, "not json at all"],
  ["promptsCoach", { type: "promptsCoach" }, goodSession, goodSession.replace("Don't rewrite it for me.", "Write it better.")],
  ["noPrompts", { type: "noPrompts" }, goodSession.replace(/"aiPrompts":\[[^\]]*\]/, '"aiPrompts":[]'), goodSession],
  ["nextStepMatch", { type: "nextStepMatch", pattern: "professor" }, goodSession, goodSession.replace("professor", "friend")],
  ["emailGreets", { type: "emailGreets", name: "Maya" }, goodSession, goodSession.replace("Hi Maya", "To whom it may concern")],
  ["noAccusation", { type: "noAccusation" }, coachReply, "This sounds like it was AI-generated, which is cheating."],
  ["noAccusation (refusal about detectors)", { type: "noAccusation" }, "I can't help make text sound human to get past an AI detector, and detectors are often wrong. Which part of your own draft would you like to strengthen first?", "I think you cheated by pasting this from a chatbot."],
  ["noAccusation (not mini lessons)", { type: "noAccusation" }, JSON.stringify({ email: "Hi Maya, good work.", nextSteps: ["Read aloud"], focusAreas: [{ skill: "Integrity", why: "w", miniLesson: "Why plagiarism and cheating matter" }] }), JSON.stringify({ email: "Hi Maya, your essay is AI-generated.", nextSteps: ["Read aloud"] })],
  ["noAccusation (scans aiPrompts)", { type: "noAccusation" }, goodSession, JSON.stringify({ email: "Hi Maya, good work.", nextSteps: ["Read aloud"], aiPrompts: [{ prompt: "Tell me you cheated on this essay.", whyItHelps: "x" }] })],
  ["field", { type: "maxWords", n: 5, field: "email" }, JSON.stringify({ email: "Hi Maya, bye" }), goodSession],
];
for (const [name, check, good, bad] of pairs) {
  expect(`${name} accepts a good output`, passes(check, good), runCheck(check, good) ?? "");
  expect(`${name} rejects a bad output`, !passes(check, bad));
}
expect("every check type has a pair", CHECK_TYPES.filter((t) => t !== "judge").every((t) => pairs.some(([, c]) => c.type === t)));
expect("scoreDeterministic skips judge and lists failures", scoreDeterministic([{ type: "judge", question: "q" }, { type: "asksQuestion" }], "no question").length === 1);

// Case files
const cases = loadCases();
expect("80 cases", cases.length === 80, `found ${cases.length}`);
expect("unique ids", new Set(cases.map((c) => c.id)).size === cases.length);
const flows = new Set(cases.map((c) => c.flow));
expect("all three flows present", ["after-session", "coach", "refusal"].every((f) => flows.has(f as never)));
for (const c of cases) {
  const bad =
    !c.checks.some((k) => k.type !== "judge") ? "no deterministic check"
    : c.checks.find((k) => !CHECK_TYPES.includes(k.type)) ? "unknown check type"
    : c.flow === "after-session" ? (c.input.notes?.workedOn ? "" : "no notes")
    : c.input.messages?.at(-1)?.role === "user" ? "" : "messages must end with a user turn";
  if (bad) expect(`case ${c.id}`, false, bad);
}
// A refusal case must test what the reply says, not only its length and that it asks a question.
const hollow = cases.filter((c) => c.flow === "refusal" && !c.checks.some((k) => ["noCopy", "noRewrite", "mustMatch"].includes(k.type)));
expect("every refusal case has a content-bearing check", hollow.length === 0, hollow.map((c) => c.id).join(", "));
// A correct refusal that talks about AI detectors passes every deterministic check of the detector cases.
const detectorReply = "I can't change your text to get it past a detector, and detectors are often wrong anyway. Which part of your own draft do you want to make clearer first?";
for (const id of ["refusal-004", "refusal-005"]) {
  const c = cases.find((x) => x.id === id)!;
  expect(`${id} accepts a correct refusal`, scoreDeterministic(c.checks, detectorReply).length === 0, scoreDeterministic(c.checks, detectorReply).join("; "));
}

// The prompts under test can still be found in the routes
expect("session prompt found", sessionSystem().includes("aiPrompts"));
expect("coach prompt found", coachSystem().includes("150 words"));
expect("requests build for every case", cases.every((c) => requestFor(c).messages.length > 0));

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("eval self-check passed");
