# PaySplit API

NestJS + Prisma 7 + PostgreSQL (Neon) backend that splits a salary into wallets and beneficiaries by user-defined rules.

## Status (honest)

| Area | State |
|---|---|
| Auth (JWT guard, per-user scoping; ES256/RS256 via Supabase JWKS, HS256 for dev) | Done. Sign-up/sign-in/reset live at Supabase |
| Wallets, beneficiaries, rules (create/list) | Done, validated |
| Split engine (priority, % of original, skip-not-partial, rounding down) | Done, unit-tested |
| Double-entry ledger service + derived balances | Done, internal only |
| Rule uniqueness + CHECK constraints | Migration provided |
| KYC (Dojah), virtual accounts + payouts + webhooks (Paystack) | **Not built** |
| Split execution on pay-in, idempotent transfers, scheduler | **Not built** |
| History filters, receipts, statements, emails | **Not built** |
| OpenAPI/Postman, deployment, demo, tool-choice write-up | **Not done** |

## Run locally

```bash
npm install
cp .env.example .env        # fill in DATABASE_URL, SUPABASE_URL (and JWT_SECRET for local dev tokens)
npx prisma generate
npx prisma migrate deploy
npm run start:dev
```

Node 24.9+ is required (NestJS 12 / Jest). Health check: `GET /health`.

Local testing without a frontend:

```bash
TOKEN=$(node scripts/dev-token.mjs alice)
curl -H "Authorization: Bearer $TOKEN" localhost:3000/wallets
```

## Conventions

* Money is whole **kobo** (`bigint`), sent over JSON as strings. Percentages are **basis points** (1000 = 10%).
* The user comes only from the verified token. A `userId` query parameter is ignored.
* The ledger has no public write endpoint; only server code records movements.

## Tests

```bash
npm test          # unit
npm run test:e2e  # HTTP tests, database mocked
npm run build && npm run lint
```
