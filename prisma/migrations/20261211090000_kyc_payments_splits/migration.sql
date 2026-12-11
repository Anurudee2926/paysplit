-- =============================================================================
-- KYC, collection accounts, split runs, provider transfers, webhooks,
-- notifications and audit log.
-- Builds on the four earlier migrations (it only ADDS things).
-- =============================================================================

-- ---------- New enums ----------
CREATE TYPE "IdentityType" AS ENUM ('BVN', 'NIN');
CREATE TYPE "KycCheckStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'VERIFIED', 'REJECTED', 'FAILED');
CREATE TYPE "SplitFrequency" AS ENUM ('MONTHLY', 'WEEKLY');
CREATE TYPE "PayInSource" AS ENUM ('VIRTUAL_ACCOUNT', 'TEST_CHECKOUT', 'SIMULATED');
CREATE TYPE "SplitTrigger" AS ENUM ('PAY_IN', 'SCHEDULED', 'MANUAL');
CREATE TYPE "SplitRunStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'SKIPPED', 'BLOCKED');
CREATE TYPE "DestinationType" AS ENUM ('WALLET', 'BENEFICIARY');
CREATE TYPE "SplitItemStatus" AS ENUM ('ALLOCATED', 'SKIPPED_INSUFFICIENT_FUNDS', 'SKIPPED_ZERO_AMOUNT', 'SKIPPED_BELOW_MINIMUM', 'SKIPPED_LIMIT');
CREATE TYPE "TransferKind" AS ENUM ('BANK_TRANSFER', 'SAVINGS_CREDIT');
CREATE TYPE "TransferStatus" AS ENUM ('PENDING', 'SUBMITTED', 'SUCCEEDED', 'FAILED', 'REVERSED');
CREATE TYPE "LedgerTransactionType" AS ENUM ('PAY_IN', 'SAVINGS_CREDIT', 'BANK_TRANSFER', 'TRANSFER_REVERSAL', 'ADJUSTMENT');
CREATE TYPE "WebhookStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED');
CREATE TYPE "EmailStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- ---------- User: KYC summary ----------
ALTER TABLE "User"
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "identityType" "IdentityType",
  ADD COLUMN "identityNumberMasked" TEXT,
  ADD COLUMN "identityNumberHash" TEXT,
  ADD COLUMN "kycCompletedAt" TIMESTAMP(3);

-- ---------- KYC attempts ----------
CREATE TABLE "KycVerification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "identityType" "IdentityType" NOT NULL,
    "identityNumberMasked" TEXT,
    "status" "KycCheckStatus" NOT NULL DEFAULT 'PENDING',
    "identityStatus" "KycCheckStatus" NOT NULL DEFAULT 'PENDING',
    "livenessStatus" "KycCheckStatus" NOT NULL DEFAULT 'PENDING',
    "livenessScore" DOUBLE PRECISION,
    "faceMatchScore" DOUBLE PRECISION,
    "providerReference" TEXT,
    "providerRequestId" TEXT,
    "providerUrl" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "KycVerification_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "KycVerification_providerReference_key" ON "KycVerification"("providerReference");
CREATE UNIQUE INDEX "KycVerification_providerRequestId_key" ON "KycVerification"("providerRequestId");
CREATE INDEX "KycVerification_userId_createdAt_idx" ON "KycVerification"("userId", "createdAt");
ALTER TABLE "KycVerification" ADD CONSTRAINT "KycVerification_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Collection account (SalaryAccount) ----------
ALTER TABLE "SalaryAccount"
  ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'hepaid',
  ADD COLUMN "providerReference" TEXT,
  ADD COLUMN "accountName" TEXT,
  ADD COLUMN "bankCode" TEXT,
  ADD COLUMN "failureReason" TEXT,
  ADD COLUMN "savingsVaultReference" TEXT,
  ADD COLUMN "savingsVaultId" TEXT,
  ADD COLUMN "savingsVaultStatus" "AccountStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "savingsVaultFailureReason" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE UNIQUE INDEX "SalaryAccount_providerReference_key" ON "SalaryAccount"("providerReference");
CREATE UNIQUE INDEX "SalaryAccount_savingsVaultReference_key" ON "SalaryAccount"("savingsVaultReference");

-- ---------- Wallets & beneficiaries: soft delete + timestamps ----------
ALTER TABLE "Wallet"
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "deletedAt" TIMESTAMP(3);

ALTER TABLE "Beneficiary"
  ADD COLUMN "nickname" TEXT,
  ADD COLUMN "verified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "deletedAt" TIMESTAMP(3);
-- The same bank account cannot be saved twice by one user (deleted ones don't count).
CREATE UNIQUE INDEX "Beneficiary_user_account_active_key"
  ON "Beneficiary"("userId", "bankCode", "accountNumber") WHERE "deletedAt" IS NULL;

-- ---------- Split schedule ----------
CREATE TABLE "SplitSchedule" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "frequency" "SplitFrequency" NOT NULL DEFAULT 'MONTHLY',
    "dayOfMonth" INTEGER,
    "dayOfWeek" INTEGER,
    "hour" INTEGER NOT NULL DEFAULT 9,
    "autoSplitOnPayIn" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SplitSchedule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SplitSchedule_day_of_month_chk" CHECK ("dayOfMonth" IS NULL OR "dayOfMonth" BETWEEN 1 AND 31),
    CONSTRAINT "SplitSchedule_day_of_week_chk" CHECK ("dayOfWeek" IS NULL OR "dayOfWeek" BETWEEN 0 AND 6),
    CONSTRAINT "SplitSchedule_hour_chk" CHECK ("hour" BETWEEN 0 AND 23)
);
CREATE UNIQUE INDEX "SplitSchedule_userId_key" ON "SplitSchedule"("userId");
CREATE INDEX "SplitSchedule_enabled_nextRunAt_idx" ON "SplitSchedule"("enabled", "nextRunAt");
ALTER TABLE "SplitSchedule" ADD CONSTRAINT "SplitSchedule_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Pay-ins ----------
CREATE TABLE "PayIn" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "salaryAccountId" TEXT NOT NULL,
    "source" "PayInSource" NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'hepaid',
    "providerReference" TEXT NOT NULL,
    "providerTransactionId" TEXT,
    "grossAmount" BIGINT NOT NULL,
    "fee" BIGINT NOT NULL DEFAULT 0,
    "amount" BIGINT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "senderName" TEXT,
    "senderAccountNumber" TEXT,
    "senderBankCode" TEXT,
    "ledgerTransactionId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PayIn_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PayIn_amount_positive_chk" CHECK ("amount" > 0 AND "grossAmount" >= "amount" AND "fee" >= 0)
);
CREATE UNIQUE INDEX "PayIn_providerReference_key" ON "PayIn"("providerReference");
CREATE UNIQUE INDEX "PayIn_ledgerTransactionId_key" ON "PayIn"("ledgerTransactionId");
CREATE INDEX "PayIn_userId_receivedAt_idx" ON "PayIn"("userId", "receivedAt");
ALTER TABLE "PayIn" ADD CONSTRAINT "PayIn_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayIn" ADD CONSTRAINT "PayIn_salaryAccountId_fkey"
  FOREIGN KEY ("salaryAccountId") REFERENCES "SalaryAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Split runs ----------
CREATE TABLE "SplitRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "trigger" "SplitTrigger" NOT NULL,
    "cycleKey" TEXT NOT NULL,
    "payInId" TEXT,
    "amount" BIGINT NOT NULL DEFAULT 0,
    "totalAllocated" BIGINT NOT NULL DEFAULT 0,
    "remaining" BIGINT NOT NULL DEFAULT 0,
    "status" "SplitRunStatus" NOT NULL DEFAULT 'PENDING',
    "statusReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "SplitRun_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SplitRun_amounts_chk" CHECK ("amount" >= 0 AND "totalAllocated" >= 0 AND "remaining" >= 0 AND "totalAllocated" + "remaining" = "amount")
);
-- THE guarantee that a pay cycle / pay-in / manual request is never split twice.
CREATE UNIQUE INDEX "SplitRun_userId_cycleKey_key" ON "SplitRun"("userId", "cycleKey");
CREATE INDEX "SplitRun_userId_createdAt_idx" ON "SplitRun"("userId", "createdAt");
ALTER TABLE "SplitRun" ADD CONSTRAINT "SplitRun_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SplitRun" ADD CONSTRAINT "SplitRun_payInId_fkey"
  FOREIGN KEY ("payInId") REFERENCES "PayIn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "SplitItem" (
    "id" TEXT NOT NULL,
    "splitRunId" TEXT NOT NULL,
    "ruleId" TEXT,
    "destinationType" "DestinationType" NOT NULL,
    "walletId" TEXT,
    "beneficiaryId" TEXT,
    "destinationName" TEXT NOT NULL,
    "ruleType" "AllocationType" NOT NULL,
    "ruleValue" BIGINT NOT NULL,
    "priority" INTEGER NOT NULL,
    "requested" BIGINT NOT NULL,
    "allocated" BIGINT NOT NULL,
    "status" "SplitItemStatus" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SplitItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SplitItem_amounts_chk" CHECK ("requested" >= 0 AND "allocated" >= 0 AND "allocated" <= "requested")
);
CREATE INDEX "SplitItem_splitRunId_idx" ON "SplitItem"("splitRunId");
ALTER TABLE "SplitItem" ADD CONSTRAINT "SplitItem_splitRunId_fkey"
  FOREIGN KEY ("splitRunId") REFERENCES "SplitRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Provider transfers ----------
CREATE TABLE "Transfer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "splitItemId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "kind" "TransferKind" NOT NULL,
    "walletId" TEXT,
    "beneficiaryId" TEXT,
    "amount" BIGINT NOT NULL,
    "fee" BIGINT,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "reference" TEXT NOT NULL,
    "providerId" TEXT,
    "status" "TransferStatus" NOT NULL DEFAULT 'PENDING',
    "failureReason" TEXT,
    "recipientName" TEXT,
    "recipientAccount" TEXT,
    "recipientBankCode" TEXT,
    "recipientBankName" TEXT,
    "ledgerTransactionId" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Transfer_amount_positive_chk" CHECK ("amount" > 0),
    CONSTRAINT "Transfer_one_destination_chk" CHECK (("walletId" IS NULL) <> ("beneficiaryId" IS NULL))
);
CREATE UNIQUE INDEX "Transfer_reference_key" ON "Transfer"("reference");
CREATE UNIQUE INDEX "Transfer_ledgerTransactionId_key" ON "Transfer"("ledgerTransactionId");
CREATE UNIQUE INDEX "Transfer_splitItemId_attempt_key" ON "Transfer"("splitItemId", "attempt");
-- At most ONE live (not failed) attempt per split item: a beneficiary is never paid twice.
CREATE UNIQUE INDEX "Transfer_one_live_attempt_key" ON "Transfer"("splitItemId")
  WHERE "status" IN ('PENDING', 'SUBMITTED', 'SUCCEEDED');
CREATE INDEX "Transfer_userId_createdAt_idx" ON "Transfer"("userId", "createdAt");
CREATE INDEX "Transfer_status_updatedAt_idx" ON "Transfer"("status", "updatedAt");
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_splitItemId_fkey"
  FOREIGN KEY ("splitItemId") REFERENCES "SplitItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_walletId_fkey"
  FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_beneficiaryId_fkey"
  FOREIGN KEY ("beneficiaryId") REFERENCES "Beneficiary"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------- Ledger ----------
ALTER TABLE "LedgerTransaction"
  ADD COLUMN "type" "LedgerTransactionType" NOT NULL DEFAULT 'ADJUSTMENT',
  ADD COLUMN "description" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "completedAt" TIMESTAMP(3);
CREATE INDEX "LedgerTransaction_userId_createdAt_idx" ON "LedgerTransaction"("userId", "createdAt");
CREATE INDEX "LedgerEntry_transactionId_idx" ON "LedgerEntry"("transactionId");

-- Ledger entries are append-only: the database refuses to edit or delete them.
-- (Corrections are made with NEW balancing transactions, never by rewriting history.)
CREATE OR REPLACE FUNCTION paysplit_ledger_entry_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'LedgerEntry rows are append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "LedgerEntry_append_only"
  BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION paysplit_ledger_entry_immutable();

-- ---------- Idempotency ----------
ALTER TABLE "IdempotencyRecord" ADD COLUMN "responseStatus" INTEGER;

-- ---------- Webhooks ----------
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "WebhookStatus" NOT NULL DEFAULT 'RECEIVED',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WebhookEvent_provider_eventId_key" ON "WebhookEvent"("provider", "eventId");

-- ---------- Notifications ----------
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB,
    "readAt" TIMESTAMP(3),
    "emailStatus" "EmailStatus" NOT NULL DEFAULT 'PENDING',
    "emailError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- Audit log ----------
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "metadata" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
