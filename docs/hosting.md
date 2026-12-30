# The test version on Railway

**On hold since 30 December 2026.** Railway needs a paid plan first, and that is decided later. Until then development goes on without it. The settings below are kept for that day, and were written for the free plan. Hosting for a real shop is chosen later. Nothing is deployed yet.

| Service | Kind | Settings file |
| --- | --- | --- |
| web | Website, static. Free, and does not sleep | `apps/web/railway.json` |
| api | Service, up to 0.5 GB memory | `apps/api/railway.json` |
| db | PostgreSQL, up to 0.5 GB of data | None |

The free plan gives one project, up to three services and $5 of use a month. The server and the database sleep when idle, so the first request can be slow. A sale never waits for them.

## Setting it up

1. Create one project with the three services. For web and api, connect this repository, keep the root folder as it is, and point each service at its settings file above.
2. On web: output directory `apps/web/dist`, fallback file `index.html`, and `VITE_API_URL` set to the address of api.
3. On api: `HOST` is `0.0.0.0` and `WEB_ORIGIN` is the address of web. `ADMIN_DATABASE_URL` is the address of the database. `DATABASE_URL` is the same address with the user `jumlisha_app` and a new long random password made of letters and digits.
4. Never set `OFFLINE_TRIAL` or `SMS_OUTBOX` on Railway. The first has no sign-in; the second shows sign-in codes.
5. On api also set `NODE_ENV` to `production`, `APP_URL` to the address people open (invitation links use it), and `TRUST_PROXY` to the number of proxies in front of the server: `1` behind Railway alone. A wrong `TRUST_PROXY` breaks the limits on tries: too high lets anyone pretend to be another address, unset makes everyone share one.
6. Open `/api/health` on api, then `/trial/scan` on web.

Migrations run before each release with the admin address. The server itself starts without it.

## To settle in phase 1

Web and api have different addresses under `up.railway.app`, and browsers treat those as different sites. Safari blocks cookies between different sites, so signing in with a cookie would fail on an iPhone. Either use one domain of our own for both, or keep the session another way.
