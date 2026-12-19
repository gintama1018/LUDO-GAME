import { randomUUID } from 'node:crypto';
import { eq, isNull, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ledgerEntries, users, walletAccounts } from '../src/db/schema.js';
import { seedSystemWallets } from '../src/db/seed.js';
import { LedgerError } from '../src/services/errors.js';
import {
  claimDailyBonus,
  creditSignupBonus,
  debitMatchEntry,
  executeLedgerTransfer,
  getSystemBalanceSum,
  getUserWallet,
  getWalletLedgerPage,
  refundMatchEntry,
  settleMatchBotWin,
  settleMatchHumanWin,
} from '../src/services/ledger.js';
import { createTestDb, type TestDbHandle } from './helpers.js';

async function createUserWithWallet(db: TestDbHandle['db'], name: string): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ displayName: name, avatarId: 1 })
    .returning();
  if (!user) throw new Error('Failed to create user');
  await db.insert(walletAccounts).values({
    userId: user.id,
    accountType: 'USER_COINS',
    balance: 0n,
  });
  return user.id;
}

async function getSystemBalance(
  db: TestDbHandle['db'],
  accountType: 'MATCH_ESCROW' | 'SYSTEM_BONUS' | 'SYSTEM_FEE',
): Promise<bigint> {
  const rows = await db
    .select({ balance: walletAccounts.balance })
    .from(walletAccounts)
    .where(sql`${walletAccounts.accountType} = ${accountType} AND ${walletAccounts.userId} IS NULL`);
  return rows[0]?.balance ?? 0n;
}

describe('Ledger & PostgreSQL schema invariants', () => {
  let handle: TestDbHandle;

  beforeEach(async () => {
    handle = await createTestDb();
  });

  afterEach(async () => {
    await handle.close();
  });

  it('enforces idempotent system wallet seeding and partial unique index', async () => {
    await seedSystemWallets(handle.db);
    const systemRows = await handle.db
      .select()
      .from(walletAccounts)
      .where(isNull(walletAccounts.userId));
    expect(systemRows.map((r) => r.accountType).sort()).toEqual([
      'MATCH_ESCROW',
      'SYSTEM_BONUS',
      'SYSTEM_FEE',
    ]);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);

    // Direct duplicate insert must be rejected by wallet_system_account_type_uidx.
    await expect(
      handle.pg.query(
        `INSERT INTO wallet_accounts (user_id, account_type, balance) VALUES (NULL, 'SYSTEM_BONUS', 0)`,
      ),
    ).rejects.toThrow();
  });

  it('allows negative balance ONLY for SYSTEM_BONUS on wallet_accounts and ledger_entries', async () => {
    const u1 = await createUserWithWallet(handle.db, 'Sonu');
    const u1Wallet = await getUserWallet(handle.db, u1);

    // USER_COINS cannot go negative at DB CHECK level.
    await expect(
      handle.pg.query(`UPDATE wallet_accounts SET balance = -1 WHERE id = $1`, [u1Wallet.id]),
    ).rejects.toThrow();

    // SYSTEM_BONUS CAN go negative.
    await expect(
      handle.pg.query(
        `UPDATE wallet_accounts SET balance = -500 WHERE user_id IS NULL AND account_type = 'SYSTEM_BONUS'`,
      ),
    ).resolves.toBeDefined();

    // Trigger forbids negative balance_after on USER_COINS ledger_entries.
    await expect(
      handle.pg.query(
        `INSERT INTO ledger_entries
          (tx_group_id, account_id, direction, amount, balance_after, entry_type, idempotency_key)
         VALUES ($1, $2, 'DEBIT', 10, -10, 'MATCH_ENTRY', 'neg-test-user')`,
        [randomUUID(), u1Wallet.id],
      ),
    ).rejects.toThrow(/SYSTEM_BONUS/);

    // Trigger forbids updating committed ledger rows.
    await creditSignupBonus(handle.db, u1);
    const [entry] = await handle.db.select().from(ledgerEntries).limit(1);
    await expect(
      handle.pg.query(`UPDATE ledger_entries SET amount = 999 WHERE id = $1`, [entry!.id]),
    ).rejects.toThrow(/immutable/);
  });

  it('rejects unbalanced transfers, invalid amounts, and empty idempotency keys before SQL', async () => {
    const u1 = await createUserWithWallet(handle.db, 'Player1');
    const u1Wallet = await getUserWallet(handle.db, u1);
    const [bonus] = await handle.db
      .select()
      .from(walletAccounts)
      .where(sql`${walletAccounts.accountType} = 'SYSTEM_BONUS' AND ${walletAccounts.userId} IS NULL`);

    await expect(
      executeLedgerTransfer(handle.db, {
        idempotencyKey: 'unbalanced-1',
        entryType: 'SIGNUP_BONUS',
        legs: [
          { accountId: bonus!.id, direction: 'DEBIT', amount: 500n },
          { accountId: u1Wallet.id, direction: 'CREDIT', amount: 400n },
        ],
      }),
    ).rejects.toMatchObject({ code: 'UNBALANCED_TRANSFER' });

    await expect(
      executeLedgerTransfer(handle.db, {
        idempotencyKey: 'zero-amt',
        entryType: 'SIGNUP_BONUS',
        legs: [
          { accountId: bonus!.id, direction: 'DEBIT', amount: 0n },
          { accountId: u1Wallet.id, direction: 'CREDIT', amount: 0n },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });

    await expect(
      executeLedgerTransfer(handle.db, {
        idempotencyKey: '   ',
        entryType: 'SIGNUP_BONUS',
        legs: [
          { accountId: bonus!.id, direction: 'DEBIT', amount: 10n },
          { accountId: u1Wallet.id, direction: 'CREDIT', amount: 10n },
        ],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IDEMPOTENCY_KEY' });
  });

  it('maintains SUM(wallet_accounts.balance) === 0 across full match, bot-win, refund & retries', async () => {
    const u1 = await createUserWithWallet(handle.db, 'Sonu');
    const u2 = await createUserWithWallet(handle.db, 'Ananya');

    // 1. Signup bonus + idempotent retry
    const s1 = await creditSignupBonus(handle.db, u1);
    const s1Retry = await creditSignupBonus(handle.db, u1);
    expect(s1.replayed).toBe(false);
    expect(s1Retry.replayed).toBe(true);
    expect(s1Retry.txGroupId).toBe(s1.txGroupId);
    await creditSignupBonus(handle.db, u2);
    expect((await getUserWallet(handle.db, u1)).balance).toBe(500n);
    expect(await getSystemBalance(handle.db, 'SYSTEM_BONUS')).toBe(-1000n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);

    // 2. Daily bonus + same-day retry + next day claim
    const d1 = await claimDailyBonus(handle.db, u1, '2026-12-19');
    const d1Retry = await claimDailyBonus(handle.db, u1, '2026-12-19');
    expect(d1.replayed).toBe(false);
    expect(d1Retry.replayed).toBe(true);
    expect(d1Retry.txGroupId).toBe(d1.txGroupId);
    expect((await getUserWallet(handle.db, u1)).balance).toBe(600n);

    const d2 = await claimDailyBonus(handle.db, u1, '2026-12-20');
    expect(d2.replayed).toBe(false);
    expect((await getUserWallet(handle.db, u1)).balance).toBe(700n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);

    // 3. Human-vs-human match entry + settlement + retries
    const match1 = randomUUID();
    const e1 = await debitMatchEntry(handle.db, match1, u1, 100);
    const e1Retry = await debitMatchEntry(handle.db, match1, u1, 100);
    expect(e1Retry.replayed).toBe(true);
    expect(e1Retry.txGroupId).toBe(e1.txGroupId);
    await debitMatchEntry(handle.db, match1, u2, 100);
    expect(await getSystemBalance(handle.db, 'MATCH_ESCROW')).toBe(200n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);

    const w1 = await settleMatchHumanWin(handle.db, match1, u1, 200);
    const w1Retry = await settleMatchHumanWin(handle.db, match1, u1, 200);
    expect(w1Retry.replayed).toBe(true);
    expect(w1Retry.txGroupId).toBe(w1.txGroupId);
    expect((await getUserWallet(handle.db, u1)).balance).toBe(800n);
    expect((await getUserWallet(handle.db, u2)).balance).toBe(400n);
    expect(await getSystemBalance(handle.db, 'MATCH_ESCROW')).toBe(0n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);

    // 4. Bot win sweeps MATCH_ESCROW -> SYSTEM_FEE with key match_bot_win:{matchId}
    const match2 = randomUUID();
    await debitMatchEntry(handle.db, match2, u2, 100);
    const botWin = await settleMatchBotWin(handle.db, match2, 100);
    const botWinRetry = await settleMatchBotWin(handle.db, match2, 100);
    expect(botWin.replayed).toBe(false);
    expect(botWinRetry.replayed).toBe(true);
    expect(botWinRetry.txGroupId).toBe(botWin.txGroupId);
    expect(botWin.entries[0]?.idempotencyKey).toBe(`match_bot_win:${match2}:leg:0`);
    expect(await getSystemBalance(handle.db, 'MATCH_ESCROW')).toBe(0n);
    expect(await getSystemBalance(handle.db, 'SYSTEM_FEE')).toBe(100n);
    expect((await getUserWallet(handle.db, u2)).balance).toBe(300n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);

    // 5. Refund match entry + retry
    const match3 = randomUUID();
    await debitMatchEntry(handle.db, match3, u1, 250);
    const ref = await refundMatchEntry(handle.db, match3, u1, 250);
    const refRetry = await refundMatchEntry(handle.db, match3, u1, 250);
    expect(ref.replayed).toBe(false);
    expect(refRetry.replayed).toBe(true);
    expect(refRetry.txGroupId).toBe(ref.txGroupId);
    expect((await getUserWallet(handle.db, u1)).balance).toBe(800n);
    expect(await getSystemBalance(handle.db, 'MATCH_ESCROW')).toBe(0n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);
  });

  it('blocks insufficient balance debits and protects against concurrent double-spend', async () => {
    const u1 = await createUserWithWallet(handle.db, 'DoubleSpender');
    await creditSignupBonus(handle.db, u1); // 500 coins

    // Single overdraft rejected cleanly.
    await expect(debitMatchEntry(handle.db, randomUUID(), u1, 600)).rejects.toBeInstanceOf(
      LedgerError,
    );
    expect((await getUserWallet(handle.db, u1)).balance).toBe(500n);

    // Two concurrent 400-coin debits: only 1 may succeed!
    const results = await Promise.allSettled([
      debitMatchEntry(handle.db, randomUUID(), u1, 400),
      debitMatchEntry(handle.db, randomUUID(), u1, 400),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'INSUFFICIENT_COINS',
    });
    expect((await getUserWallet(handle.db, u1)).balance).toBe(100n);
    expect(await getSystemBalance(handle.db, 'MATCH_ESCROW')).toBe(400n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);
  });

  it('handles opposing wallet transfers in sorted lock order without deadlocks', async () => {
    const uA = await createUserWithWallet(handle.db, 'Alpha');
    const uB = await createUserWithWallet(handle.db, 'Beta');
    await creditSignupBonus(handle.db, uA);
    await creditSignupBonus(handle.db, uB);
    const wA = await getUserWallet(handle.db, uA);
    const wB = await getUserWallet(handle.db, uB);

    await Promise.all([
      executeLedgerTransfer(handle.db, {
        idempotencyKey: 'swap-a-to-b',
        entryType: 'ADMIN_ADJUST',
        legs: [
          { accountId: wA.id, direction: 'DEBIT', amount: 100n },
          { accountId: wB.id, direction: 'CREDIT', amount: 100n },
        ],
      }),
      executeLedgerTransfer(handle.db, {
        idempotencyKey: 'swap-b-to-a',
        entryType: 'ADMIN_ADJUST',
        legs: [
          { accountId: wB.id, direction: 'DEBIT', amount: 60n },
          { accountId: wA.id, direction: 'CREDIT', amount: 60n },
        ],
      }),
    ]);

    expect((await getUserWallet(handle.db, uA)).balance).toBe(460n);
    expect((await getUserWallet(handle.db, uB)).balance).toBe(540n);
    expect(await getSystemBalanceSum(handle.db)).toBe(0n);
  });

  it('paginates wallet ledger entries cleanly with keyset cursors', async () => {
    const u1 = await createUserWithWallet(handle.db, 'Paginator');
    await creditSignupBonus(handle.db, u1);
    await claimDailyBonus(handle.db, u1, '2026-12-17');
    await claimDailyBonus(handle.db, u1, '2026-12-18');
    await claimDailyBonus(handle.db, u1, '2026-12-19');

    const p1 = await getWalletLedgerPage(handle.db, u1, { limit: 2 });
    expect(p1.balance).toBe(800);
    expect(p1.entries).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();

    const p2 = await getWalletLedgerPage(handle.db, u1, { cursor: p1.nextCursor!, limit: 2 });
    expect(p2.entries).toHaveLength(2);
    expect(p2.nextCursor).toBeNull();

    const allIds = [...p1.entries, ...p2.entries].map((e) => e.id);
    expect(new Set(allIds).size).toBe(4);

    // Ensure every returned row belongs strictly to the user's wallet.
    const userWallet = await getUserWallet(handle.db, u1);
    const dbRows = await handle.db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.accountId, userWallet.id));
    expect(dbRows).toHaveLength(4);
  });
});
