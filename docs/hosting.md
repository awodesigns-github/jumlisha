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

## Cost

The Hobby plan includes $5 of use a month. Four small services that do not sleep cost about $5 to $10 a month. The server does not sleep, because the app reaches it over the private network.
