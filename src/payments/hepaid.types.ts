/**
 * Shapes returned by the HePaid API (https://hepaid-docs.tobee.dev).
 * Only the fields PaySplit uses are listed. Amounts are integers in kobo.
 */
export interface HePaidEnvelope<T> {
  success: boolean;
  data: T | null;
  error: { code: string; message: string; details?: unknown } | null;
}

export type HePaidIdentityType = 'Bvn' | 'Nin';

export interface HePaidBankAccount {
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
}

export interface HePaidVirtualAccount {
  id: string;
  reference: string;
  mode: 'Test' | 'Live';
  status: 'Pending' | 'Active' | 'Deallocated' | 'Failed';
  currency: string;
  accountName: string | null;
  accounts: HePaidBankAccount[];
  failureReason: string | null;
}

export interface HePaidWallet {
  id: string;
  reference: string;
  status: 'Pending' | 'Active' | 'Failed' | 'Closed';
  currency: string;
  fundingAccount: { accountName: string; accounts: HePaidBankAccount[] } | null;
  balance: { available: number; inTransit: number };
  failureReason: string | null;
}

export interface HePaidWalletCredit {
  id: string;
  reference: string;
  wallet: string;
  amount: number;
  currency: string;
  createdAt: string;
}

export type HePaidTransferStatus = 'Pending' | 'Processing' | 'Succeeded' | 'Failed' | 'Reversed';

export interface HePaidTransfer {
  id: string;
  reference: string;
  status: HePaidTransferStatus;
  amount: number;
  fee: number | null;
  currency: string;
  recipient: { bankCode: string; bankName: string | null; accountNumber: string; accountName: string };
  failureReason: string | null;
  completedAt: string | null;
}

export type HePaidTransactionStatus =
  'Pending' | 'Succeeded' | 'Failed' | 'Abandoned' | 'PartiallyRefunded' | 'Refunded';

export interface HePaidTransaction {
  id: string;
  reference: string;
  status: HePaidTransactionStatus;
  amount: number;
  amountPaid: number | null;
  fee: number | null;
  feeBearer?: 'Organization' | 'Customer' | null;
  feePaidBy?: string | null;
  currency: string;
  customer?: { email: string; name: string | null } | null;
  metadata: Record<string, string> | null;
  checkoutUrl: string | null;
  source?: 'Checkout' | 'VirtualAccount' | 'PaymentRequest';
  virtualAccountId?: string | null;
  sender?: { accountName?: string; accountNumber?: string; bankCode?: string; sessionId?: string } | null;
  paidAt?: string | null;
}

export interface HePaidBank {
  code: string;
  name: string;
  logoUrl: string | null;
}

export interface HePaidResolvedAccount {
  bankCode: string;
  accountNumber: string;
  accountName: string;
  bankName: string | null;
}

export interface HePaidBalance {
  currency: string;
  mode: 'Test' | 'Live';
  available: number;
  inTransit: number;
}

export interface HePaidWebhookEvent<T = any> {
  id: string;
  type: string;
  createdAt: string;
  mode: 'Test' | 'Live';
  data: T;
}
