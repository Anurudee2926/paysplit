import type { Prisma } from '../generated/prisma/client';

/**
 * Locks the user's collection-account row until the surrounding database
 * transaction ends (SELECT … FOR UPDATE). Any other split/retry for the same
 * user waits here, so two of them can never spend the same balance at once.
 * Returns the account id, or null if the user has no collection account.
 */
export async function lockCollectionAccount(tx: Prisma.TransactionClient, userId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "SalaryAccount" WHERE "userId" = ${userId} FOR UPDATE`;
  return rows[0]?.id ?? null;
}

/** True for a Prisma unique-constraint violation (duplicate key). */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002';
}
