# PaySplit API

PaySplit automatically routes a user's incoming salary into several destinations: savings wallets and bank transfers to other people. The user sets the rules once, and the split runs on every pay cycle. Every movement is recorded.

> **Example.** A user earns ₦600,000 a month and sets these rules: 10% to savings, ₦100,000 to Mum, ₦50,000 to a brother, and ₦200,000 to a "Rent" wallet. When the salary lands in their PaySplit collection account, the API splits it, sends each part to the right place through the payment provider, and keeps an auditable ledger. The ₦190,000 that no rule claims stays in the collection account.

This repository holds the **backend only**: a secure, documented REST API that web and mobile apps build against.

| Deliverable | Where |
|---|---|
| Interactive API docs (Swagger UI) | `GET /docs` on any running instance |
| OpenAPI 3 specification | [`docs/openapi.json`](docs/openapi.json) (also served at `GET /openapi.json`) |
| Postman collection | [`docs/PaySplit.postman_collection.json`](docs/PaySplit.postman_collection.json) |
| curl walkthrough of every flow | [`docs/API_GUIDE.md`](docs/API_GUIDE.md) |
| Tool-choice write-up | [`docs/TOOL_CHOICES.md`](docs/TOOL_CHOICES.md) |
| Demo script (3–5 min) | [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) |
| Code review notes (what was fixed and why) | [`docs/REVIEW_NOTES.md`](docs/REVIEW_NOTES.md) |
| Live URL | <https://paysplit-api-x517.onrender.com> (Swagger UI: <https://paysplit-api-x517.onrender.com/docs>). Free tier: the first request after idle takes 30–60 s while the server wakes up. |

---

## 1. What the API does

| Area | Endpoints | Real provider |
|---|---|---|
| **Auth**: sign up, sign in, refresh session, sign out, forgot/reset/change password | `/auth/*` | Supabase Auth |
| **KYC**: ID document scan plus a selfie liveness and face-match check, with tiered limits | `/kyc/*`, `/users/me/limits` | Didit (Dojah / Prembly also supported) |
| **Collection account**: a dedicated virtual account (NUBAN) that receives salary, plus a savings vault | `/collection-account` | HePaid virtual accounts and wallets |
| **Wallets, beneficiaries, split rules**: full CRUD, with a bank name check on beneficiaries | `/wallets`, `/beneficiaries`, `/split-rules`, `/banks` | HePaid name enquiry |
| **Split execution**: automatic on pay-in, on a pay-cycle schedule, or manual | `/splits`, `/split-schedule` | HePaid transfers and wallet credits |
| **Transfers**: status, safe retry, reversals | `/transfers` | HePaid webhooks |
| **History**: transactions, balances, receipts (JSON/HTML), statements (JSON/CSV) | `/transactions`, `/balances`, `/statements` | — |
| **Notifications and email**: pay-in, split completed, transfer failed or reversed, KYC result | `/notifications` | ZeptoMail SMTP |
| **Audit log**: every sensitive action, with IP and user agent | `/audit-logs` | — |

### Conventions that clients must know

- **Money is whole kobo, sent as a string.** For example, ₦600,000 is `"60000000"`. JSON numbers can't safely hold very large integers, and floating-point numbers can't add money up exactly.
- **Percentages are basis points.** `"1000"` is 10% and `"10000"` is 100%.
- **Authentication.** Send `Authorization: Bearer <accessToken>`. Every route requires it except `/auth/*` (sign-up and sign-in), `/health`, `/docs` and the provider webhooks.
- **Idempotency.** Endpoints that move money require an `Idempotency-Key` header (for example a UUID). If you send the same key again, you get the first response back with `Idempotent-Replayed: true`, and nothing runs twice.
- **Errors** come back as `{ "statusCode": 4xx, "message": "…" }`. For validation errors, `message` is a list.

---

## 2. Run it locally

**Requirements:** Node.js **24.9+** and a PostgreSQL database. A free [Neon](https://neon.tech) project works, as does a local Postgres.

```bash
# 1) install dependencies                       (run in the project folder)
npm install

# 2) create your env file and fill in the values (see the comments inside)
cp .env.example .env

# 3) generate the typed database client from prisma/schema.prisma
npx prisma generate

# 4) create/upgrade the database tables (applies prisma/migrations in order)
npx prisma migrate deploy

# 5) start in watch mode (restarts when you save a file)
npm run start:dev
```

Open <http://localhost:3000/docs> for the interactive docs. `GET /health` should return `{"status":"ok"}` and `GET /health/ready` should return `{"status":"ok","database":"up"}`.

**Testing without a frontend.** You can mint a short-lived local token (this needs `JWT_SECRET` in `.env`):

```bash
TOKEN=$(node scripts/dev-token.mjs 11111111-1111-4111-8111-111111111111 you@example.com)
curl -H "Authorization: Bearer $TOKEN" http://localhost:3000/users/me
```

The full curl walkthrough, from sign-up to a completed split, is in [`docs/API_GUIDE.md`](docs/API_GUIDE.md).

### Tests

```bash
npm test                  # 53 unit tests (split engine, ledger, money maths, signatures, tokens, schedule maths)
npm run lint              # oxlint, type-aware
npm run build             # TypeScript compile

# 13 end-to-end money-flow tests against a REAL, THROWAWAY Postgres (it is wiped!)
TEST_DATABASE_URL=postgresql://user:pass@localhost:5432/paysplit_test npm run test:e2e
```

The e2e suite replaces the payment provider with an in-memory fake and proves the guarantees in section 4: no double split, no double payment, safe concurrent runs, timeouts, retries, reversals, the append-only ledger, tier limits and per-user data isolation. GitHub Actions runs all of these on every push (`.github/workflows/ci.yml`).

### Regenerating the docs

```bash
npm run docs     # build, then write docs/openapi.json and docs/PaySplit.postman_collection.json
```

---

## 3. Deploy (free)

**Recommended: Render (free web service) + Neon (free Postgres) + Supabase (free auth).**

1. **Neon.** Create a project and copy two connection strings: the *pooled* one (`DATABASE_URL`) and the *direct* one (`DIRECT_DATABASE_URL`).
2. **Supabase.** Create a project. Under *Authentication → Providers*, enable Email. Then copy the Project URL (`SUPABASE_URL`) and the **anon** key (`SUPABASE_ANON_KEY`).
   - *Authentication → Emails → SMTP settings*: enter the ZeptoMail SMTP details so that auth emails come from your domain.
   - *Email templates → Reset password*: include `{{ .Token }}`. The `/auth/password/reset` endpoint uses that 6-digit code.
3. **Render.** Choose *New → Blueprint*, then pick this repo. `render.yaml` sets up the build, the start command (it runs migrations first), the health check and every environment variable. Paste the secrets when Render asks for them. Never commit them.
4. **HePaid webhook.** In the HePaid console, go to *Products → Webhooks → Add endpoint*. Use `https://YOUR-SERVICE.onrender.com/webhooks/hepaid` in **Test** mode, and put the `whsec_…` secret it shows you into `HEPAID_WEBHOOK_SECRET`.
   - *Status of the live deployment:* the brief supplied a HePaid test API key but no console login, so this endpoint could not be registered. The receiver is built and covered by the e2e tests (signature check, 5-minute window, duplicate events ignored). Until it is registered, two fallbacks keep everything working: `POST /collection-account/test-pay-ins/{reference}/verify` asks HePaid directly whether a test payment succeeded, and the reconciler polls HePaid for transfer outcomes.
   - *Demo pay-ins:* HePaid's test checkout offered only app or bank-transfer payment, which cannot be completed in test mode, so the demo uses `POST /collection-account/simulate-pay-in` (enabled with `ENABLE_PAYIN_SIMULATION=true`, off by default). The brief allows pay-ins to be simulated in sandbox. The simulated credit takes exactly the same path as a real one: ledger entry, notification, then the automatic split.
5. **Keep the scheduler awake (free tier).** Render's free tier sleeps after about 15 minutes idle. Create a free job on [cron-job.org](https://cron-job.org) that sends `POST https://YOUR-SERVICE.onrender.com/internal/cron/tick` every 5 minutes with the header `x-cron-secret: <CRON_SECRET>`. That wakes the server and runs due pay cycles and transfer reconciliation. While awake, the in-process scheduler also ticks every minute.

A `Dockerfile` is included if you prefer Railway, Fly.io, Koyeb or any other container host.

---

## 4. How it works (approach)

### 4.1 The money model: a double-entry ledger

Think of the ledger as a bank's accounting book. Every movement is one **LedgerTransaction** with two or more **LedgerEntries**, and its debits always equal its credits. So money can only move from one place to another. It can never appear or vanish.

| Ledger account | Meaning |
|---|---|
| `COLLECTION:<accountId>` | Money waiting in the user's collection account |
| `WALLET:<walletId>` | A savings pocket |
| `BENEFICIARY:<beneficiaryId>` | Running total paid to that person |
| `PROVIDER_CLEARING:hepaid` | The outside world (the other side of every pay-in) |

- **Balances are never stored.** They are always computed from entries, so they cannot drift out of sync.
- **Available balance** is completed credits minus *completed and pending* debits. Money that is on its way out is already unavailable, so two runs can't spend the same naira.
- **Entries are append-only.** A database trigger refuses `UPDATE` and `DELETE` on `LedgerEntry`. Corrections, such as a bank reversal, are made with a *new* balancing transaction, which keeps a full audit trail.
- `GET /balances` includes a `reconciliation` block: total debits must equal total credits. With `?includeProvider=true` it also compares the HePaid savings-vault balance with the ledger.

### 4.2 The split engine (pure function)

`src/split-engine/split-engine.ts` contains no database or HTTP code, so it is easy to test exhaustively. Its rules:

1. Rules run by priority (1 first). Ties go to the older rule, then the rule id, so the order is deterministic.
2. Percentages are taken from the **original** amount and **rounded down** to the kobo. Rounding down means a split can never pay out more than it received.
3. A rule is paid **in full or skipped**, never partly. Later rules are still tried with what is left.
4. Amounts below the provider minimum (₦1) are skipped, and so are bank transfers above the user's tier limits.
5. Whatever is left over stays in the collection account. `totalAllocated + remaining === amount` holds every time. A property-style test checks this on 500 random rule sets.

### 4.3 Running a split safely: reserve, then dispatch

`SplitsService.run()` works in two steps:

1. **Reserve.** This happens in one database transaction. It locks the user's collection-account row (`SELECT … FOR UPDATE`), reads the available balance, plans the split, then writes the run, its items, a **PENDING** ledger transaction and a **PENDING** transfer for each allocation. If any step fails, nothing is written.
2. **Dispatch.** After the commit, each transfer is sent to HePaid.

**A pay cycle never runs twice.** `SplitRun` has a database `UNIQUE (userId, cycleKey)`. The `cycleKey` is `payin:<id>`, `schedule:<date>` or `manual:<Idempotency-Key>`, so the same pay-in, pay day or button press can't create a second run, even if two servers race. Scheduled runs are also claimed with a compare-and-set on `nextRunAt`.

### 4.4 Transfers that are safe to retry

- Each attempt has a unique `reference`, which is **also** sent as HePaid's `Idempotency-Key`. Re-sending the same attempt makes HePaid return its stored answer instead of paying again.
- A partial unique index allows **only one live attempt** (pending, submitted or succeeded) per split item. A retry can't race the original, and a beneficiary is never paid twice.
- **Unknown outcomes are not treated as failures.** A timeout or 5xx leaves the transfer `SUBMITTED` with the money still reserved. The reconciler (every minute) asks HePaid for the status or re-sends with the same key.
- **A definite failure** (for example `insufficient_balance`) marks the transfer and its ledger transaction `FAILED`, which makes the money available again. `POST /transfers/:id/retry` then creates attempt *n+1* with a new reference.
- A **`duplicate_reference`** answer means the movement already exists. The code adopts its real status and never frees the money.
- **Reversal after success:** a new `TRANSFER_REVERSAL` ledger transaction moves the money back to the collection account.
- Status changes are compare-and-set (`UPDATE … WHERE status IN (…)`), so duplicate or late webhooks change nothing.

### 4.5 Webhooks and callbacks

`POST /webhooks/hepaid` follows these steps:

1. It verifies `HePaid-Signature` (an HMAC-SHA256 over the **raw** body, with a 5-minute replay window).
2. It stores the event with a unique `(provider, eventId)`. A duplicate delivery gets a `200` and is skipped.
3. It handles three event families:
   - `virtual_account.credited`: salary arrived. It creates a PayIn (unique by provider reference) and auto-splits it.
   - `payment.succeeded`: a sandbox test pay-in.
   - `transfer.succeeded`, `transfer.failed` and `transfer.reversed`: transfer outcomes.
4. If processing fails, it answers `500` so that HePaid retries.

### 4.6 Where the money physically is

- **Salary in.** Each user gets a HePaid **virtual account** (a real NUBAN). Money sent to it lands in PaySplit's HePaid balance, and the ledger credits that user's `COLLECTION` account. Splits are funded only from this balance. A user's external bank account is never debited.
- **Savings.** Each user also gets one HePaid **customer wallet**, the *savings vault*. Every savings move is a real HePaid wallet credit into it. A PaySplit "wallet" such as Rent or Emergency is a ledger pocket inside that vault.
- **Transfers.** These are HePaid bank transfers from the PaySplit balance to the beneficiary's NUBAN. The account name is checked with the bank (name enquiry) when the beneficiary is saved.
- **Sandbox pay-ins.** `POST /collection-account/test-pay-ins` creates a HePaid **test checkout**. Paying it with the gateway's test card puts real sandbox money into the balance and fires the signed webhook. That takes exactly the same path as real salary.

### 4.7 KYC and tiered limits

- **Provider: Didit** (`KYC_PROVIDER=didit`, the live setting). `POST /kyc/start` returns a Didit link. On that page the user scans their ID document, takes a **liveness** selfie, and Didit runs a **face match** between the selfie and the ID photo. Didit then calls `POST /webhooks/didit`. The API checks the webhook signature (HMAC-SHA256, 5-minute timestamp window), then **fetches the decision from Didit itself** rather than trusting the webhook body. The user is VERIFIED only if the session is Approved **and** every liveness, face-match and ID check in the decision passed. If a webhook is missed, `GET /kyc/status` asks Didit again.
- `POST /kyc/verify` is the direct flow for `KYC_PROVIDER=dojah` or `prembly`: BVN/NIN + selfie in one request (liveness first, then face match against the BVN/NIN photo).
- **One identity, one account.** The raw ID number is **never stored**: the API keeps only a masked copy (`123*****901`) and an HMAC hash, with a unique index on the hash. If the verified document carried no BVN/NIN (e.g. a passport), the first number used for `POST /collection-account` is locked to that user and refused if another account already uses it.
- **Disbursement is blocked until the user is VERIFIED.** A pay-in for an unverified user is safely credited, and its split is recorded as `BLOCKED` with a notification.
- Tier limits (`GET /users/me/limits`):

| | Tier 0 (unverified) | Tier 1 (verified) |
|---|---|---|
| Move money out | ✗ | ✓ |
| Wallets / beneficiaries / active rules | 3 / 3 / 5 | 20 / 50 / 30 |
| Max single bank transfer | — | ₦5,000,000 (env) |
| Daily bank-transfer total | — | ₦20,000,000 (env) |

### 4.8 Security

- **Authorization.** Every route is protected by a global guard unless it is marked `@Public()`. The user id always comes from the **verified token**, never from the request, and every query is scoped to that user. Another user's ids return 404 rather than 403, so the API doesn't reveal what exists.
- **Tokens.** Supabase ES256/RS256 tokens are checked against the project's JWKS, including issuer, audience and expiry. Algorithm-confusion attacks and `alg=none` are rejected, and both are unit-tested.
- **Validation.** Every request body and query goes through a DTO with `whitelist` and `forbidNonWhitelisted`, so unknown fields are rejected.
- **Rate limits.** The default is 120 requests per minute per IP. Sign-in and sign-up allow 10 per minute, password reset 5 per minute, and KYC 5 per hour.
- **Secrets** come only from environment variables, and the app refuses to start without the required ones in production. **Personal data** is masked in logs and receipts, and BVN/NIN numbers are hashed. Database internals are never sent back to the client.
- **Audit log.** Sign-ins (including failed ones), password resets, KYC, beneficiary and rule changes, account provisioning, split runs, retries and pay-ins are all recorded with IP and user agent (`GET /audit-logs`).
- **Headers.** The API uses helmet security headers and a CORS allow-list, and trusts exactly one proxy hop for real client IPs.

---

## 5. Project map (for whoever reads the code next)

**Which file runs first?** `src/main.ts`. It builds the app from `src/app.module.ts`, applies the shared settings in `src/setup-app.ts` (validation, security headers, CORS, body size), serves `/docs`, and starts listening.

```
prisma/
  schema.prisma              ← every table and enum (read this first to understand the data)
  migrations/                ← SQL applied in order by `prisma migrate deploy`
src/
  main.ts                    ← entry point
  app.module.ts              ← plugs all modules together + global guards/interceptors
  setup-app.ts               ← shared app settings + OpenAPI document
  config/env.ts              ← validates environment variables at startup
  common/                    ← money maths, PII masking/hashing, pagination, Lagos time, DB locks, error filter
  prisma/                    ← database connection (PrismaService)
  auth/                      ← token verification guard + /auth endpoints (Supabase)
  users/                     ← profile, limits
  kyc/                       ← Didit (live), Dojah, Prembly, Bytid clients, verification flow, KycVerifiedGuard
  limits/                    ← tier limits
  payments/                  ← HePaid client (+ /banks)
  collection-account/        ← virtual account + savings vault, pay-ins, sandbox test pay-ins
  wallets/ beneficiaries/ split-rules/   ← CRUD
  split-engine/              ← the pure split algorithm
  splits/                    ← run a split (reserve → dispatch), schedules, scheduler, cron endpoint
  transfers/                 ← dispatch, provider outcomes, retry, reconciliation
  webhooks/                  ← HePaid webhook receiver
  ledger/                    ← double-entry ledger + history, balances, receipts, statements
  notifications/             ← in-app notifications + SMTP email
  audit/                     ← audit log
  idempotency/               ← Idempotency-Key interceptor
test/                        ← end-to-end money-flow tests (real Postgres, fake HePaid)
scripts/                     ← dev token, signed test webhook, OpenAPI + Postman export
```

**How data flows when salary arrives:**

```
Employer bank transfer ─▶ HePaid virtual account ─▶ POST /webhooks/hepaid (signed)
   ─▶ HePaidWebhookService ─▶ PayInsService.record()      [ledger: PROVIDER_CLEARING → COLLECTION]
   ─▶ SplitsService.run(trigger=PAY_IN)                    [lock account · plan · reserve PENDING]
   ─▶ TransfersService.dispatch()  ─▶ HePaid wallet credit (savings, settles now)
                                   ─▶ HePaid transfer (bank, Pending)
   ─▶ POST /webhooks/hepaid transfer.succeeded ─▶ ledger COMPLETED ─▶ run COMPLETED ─▶ email + notification
```

---

## 6. Known limits and next steps

- I couldn't call the HePaid and Dojah sandboxes from the build environment. The clients follow their published docs and are covered by tests with a fake provider. **Do one live run in the sandbox after deploying** (see `docs/DEMO_SCRIPT.md`). One detail to confirm there: how HePaid reports fees on virtual-account credits. `netFromHePaidTransaction()` credits the *lower* figure when unsure, so the system never credits money it didn't receive.
- If HePaid's test mode can't reserve virtual accounts (`no_gateway_available`), the collection account is still created and the response says so. Sandbox test pay-ins (the hosted checkout) still work, so the full flow can be demonstrated.
- A savings withdrawal (vault → user's bank) isn't part of this brief. The API would add it as another transfer kind on top of the same ledger.
