/**
 * Deletes sessions, debriefs, usage events and tasks older than INK_RETENTION_DAYS (and students left with no sessions).
 * Usage: npm run purge. With INK_RETENTION_DAYS unset or 0 nothing is deleted. Prints counts only.
 */
try {
  process.loadEnvFile(".env.local");
} catch {
  // no .env.local: rely on the shell environment
}

async function main() {
  const { retentionDays, purgeOlderThan, compact } = await import("../lib/retention");
  const days = retentionDays();
  if (!days) {
    console.log("INK_RETENTION_DAYS is not set (or 0): keeping everything, nothing deleted.");
    return;
  }
  const c = purgeOlderThan(days);
  const clean = compact();
  console.log(`Deleted rows older than ${days} days: ${c.sessions} sessions, ${c.debriefs} debriefs, ${c.usage_events} usage events, ${c.tasks} tasks, ${c.tutees} students.`);
  if (!clean) {
    console.error("Warning: the database is in use, so deleted text may remain in its log file. Stop the app and run npm run purge again.");
    process.exit(2);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "purge failed");
  process.exit(1);
});
