#!/usr/bin/env bash
# npm run backup-check: runs backup.sh and restore-test.sh on a throwaway database with a throwaway age key. Also checks that a changed database makes the restore test fail.
# Needs sqlite3 and age. Touches only a temp folder.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -f -- "$work/ink.db" "$work/ink.db-wal" "$work/ink.db-shm" "$work/key.txt" "$work"/backups/*.age; rmdir "$work/backups" "$work"' EXIT

export INK_DB="$work/ink.db" INK_BACKUP_DIR="$work/backups" INK_BACKUP_IDENTITY="$work/key.txt"
age-keygen -o "$INK_BACKUP_IDENTITY" 2>/dev/null
INK_BACKUP_RECIPIENT="$(age-keygen -y "$INK_BACKUP_IDENTITY")"
export INK_BACKUP_RECIPIENT

sqlite3 "$INK_DB" "PRAGMA journal_mode=WAL; CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT); CREATE TABLE sessions (id INTEGER PRIMARY KEY, notes TEXT); INSERT INTO users (email) VALUES ('a@example.test'), ('b@example.test'); INSERT INTO sessions (notes) VALUES ('invented note');" >/dev/null

mkdir -p "$INK_BACKUP_DIR"
old="$INK_BACKUP_DIR/ink-20200101T000000Z.db.age"
touch -t 202001010000 "$old"
INK_RETENTION_DAYS=7 bash "$here/backup.sh"
[[ ! -e "$old" ]] || { echo "FAIL: a backup older than the retention period was kept" >&2; exit 1; }
[[ "$(ls "$INK_BACKUP_DIR" | wc -l)" -eq 1 ]] || { echo "FAIL: the new backup is missing" >&2; exit 1; }
bash "$here/restore-test.sh"

# A failing age run (bad recipient) must leave no new or partial file behind.
if INK_BACKUP_RECIPIENT=not-a-key bash "$here/backup.sh" >/dev/null 2>&1; then echo "FAIL: backup with a bad recipient succeeded" >&2; exit 1; fi
[[ "$(find "$INK_BACKUP_DIR" -type f | wc -l)" -eq 1 ]] || { echo "FAIL: a failed backup left a file behind" >&2; exit 1; }

sqlite3 "$INK_DB" "INSERT INTO users (email) VALUES ('c@example.test')"
if res="$(bash "$here/restore-test.sh" 2>&1)"; then echo "FAIL: restore test accepted a database that differs from the backup" >&2; exit 1; fi
grep -q "^DIFF  users: live 3, backup 2" <<< "$res" || { echo "FAIL: the mismatch was not reported as a DIFF line. Got: $res" >&2; exit 1; }
echo "backup-check passed (restore test also fails on a mismatch)"
