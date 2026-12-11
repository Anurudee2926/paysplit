import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { formatNaira, koboToNaira } from '../common/money';
import { PaginationQueryDto, skipTake, toPage } from '../common/pagination';
import { maskAccountNumber } from '../common/pii';
import { EntryDirection, LedgerTransactionType, Prisma, TransactionStatus } from '../generated/prisma/client';
import { HePaidClient } from '../payments/hepaid.client';
import { PrismaService } from '../prisma/prisma.service';
import { LedgerAccount, LedgerService } from './ledger.service';

export interface TransactionsQuery extends PaginationQueryDto {
  type?: LedgerTransactionType;
  status?: TransactionStatus;
  from?: Date;
  to?: Date;
}

/** Read models over the ledger: history, balances, receipts and statements. */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly hepaid: HePaidClient,
  ) {}

  // ---------- Transaction history ----------
  async transactions(userId: string, q: TransactionsQuery) {
    const where: Prisma.LedgerTransactionWhereInput = {
      userId,
      type: q.type,
      status: q.status,
      createdAt: q.from || q.to ? { gte: q.from, lte: q.to } : undefined,
    };
    const [rows, total] = await Promise.all([
      this.prisma.ledgerTransaction.findMany({
        where,
        include: { entries: true },
        orderBy: { createdAt: 'desc' },
        ...skipTake(q),
      }),
      this.prisma.ledgerTransaction.count({ where }),
    ]);
    const labels = await this.accountLabels(
      userId,
      rows.flatMap((r) => r.entries),
    );
    const items = rows.map((r) => this.describe(r, labels));
    return toPage(items, total, q);
  }

  async transaction(userId: string, id: string) {
    const row = await this.prisma.ledgerTransaction.findFirst({ where: { id, userId }, include: { entries: true } });
    if (!row) throw new NotFoundException('Transaction not found.');
    const labels = await this.accountLabels(userId, row.entries);
    return this.describe(row, labels);
  }

  // ---------- Receipt ----------
  async receipt(userId: string, id: string) {
    const tx = await this.transaction(userId, id);
    const [transfer, payIn] = await Promise.all([
      this.prisma.transfer.findUnique({ where: { ledgerTransactionId: id } }),
      this.prisma.payIn.findUnique({ where: { ledgerTransactionId: id } }),
    ]);
    return {
      receiptNumber: tx.reference,
      issuedAt: new Date(),
      type: tx.type,
      status: tx.status,
      amount: tx.amount,
      amountFormatted: formatNaira(tx.amount),
      currency: 'NGN',
      description: tx.description,
      from: tx.from,
      to: tx.to,
      createdAt: tx.createdAt,
      completedAt: tx.completedAt,
      transfer: transfer && {
        reference: transfer.reference,
        providerId: transfer.providerId,
        status: transfer.status,
        attempt: transfer.attempt,
        recipient: transfer.recipientAccount
          ? {
              name: transfer.recipientName,
              bankName: transfer.recipientBankName,
              accountNumber: maskAccountNumber(transfer.recipientAccount),
            }
          : null,
        failureReason: transfer.failureReason,
      },
      payIn: payIn && {
        providerReference: payIn.providerReference,
        source: payIn.source,
        grossAmount: payIn.grossAmount,
        fee: payIn.fee,
        senderName: payIn.senderName,
        senderAccountNumber: maskAccountNumber(payIn.senderAccountNumber),
      },
    };
  }

  receiptHtml(r: Awaited<ReturnType<ReportsService['receipt']>>): string {
    const esc = (s: string | number | null | undefined) =>
      String(s ?? '—').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
      );
    const row = (k: string, v: string | number | null | undefined) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
    return `<!doctype html><html><head><meta charset="utf-8"><title>Receipt ${esc(r.receiptNumber)}</title>
<style>body{font-family:Arial,sans-serif;max-width:560px;margin:40px auto;color:#101828}h1{font-size:20px}
.amt{font-size:28px;font-weight:bold;margin:8px 0 20px}table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:8px;border-bottom:1px solid #eaecf0;font-size:14px}th{color:#475467;width:40%}</style>
</head><body><h1>PaySplit receipt</h1><div class="amt">${esc(r.amountFormatted)}</div><table>
${row('Receipt number', r.receiptNumber)}${row('Type', r.type)}${row('Status', r.status)}
${row('From', r.from)}${row('To', r.to)}${row('Description', r.description)}
${row('Created', r.createdAt.toISOString())}${row('Completed', r.completedAt?.toISOString())}
${r.transfer ? row('Provider reference', r.transfer.reference) + row('Recipient', r.transfer.recipient ? `${r.transfer.recipient.name} · ${r.transfer.recipient.bankName ?? ''} ${r.transfer.recipient.accountNumber}` : r.to) : ''}
${r.payIn ? row('Provider reference', r.payIn.providerReference) + row('Sender', r.payIn.senderName) : ''}
</table><p style="color:#667085;font-size:12px">Issued ${esc(r.issuedAt.toISOString())}</p></body></html>`;
  }

  // ---------- Balances ----------
  async balances(userId: string, includeProvider = false) {
    const account = await this.prisma.salaryAccount.findUnique({ where: { userId } });
    const wallets = await this.prisma.wallet.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true },
    });
    const collection = account
      ? await this.ledger.getAvailableBalance(LedgerAccount.COLLECTION, account.id)
      : { ledger: 0n, available: 0n, pendingOut: 0n };
    const walletBalances = await Promise.all(
      wallets.map(async (w) => ({ ...w, balance: await this.ledger.getBalance(LedgerAccount.WALLET, w.id) })),
    );
    const totalSavings = walletBalances.reduce((s, w) => s + w.balance, 0n);
    const reconciliation: Record<string, unknown> = await this.ledger.reconcileUser(userId);

    if (includeProvider && account?.savingsVaultReference && this.hepaid.configured) {
      try {
        const vault = await this.hepaid.getWallet(account.savingsVaultReference);
        const providerBalance = BigInt(vault.balance.available) + BigInt(vault.balance.inTransit);
        reconciliation.savingsVault = {
          providerBalance,
          ledgerSavings: totalSavings,
          matches: providerBalance === totalSavings,
        };
      } catch {
        reconciliation.savingsVault = { error: 'Provider balance unavailable right now.' };
      }
    }

    return {
      currency: 'NGN',
      collection,
      wallets: walletBalances,
      totalSavings,
      reconciliation,
    };
  }

  // ---------- Statement ----------
  async statement(userId: string, account: string, from: Date, to: Date) {
    if (from > to) throw new BadRequestException('"from" must be before "to".');
    const { accountType, accountId, label } = await this.resolveStatementAccount(userId, account);

    const opening = await this.sumUntil(accountType, accountId, from);
    const entries = await this.prisma.ledgerEntry.findMany({
      where: {
        accountType,
        accountId,
        transaction: { userId, status: TransactionStatus.COMPLETED, completedAt: { gte: from, lte: to } },
      },
      include: { transaction: true },
      orderBy: [{ transaction: { completedAt: 'asc' } }, { createdAt: 'asc' }],
    });

    let running = opening;
    let totalIn = 0n;
    let totalOut = 0n;
    const lines = entries.map((e) => {
      const credit = e.direction === EntryDirection.CREDIT ? e.amount : 0n;
      const debit = e.direction === EntryDirection.DEBIT ? e.amount : 0n;
      running += credit - debit;
      totalIn += credit;
      totalOut += debit;
      return {
        date: e.transaction.completedAt ?? e.transaction.createdAt,
        reference: e.transaction.reference,
        transactionId: e.transactionId,
        type: e.transaction.type,
        description: e.transaction.description,
        moneyIn: credit,
        moneyOut: debit,
        balance: running,
      };
    });
    return {
      account: { type: accountType, id: accountId, name: label },
      currency: 'NGN',
      from,
      to,
      openingBalance: opening,
      totalIn,
      totalOut,
      closingBalance: running,
      lines,
    };
  }

  statementCsv(s: Awaited<ReturnType<ReportsService['statement']>>): string {
    const cell = (v: string | null | undefined) => {
      const str = v ?? '';
      const safe = /^[=+\-@]/.test(str) ? `'${str}` : str; // stop spreadsheet formula injection
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const header = 'date,reference,type,description,money_in_naira,money_out_naira,balance_naira';
    const rows = s.lines.map((l) =>
      [
        l.date.toISOString(),
        l.reference,
        l.type,
        l.description,
        koboToNaira(l.moneyIn),
        koboToNaira(l.moneyOut),
        this.signedNaira(l.balance),
      ]
        .map(cell)
        .join(','),
    );
    const opening = ['', '', 'OPENING', 'Opening balance', '', '', this.signedNaira(s.openingBalance)]
      .map(cell)
      .join(',');
    const closing = [
      '',
      '',
      'CLOSING',
      'Closing balance',
      koboToNaira(s.totalIn),
      koboToNaira(s.totalOut),
      this.signedNaira(s.closingBalance),
    ]
      .map(cell)
      .join(',');
    return [header, opening, ...rows, closing].join('\n') + '\n';
  }

  // ---------- helpers ----------
  private signedNaira(k: bigint) {
    return k < 0n ? `-${koboToNaira(-k)}` : koboToNaira(k);
  }

  private async sumUntil(accountType: string, accountId: string, before: Date) {
    const groups = await this.prisma.ledgerEntry.groupBy({
      by: ['direction'],
      where: {
        accountType,
        accountId,
        transaction: { status: TransactionStatus.COMPLETED, completedAt: { lt: before } },
      },
      _sum: { amount: true },
    });
    return groups.reduce((s, g) => s + (g.direction === EntryDirection.CREDIT ? 1n : -1n) * (g._sum.amount ?? 0n), 0n);
  }

  private async resolveStatementAccount(userId: string, account: string) {
    if (account === 'collection') {
      const acc = await this.prisma.salaryAccount.findUnique({ where: { userId } });
      if (!acc) throw new NotFoundException('No collection account yet.');
      return { accountType: LedgerAccount.COLLECTION, accountId: acc.id, label: 'Collection account' };
    }
    const m = /^wallet:([0-9a-f-]{36})$/i.exec(account);
    if (m) {
      const wallet = await this.prisma.wallet.findFirst({ where: { id: m[1], userId } });
      if (!wallet) throw new NotFoundException('Wallet not found.');
      return { accountType: LedgerAccount.WALLET, accountId: wallet.id, label: wallet.name };
    }
    throw new BadRequestException('account must be "collection" or "wallet:<walletId>".');
  }

  /** Human labels for every account referenced by a set of entries. */
  private async accountLabels(userId: string, entries: { accountType: string; accountId: string }[]) {
    const ids = (type: string) => [...new Set(entries.filter((e) => e.accountType === type).map((e) => e.accountId))];
    const [wallets, beneficiaries, collection] = await Promise.all([
      this.prisma.wallet.findMany({
        where: { userId, id: { in: ids(LedgerAccount.WALLET) } },
        select: { id: true, name: true },
      }),
      this.prisma.beneficiary.findMany({
        where: { userId, id: { in: ids(LedgerAccount.BENEFICIARY) } },
        select: { id: true, nickname: true, accountName: true, bankName: true, accountNumber: true },
      }),
      this.prisma.salaryAccount.findUnique({ where: { userId }, select: { id: true, virtualAccountNumber: true } }),
    ]);
    const map = new Map<string, string>();
    for (const w of wallets) map.set(`${LedgerAccount.WALLET}:${w.id}`, `Savings: ${w.name}`);
    for (const b of beneficiaries) {
      map.set(
        `${LedgerAccount.BENEFICIARY}:${b.id}`,
        `${b.nickname ? `${b.nickname} (${b.accountName})` : b.accountName} · ${b.bankName ?? 'Bank'} ${maskAccountNumber(b.accountNumber)}`,
      );
    }
    if (collection) {
      map.set(
        `${LedgerAccount.COLLECTION}:${collection.id}`,
        `Collection account${collection.virtualAccountNumber ? ` ${maskAccountNumber(collection.virtualAccountNumber)}` : ''}`,
      );
    }
    map.set(`${LedgerAccount.PROVIDER_CLEARING}:hepaid`, 'Incoming bank transfer');
    return map;
  }

  private describe(
    row: Prisma.LedgerTransactionGetPayload<{ include: { entries: true } }>,
    labels: Map<string, string>,
  ) {
    const debit = row.entries.find((e) => e.direction === EntryDirection.DEBIT);
    const credit = row.entries.find((e) => e.direction === EntryDirection.CREDIT);
    const label = (e?: { accountType: string; accountId: string }) =>
      e ? (labels.get(`${e.accountType}:${e.accountId}`) ?? `${e.accountType}`) : null;
    const amount = row.entries.filter((e) => e.direction === EntryDirection.DEBIT).reduce((s, e) => s + e.amount, 0n);
    return {
      id: row.id,
      reference: row.reference,
      type: row.type,
      status: row.status,
      description: row.description,
      amount,
      from: label(debit),
      to: label(credit),
      createdAt: row.createdAt,
      completedAt: row.completedAt,
      entries: row.entries,
    };
  }
}
