# Ink

Ink is an assistant for tutors at the Augustana College Reading/Writing Center (RWC).
Its goal: help tutors grow students into independent writers who use AI as a coach, never as a ghostwriter, and help tutors keep improving.

This is v0, a rough first draft that runs on one computer. Tutors sign in with Google; there is no hosting and no session recording.

## What it does
- **After session** (`/session`): the tutor's notes become an email draft, printable next steps (`/session/<id>/print`), and AI prompts the student can use that coach rather than write.
- **ARIA search** (`/search`): searches the ARIA Google Drive folder. Claude turns the question into keywords, SQLite full-text search finds candidates, and Claude picks the best 5. When the AI is down it falls back to keyword results and the response carries `aiUnavailable: true`; the page shows "AI unavailable, showing keyword results."
- **Task planner** (`/taskforce`, nav label "Task planner"; not the volunteer task forces): turns a task into steps, an outline, questions, and related ARIA files.
- **Practice** (`/practice`): role-play a tricky student with feedback afterwards, or take a 5-question refresher quiz.

## Setup
1. Node 22.5 or newer (uses the built-in `node:sqlite`).
2. `npm install`
3. `cp .env.example .env.local` and fill in:
   - `INK_PROVIDER`: `ollama` (default, free, local: install Ollama and `ollama pull llama3.1:8b`), `groq`, `gemini`, `openrouter` (free tiers, see `.env.example`), `grok` (alias `xai`, needs `XAI_API_KEY`) or `anthropic` (needs `ANTHROPIC_API_KEY`). Switching later only changes `.env.local`. `INK_MODEL_SMART` / `INK_MODEL_FAST` override the models; `INK_API_BASE` overrides a hosted provider's URL. Small models are slow and weaker: on a low-memory Mac use `INK_MODEL_SMART=llama3.2:3b`.
   - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: in Google Cloud Console, enable the Google Drive API, then create an OAuth client of type **Desktop app**.
   - `ARIA_FOLDER_ID`: the last part of the ARIA folder's Drive URL.
   - `AUTH_SECRET`: at least 32 random characters that sign the login cookie (`openssl rand -base64 32`). The app refuses requests without it.
   - `APP_URL`: where you open the app (default `http://localhost:3100`). In Google Cloud Console add `<APP_URL>/api/auth/callback` as an authorized redirect URI of the same OAuth client. If Google refuses a Desktop-type client for this redirect, create a Web application client instead.
   - `ALLOWED_EMAIL_DOMAIN` (optional): only this email domain may sign in, for example `augustana.edu`. Empty means any Google account.
   - `INK_DATA_KEY`: 32 random bytes, base64 (`openssl rand -base64 32`). It encrypts student names in the database (AES-256-GCM). The app refuses to start without it. Keep a copy somewhere safe and never change it once data exists. Existing plaintext names are encrypted on the next start.
   - `DIRECTOR_EMAIL`: the director's email. It is always an active director, so the director can never be locked out. The director opens Admin in the nav (`/admin/tutors`) to add tutors and deactivate them. Only people on that list can sign in, and deactivating someone ends their access on their next request.
4. `npm run sync-aria`: the first run opens a Google sign-in (read-only Drive access) and saves the token to `.google-token.json`. Re-run it whenever ARIA changes.
5. `npm run dev -- -p 3100` and open http://localhost:3100 (the port must match `APP_URL`). You sign in with Google first.

## Task forces
Tutors join one of seven RWC task forces (`lib/task-forces.ts`; a task force runs once it has `MIN_TO_RUN` members). Members live in `task_force_members` (one row per user, joined at `/welcome`, from the Home picker, or placed by the director in Admin). `app/api/task-forces` (GET list, POST join or move, DELETE leave, PUT director places someone by email; data helpers in `lib/task-force-data.ts`) enforces the seat cap in one transaction (409 when full). New `/taskforce` tasks carry the tutor's `tasks.task_force`; the page groups tasks by task force.
ARIA files are tagged in `aria_doc_tags` (`lib/aria-tags.ts`): `npm run sync-aria` matches the Drive folder name first, else asks the fast model, and re-tags only new or changed files. `POST /api/aria/tag` (director only) sets or clears a tag and is never overwritten by sync. `/search` filters by task force and the ARIA Map can colour by task force; `/api/search/map` joins tags outside its cache.

## Roles
On first sign-in a person picks Student, Tutor or Director at `/welcome` (`POST /api/me/role`, once; later calls are 409). That choice is only a request (`users.requested_role`); access always comes from `allowed_users`. Until the director approves it in Admin (`/admin/tutors`, Requests: `POST /api/admin/requests`), the person is a tutee and sees the student guide with a "waiting for the director" note. `DIRECTOR_EMAIL` and anyone already active in `allowed_users` skip the chooser.

## Checks
- `npm run typecheck`
- `npm run build`
- `npm run security-check`: starts a private server on port 3101 with a throwaway database and a stand-in AI service, and probes sign-in, headers, size limits, rate limits, the director-only policy rule, that no prompt text reaches the log, that no student name reaches the AI or sits in plaintext in the database file, and the owner-only session delete.
- `npm run db-check`: the policy migration (old per-tutor rows to one shared row per course), the student-name encryption migration and the retention purge, on throwaway database files.
- `npm run feature-check`: starts a private server on port 3102 (it can run beside `npm run dev`) with a stand-in AI server, checks the session help route and the search fallback, then opens every page at 390px and 1280px in Chrome and fails on sideways scroll, a non-200 status or an error overlay. Screenshots go to `.feature-shots/`. Needs Google Chrome installed, or set `CHROME_PATH`.

- `npm run eval-check`: the eval scorer on fixed good and bad outputs, plus a look at all 80 case files. No model, no key.
- `npm run backup-check`: `scripts/backup.sh` and `scripts/restore-test.sh` on a throwaway database and age key, including retention and a failing restore on a mismatch. Needs `sqlite3` and `age`.

## Evals
`npm run eval` runs the 80 invented cases in `evals/cases/*.json` (after-session outputs, coach replies, refusals to ghostwrite) against the configured `INK_PROVIDER` and prints a score; exit 1 below `INK_EVAL_PASS` (default `0.8`) or when the refusal flow is below `INK_EVAL_REFUSAL_PASS` (default `0.95`). `-- --flow coach` or `-- --id coach-007` runs part of it. It costs real model calls.
- A case has `input` (tutor notes, or the student's turns) and `checks`. Deterministic checks (`evals/checks.ts`: word limits, must ask a question, no 8-word copy of the student's text, no rewritten paragraph, JSON shape, policy rules, "Don't rewrite it for me", no cheating or AI-authorship talk) run first. A `judge` check (a YES/NO question to the fast model through `lib/claude.ts`) only runs for cases that passed everything else.
- The prompts under test are read from `app/api/session/route.ts` (`const SYSTEM`) and `app/api/coach/route.ts` (`system:`) at run time (`evals/prompts.ts`), so a prompt change is scored next time. `npm run eval-check` fails if those patterns stop matching.
- CI: `.github/workflows/ops-checks.yml` runs `eval-check` and `backup-check` on every PR with no secrets. `.github/workflows/evals.yml` runs `npm run eval` weekly and by hand (not on push), only when the secret `INK_EVAL_KEY` (the provider's API key) is set, else it prints a visible notice that it was skipped. The repository variable `INK_EVAL_PROVIDER` picks the provider (default `anthropic`). `ci.yml` is unchanged.

## Deploy
`Dockerfile` (Node 22 slim, Next standalone output via `INK_STANDALONE=1`, non-root `node` user, database at `/data/ink.db` on a volume), `compose.yaml` (`prod`, `staging`, `caddy`, and a `tools` service for one-off `npm run sync-aria` and `npm run purge` on the prod data, `docker compose run --rm tools ...`) and `Caddyfile` (hostnames from `PROD_HOST` / `STAGING_HOST`, automatic HTTPS). Each app reads its own `.env.prod` / `.env.staging` (git ignores them) and keeps data in `data/prod` / `data/staging`. `GET /api/health` answers `{"ok":true}` without sign-in (the only open route besides `/login` and `/api/auth/*`; `proxy.ts`, tested in `npm run security-check`). Steps for one VM, Google redirect URIs for both hosts and staging-then-prod: `docs/deploy.md`.

## Backups
`scripts/backup.sh`: `VACUUM INTO` snapshot while the app runs, encrypted with `age` to the public key in `INK_BACKUP_RECIPIENT`, written to `INK_BACKUP_DIR` (default `./backups`); backups older than `INK_RETENTION_DAYS` are deleted (listed, then removed one by one; empty or 0 keeps all). `scripts/restore-test.sh`: decrypts the newest backup with the key file in `INK_BACKUP_IDENTITY`, checks it with SQLite integrity_check, and compares row counts of every table with a fresh snapshot of the live `INK_DB`; exit 1 on any difference. The private key stays off the server. Cron line: `docs/deploy.md`.

## Privacy
Student names never reach the AI (prompts say "the student"; `withoutName` in `lib/names.ts` scrubs the name from the notes, and the email greeting is filled in after the reply) and are encrypted at rest (`lib/data-key.ts`; `tutees.name_hash` is the lookup column, `lib/db.ts` `migrateStudentNames` is the idempotent startup migration). A tutor deletes a session with `DELETE /api/session/[id]` (owner only, 404 for anyone else, including the director); the page `/session/[id]` has a "Delete this session" button with a confirm step. See [docs/privacy.md](docs/privacy.md) for what is stored, what the AI provider sees, retention, backups, offboarding and incident response.

## Course AI policies
One policy per course, the same for every tutor (table `course_policies`, `lib/policies.ts`). Only the director creates or edits one (`POST /api/policies` is a 403 for a tutor, and `/policies` shows tutors a read-only list). Rows moved from the old per-tutor copies are `confirmed = 0`: the session coach ignores them and tutors see "not confirmed by the director" until the director saves them once (`confirmed = 1`); the director sees them marked "Needs your review" with what other tutors had saved. On startup `lib/db.ts` moves any older per-tutor rows into the shared table (the most recently updated row per course wins) and keeps every old row in `course_policies_archive`; it is safe to run twice. `npm run db-check` tests this on throwaway databases.

## Data retention
- What is purged: tutors' sessions (notes, outputs, reflections), debriefs, usage counts, tasks (their description is free text a tutor typed) and the first-name `tutees` rows. A row with no date counts as old. Course policies and the archive of older per-tutor policies, quiz results, accounts and the ARIA index are kept.
- For how long: set `INK_RETENTION_DAYS` (in `.env.local`). Empty or `0` keeps everything, which is the default until the director sets the period.
- Effect on /impact: it is built from the usage counts, so purging them shortens its history to the retention period (nothing is aggregated first).
- How to apply it: stop the app, then run `npm run purge` (with the app running the log cannot be emptied: purge warns and exits with code 2, and you must stop the app and run it again) (for example from a daily cron job). It deletes the rows above older than that many days (with `secure_delete` on), then truncates the write-ahead log and runs `VACUUM` so the text is not left on disk, and prints counts only. It does nothing when the period is unset.
- Backups must follow the same period: a copy of `ink.db` older than the period still holds the deleted rows. Backups: see the Backups section; docs/deploy.md also schedules the purge.
- Logs never hold prompts, student text or provider replies, only the route, error name and status (`lib/log.ts`). `npm run security-check` fails if a prompt reaches the server log.

## Layout
- `app/`: pages and API routes (`app/api/*/route.ts`). Pages: `/`, `/session`, `/session/[id]` (reflection and coaching help), `/history`, `/search`, `/taskforce`, `/practice`, `/policies`, `/ai-talk`, `/debrief`, `/voice`, `/reading`, `/news` (tutor reading from public teaching feeds; `app/api/news` lists, `app/api/news/try` turns an article into one coaching move; `NEWS_FIXTURE=1` reads `lib/fixtures/news.xml` for checks), `/coach` (student coaching), `/impact`, `/admin/tutors`, `/admin/sessions` (director's read-only view of a tutor's session: student first name only, never the tutor's private concern or debrief), `/session/live` (live session: timer, approach, notes; Home has the "Start a session" panel), `/tutees` and `/tutees/[id]` (a tutor's own students by first name, with a timeline; owner only, the director has no access), `/admin/courses` (the director sets the shared English 101 course).
- `app/api/session/[id]/reflection` (PUT) saves a tutor's reflection; `.../help` (POST) coaches the tutor on that session; `app/api/practice/results` lists quiz scores (saved with `action: "saveQuiz"`); `app/api/feed` serves the reading list; `app/api/taskforce` (PUT, owner only) saves ticked steps.
- `lib/books.ts`: the curated book list. Article feeds (read in `app/api/feed`, 6 s timeout, cached 1 h): writing.wisc.edu/blog/feed and insidehighered.com/rss.xml.
- `components/ui.tsx`: shared UI (Card, PageHeader, ErrorBox, and `Working`, the loader every AI wait uses).
- `lib/claude.ts`: the only place that calls Claude. It always adds `lib/prompts/coaching-rules.md` to the system prompt.
- `lib/db.ts`: SQLite file `ink.db`, or the existing `gait.db` if only that exists (override the path with `INK_DB`; tables `users`, `sessions`, `tasks`, `quiz_results`, and the full-text index `aria_docs`). Sessions, tasks and quiz results belong to one user; rows from before sign-in existed have no owner and are hidden from everyone.
- `proxy.ts`: first gate (login required except `/login` and `/api/auth/*`) and security headers. `lib/auth.ts` and `lib/session-token.ts`: Google sign-in and the signed session cookie. `lib/api.ts`: `handle(req, fn)` wraps every API route (401 when signed out, size-checked JSON body, rate limit on AI routes, no internal error text).
- Save first: `POST /api/session` stores the notes (outputs NULL) before asking the AI (`lib/session-ai.ts`). If the AI fails it returns `{ id, outputs: null, aiUnavailable: true }`; `/session` and `/session/[id]` show "AI is unavailable right now, your notes are saved" with a Retry button (`AiUnavailable` in `components/ui.tsx`), which calls `POST /api/session/[id]/retry` (owner only, 404 otherwise, rate limited like other AI routes; it fills outputs once and does nothing on a finished session). History, print and the director view handle a session with no outputs.
- `lib/search.ts`: ARIA search.
- Live sessions: `lib/session-types.ts` (types and focus areas), `lib/approaches.ts` (static draft approaches, shown with the chip "Draft: director to confirm"), `components/SessionTimer.tsx` (the timer comes from timestamps in localStorage key `ink-live-session`, so it survives reload and is shared across tabs; Finish merges into the `ink-draft-session` draft and opens `/session`). Type, focus, minutes and `tutee_id` are saved in the session notes JSON.
- Tutees: table `tutees` (one row per tutor and lower-cased first name; `sessions.tutee_id`, backfilled once from `student_name`). `lib/tutees.ts`; `app/api/tutees` is owner only (another tutor's tutee is a 404).
- English 101: table `courses` (one shared row: syllabus text and units JSON of title, goal, minutes). `lib/courses.ts`; `app/api/courses` (GET for tutors; PUT, `propose` and `load` for the director only; the course body limit is 200 KB), `app/api/courses/exercise` (made on demand from a unit; questions and tasks only, never model answers).
- `scripts/sync-aria.ts`: the Drive indexer.

## Conventions
- Anything a student sees must coach and never write their work. Change behaviour in `lib/prompts/coaching-rules.md`, not in scattered prompts.
- The repo is public: never commit `.env.local`, `ink.db`, `gait.db`, `.google-token.json`, or student data.
- Models are set by `INK_MODEL_SMART` and `INK_MODEL_FAST`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
