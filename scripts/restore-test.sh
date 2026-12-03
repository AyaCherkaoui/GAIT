#!/usr/bin/env bash
# Proves the newest backup can be restored: decrypts it to a temp file, opens it, and compares the row count of every table with the live database.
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

tmp="$(mktemp)"
trap 'rm -f -- "$tmp"' EXIT
age -d -i "$INK_BACKUP_IDENTITY" -o "$tmp" "$newest" || { echo "Could not decrypt $newest" >&2; exit 1; }
[[ "$(sqlite3 "$tmp" 'PRAGMA integrity_check')" == "ok" ]] || { echo "Restored file fails the integrity check" >&2; exit 1; }

bad=0
tables="$(sqlite3 "$INK_DB" "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")"
while IFS= read -r t; do
  [[ -n "$t" ]] || continue
  live="$(sqlite3 "$INK_DB" "SELECT count(*) FROM \"$t\"")"
  back="$(sqlite3 "$tmp" "SELECT count(*) FROM \"$t\"" 2>/dev/null || echo missing)"
  if [[ "$live" == "$back" ]]; then echo "ok    $t: $live rows"; else echo "DIFF  $t: live $live, backup $back" >&2; bad=1; fi
done <<< "$tables"

[[ "$bad" == 0 ]] || { echo "Restore test FAILED for $newest" >&2; exit 1; }
echo "Restore test passed for $newest"
