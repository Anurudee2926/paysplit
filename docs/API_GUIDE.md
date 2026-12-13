# PaySplit API: curl walkthrough

The full reference is at `/docs` (Swagger UI) and in `docs/openapi.json`. This guide walks through the whole product flow in order. Set these first:

```bash
API=http://localhost:3000          # or https://paysplit-api-x517.onrender.com
```

> Every money amount is **kobo as a string** (₦1 = `"100"`), and percentages are **basis points** (`"1000"` = 10%). Money-moving requests need an `Idempotency-Key`; `$(uuidgen)` gives you a fresh one.

## 1. Account and session

```bash
# Sign up (Supabase sends a confirmation email if that is enabled)
curl -s -X POST $API/auth/signup -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"Str0ngPass!","firstName":"Ada","lastName":"Obi"}'

# Sign in -> accessToken + refreshToken
curl -s -X POST $API/auth/signin -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"Str0ngPass!"}'
TOKEN=<accessToken from the response>
AUTH="Authorization: Bearer $TOKEN"

# Keep the session alive when the access token expires
curl -s -X POST $API/auth/refresh -H 'Content-Type: application/json' -d '{"refreshToken":"<refreshToken>"}'

# Forgot / reset password (the email contains a 6-digit code)
curl -s -X POST $API/auth/password/forgot -H 'Content-Type: application/json' -d '{"email":"ada@example.com"}'
curl -s -X POST $API/auth/password/reset  -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","token":"123456","newPassword":"N3wStr0ngPass"}'

# Profile and tier limits
curl -s $API/users/me -H "$AUTH"
curl -s $API/users/me/limits -H "$AUTH"
```

## 2. Verify identity (KYC)

**Live setting, `KYC_PROVIDER=didit` (hosted page):**

```bash
curl -s -X POST $API/kyc/start -H "$AUTH" -H 'Content-Type: application/json' -d '{"idType":"NIN"}'
# -> { "verificationId": …, "status": "IN_REVIEW", "url": "https://verify.didit.me/…" }
# Open the url: scan your ID, take the liveness selfie. Didit then calls POST /webhooks/didit.
curl -s $API/kyc/status -H "$AUTH"
# -> kycStatus VERIFIED / REJECTED (this call also re-checks Didit if the webhook has not arrived)
```

**Direct setting, `KYC_PROVIDER=dojah` or `prembly` (NIN/BVN and a selfie in one call):**

```bash
SELFIE=$(base64 -w0 selfie.jpg)      # macOS: base64 -i selfie.jpg
curl -s -X POST $API/kyc/verify -H "$AUTH" -H 'Content-Type: application/json' \
  -d "{\"idType\":\"NIN\",\"idNumber\":\"70123456789\",\"selfieImage\":\"$SELFIE\"}"
# -> { "status": "VERIFIED" | "REJECTED", "livenessStatus": …, "identityStatus": …, "failureReason": … }
```

## 3. Open the collection account (needs a VERIFIED user)

```bash
curl -s -X POST $API/collection-account -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{"idType":"NIN","idNumber":"70123456789"}'
# -> accountNumber / bankName to give your employer, plus savingsVault status
curl -s $API/collection-account -H "$AUTH"
```

## 4. Set up destinations and rules

```bash
# Savings wallet
curl -s -X POST $API/wallets -H "$AUTH" -H 'Content-Type: application/json' -d '{"name":"Savings"}'

# Beneficiary (the bank confirms the account name)
curl -s "$API/banks" -H "$AUTH"                                    # find the bank code
curl -s "$API/banks/resolve?bankCode=058&accountNumber=0123456789" -H "$AUTH"
curl -s -X POST $API/beneficiaries -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"bankCode":"058","accountNumber":"0123456789","nickname":"Mum"}'

# Rules: 10% to savings first, then ₦100,000 to Mum
curl -s -X POST $API/split-rules -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"walletId":"<walletId>","type":"PERCENTAGE","value":"1000","priority":1}'
curl -s -X POST $API/split-rules -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"beneficiaryId":"<beneficiaryId>","type":"FIXED","value":"10000000","priority":2}'

# Change or pause a rule; delete one
curl -s -X PATCH  $API/split-rules/<ruleId> -H "$AUTH" -H 'Content-Type: application/json' -d '{"value":"1500"}'
curl -s -X PATCH  $API/split-rules/<ruleId> -H "$AUTH" -H 'Content-Type: application/json' -d '{"isActive":false}'
curl -s -X DELETE $API/split-rules/<ruleId> -H "$AUTH"

# Dry run: what would ₦600,000 do? (nothing moves)
curl -s -X POST $API/split-rules/preview -H "$AUTH" -H 'Content-Type: application/json' -d '{"amount":"60000000"}'
```

## 5. Pay cycle

```bash
# Monthly on the 25th at 09:00 Lagos time, and split every pay-in the moment it lands
curl -s -X PUT $API/split-schedule -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"frequency":"MONTHLY","dayOfMonth":25,"hour":9,"autoSplitOnPayIn":true,"enabled":true}'
```

## 6. Salary arrives (sandbox)

Real salary is a bank transfer into the collection account number. In the sandbox, use a test checkout:

```bash
curl -s -X POST $API/collection-account/test-pay-ins -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{"amount":"60000000"}'
# -> open checkoutUrl in a browser and pay with the gateway's test card.
# HePaid then calls POST /webhooks/hepaid -> the pay-in is credited and the split runs automatically.

# If the webhook cannot reach your machine (local dev), confirm it yourself:
curl -s -X POST $API/collection-account/test-pay-ins/<reference>/verify -H "$AUTH"
curl -s $API/collection-account/pay-ins -H "$AUTH"
```

## 7. Splits and transfers

```bash
# Manual trigger: split everything available now (or pass "amount")
curl -s -X POST $API/splits/run -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: application/json' -d '{}'

curl -s "$API/splits" -H "$AUTH"                  # history
curl -s "$API/splits/<runId>" -H "$AUTH"          # items + every transfer attempt
curl -s "$API/transfers?status=FAILED" -H "$AUTH"

# Retry a failed transfer (new attempt; refused if one is already live)
curl -s -X POST $API/transfers/<transferId>/retry -H "$AUTH" -H "Idempotency-Key: $(uuidgen)"
```

## 8. History, balances, receipts, statements

```bash
curl -s "$API/balances" -H "$AUTH"
curl -s "$API/balances?includeProvider=true" -H "$AUTH"     # also reconcile with the provider
curl -s "$API/transactions?type=BANK_TRANSFER&from=2026-12-01&to=2026-12-31" -H "$AUTH"
curl -s "$API/transactions/<txId>/receipt" -H "$AUTH"
curl -s "$API/transactions/<txId>/receipt?format=html" -H "$AUTH" > receipt.html
curl -s "$API/statements?account=collection&from=2026-12-01" -H "$AUTH"
curl -s "$API/statements?account=wallet:<walletId>&format=csv" -H "$AUTH" > statement.csv
```

## 9. Notifications and audit

```bash
curl -s "$API/notifications?unreadOnly=true" -H "$AUTH"
curl -s -X PATCH "$API/notifications/<id>/read" -H "$AUTH"
curl -s -X POST  "$API/notifications/read-all" -H "$AUTH"
curl -s "$API/audit-logs" -H "$AUTH"
```

## Status values at a glance

| Object | Statuses |
|---|---|
| Split run | `PROCESSING` → `COMPLETED` / `PARTIALLY_COMPLETED` / `FAILED`; or `SKIPPED` (no funds/rules), `BLOCKED` (KYC needed) |
| Split item | `ALLOCATED`, `SKIPPED_INSUFFICIENT_FUNDS`, `SKIPPED_ZERO_AMOUNT`, `SKIPPED_BELOW_MINIMUM`, `SKIPPED_LIMIT` |
| Transfer | `PENDING` → `SUBMITTED` → `SUCCEEDED` / `FAILED`; `SUCCEEDED` → `REVERSED` |
| Ledger transaction | `PENDING` → `COMPLETED` / `FAILED` |
| KYC | `PENDING`, `IN_REVIEW`, `VERIFIED`, `REJECTED` |
