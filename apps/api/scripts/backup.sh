#!/usr/bin/env bash
# Dumps the whole database to a dated file in PostgreSQL's custom format, which pg_restore reads.
#
#   BACKUP_DATABASE_URL=postgres://... apps/api/scripts/backup.sh [folder]
#
# BACKUP_DATABASE_URL (or ADMIN_DATABASE_URL) must be a user that reads every row: a superuser or a
# role with BYPASSRLS. Every table forces row-level security, so even the tables' owner sees nothing
# without a business, and pg_dump then stops with an error rather than write an empty backup.
# jumlisha_app can never make a backup.
#
# KEEP_DAYS=n deletes this folder's backups older than n days, after a new one is written. Without
# it nothing is deleted. The file holds password hashes and personal details: keep it private.
set -euo pipefail

url="${BACKUP_DATABASE_URL:-${ADMIN_DATABASE_URL:-}}"
if [[ -z "$url" ]]; then
  echo "Set BACKUP_DATABASE_URL (or ADMIN_DATABASE_URL)." >&2
  exit 2
fi
folder="${1:-backups}"
mkdir -p "$folder"
chmod 700 "$folder"

stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
file="$folder/jumlisha-$stamp.dump"
partial="$file.partial"
trap 'rm -f "$partial"' EXIT

# Written under another name first, so a failed dump never looks like a backup.
umask 077
pg_dump --format=custom --compress=6 --no-password --file="$partial" "$url"
# A backup that pg_restore cannot list is no backup.
pg_restore --list "$partial" > /dev/null
mv "$partial" "$file"
trap - EXIT
echo "Wrote $file ($(du -h "$file" | cut -f1))"

if [[ -n "${KEEP_DAYS:-}" ]]; then
  [[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] && (( KEEP_DAYS >= 1 )) || { echo "KEEP_DAYS must be a whole number of days, 1 or more." >&2; exit 2; }
  find "$folder" -maxdepth 1 -name 'jumlisha-*.dump' -type f -mtime "+$KEEP_DAYS" -print -delete
fi
