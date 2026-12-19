import { randomUUID } from 'node:crypto';
import {
  GAME_CONFIG,
  IDEMPOTENCY_KEYS,
  type LEDGER_ENTRY_TYPES,
} from '@ludo/shared';
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { ledgerEntries, walletAccounts, type LedgerEntryRow } from '../db/schema.js';
import type { SystemWalletType } from '../db/seed.js';
import { LedgerError } from './errors.js';

export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];
export type LedgerDirection = 'DEBIT' | 'CREDIT';

export type DbOrTx = Pick<
  AppDatabase,
  'select' | 'insert' | 'update' | 'execute' | 'transaction'
>;

export interface LedgerTransferLeg {
  readonly accountId: string;
  readonly direction: LedgerDirection;
  readonly amount: bigint;
}

export interface ExecuteLedgerTransferInput {
  readonly idempotencyKey: string;
  readonly entryType: LedgerEntryType;
  readonly legs: readonly LedgerTransferLeg[];
  readonly referenceId?: string | null | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export interface LedgerTransferResult {
  readonly replayed: boolean;
  readonly txGroupId: string;
  readonly entries: readonly LedgerEntryRow[];
  readonly balances: Readonly<Record<string, bigint>>;
}

export interface SerializedLedgerEntry {
  readonly id: string;
  readonly txGroupId: string;
  readonly direction: string;
  readonly amount: number;
  readonly balanceAfter: number;
  readonly entryType: string;
  readonly referenceId: string | null;
  readonly idempotencyKey: string;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function legIdempotencyKey(baseKey: string, legIndex: number): string {
  return `${baseKey}:leg:${legIndex}`;
}

function asUuidOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  return UUID_REGEX.test(value) ? value : null;
}

function isPgErrorCode(error: unknown, targetCode: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; cause?: unknown };
  if (record.code === targetCode) return true;
  if (record.cause && typeof record.cause === 'object') {
    return (record.cause as { code?: unknown }).code === targetCode;
  }
  return false;
}

export function toBigIntAmount(amount: bigint | number): bigint {
  if (typeof amount === 'bigint') {
    if (amount <= 0n) {
      throw new LedgerError('INVALID_AMOUNT', `Transfer amount must be > 0, got ${amount}`, 400);
    }
    return amount;
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new LedgerError(
      'INVALID_AMOUNT',
      `Transfer amount must be a positive safe integer, got ${amount}`,
      400,
    );
  }
  return BigInt(amount);
}

export function toSafeCoinNumber(value: bigint): number {
  const num = Number(value);
  if (!Number.isSafeInteger(num)) {
    throw new LedgerError('CONFLICT', `Coin amount exceeds JS safe integer: ${value}`, 500);
  }
  return num;
}

export function formatUtcDateYmd(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

async function fetchExistingTransfer(
  db: DbOrTx,
  baseKey: string,
): Promise<LedgerTransferResult | null> {
  const firstKey = legIdempotencyKey(baseKey, 0);
  const [anchor] = await db
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, firstKey))
    .limit(1);

  if (!anchor) {
    return null;
  }

  const rows = await db
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.txGroupId, anchor.txGroupId))
    .orderBy(asc(ledgerEntries.idempotencyKey));

  const balances: Record<string, bigint> = {};
  for (const row of rows) {
    balances[row.accountId] = row.balanceAfter;
  }

  return {
    replayed: true,
    txGroupId: anchor.txGroupId,
    entries: rows,
    balances,
  };
}

export function validateBalancedLegs(
  idempotencyKey: string,
  legs: readonly LedgerTransferLeg[],
): void {
  if (!idempotencyKey || idempotencyKey.trim().length === 0) {
    throw new LedgerError('INVALID_IDEMPOTENCY_KEY', 'idempotencyKey must be non-empty', 400);
  }
  if (idempotencyKey.length > 112) {
    throw new LedgerError(
      'INVALID_IDEMPOTENCY_KEY',
      'idempotencyKey must be <= 112 chars to fit leg suffix within VARCHAR(128)',
      400,
    );
  }
  if (legs.length < 2) {
    throw new LedgerError(
      'UNBALANCED_TRANSFER',
      'A double-entry transfer requires at least 2 legs',
      400,
    );
  }

  let totalDebits = 0n;
  let totalCredits = 0n;

  for (const leg of legs) {
    if (leg.amount <= 0n) {
      throw new LedgerError('INVALID_AMOUNT', `Leg amount must be > 0, got ${leg.amount}`, 400);
    }
    if (leg.direction === 'DEBIT') {
      totalDebits += leg.amount;
    } else {
      totalCredits += leg.amount;
    }
  }

  if (totalDebits !== totalCredits) {
    throw new LedgerError(
      'UNBALANCED_TRANSFER',
      `Debits (${totalDebits}) must equal credits (${totalCredits})`,
      400,
    );
  }
}

export async function executeLedgerTransfer(
  db: DbOrTx,
  input: ExecuteLedgerTransferInput,
): Promise<LedgerTransferResult> {
  validateBalancedLegs(input.idempotencyKey, input.legs);

  const uniqueAccountIds = [...new Set(input.legs.map((leg) => leg.accountId))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const referenceId = asUuidOrNull(input.referenceId);
  const metadataBase: Record<string, unknown> = {
    ...(input.metadata ?? {}),
    transferKey: input.idempotencyKey,
  };

  try {
    return await db.transaction(async (tx) => {
      // Lock wallets strictly in id ASC order to prevent deadlocks across concurrent transfers.
      const lockedWallets = await tx
        .select()
        .from(walletAccounts)
        .where(inArray(walletAccounts.id, uniqueAccountIds))
        .orderBy(asc(walletAccounts.id))
        .for('update');

      if (lockedWallets.length !== uniqueAccountIds.length) {
        const found = new Set(lockedWallets.map((w) => w.id));
        const missing = uniqueAccountIds.filter((id) => !found.has(id));
        throw new LedgerError(
          'WALLET_NOT_FOUND',
          `Wallet account(s) not found: ${missing.join(', ')}`,
          404,
        );
      }

      // Fast idempotency check inside the locked transaction.
      const existing = await fetchExistingTransfer(tx, input.idempotencyKey);
      if (existing) {
        return existing;
      }

      const walletMap = new Map(lockedWallets.map((w) => [w.id, w]));
      const runningBalances = new Map<string, bigint>(
        lockedWallets.map((w) => [w.id, w.balance]),
      );

      const txGroupId = randomUUID();
      const insertedEntries: LedgerEntryRow[] = [];

      for (let i = 0; i < input.legs.length; i++) {
        const leg = input.legs[i];
        if (!leg) continue;

        const account = walletMap.get(leg.accountId);
        const currentBalance = runningBalances.get(leg.accountId);
        if (!account || currentBalance === undefined) {
          throw new LedgerError('WALLET_NOT_FOUND', `Wallet ${leg.accountId} missing`, 404);
        }

        const nextBalance =
          leg.direction === 'CREDIT'
            ? currentBalance + leg.amount
            : currentBalance - leg.amount;

        if (account.accountType !== 'SYSTEM_BONUS' && nextBalance < 0n) {
          throw new LedgerError(
            'INSUFFICIENT_COINS',
            `Insufficient balance on ${account.accountType} account`,
            409,
          );
        }

        runningBalances.set(leg.accountId, nextBalance);

        const [entry] = await tx
          .insert(ledgerEntries)
          .values({
            txGroupId,
            accountId: leg.accountId,
            direction: leg.direction,
            amount: leg.amount,
            balanceAfter: nextBalance,
            entryType: input.entryType,
            referenceId,
            idempotencyKey: legIdempotencyKey(input.idempotencyKey, i),
            metadata: metadataBase,
          })
          .returning();

        if (!entry) {
          throw new LedgerError('CONFLICT', 'Failed to insert ledger entry', 500);
        }
        insertedEntries.push(entry);
      }

      const balances: Record<string, bigint> = {};
      const now = new Date();
      for (const accountId of uniqueAccountIds) {
        const finalBalance = runningBalances.get(accountId);
        if (finalBalance === undefined) continue;
        await tx
          .update(walletAccounts)
          .set({ balance: finalBalance, updatedAt: now })
          .where(eq(walletAccounts.id, accountId));
        balances[accountId] = finalBalance;
      }

      return {
        replayed: false,
        txGroupId,
        entries: insertedEntries,
        balances,
      };
    });
  } catch (error) {
    // Handle concurrent unique idempotency_key conflict (23505) gracefully by returning the committed transfer.
    if (isPgErrorCode(error, '23505')) {
      const existing = await fetchExistingTransfer(db, input.idempotencyKey);
      if (existing) {
        return existing;
      }
    }
    throw error;
  }
}

async function getSystemWalletId(db: DbOrTx, accountType: SystemWalletType): Promise<string> {
  const [wallet] = await db
    .select({ id: walletAccounts.id })
    .from(walletAccounts)
    .where(and(eq(walletAccounts.accountType, accountType), isNull(walletAccounts.userId)))
    .limit(1);

  if (!wallet) {
    throw new LedgerError(
      'WALLET_NOT_FOUND',
      `System wallet ${accountType} is missing; run seedSystemWallets()`,
      500,
    );
  }
  return wallet.id;
}

async function getUserWalletId(db: DbOrTx, userId: string): Promise<string> {
  const [wallet] = await db
    .select({ id: walletAccounts.id })
    .from(walletAccounts)
    .where(and(eq(walletAccounts.userId, userId), eq(walletAccounts.accountType, 'USER_COINS')))
    .limit(1);

  if (!wallet) {
    throw new LedgerError('WALLET_NOT_FOUND', `User wallet not found for user ${userId}`, 404);
  }
  return wallet.id;
}

export async function getUserWallet(
  db: DbOrTx,
  userId: string,
): Promise<{ id: string; balance: bigint; updatedAt: Date }> {
  const [wallet] = await db
    .select({
      id: walletAccounts.id,
      balance: walletAccounts.balance,
      updatedAt: walletAccounts.updatedAt,
    })
    .from(walletAccounts)
    .where(and(eq(walletAccounts.userId, userId), eq(walletAccounts.accountType, 'USER_COINS')))
    .limit(1);

  if (!wallet) {
    throw new LedgerError('WALLET_NOT_FOUND', `User wallet not found for user ${userId}`, 404);
  }
  return wallet;
}

export async function getSystemBalanceSum(db: DbOrTx): Promise<bigint> {
  const rows = await db
    .select({ total: sql<string>`COALESCE(SUM(${walletAccounts.balance}), 0)::text` })
    .from(walletAccounts);
  return BigInt(rows[0]?.total ?? '0');
}

export async function creditSignupBonus(
  db: DbOrTx,
  userId: string,
  amount: bigint | number = GAME_CONFIG.SIGNUP_BONUS_COINS,
): Promise<LedgerTransferResult> {
  const value = toBigIntAmount(amount);
  const [systemBonusId, userWalletId] = await Promise.all([
    getSystemWalletId(db, 'SYSTEM_BONUS'),
    getUserWalletId(db, userId),
  ]);
  return executeLedgerTransfer(db, {
    idempotencyKey: IDEMPOTENCY_KEYS.signupBonus(userId),
    entryType: 'SIGNUP_BONUS',
    legs: [
      { accountId: systemBonusId, direction: 'DEBIT', amount: value },
      { accountId: userWalletId, direction: 'CREDIT', amount: value },
    ],
    metadata: { userId },
  });
}

export async function claimDailyBonus(
  db: DbOrTx,
  userId: string,
  utcDate: string = formatUtcDateYmd(),
  amount: bigint | number = GAME_CONFIG.DAILY_BONUS_COINS,
): Promise<LedgerTransferResult> {
  if (!UTC_DATE_REGEX.test(utcDate)) {
    throw new LedgerError(
      'INVALID_IDEMPOTENCY_KEY',
      `utcDate must be YYYY-MM-DD, got ${utcDate}`,
      400,
    );
  }
  const value = toBigIntAmount(amount);
  const [systemBonusId, userWalletId] = await Promise.all([
    getSystemWalletId(db, 'SYSTEM_BONUS'),
    getUserWalletId(db, userId),
  ]);
  return executeLedgerTransfer(db, {
    idempotencyKey: IDEMPOTENCY_KEYS.dailyBonus(userId, utcDate),
    entryType: 'DAILY_BONUS',
    legs: [
      { accountId: systemBonusId, direction: 'DEBIT', amount: value },
      { accountId: userWalletId, direction: 'CREDIT', amount: value },
    ],
    metadata: { userId, utcDate },
  });
}

export async function debitMatchEntry(
  db: DbOrTx,
  matchId: string,
  userId: string,
  entryFee: bigint | number,
): Promise<LedgerTransferResult> {
  const value = toBigIntAmount(entryFee);
  const [userWalletId, escrowId] = await Promise.all([
    getUserWalletId(db, userId),
    getSystemWalletId(db, 'MATCH_ESCROW'),
  ]);
  return executeLedgerTransfer(db, {
    idempotencyKey: IDEMPOTENCY_KEYS.matchEntry(matchId, userId),
    entryType: 'MATCH_ENTRY',
    referenceId: matchId,
    legs: [
      { accountId: userWalletId, direction: 'DEBIT', amount: value },
      { accountId: escrowId, direction: 'CREDIT', amount: value },
    ],
    metadata: { matchId, userId },
  });
}

export interface MatchEntryDebit {
  readonly userId: string;
  readonly entryFee: bigint | number;
}

export interface BotStakeEntry {
  readonly seatIndex: number;
  readonly entryFee: bigint | number;
}

export interface BatchMatchDebitResult {
  readonly replayed: boolean;
  readonly totalDebited: bigint;
  readonly transfers: readonly {
    readonly userId: string;
    readonly txGroupId: string;
    readonly balanceAfter: bigint;
    readonly replayed: boolean;
  }[];
  readonly botStakes: readonly {
    readonly seatIndex: number;
    readonly txGroupId: string;
    readonly replayed: boolean;
  }[];
}

export async function debitMatchEntries(
  db: DbOrTx,
  matchId: string,
  entries: readonly MatchEntryDebit[],
  botStakes: readonly BotStakeEntry[] = [],
): Promise<BatchMatchDebitResult> {
  if (entries.length === 0 && botStakes.length === 0) {
    return { replayed: false, totalDebited: 0n, transfers: [], botStakes: [] };
  }

  const seenUsers = new Set<string>();
  const normalized = entries.map((item) => {
    if (seenUsers.has(item.userId)) {
      throw new LedgerError('CONFLICT', `Duplicate debit entry for user ${item.userId}`, 400);
    }
    seenUsers.add(item.userId);
    return { userId: item.userId, amount: toBigIntAmount(item.entryFee) };
  });

  const seenBotSeats = new Set<number>();
  const normalizedBots = botStakes.map((item) => {
    if (seenBotSeats.has(item.seatIndex)) {
      throw new LedgerError('CONFLICT', `Duplicate bot stake for seat ${item.seatIndex}`, 400);
    }
    seenBotSeats.add(item.seatIndex);
    return { seatIndex: item.seatIndex, amount: toBigIntAmount(item.entryFee) };
  });

  const referenceId = asUuidOrNull(matchId);

  return db.transaction(async (tx) => {
    const escrowId = await getSystemWalletId(tx, 'MATCH_ESCROW');
    const systemBonusId =
      normalizedBots.length > 0 ? await getSystemWalletId(tx, 'SYSTEM_BONUS') : null;

    const userIds = normalized.map((n) => n.userId);
    const walletIdByUser = new Map<string, string>();
    if (userIds.length > 0) {
      const userWallets = await tx
        .select({
          id: walletAccounts.id,
          userId: walletAccounts.userId,
        })
        .from(walletAccounts)
        .where(
          and(inArray(walletAccounts.userId, userIds), eq(walletAccounts.accountType, 'USER_COINS')),
        );

      for (const w of userWallets) {
        if (w.userId) walletIdByUser.set(w.userId, w.id);
      }
      for (const userId of userIds) {
        if (!walletIdByUser.has(userId)) {
          throw new LedgerError('WALLET_NOT_FOUND', `User wallet not found for user ${userId}`, 404);
        }
      }
    }

    // Lock MATCH_ESCROW, SYSTEM_BONUS (if bots seated), and every player's USER_COINS wallet strictly in id ASC order.
    const accountIdsToLock = [escrowId, ...walletIdByUser.values()];
    if (systemBonusId) {
      accountIdsToLock.push(systemBonusId);
    }
    const sortedAccountIds = [...new Set(accountIdsToLock)].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    const lockedWallets = await tx
      .select()
      .from(walletAccounts)
      .where(inArray(walletAccounts.id, sortedAccountIds))
      .orderBy(asc(walletAccounts.id))
      .for('update');

    const balances = new Map<string, bigint>(lockedWallets.map((w) => [w.id, w.balance]));
    let allReplayed = true;
    let totalDebited = 0n;
    const results: {
      userId: string;
      txGroupId: string;
      balanceAfter: bigint;
      replayed: boolean;
    }[] = [];
    const botResults: {
      seatIndex: number;
      txGroupId: string;
      replayed: boolean;
    }[] = [];

    const sortedEntries = [...normalized].sort((a, b) =>
      a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0,
    );

    for (const item of sortedEntries) {
      const baseKey = IDEMPOTENCY_KEYS.matchEntry(matchId, item.userId);
      const userWalletId = walletIdByUser.get(item.userId)!;

      const existing = await fetchExistingTransfer(tx, baseKey);
      if (existing) {
        results.push({
          userId: item.userId,
          txGroupId: existing.txGroupId,
          balanceAfter: existing.balances[userWalletId] ?? balances.get(userWalletId) ?? 0n,
          replayed: true,
        });
        totalDebited += item.amount;
        continue;
      }

      allReplayed = false;
      const currentUserBalance = balances.get(userWalletId) ?? 0n;
      const nextUserBalance = currentUserBalance - item.amount;
      if (nextUserBalance < 0n) {
        throw new LedgerError(
          'INSUFFICIENT_COINS',
          `Insufficient balance for user ${item.userId} to enter match ${matchId}`,
          409,
        );
      }

      const currentEscrowBalance = balances.get(escrowId) ?? 0n;
      const nextEscrowBalance = currentEscrowBalance + item.amount;
      balances.set(userWalletId, nextUserBalance);
      balances.set(escrowId, nextEscrowBalance);

      const txGroupId = randomUUID();
      const metadata = { matchId, userId: item.userId, transferKey: baseKey };

      await tx.insert(ledgerEntries).values([
        {
          txGroupId,
          accountId: userWalletId,
          direction: 'DEBIT',
          amount: item.amount,
          balanceAfter: nextUserBalance,
          entryType: 'MATCH_ENTRY',
          referenceId,
          idempotencyKey: legIdempotencyKey(baseKey, 0),
          metadata,
        },
        {
          txGroupId,
          accountId: escrowId,
          direction: 'CREDIT',
          amount: item.amount,
          balanceAfter: nextEscrowBalance,
          entryType: 'MATCH_ENTRY',
          referenceId,
          idempotencyKey: legIdempotencyKey(baseKey, 1),
          metadata,
        },
      ]);

      totalDebited += item.amount;
      results.push({
        userId: item.userId,
        txGroupId,
        balanceAfter: nextUserBalance,
        replayed: false,
      });
    }

    // Fund bot seats from SYSTEM_BONUS contra-account -> MATCH_ESCROW inside the same transaction.
    if (systemBonusId) {
      const sortedBots = [...normalizedBots].sort((a, b) => a.seatIndex - b.seatIndex);
      for (const bot of sortedBots) {
        const baseKey = IDEMPOTENCY_KEYS.matchBotStake(matchId, bot.seatIndex);
        const existing = await fetchExistingTransfer(tx, baseKey);
        if (existing) {
          botResults.push({
            seatIndex: bot.seatIndex,
            txGroupId: existing.txGroupId,
            replayed: true,
          });
          totalDebited += bot.amount;
          continue;
        }

        allReplayed = false;
        const currentBonusBalance = balances.get(systemBonusId) ?? 0n;
        const nextBonusBalance = currentBonusBalance - bot.amount;
        const currentEscrowBalance = balances.get(escrowId) ?? 0n;
        const nextEscrowBalance = currentEscrowBalance + bot.amount;
        balances.set(systemBonusId, nextBonusBalance);
        balances.set(escrowId, nextEscrowBalance);

        const txGroupId = randomUUID();
        const metadata = { matchId, seatIndex: bot.seatIndex, transferKey: baseKey };

        await tx.insert(ledgerEntries).values([
          {
            txGroupId,
            accountId: systemBonusId,
            direction: 'DEBIT',
            amount: bot.amount,
            balanceAfter: nextBonusBalance,
            entryType: 'BOT_STAKE',
            referenceId,
            idempotencyKey: legIdempotencyKey(baseKey, 0),
            metadata,
          },
          {
            txGroupId,
            accountId: escrowId,
            direction: 'CREDIT',
            amount: bot.amount,
            balanceAfter: nextEscrowBalance,
            entryType: 'BOT_STAKE',
            referenceId,
            idempotencyKey: legIdempotencyKey(baseKey, 1),
            metadata,
          },
        ]);

        totalDebited += bot.amount;
        botResults.push({
          seatIndex: bot.seatIndex,
          txGroupId,
          replayed: false,
        });
      }
    }

    if (!allReplayed) {
      const now = new Date();
      for (const accountId of sortedAccountIds) {
        const finalBalance = balances.get(accountId);
        if (finalBalance === undefined) continue;
        await tx
          .update(walletAccounts)
          .set({ balance: finalBalance, updatedAt: now })
          .where(eq(walletAccounts.id, accountId));
      }
    }

    return {
      replayed: allReplayed,
      totalDebited,
      transfers: results,
      botStakes: botResults,
    };
  });
}

export async function settleMatchHumanWin(
  db: DbOrTx,
  matchId: string,
  winnerUserId: string,
  payout: bigint | number,
): Promise<LedgerTransferResult> {
  const value = toBigIntAmount(payout);
  const [escrowId, winnerWalletId] = await Promise.all([
    getSystemWalletId(db, 'MATCH_ESCROW'),
    getUserWalletId(db, winnerUserId),
  ]);
  return executeLedgerTransfer(db, {
    idempotencyKey: IDEMPOTENCY_KEYS.matchReward(matchId, winnerUserId),
    entryType: 'MATCH_REWARD',
    referenceId: matchId,
    legs: [
      { accountId: escrowId, direction: 'DEBIT', amount: value },
      { accountId: winnerWalletId, direction: 'CREDIT', amount: value },
    ],
    metadata: { matchId, winnerUserId },
  });
}

export async function settleMatchBotWin(
  db: DbOrTx,
  matchId: string,
  amount: bigint | number,
): Promise<LedgerTransferResult> {
  const value = toBigIntAmount(amount);
  const [escrowId, feeId] = await Promise.all([
    getSystemWalletId(db, 'MATCH_ESCROW'),
    getSystemWalletId(db, 'SYSTEM_FEE'),
  ]);
  return executeLedgerTransfer(db, {
    idempotencyKey: IDEMPOTENCY_KEYS.matchBotWin(matchId),
    entryType: 'BOT_WIN_SWEEP',
    referenceId: matchId,
    legs: [
      { accountId: escrowId, direction: 'DEBIT', amount: value },
      { accountId: feeId, direction: 'CREDIT', amount: value },
    ],
    metadata: { matchId, winner: 'BOT' },
  });
}

export async function refundMatchEntry(
  db: DbOrTx,
  matchId: string,
  userId: string,
  amount: bigint | number,
): Promise<LedgerTransferResult> {
  const value = toBigIntAmount(amount);
  const [escrowId, userWalletId] = await Promise.all([
    getSystemWalletId(db, 'MATCH_ESCROW'),
    getUserWalletId(db, userId),
  ]);
  return executeLedgerTransfer(db, {
    idempotencyKey: IDEMPOTENCY_KEYS.matchRefund(matchId, userId),
    entryType: 'MATCH_REFUND',
    referenceId: matchId,
    legs: [
      { accountId: escrowId, direction: 'DEBIT', amount: value },
      { accountId: userWalletId, direction: 'CREDIT', amount: value },
    ],
    metadata: { matchId, userId },
  });
}

interface LedgerCursor {
  ts: string;
  id: string;
}

function encodeCursor(row: { createdAt: Date; id: string }): string {
  const payload: LedgerCursor = { ts: row.createdAt.toISOString(), id: row.id };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): LedgerCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<LedgerCursor>;
    if (
      typeof parsed.ts === 'string' &&
      !Number.isNaN(Date.parse(parsed.ts)) &&
      typeof parsed.id === 'string' &&
      UUID_REGEX.test(parsed.id)
    ) {
      return { ts: parsed.ts, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export async function getWalletLedgerPage(
  db: DbOrTx,
  userId: string,
  params: { cursor?: string | undefined; limit: number },
): Promise<{ balance: number; entries: SerializedLedgerEntry[]; nextCursor: string | null }> {
  const wallet = await getUserWallet(db, userId);
  const cursor = params.cursor ? decodeCursor(params.cursor) : null;
  if (params.cursor && !cursor) {
    throw new LedgerError('INVALID_IDEMPOTENCY_KEY', 'Malformed pagination cursor', 400);
  }

  const cursorDate = cursor ? new Date(cursor.ts) : null;
  const whereClause =
    cursor && cursorDate
      ? and(
          eq(ledgerEntries.accountId, wallet.id),
          or(
            lt(ledgerEntries.createdAt, cursorDate),
            and(eq(ledgerEntries.createdAt, cursorDate), lt(ledgerEntries.id, cursor.id)),
          ),
        )
      : eq(ledgerEntries.accountId, wallet.id);

  const rows = await db
    .select()
    .from(ledgerEntries)
    .where(whereClause)
    .orderBy(desc(ledgerEntries.createdAt), desc(ledgerEntries.id))
    .limit(params.limit + 1);

  const hasMore = rows.length > params.limit;
  const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    balance: toSafeCoinNumber(wallet.balance),
    entries: pageRows.map((row) => ({
      id: row.id,
      txGroupId: row.txGroupId,
      direction: row.direction,
      amount: toSafeCoinNumber(row.amount),
      balanceAfter: toSafeCoinNumber(row.balanceAfter),
      entryType: row.entryType,
      referenceId: row.referenceId,
      idempotencyKey: row.idempotencyKey,
      metadata: row.metadata,
      createdAt: row.createdAt.toISOString(),
    })),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow) : null,
  };
}
