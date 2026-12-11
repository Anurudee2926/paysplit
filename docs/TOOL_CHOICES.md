# Tool choices and why

The brief says to use free tools only, real provider sandboxes rather than mocks, and to prefer a smaller, correct API over a large, broken one. Each choice below follows from those rules.

## Language and framework

| Tool | Why | Alternatives considered | Cost |
|---|---|---|---|
| **TypeScript** | Types catch mistakes such as mixing kobo and naira, or passing a wallet id where a beneficiary id is expected, before the code runs. It is also the language most frontend and mobile teams read. | Python/FastAPI, Go | Free |
| **NestJS 12** | It provides modules, dependency injection, guards (auth), pipes (validation), interceptors (idempotency, BigInt serialisation) and first-party OpenAPI generation. That structure keeps a money app organised and testable. | Express alone (more hand-wiring), Fastify | Free |
| **Node.js 24** | Current LTS, and it loads Nest 12's ESM packages natively (Jest needs Node 24.9+ for that). | — | Free |

## Data

| Tool | Why | Alternatives | Cost |
|---|---|---|---|
| **PostgreSQL** | Money needs ACID transactions, row locks (`SELECT … FOR UPDATE`), unique and partial-unique indexes, CHECK constraints and triggers. PaySplit uses all of them to guarantee "never double-split, never double-pay, ledger is append-only". | MongoDB (weaker multi-document guarantees), MySQL | Free |
| **Neon** | Serverless Postgres with a generous free tier and branching. It gives pooled and direct connection strings (direct for migrations). | Supabase Postgres, Render Postgres (its free database expires) | Free tier |
| **Prisma 7** (+ `@prisma/adapter-pg`) | Typed queries, versioned SQL migrations and interactive transactions. Raw SQL is used where it matters (row locks, triggers, partial indexes). | TypeORM, Drizzle | Free |
| **BigInt kobo + basis points** | Integers only, so there are no floating-point rounding errors. Amounts go over JSON as strings to avoid precision loss in JavaScript clients. | Decimal library | — |

## Providers (real sandboxes)

| Need | Tool | Why | Cost |
|---|---|---|---|
| **Authentication**: sign-up, sign-in, sessions, password reset | **Supabase Auth** | A real identity provider with hashed passwords, refresh-token sessions, email confirmation and password-recovery codes, plus public JWKS keys (ES256). The API exposes `/auth/*` endpoints that call it, so frontend teams only talk to one API, and it verifies tokens itself on every request. | Free tier |
| **KYC** (Nigeria): NIN/BVN plus liveness | **Dojah** | Suggested in the brief. Its sandbox offers a liveness check and a BVN/NIN selfie face match through a simple REST API. Verification is synchronous, so there is no waiting for a callback. | Free sandbox |
| (optional) | Bytid hosted flow | Kept as `KYC_PROVIDER=bytid` because it was in the original codebase. The user completes it on the provider page and a signed webhook returns the result. | — |
| **Payments** (test mode) | **HePaid** | The gateway provided in the brief, with test credentials. In one API it offers virtual accounts (the collection account), customer wallets (the savings vault), bank transfers (payouts), name enquiry, hosted checkout (sandbox pay-ins), signed webhooks and mandatory `Idempotency-Key` support. Idempotency is exactly what safe retries need. | Free test mode |
| **Transactional email** | **ZeptoMail SMTP** via `nodemailer` | Credentials were provided in the brief. Standard SMTP means the provider can change without code changes. | Free (provided) |

## Reliability and security libraries

| Library | Used for |
|---|---|
| `@nestjs/schedule` | The one-minute heartbeat: due pay cycles and transfer reconciliation |
| `@nestjs/throttler` | Rate limits (global, plus stricter ones on auth and KYC) |
| `helmet` | Security headers |
| `class-validator` / `class-transformer` | Input validation for every request (unknown fields rejected) |
| `@nestjs/swagger` (+ CLI plugin) | OpenAPI spec generated from the code and its comments, so docs and code can't drift apart |
| Node `crypto` | JWT verification (ES256/RS256/HS256), webhook HMACs, and PII hashing. I avoided extra dependencies on security-critical paths. |

## Hosting and tooling

| Tool | Why | Cost |
|---|---|---|
| **Render** (web service) | Free HTTPS URL, deploys from a git push, health checks, a Blueprint file (`render.yaml`), and secrets stored in the dashboard. | Free tier (sleeps when idle, see below) |
| **cron-job.org** | Wakes the free instance and calls `POST /internal/cron/tick` (protected by `CRON_SECRET`) so pay cycles run on time. | Free |
| **Docker** | `Dockerfile` for any other container host (Railway, Fly.io, Koyeb). | Free |
| **Jest + Supertest** | Unit tests, plus end-to-end money-flow tests against real Postgres with a fake provider. | Free |
| **GitHub Actions** | CI runs lint, build, unit and e2e tests (with a Postgres service) on every push. | Free for public repos and within the free minutes |
| **oxlint, Prettier** | Fast type-aware linting and consistent formatting. | Free |
| **Postman** | Collection generated from the OpenAPI spec (`npm run postman`). | Free |

## Trade-offs I accepted

- **Free hosting sleeps.** Webhooks wake it (HePaid retries for about 10 minutes), and the external cron keeps pay cycles punctual. A paid always-on instance would remove the need for the cron.
- **In-process scheduler, no queue.** At this scale, one heartbeat plus database-level uniqueness and compare-and-set claims are enough, and running two instances is safe. A queue (BullMQ + Redis) would be the next step at higher volume.
- **The savings vault is one provider wallet per user.** HePaid allows one wallet per customer per currency, so multiple savings pockets are ledger sub-accounts inside it. The ledger is the source of truth, and `GET /balances?includeProvider=true` reconciles it with the provider.
