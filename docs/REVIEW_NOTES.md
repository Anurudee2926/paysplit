# Code review: what I found and what changed

This is a review of the original `paysplit-main` against the PaySplit Backend Engineer brief, and a list of the fixes and additions.

## 1. Bugs that stopped the project from building

| # | Problem | Effect | Fix |
|---|---|---|---|
| 1 | In `prisma/schema.prisma`, the KYC fields (`identityType`, `kycProvider…`) had been pasted **outside** `model User`, between two enums. | The schema was invalid, so `prisma generate` failed and nothing compiled. | I rewrote the schema. KYC details now live on `User` (a summary) and in a new `KycVerification` table (one row per attempt). |
| 2 | `src/kyc/kyc.service.ts` held a copy of the **controller** and imported itself. | `KycService` didn't exist, so the build failed and KYC could never run. | I wrote a real `KycService`: Dojah verification, the Bytid hosted flow, attempt limits, duplicate-identity checks, notifications and audit. |
| 3 | No migration covered the KYC columns and enums. | Even with a valid schema, the database would have been out of sync. | New migration `20261211090000_kyc_payments_splits`. It only **adds** things, so it is safe on a database that already has the first four migrations. |

## 2. Security and money-correctness problems

| # | Problem | Risk | Fix |
|---|---|---|---|
| 4 | `POST /salary-accounts` accepted the virtual account number and provider id **from the client**. | A user could claim any account number as their collection account. | The collection account is now created **server-side** at HePaid (`POST /collection-account`). It requires KYC and the same BVN/NIN that was verified. |
| 5 | The ledger counted only COMPLETED transactions as spent. | Two splits running close together could both spend the same balance. | `getAvailableBalance()` treats pending outgoing money as already spent. Each split also locks the user's account row (`SELECT … FOR UPDATE`) while it reserves funds. |
| 6 | Ledger rows could be edited or deleted. | The audit trail could be rewritten. | A database trigger makes `LedgerEntry` append-only. Reversals are recorded as new balancing transactions. |
| 7 | `money.ts` used JavaScript `number`, while the rest of the code used `bigint`. | Large amounts could lose precision, and there were two conflicting money types. | Every money helper is now `bigint`, with a test far beyond `Number.MAX_SAFE_INTEGER`. |
| 8 | The `IdempotencyRecord` table existed but nothing used it. | Retried requests could run twice. | `IdempotencyInterceptor` and `@Idempotent()` are now on every money-moving POST. |
| 9 | Nothing enforced "never pay a beneficiary twice" or "never split a cycle twice". | Duplicate payouts. | Unique `(userId, cycleKey)` on `SplitRun`, a partial unique index allowing one live attempt per split item, transfer reference = provider Idempotency-Key, and compare-and-set status changes. |
| 10 | No rate limiting, security headers or request-size limits. | Brute force and abuse. | Throttler (global, plus stricter limits for auth and KYC), helmet, a 6 MB JSON limit, `trust proxy`, and a CORS allow-list. |
| 11 | Beneficiary account names were typed in by the user. | Bank transfers fail when the name doesn't match exactly. | A name enquiry at the bank (HePaid `banks/resolve`) runs when a beneficiary is saved. |
| 12 | The environment wasn't validated at startup. | A missing key failed mid-payment instead of at boot. | `src/config/env.ts` validates it and refuses to start in production without the required secrets. |

## 3. Requirements in the brief that were missing (now built)

- Auth endpoints: sign up, sign in, refresh, sign out, forgot/reset/change password (Supabase).
- KYC with liveness (Dojah), and disbursement blocked until verified. Tiered limits for unverified and verified users.
- A dedicated collection account (HePaid virtual account) plus a savings vault (HePaid wallet). Pay-ins come in through signed webhooks, and sandbox test pay-ins use the hosted checkout.
- Full CRUD for wallets, beneficiaries and split rules (fixed and percentage).
- Split execution on pay-in, on a monthly or weekly pay cycle, and by manual trigger. Real HePaid bank transfers and wallet credits.
- Webhook handling with signature checks, de-duplication and retries. A reconciler for delayed or unknown provider outcomes, plus retries and reversals.
- Transaction history with filters, balances (with a reconciliation check), receipts (JSON/HTML) and statements (JSON/CSV).
- Notifications and transactional email (ZeptoMail) for pay-ins, completed splits, failed or reversed transfers, and KYC results.
- An audit log of sensitive actions.
- OpenAPI with full DTO schemas (Swagger CLI plugin), a Postman collection, a curl guide, a README, the tool-choice write-up, a demo script, deployment files (Render Blueprint and Dockerfile) and CI.

## 4. Changes the frontend team must know about

| Before | Now |
|---|---|
| `/allocations` | `/split-rules` (adds `GET/PATCH/DELETE /:id`) |
| `POST /allocations/preview { salary }` | `POST /split-rules/preview { amount }` |
| `/salary-accounts` | `/collection-account` |
| `/ledger` | `/transactions`, `/balances`, `/statements` |
| Swagger at `/api` | Swagger at `/docs`, JSON at `/openapi.json` |
| `GET /` returned "Hello World!" | `GET /` returns the API name and docs links; `GET /health/ready` checks the database |

## 5. Things to confirm in the live sandbox

I couldn't reach the HePaid and Dojah sandboxes from the build environment, so these were built from the published docs and tested against a fake provider:

1. **HePaid fee semantics on virtual-account credits.** `netFromHePaidTransaction()` credits the lower possible figure when unsure. Check one real `virtual_account.credited` payload and adjust if needed.
2. **Shape of the `payment.succeeded` payload** (whether `data` is the transaction itself or `{ transaction }`). Both shapes are handled.
3. **Dojah liveness score scale** (0–1 or 0–100). Both are handled.
4. **Bytid webhook signature format** (only if you switch to `KYC_PROVIDER=bytid`). It assumes a hex HMAC-SHA256 of the raw body in `bytid-signature`.
5. **Didit: NIN/BVN database check.** The live workflow ("Basic KYC") scans the ID document and runs liveness + face match. It does not look the NIN/BVN up in the government database. If Didit offers a Nigerian database-validation step, add it to the workflow in the Didit console: the API already requires every `database_validations` result to be approved. Until then, the BVN/NIN given for the collection account is passed to HePaid when the virtual account is created, and one number can belong to only one PaySplit account (unique index).

## 6. Housekeeping

- I removed the sample `AppService` and the unused `uuid` dependency, and removed the invalid `nest deploy` script.
- The e2e test now runs against a real Postgres (`TEST_DATABASE_URL`) instead of a hand-mocked Prisma, so it tests the actual SQL, locks and constraints.
- `.prettierrc` uses a print width of 120 (the code was reformatted with it).
