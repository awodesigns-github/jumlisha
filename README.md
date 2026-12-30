# Jumlisha

Point of sale for supermarkets, mini markets and other shops with counted stock.

Start with [the journeys](docs/flows.md), then [the rules](docs/rules.md) and [the tests](docs/tests.md).

Status: phase 0 is built. Results are in [docs/trials.md](docs/trials.md). Phase 1 has not started.

## Running it

You need Node 24 or newer, and Docker.

```bash
cp .env.example .env
npm ci
npm run db:up
npm run build
npm run db:migrate
npm run test:unit
npm run test:wall
```

The trials: `npm run build:trials`, then `npm run test:trials`. They use Chrome. For another browser, set `CHROME_PATH` to its address on the computer.
