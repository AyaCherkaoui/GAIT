#!/usr/bin/env bash
# Proves the newest backup can be restored: decrypts it into a private temp folder, runs SQLite's integrity check on it, and compares the row count of every table
# with a fresh snapshot of the live database taken at the same moment.
# Exits 1 on any difference, on a missing backup, or when it cannot decrypt. Run it right after a backup: rows written since then show up as a difference.
#
#   INK_DB               the live database
#   INK_BACKUP_DIR       where backups are (default ./backups)
#   INK_BACKUP_IDENTITY  file holding the age private key (never stored on the server; copy it there only for this test)
set -euo pipefail
umask 077

: "${INK_DB:?set INK_DB to the live database file}"
: "${INK_BACKUP_IDENTITY:?set INK_BACKUP_IDENTITY to the age private key file}"
dir="${INK_BACKUP_DIR:-./backups}"

newest="$(find "$dir" -maxdepth 1 -type f -name 'ink-*.db.age' | sort | tail -n 1)"
[[ -n "$newest" ]] || { echo "No backup found in $dir" >&2; exit 1; }

# Private folder (mode 700, memory-backed when there is one) for the decrypted copy and the live snapshot.
tmproot="${TMPDIR:-/tmp}"
if [[ -d /dev/shm && -w /dev/shm ]]; then tmproot=/dev/shm; fi
work="$(mktemp -d "$tmproot/ink-restore.XXXXXX")"
trap 'rm -f -- "$work/backup.db" "$work/live.db"; rmdir -- "$work"' EXIT
back_db="$work/backup.db"
live_db="$work/live.db"
age -d -i "$INK_BACKUP_IDENTITY" -o "$back_db" "$newest" || { echo "Could not decrypt $newest" >&2; exit 1; }
[[ "$(sqlite3 "$back_db" 'PRAGMA integrity_check')" == "ok" ]] || { echo "Restored file fails the integrity check" >&2; exit 1; }
sqlite3 "$INK_DB" "VACUUM INTO '${live_db//\'/\'\'}'"

bad=0
tables="$(sqlite3 "$live_db" "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")"
while IFS= read -r t; do
  [[ -n "$t" ]] || continue
  live="$(sqlite3 "$live_db" "SELECT count(*) FROM \"$t\"")"
  back="$(sqlite3 "$back_db" "SELECT count(*) FROM \"$t\"" 2>/dev/null || echo missing)"
  if [[ "$live" == "$back" ]]; then echo "ok    $t: $live rows"; else echo "DIFF  $t: live $live, backup $back" >&2; bad=1; fi
done <<< "$tables"

[[ "$bad" == 0 ]] || { echo "Restore test FAILED for $newest" >&2; exit 1; }
echo "Restore test passed for $newest"
