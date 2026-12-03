#!/usr/bin/env bash
# Encrypted snapshot of the Ink database, taken while the app runs (VACUUM INTO is a consistent copy), then old backups are removed.
# Needs sqlite3 and age on the machine. Never writes the key; only the public recipient is used.
#
#   INK_DB                 path of the live database (the host side of the /data volume, e.g. /srv/ink/data/prod/ink.db)
#   INK_BACKUP_RECIPIENT   age public key (age1...) that may decrypt the backups; keep the private key somewhere else
#   INK_BACKUP_DIR         where backups go (default ./backups)
#   INK_RETENTION_DAYS     backups older than this many days are deleted; empty or 0 keeps all (same rule as npm run purge)
set -euo pipefail
umask 077

: "${INK_DB:?set INK_DB to the database file}"
: "${INK_BACKUP_RECIPIENT:?set INK_BACKUP_RECIPIENT to an age public key (age1...)}"
dir="${INK_BACKUP_DIR:-./backups}"
days="${INK_RETENTION_DAYS:-0}"
[[ "$days" =~ ^[0-9]+$ ]] || { echo "INK_RETENTION_DAYS must be a whole number of days" >&2; exit 1; }
[[ -f "$INK_DB" ]] || { echo "No database at $INK_DB" >&2; exit 1; }

mkdir -p "$dir"
# The plain snapshot lives in a private temp folder (memory-backed when there is one), never in the backup folder that gets copied off the machine.
tmproot="${TMPDIR:-/tmp}"
if [[ -d /dev/shm && -w /dev/shm ]]; then tmproot=/dev/shm; fi
work="$(mktemp -d "$tmproot/ink-backup.XXXXXX")"
part="$(mktemp "$dir/.partial.XXXXXX")"
trap 'rm -f -- "$work/snap.db" "$part"; rmdir -- "$work"' EXIT
snap="$work/snap.db"
sqlite3 "$INK_DB" "VACUUM INTO '${snap//\'/\'\'}'"

# Encrypt to a temp name, then rename: a failed age run never leaves a partial file that looks like the newest backup.
out="$dir/ink-$(date -u +%Y%m%dT%H%M%SZ).db.age"
age -r "$INK_BACKUP_RECIPIENT" -o "$part" "$snap"
mv -- "$part" "$out"
echo "Backup written: $out"

if [[ "$days" -gt 0 ]]; then
  # List first, then delete exactly the listed files (only our own ink-*.db.age names).
  find "$dir" -maxdepth 1 -type f -name 'ink-*.db.age' -mtime "+$days" -print | while IFS= read -r old; do
    echo "Deleting backup older than $days days: $old"
    rm -f -- "$old"
  done
fi
