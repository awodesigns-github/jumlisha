# The test version on Railway

Set up on 31 December 2026, on Joseph's Hobby plan, in the project **jumlisha-test**. Invented data only. Hosting for a real shop is chosen later.

| Service | What it is | Address |
| --- | --- | --- |
| web | The app, served by Caddy (`deploy/web/`). It also passes `/api` to the server over the private network, so the app and the server share one address and Safari keeps the session cookie | https://web-production-ea5d77e6.up.railway.app |
| api | The server. Database changes run before each release | Private only: `api.railway.internal:3300` |
| Postgres | The database | Private only |
| mail | Mailpit, a mock mail server. It catches every email; nothing is sent to anyone. The inbox needs the user `joseph` and the password in the mail service's `MAIL_UI_PASSWORD` setting | https://mail-production-547865c4.up.railway.app |

Every merge to `main` deploys web and api. The scanning trial is at `/trial/scan`, for the iPhone test.

## Settings

Secrets are made by Railway (`${{secret()}}`) and live only in the service settings, never in the repository.

- **api:** `ADMIN_DATABASE_URL` (the database owner, for migrations only; the server starts without it), `DATABASE_URL` (the user `jumlisha_app` with `APP_DB_PASSWORD`), `HOST=::`, `PORT=3300`, `APP_URL` (the web address), `TRUST_PROXY=2` (Railway's edge and Caddy), `SMTP_URL=smtp://mail.railway.internal:1025`, `MAIL_FROM`, `APPROVAL_SECRET`, `DEVICE_KEY_SECRET` (encrypts the managers' device keys). The start command sets `NODE_ENV=production`.
- **web:** `API_ADDRESS=http://api.railway.internal:3300`, `PORT=8080`.
- **mail:** `MP_UI_AUTH`, and the SMTP and inbox listening on IPv6 for the private network.

Never set `OFFLINE_TRIAL`, `SMS_OUTBOX` or `INSECURE_COOKIE` on Railway. A wrong `TRUST_PROXY` breaks the limits on tries: too high lets anyone pretend to be another address, too low makes everyone share one.

## Backups

Two scripts in `apps/api/scripts`, written in phase 5. Tested on 31 December 2026 against the local database: a backup restored into a new empty database came back with the same businesses, sales and returns, every table still forcing row-level security, and every migration.

- **`backup.sh [folder]`** dumps the whole database with `pg_dump` in custom format to `jumlisha-<UTC time>.dump`, written under another name until `pg_restore` can read it. It needs `BACKUP_DATABASE_URL` (or `ADMIN_DATABASE_URL`) for a superuser or a role with `BYPASSRLS`: every table forces row-level security, so any other user would dump nothing and the script stops. `KEEP_DAYS=n` deletes that folder's backups older than n days; without it nothing is deleted. A backup holds password hashes and personal details: keep it private and encrypted at rest. Both scripts give the database password to `pg_dump`, `pg_restore` and `psql` through a temporary password file (`PGPASSFILE`, readable only by the user, removed at the end), never on the command line. The default folder `backups/` is in `.gitignore`.
- **`restore.sh <file>`** restores into an **empty** database given by `RESTORE_DATABASE_URL` (a superuser on the new server), and refuses a database that has any tables. It makes the roles `jumlisha_app` and `jumlisha_definer` first if the server lacks them, restores in one transaction, checks that row-level security came back, and lists the migrations the backup lacks. With `DATABASE_URL` set for the new server it runs them and sets the app's password, as a release does.
- `pg_restore` must be the same major version as the `pg_dump` that wrote the file, or newer.

**On Railway (proposed, nothing is set up yet).** A cron service in the project, from this repository, with the `postgres:17` tools, running `backup.sh` every night at 02:00 East Africa Time (`0 23 * * *` in UTC), with `BACKUP_DATABASE_URL` set to the Postgres service's own superuser address over the private network. The file goes to storage outside Railway (an S3-compatible bucket), because a Railway volume is lost with its project; that is a paid service, so Joseph chooses it. Railway's own volume backups for the Postgres service can be turned on as well. Restoring yesterday's backup to an empty server by hand is Joseph's check in `docs/tests.md`.

## Cost

The Hobby plan includes $5 of use a month. Four small services that do not sleep cost about $5 to $10 a month. The server does not sleep, because the app reaches it over the private network.
