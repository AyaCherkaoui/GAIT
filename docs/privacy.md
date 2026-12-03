# Ink privacy and FERPA notes

Ink is v0 and runs on one computer. This page says what student data it holds and what people must do with it. Keep it current when the code changes.

## What student data is stored, and where
All of it is in one SQLite file (`ink.db`, or the path in `INK_DB`) on the computer that runs Ink. Nothing is hosted and there is no session recording.

| Data | Table and column | Protection |
| --- | --- | --- |
| Student first name (as typed by the tutor) | `sessions.student_name`, `tutees.first_name` | Encrypted with AES-256-GCM (`INK_DATA_KEY`); never sent to the AI |
| Student name lookup | `tutees.name_hash` | HMAC-SHA256 with a key derived from `INK_DATA_KEY`; the name cannot be read from it |
| Session notes, outputs, reflection, debrief | `sessions`, `debriefs` | Plain text in the file. Tutors type free text here, so tutors should not type last names or ID numbers |
| Tasks a tutor typed | `tasks` | Plain text in the file |
| Usage counts, quiz scores | `usage_events`, `quiz_results` | Counts only |
| Tutor accounts (email, name from Google) | `users`, `allowed_users` | Plain text; access list managed by the director |

Names are decrypted only inside the app, for the tutor who owns the session and for the director's read-only first-name view. `INK_DATA_KEY` lives in `.env.local`, which is never committed. Keep a copy of it somewhere safe: without it the saved names cannot be read. Never change it once data exists.

Logs hold the route, error name and status only, never prompts, student text or provider replies (`lib/log.ts`).

## What is sent to the AI provider
- Sent: the tutor's notes, the course, the course AI policy, and the tutor's questions.
- Never sent: the student's name. The session prompt says "the student", and any occurrence of the name inside the notes is replaced with "the student" before sending. The email greeting is filled in on this computer after the reply comes back.
- Never sent: the tutor's private concern. It is not part of any AI request, whichever provider is set (`isLocalProvider()` in `lib/claude.ts` tells whether the model runs on this computer; the default is to withhold the concern even then, so switching providers later cannot leak it).
- Saved before sent: a session's notes (with the encrypted name) are written to `ink.db` before the AI is asked. If the AI fails the notes stay, the page says "AI is unavailable right now, your notes are saved", and Retry asks again. The log records only the route and error name.
- The tutor's free-text notes still go to the provider. With `INK_PROVIDER=ollama` nothing leaves the computer. A hosted provider (Groq, Gemini, OpenRouter, Grok, Anthropic) receives the notes; free tiers may use them for training, so use a paid provider with a no-training agreement before real student work goes through Ink.

## Retention
- Set `INK_RETENTION_DAYS` in `.env.local` (empty or `0` keeps everything).
- Stop the app, then run `npm run purge` (for example from a daily job). It deletes sessions, debriefs, usage counts, tasks and student rows older than the period, wipes the freed space (`secure_delete`, log truncate, `VACUUM`) and prints counts only.
- A tutor can delete one session at any time from its page ("Delete this session"). It removes the session row (notes, follow-up, reflection, director note and the encrypted student name) and, if it was the only session logged for that student, the student's row too. The freed space is wiped the same way (`secure_delete` and a log truncate). Usage counts are not tied to a session and stay until retention removes them.

## Backups
Ink does not make backups yet; a later change adds them. The rule that applies now: any copy of `ink.db` older than the retention period must be deleted, because it still holds rows the purge removed. A backup also needs `INK_DATA_KEY` to read the names, so store the key separately from the backup.

## Tutor offboarding
1. The director opens Admin (`/admin/tutors`) and deactivates the tutor.
2. Their access ends on their next request.
3. Their sessions stay until retention removes them. If the director must remove them sooner, the tutor deletes them before leaving, or the director runs a purge with a shorter period.

## Incident response (one page)
Use this when student data may have been seen, copied or lost by someone who should not have it: a lost or stolen computer, a leaked `ink.db`, a leaked `INK_DATA_KEY` or `AUTH_SECRET`, a wrong person added as a tutor, a wrong email sent.

1. Contain it now. Stop the app. Deactivate any affected account in Admin. If the computer is lost, tell Augustana IT so they can lock or wipe it.
2. Write down what you know: what happened, when you noticed, which file or account, which data (names, notes), and roughly how many students.
3. Tell the RWC director and Augustana IT within 72 hours of noticing, even if details are missing. Send what you wrote in step 2.
4. Rotate secrets that may have leaked: new `AUTH_SECRET` (signs everyone out). A leaked `INK_DATA_KEY` means the stored names must be re-encrypted under a new key by someone who still holds the old one; ask the developer.
5. Keep the evidence: the server log (it holds no student text), the date and time, who was told.
6. The director and Augustana IT decide whether the students must be told and whether the registrar's FERPA process applies. Do not contact students yourself.
7. After it is closed, write down what changed so it cannot happen again.
