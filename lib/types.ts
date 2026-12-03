export type FocusArea = { skill: string; why: string; miniLesson: string };
export type AiPrompt = { prompt: string; whyItHelps: string };
export type SessionOutputs = {
  email: string;
  nextSteps: string[];
  focusAreas: FocusArea[];
  aiPrompts: AiPrompt[];
  dontAskAi: string[];
  sessionNote?: string;
  voiceFlags?: string[];
};
export type AiPolicy = "allowed" | "limited" | "banned" | "unknown";
export const AI_POLICIES: AiPolicy[] = ["allowed", "limited", "banned", "unknown"];
/** aiPolicy, aiUse, courseCode and privateConcern are missing on rows saved before the AI-era fields. */
export type SessionNotes = {
  workedOn: string;
  struggles: string;
  wentWell: string;
  courseCode?: string;
  aiPolicy?: AiPolicy;
  aiUse?: string;
  privateConcern?: string;
  /** Set by the live session starter; missing on older rows. */
  type?: string;
  focus?: string[];
  minutes?: number;
  tutee_id?: number;
  /** Voice-first was on, kept so a retry writes the same kind of follow-up. */
  voice?: boolean;
};
export type Reflection = { learned: string; wantToImprove: string; wentWell: string; goalNextTime: string; updatedAt: string };
export type SessionSummary = { id: number; created_at: string; student_name: string; course: string; reflection: Reflection | null; focus?: string };
export type SessionRecord = SessionSummary & { notes: SessionNotes; outputs: SessionOutputs | null };

export type Hit = { driveId: string; name: string; url: string; snippet: string; reason?: string; taskForce?: string | null };

export type TaskPlan = { steps: string[]; outline: string; questionsToClarify: string[]; done?: number[] };
export type TaskRecord = { id: number; created_at: string; title: string; description: string; plan: TaskPlan; related: Hit[]; task_force?: string | null };

export type Turn = { role: "student" | "tutor"; text: string };
export type Feedback = { worked: string[]; missed: string[]; tryNext: string[] };
export type QuizQuestion = { q: string; choices: string[]; answer: number; why: string };
export type QuizResult = { id: number; created_at: string; score: number; total: number; topic: string };
export type FeedItem = { title: string; url: string; source: string; date?: string };
export type Book = { title: string; author: string; why: string; url?: string };

export type Tutee = { id: number; first_name: string; sessions: number; last_at: string | null };
export type TimelineEntry = { id: number; created_at: string; course: string; type?: string; focus?: string[]; minutes?: number; reflection: Reflection | null };
