import {
  ERROR_CODES,
  HistoryQuerySchema,
  LedgerQuerySchema,
  ProfileUpdateBodySchema,
  RATE_LIMITS,
} from '@ludo/shared';
import { desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { matchPlayers, matches, users } from '../db/schema.js';
import { checkFixedWindowRateLimit } from '../redis/rate-limit.js';
import { toPublicUser } from '../services/auth.js';
import { AppError } from '../services/errors.js';
import {
  claimDailyBonus,
  formatUtcDateYmd,
  getWalletLedgerPage,
  toSafeCoinNumber,
} from '../services/ledger.js';
import { createAuthGuards, type ServerDeps } from './deps.js';

export async function registerPlayerRoutes(app: FastifyInstance, deps: ServerDeps): Promise<void> {
  const { requireAuth } = createAuthGuards(deps);

  app.patch('/api/v1/profile', { preHandler: requireAuth }, async (req) => {
    const user = req.authUser!;
    const body = ProfileUpdateBodySchema.parse(req.body);
    if (body.displayName === undefined && body.avatarId === undefined) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'No profile fields provided', 400);
    }

    const updateValues: { displayName?: string; avatarId?: number; updatedAt: Date } = {
      updatedAt: new Date(),
    };
    if (body.displayName !== undefined) {
      updateValues.displayName = body.displayName;
    }
    if (body.avatarId !== undefined) {
      updateValues.avatarId = body.avatarId;
    }

    const [updated] = await deps.db
      .update(users)
      .set(updateValues)
      .where(eq(users.id, user.id))
      .returning();

    if (!updated) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'User not found', 404);
    }

    return { user: toPublicUser(updated) };
  });

  app.get('/api/v1/wallet/ledger', { preHandler: requireAuth }, async (req) => {
    const user = req.authUser!;
    const query = LedgerQuerySchema.parse(req.query);
    return getWalletLedgerPage(deps.db, user.id, {
      cursor: query.cursor,
      limit: query.limit,
    });
  });

  app.post('/api/v1/wallet/daily-bonus', { preHandler: requireAuth }, async (req) => {
    const rate = await checkFixedWindowRateLimit(
      deps.redis,
      'daily_bonus',
      req.ip,
      RATE_LIMITS.DAILY_BONUS_REQ_PER_MIN_IP,
      60_000,
    );
    if (!rate.allowed) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, 'Too many bonus requests', 429);
    }

    const user = req.authUser!;
    const utcDate = formatUtcDateYmd();
    const result = await claimDailyBonus(deps.db, user.id, utcDate);

    // Find the user wallet balance from the committed transfer balances.
    const creditEntry = result.entries.find((e) => e.direction === 'CREDIT');
    const newBalance = creditEntry ? toSafeCoinNumber(creditEntry.balanceAfter) : 0;

    return {
      claimed: !result.replayed,
      alreadyClaimed: result.replayed,
      utcDate,
      balance: newBalance,
      txGroupId: result.txGroupId,
    };
  });

  app.get('/api/v1/matches/history', { preHandler: requireAuth }, async (req) => {
    const user = req.authUser!;
    const query = HistoryQuerySchema.parse(req.query);

    const rows = await deps.db
      .select({
        matchId: matches.id,
        mode: matches.mode,
        roomCode: matches.roomCode,
        entryFee: matches.entryFee,
        prizePool: matches.prizePool,
        status: matches.status,
        winnerUserId: matches.winnerUserId,
        totalTurns: matches.totalTurns,
        startedAt: matches.startedAt,
        endedAt: matches.endedAt,
        seatIndex: matchPlayers.seatIndex,
        color: matchPlayers.color,
        finalRank: matchPlayers.finalRank,
        payoutAmount: matchPlayers.payoutAmount,
        forfeited: matchPlayers.forfeited,
        capturesMade: matchPlayers.capturesMade,
      })
      .from(matchPlayers)
      .innerJoin(matches, eq(matchPlayers.matchId, matches.id))
      .where(eq(matchPlayers.userId, user.id))
      .orderBy(desc(matches.startedAt))
      .limit(query.limit);

    return {
      matches: rows.map((row) => ({
        matchId: row.matchId,
        mode: row.mode,
        roomCode: row.roomCode,
        entryFee: toSafeCoinNumber(row.entryFee),
        prizePool: toSafeCoinNumber(row.prizePool),
        status: row.status,
        winnerUserId: row.winnerUserId,
        totalTurns: row.totalTurns,
        startedAt: row.startedAt.toISOString(),
        endedAt: row.endedAt?.toISOString() ?? null,
        seatIndex: row.seatIndex,
        color: row.color,
        finalRank: row.finalRank,
        payoutAmount: toSafeCoinNumber(row.payoutAmount),
        forfeited: row.forfeited,
        capturesMade: row.capturesMade,
      })),
    };
  });
}
