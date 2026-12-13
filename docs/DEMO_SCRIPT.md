# Demo script (3–5 minutes)

Record your screen with Swagger UI (`https://paysplit-api-x517.onrender.com/docs`) on one side and the database or a terminal on the other. Before recording, prepare a test user and set `ENABLE_PAYIN_SIMULATION=true` on Render. For KYC, either complete the Didit page with its sandbox sample document, or mark the session Approved with Didit's sandbox simulate call (`POST https://verification.didit.me/v3/session/{session_id}/simulate/`).

| Time | Show | Say |
|---|---|---|
| 0:00 | README section 4 diagram | "PaySplit splits salary by rules. This is the API and engine. Here's how money moves and how I keep it correct." |
| 0:20 | `POST /auth/signup`, `POST /auth/signin`, then Authorize in Swagger | "Auth is Supabase, a real provider. Every endpoint except health, auth and webhooks needs this token." |
| 0:40 | `GET /users/me/limits` (Tier 0), then `POST /splits/run` → 403 | "Unverified users have tiered limits and can't move money." |
| 1:00 | `POST /kyc/start` → Didit session (sandbox: mark it Approved with the simulate call, or complete the page with the sample document) → `GET /kyc/status` VERIFIED; `GET /users/me/limits` (Tier 1) | "Didit runs the ID check, liveness and face match. Its webhook is signature-checked, and we fetch the decision from Didit ourselves. The raw ID number is never stored, only a masked copy and a hash." |
| 1:30 | `POST /collection-account` → account number + savings vault | "This is the dedicated HePaid virtual account that salary goes to. Savings live in a HePaid wallet." |
| 1:50 | Create the wallet, beneficiary (the name comes back from the bank), and 2 rules; `POST /split-rules/preview` with ₦600,000 | "10% is taken from the original amount and rounded down. Fixed amounts are paid in priority order, in full or skipped, and the rest stays put." |
| 2:30 | `POST /collection-account/simulate-pay-in` with ₦100,000 | "In sandbox the salary is simulated. It takes the same path as a real HePaid webhook: ledger entry, notification, then the automatic split." |
| 3:00 | `GET /splits` → open the newest run with `GET /splits/{id}`: the wallet item and the transfer item, each with its status | "The split reserved the money in one locked database transaction, then sent it. The transfer reference is HePaid's idempotency key, so a retry can't pay twice." |
| 3:30 | Run `POST /collection-account/simulate-pay-in` again with the **same** Idempotency-Key → same response, header `idempotent-replayed: true`, no second pay-in in `GET /collection-account/pay-ins` | "Duplicates are harmless. A repeated request is answered from the first result, and pay cycles are unique per user in the database." |
| 3:50 | `GET /balances` (the reconciliation shows balanced), `GET /transactions/{id}/receipt?format=html`, `GET /statements?account=collection&format=csv` | "Every movement is double-entry and append-only. Balances are derived from it and always reconcile." |
| 4:20 | `GET /notifications`, the email inbox, `GET /audit-logs` | "Key events send notifications and emails. Sensitive actions are audited." |
| 4:40 | Terminal: `npm test` and `npm run test:e2e` passing | "The tests prove no double split, no double pay, safe concurrent runs, timeouts and reversals." |

**If something in the sandbox is unavailable during recording** (for example HePaid test mode can't reserve a virtual account), the response says so. Show that the error is handled cleanly, then continue with the test checkout, which doesn't need the virtual account.
