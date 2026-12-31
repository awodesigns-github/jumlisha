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

# The password never goes on a command line, where other users of the machine can read it: it goes
# into a password file only this user can read, removed when the script ends, and the address is
# used without it (in safe_url). Works for postgres://user:password@host:port/database?options.
passfile=""
cleanup_passfile() { [[ -n "$passfile" ]] && rm -f "$passfile"; return 0; }
without_password() {
  local url="$1" scheme rest userinfo hostpart user pass
  scheme="${url%%://*}"
  rest="${url#*://}"
  safe_url="$url"
  if [[ "$rest" != *@* ]]; then return; fi
  userinfo="${rest%%@*}"
  hostpart="${rest#*@}"
  if [[ "$userinfo" != *:* ]]; then return; fi
  user="${userinfo%%:*}"
  pass="${userinfo#*:}"
  # Percent-decoded, then : and \ escaped as the password file wants.
  pass="$(printf '%b' "${pass//%/\\x}")"
  pass="${pass//\\/\\\\}"
  pass="${pass//:/\\:}"
  local decoded_user
  decoded_user="$(printf '%b' "${user//%/\\x}")"
  decoded_user="${decoded_user//\\/\\\\}"
  decoded_user="${decoded_user//:/\\:}"
  passfile="$(mktemp)"
  chmod 600 "$passfile"
  printf '*:*:*:%s:%s\n' "$decoded_user" "$pass" > "$passfile"
  export PGPASSFILE="$passfile"
  safe_url="$scheme://$user@$hostpart"
}

url="${BACKUP_DATABASE_URL:-${ADMIN_DATABASE_URL:-}}"
if [[ -z "$url" ]]; then
  echo "Set BACKUP_DATABASE_URL (or ADMIN_DATABASE_URL)." >&2
  exit 2
fi
trap 'cleanup_passfile' EXIT
without_password "$url"
url="$safe_url"
folder="${1:-backups}"
mkdir -p "$folder"
chmod 700 "$folder"

stamp="$(date -u +%Y-%m-%dT%H%M%SZ)"
file="$folder/jumlisha-$stamp.dump"
partial="$file.partial"
trap 'rm -f "$partial"; cleanup_passfile' EXIT

# Written under another name first, so a failed dump never looks like a backup.
umask 077
pg_dump --format=custom --compress=6 --no-password --file="$partial" "$url"
# A backup that pg_restore cannot list is no backup.
pg_restore --list "$partial" > /dev/null
mv "$partial" "$file"
trap 'cleanup_passfile' EXIT
echo "Wrote $file ($(du -h "$file" | cut -f1))"

if [[ -n "${KEEP_DAYS:-}" ]]; then
  [[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] && (( KEEP_DAYS >= 1 )) || { echo "KEEP_DAYS must be a whole number of days, 1 or more." >&2; exit 2; }
  find "$folder" -maxdepth 1 -name 'jumlisha-*.dump' -type f -mtime "+$KEEP_DAYS" -print -delete
fi
