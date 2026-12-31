# The app, served by Caddy, which also passes /api to the server over Railway's private network,
# so that the app and the server share one address and Safari keeps the session cookie.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
RUN npm ci --workspaces --include-workspace-root --ignore-scripts
COPY . .
RUN npm run build -w @jumlisha/shared && TRIAL_PAGES=scan npm run build -w @jumlisha/web

FROM caddy:2-alpine
COPY deploy/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
