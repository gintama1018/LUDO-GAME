import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    displayName: varchar('display_name', { length: 32 }).notNull(),
    avatarId: smallint('avatar_id').notNull().default(1),
    role: varchar('role', { length: 16 }).notNull().default('PLAYER'),
    status: varchar('status', { length: 16 }).notNull().default('ACTIVE'),
    banReason: text('ban_reason'),
    gamesPlayed: integer('games_played').notNull().default(0),
    gamesWon: integer('games_won').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('users_role_check', sql`${table.role} IN ('PLAYER', 'ADMIN')`),
    check('users_status_check', sql`${table.status} IN ('ACTIVE', 'BANNED')`),
  ],
);

export const authIdentities = pgTable(
  'auth_identities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 16 }).notNull(),
    providerUid: varchar('provider_uid', { length: 128 }).notNull(),
    email: varchar('email', { length: 255 }),
    phone: varchar('phone', { length: 20 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('auth_identities_provider_uid_unique').on(table.provider, table.providerUid),
    check('auth_identities_provider_check', sql`${table.provider} IN ('GOOGLE', 'PHONE_OTP', 'DEV')`),
    index('idx_auth_identities_user').on(table.userId),
  ],
);

export const walletAccounts = pgTable(
  'wallet_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountType: varchar('account_type', { length: 24 }).notNull(),
    balance: bigint('balance', { mode: 'bigint' }).notNull().default(0n),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'wallet_accounts_type_check',
      sql`${table.accountType} IN ('USER_COINS', 'MATCH_ESCROW', 'SYSTEM_BONUS', 'SYSTEM_FEE')`,
    ),
    // Contra-account invariant: only SYSTEM_BONUS may go negative so SUM(balance) === 0 always.
    check(
      'wallet_accounts_balance_check',
      sql`${table.accountType} = 'SYSTEM_BONUS' OR ${table.balance} >= 0`,
    ),
    uniqueIndex('wallet_system_account_type_uidx')
      .on(table.accountType)
      .where(sql`${table.userId} IS NULL`),
  ],
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    txGroupId: uuid('tx_group_id').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => walletAccounts.id),
    direction: varchar('direction', { length: 8 }).notNull(),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    balanceAfter: bigint('balance_after', { mode: 'bigint' }).notNull(),
    entryType: varchar('entry_type', { length: 32 }).notNull(),
    referenceId: uuid('reference_id'),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull().unique(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('ledger_entries_direction_check', sql`${table.direction} IN ('DEBIT', 'CREDIT')`),
    check('ledger_entries_amount_check', sql`${table.amount} > 0`),
    check(
      'ledger_entries_entry_type_check',
      sql`${table.entryType} IN ('SIGNUP_BONUS', 'DAILY_BONUS', 'MATCH_ENTRY', 'MATCH_REWARD', 'MATCH_REFUND', 'STORE_PURCHASE', 'ADMIN_ADJUST', 'BOT_WIN_SWEEP', 'BOT_STAKE')`,
    ),
    index('idx_ledger_account_created').on(table.accountId, table.createdAt.desc()),
    index('idx_ledger_reference').on(table.referenceId),
    index('idx_ledger_tx_group').on(table.txGroupId),
  ],
);

export const matches = pgTable(
  'matches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    mode: varchar('mode', { length: 16 }).notNull(),
    roomCode: varchar('room_code', { length: 8 }),
    entryFee: bigint('entry_fee', { mode: 'bigint' }).notNull().default(0n),
    prizePool: bigint('prize_pool', { mode: 'bigint' }).notNull().default(0n),
    status: varchar('status', { length: 16 }).notNull(),
    winnerUserId: uuid('winner_user_id').references(() => users.id),
    totalTurns: integer('total_turns').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    check('matches_mode_check', sql`${table.mode} IN ('QUICK_2P', 'QUICK_4P', 'PRIVATE')`),
    check('matches_entry_fee_check', sql`${table.entryFee} >= 0`),
    check('matches_prize_pool_check', sql`${table.prizePool} >= 0`),
    check('matches_status_check', sql`${table.status} IN ('ACTIVE', 'COMPLETED', 'CANCELLED')`),
    index('idx_matches_status_started').on(table.status, table.startedAt.desc()),
  ],
);

export const matchPlayers = pgTable(
  'match_players',
  {
    matchId: uuid('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    seatIndex: smallint('seat_index').notNull(),
    userId: uuid('user_id').references(() => users.id),
    isBot: boolean('is_bot').notNull().default(false),
    displayName: varchar('display_name', { length: 32 }).notNull(),
    color: varchar('color', { length: 8 }).notNull(),
    finalRank: smallint('final_rank'),
    payoutAmount: bigint('payout_amount', { mode: 'bigint' }).notNull().default(0n),
    forfeited: boolean('forfeited').notNull().default(false),
    capturesMade: smallint('captures_made').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.matchId, table.seatIndex] }),
    check('match_players_seat_check', sql`${table.seatIndex} BETWEEN 0 AND 3`),
    check('match_players_color_check', sql`${table.color} IN ('RED', 'GREEN', 'YELLOW', 'BLUE')`),
    check('match_players_rank_check', sql`${table.finalRank} IS NULL OR ${table.finalRank} BETWEEN 1 AND 4`),
    index('idx_match_players_user').on(table.userId, table.matchId),
  ],
);

export const matchEvents = pgTable('match_events', {
  matchId: uuid('match_id')
    .primaryKey()
    .references(() => matches.id, { onDelete: 'cascade' }),
  eventsJson: jsonb('events_json').$type<unknown[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const adminAuditLogs = pgTable('admin_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  adminUserId: uuid('admin_user_id')
    .notNull()
    .references(() => users.id),
  action: varchar('action', { length: 32 }).notNull(),
  targetUserId: uuid('target_user_id').references(() => users.id),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type UserRow = typeof users.$inferSelect;
export type AuthIdentityRow = typeof authIdentities.$inferSelect;
export type WalletAccountRow = typeof walletAccounts.$inferSelect;
export type LedgerEntryRow = typeof ledgerEntries.$inferSelect;
export type MatchRow = typeof matches.$inferSelect;
export type MatchPlayerRow = typeof matchPlayers.$inferSelect;
export type MatchEventRow = typeof matchEvents.$inferSelect;
export type AdminAuditLogRow = typeof adminAuditLogs.$inferSelect;
