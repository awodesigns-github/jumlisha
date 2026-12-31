#!/usr/bin/env bash
# Restores a backup from backup.sh into an EMPTY database, then checks its migrations.
#
#   RESTORE_DATABASE_URL=postgres://... apps/api/scripts/restore.sh backups/jumlisha-....dump
#
# RESTORE_DATABASE_URL must be a superuser (or a user that may create roles and become them) on the
# new server, pointing at a database that already exists and has no tables. It refuses anything else,
# so it can never write over a database in use. The roles jumlisha_app and jumlisha_definer belong to
# the server, not the database, so they are made first when missing, as migrations 001 and 003 do.
#
# Afterwards it lists the migrations in apps/api/migrations that the backup does not have yet. With
# DATABASE_URL also set (the jumlisha_app address for the new server), it runs them and sets the
# app's password, as a release does.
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

file="${1:-}"
url="${RESTORE_DATABASE_URL:-}"
if [[ -z "$file" || ! -f "$file" || -z "$url" ]]; then
  echo "Usage: RESTORE_DATABASE_URL=postgres://... $0 <backup file>" >&2
  exit 2
fi
trap 'cleanup_passfile' EXIT
full_url="$url"
without_password "$url"
url="$safe_url"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
psql_() { psql --no-psqlrc --no-password --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 "$url" "$@"; }

pg_restore --list "$file" > /dev/null

tables="$(psql_ -c "select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p', 'v', 'S')")"
if [[ "$tables" != "0" ]]; then
  echo "The database is not empty ($tables tables, views or sequences). Restore only into an empty one." >&2
  exit 1
fi

psql_ <<'SQL'
do $$ begin
  if not exists (select from pg_roles where rolname = 'jumlisha_app') then
    create role jumlisha_app nologin nosuperuser nobypassrls nocreatedb nocreaterole;
  end if;
  if not exists (select from pg_roles where rolname = 'jumlisha_definer') then
    create role jumlisha_definer nologin nosuperuser bypassrls nocreatedb nocreaterole noinherit;
  end if;
end $$;
grant jumlisha_definer to current_user;
SQL

# One transaction: it all comes back, or nothing does.
pg_restore --exit-on-error --single-transaction --no-password --dbname="$url" "$file"

# The wall must come back with the data.
open="$(psql_ -c "select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
                   and relname <> 'schema_migration' and not (relrowsecurity and relforcerowsecurity)")"
if [[ "$open" != "0" ]]; then
  echo "Restored, but $open tables lack forced row-level security. Do not use this database." >&2
  exit 1
fi

have="$(psql_ -c 'select name from schema_migration order by name')"
missing=()
for path in "$root"/apps/api/migrations/*.sql; do
  name="$(basename "$path")"
  grep -qxF "$name" <<< "$have" || missing+=("$name")
done
echo "Restored $file: $(psql_ -c 'select count(*) from business') businesses, $(psql_ -c 'select count(*) from sale') sales, last migration $(tail -n1 <<< "$have")."

if (( ${#missing[@]} == 0 )); then
  echo "Migrations: the backup has every one in apps/api/migrations."
else
  echo "Migrations: the backup lacks ${missing[*]}."
fi
if [[ -n "${DATABASE_URL:-}" ]]; then
  # Through the environment, which only this user can read, as the server itself reads it.
  ADMIN_DATABASE_URL="$full_url" DATABASE_URL="$DATABASE_URL" node "$root/scripts/migrate.mjs"
  echo "Migrations ran, and jumlisha_app has its password."
else
  echo "Set DATABASE_URL and run again, or run npm run db:migrate against it, before starting the server."
fi
