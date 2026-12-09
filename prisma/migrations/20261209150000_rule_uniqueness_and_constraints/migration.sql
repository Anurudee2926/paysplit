-- One rule per destination (NULLs are allowed to repeat in Postgres unique indexes).
CREATE UNIQUE INDEX "AllocationRule_walletId_key" ON "AllocationRule"("walletId");
CREATE UNIQUE INDEX "AllocationRule_beneficiaryId_key" ON "AllocationRule"("beneficiaryId");

-- Lookup indexes for per-user queries.
CREATE INDEX "Wallet_userId_idx" ON "Wallet"("userId");
CREATE INDEX "Beneficiary_userId_idx" ON "Beneficiary"("userId");
CREATE INDEX "AllocationRule_userId_idx" ON "AllocationRule"("userId");
CREATE INDEX "LedgerTransaction_userId_idx" ON "LedgerTransaction"("userId");

-- Data integrity the database itself enforces (Prisma cannot model CHECK constraints).
ALTER TABLE "AllocationRule" ADD CONSTRAINT "AllocationRule_one_destination_chk"
  CHECK (("walletId" IS NULL) <> ("beneficiaryId" IS NULL));
ALTER TABLE "AllocationRule" ADD CONSTRAINT "AllocationRule_value_positive_chk" CHECK ("value" > 0);
ALTER TABLE "AllocationRule" ADD CONSTRAINT "AllocationRule_priority_range_chk"
  CHECK ("priority" BETWEEN 1 AND 10);
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amount_positive_chk" CHECK ("amount" > 0);
