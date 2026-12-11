# Demo script (3–5 minutes)

Record your screen with Swagger UI (`https://YOUR-SERVICE.onrender.com/docs`) on one side and the database or a terminal on the other. Before recording, prepare a test user, the HePaid sandbox test card, and an ID document to scan with your phone (or Didit's sandbox test documents).

| Time | Show | Say |
|---|---|---|
| 0:00 | README section 4 diagram | "PaySplit splits salary by rules. This is the API and engine. Here's how money moves and how I keep it correct." |
| 0:20 | `POST /auth/signup`, `POST /auth/signin`, then Authorize in Swagger | "Auth is Supabase, a real provider. Every endpoint except health, auth and webhooks needs this token." |
| 0:40 | `GET /users/me/limits` (Tier 0), then `POST /splits/run` → 403 | "Unverified users have tiered limits and can't move money." |
| 1:00 | `POST /kyc/start` → open the Didit link, scan ID + selfie → `GET /kyc/status` VERIFIED; `GET /users/me/limits` (Tier 1) | "Didit runs the ID check, liveness and face match. Its webhook is signature-checked, and we fetch the decision from Didit ourselves. The raw ID number is never stored, only a masked copy and a hash." |
| 1:30 | `POST /collection-account` → account number + savings vault | "This is the dedicated HePaid virtual account that salary goes to. Savings live in a HePaid wallet." |
| 1:50 | Create the wallet, beneficiary (the name comes back from the bank), and 2 rules; `POST /split-rules/preview` with ₦600,000 | "10% is taken from the original amount and rounded down. Fixed amounts are paid in priority order, in full or skipped, and the rest stays put." |
| 2:30 | `POST /collection-account/test-pay-ins` → open checkoutUrl → pay with the test card | "This is a real sandbox pay-in. HePaid signs a webhook to us." |
| 3:00 | `GET /splits/{id}`: savings SUCCEEDED, transfer SUBMITTED → then SUCCEEDED after the webhook | "The split reserved the money in one locked database transaction, then sent it. The transfer reference is HePaid's idempotency key, so a retry can't pay twice." |
| 3:30 | Send the same webhook again (or show `WebhookEvent` with `duplicate: true`); call `POST /splits/run` twice with the same Idempotency-Key → `Idempotent-Replayed: true` | "Duplicates are harmless. Pay cycles are unique per user and cycle in the database." |
| 3:50 | `GET /balances` (the reconciliation shows balanced), `GET /transactions/{id}/receipt?format=html`, `GET /statements?account=collection&format=csv` | "Every movement is double-entry and append-only. Balances are derived from it and always reconcile." |
| 4:20 | `GET /notifications`, the email inbox, `GET /audit-logs` | "Key events send notifications and emails. Sensitive actions are audited." |
| 4:40 | Terminal: `npm test` and `npm run test:e2e` passing | "The tests prove no double split, no double pay, safe concurrent runs, timeouts and reversals." |

**If something in the sandbox is unavailable during recording** (for example HePaid test mode can't reserve a virtual account), the response says so. Show that the error is handled cleanly, then continue with the test checkout, which doesn't need the virtual account.
