import {
  computeFinalRankings,
  type MatchState,
} from '@ludo/engine';
import type { MatchEndedEvent, MatchRankingEntry } from '@ludo/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import {
  matchEvents,
  matchPlayers,
  matches,
  users,
  walletAccounts,
} from '../db/schema.js';
import type { RedisCommandClient } from '../redis/client.js';
import { redisKeys } from '../redis/keys.js';
import {
  settleMatchBotWin,
  settleMatchHumanWin,
  toSafeCoinNumber,
} from '../services/ledger.js';

export interface SettlementDeps {
  readonly db: AppDatabase;
  readonly redis: RedisCommandClient;
  readonly emitToUser: (userId: string, event: 'match:ended', payload: MatchEndedEvent) => Promise<void>;
}

export interface SettlementResult {
  readonly alreadySettled: boolean;
  readonly winnerUserId: string | null;
  readonly prizePool: bigint;
}

export async function settleCompletedMatch(
  deps: SettlementDeps,
  state: MatchState,
): Promise<SettlementResult> {
  if (state.phase !== 'COMPLETED' || state.winnerSeat === null) {
    throw new Error(`Cannot settle match ${state.matchId} in phase ${state.phase}`);
  }

  const rawEvents = await deps.redis.lrange(redisKeys.matchEvents(state.matchId), 0, -1);
  const parsedEvents: unknown[] = [];
  for (const raw of rawEvents) {
    try {
      parsedEvents.push(JSON.parse(raw) as unknown);
    } catch {
      parsedEvents.push({ raw });
    }
  }

  const rankings = computeFinalRankings(state.players, state.winnerSeat);
  const winnerRanked = rankings[0];
  if (!winnerRanked) {
    throw new Error(`No winner ranking computed for match ${state.matchId}`);
  }

  const txOutcome = await deps.db.transaction(async (tx) => {
    const [lockedMatch] = await tx
      .select()
      .from(matches)
      .where(eq(matches.id, state.matchId))
      .for('update');

    if (!lockedMatch || lockedMatch.status !== 'ACTIVE') {
      return {
        alreadySettled: true as const,
        winnerUserId: lockedMatch?.winnerUserId ?? null,
        prizePool: lockedMatch?.prizePool ?? 0n,
        rankings: [] as MatchRankingEntry[],
        balancesByUser: new Map<string, number>(),
      };
    }

    const prizePool = lockedMatch.prizePool;
    const winnerIsHuman = !winnerRanked.isBot && winnerRanked.userId !== null;
    const winnerUserId = winnerIsHuman ? winnerRanked.userId : null;

    if (prizePool > 0n) {
      if (winnerUserId) {
        await settleMatchHumanWin(tx, state.matchId, winnerUserId, prizePool);
      } else {
        await settleMatchBotWin(tx, state.matchId, prizePool);
      }
    }

    await tx
      .update(matches)
      .set({
        status: 'COMPLETED',
        winnerUserId,
        totalTurns: state.turnNumber,
        endedAt: new Date(),
      })
      .where(eq(matches.id, state.matchId));

    const rankingEntries: MatchRankingEntry[] = [];
    const humanUserIds: string[] = [];

    for (const ranked of rankings) {
      const playerState = state.players.find((p) => p.seatIndex === ranked.seatIndex);
      const payout = ranked.rank === 1 && winnerUserId ? prizePool : 0n;

      await tx
        .update(matchPlayers)
        .set({
          finalRank: ranked.rank,
          payoutAmount: payout,
          forfeited: ranked.forfeited,
          capturesMade: ranked.capturesMade,
        })
        .where(
          and(
            eq(matchPlayers.matchId, state.matchId),
            eq(matchPlayers.seatIndex, ranked.seatIndex),
          ),
        );

      if (!ranked.isBot && ranked.userId) {
        humanUserIds.push(ranked.userId);
        const wonIncrement = ranked.userId === winnerUserId ? 1 : 0;
        await tx
          .update(users)
          .set({
            gamesPlayed: sql`${users.gamesPlayed} + 1`,
            gamesWon: sql`${users.gamesWon} + ${wonIncrement}`,
            updatedAt: new Date(),
          })
          .where(eq(users.id, ranked.userId));
      }

      rankingEntries.push({
        seat: ranked.seatIndex,
        userId: ranked.userId,
        isBot: ranked.isBot,
        displayName: playerState?.displayName ?? (ranked.isBot ? 'Bot' : 'Player'),
        rank: ranked.rank,
        payout: toSafeCoinNumber(payout),
        forfeited: ranked.forfeited,
        capturesMade: ranked.capturesMade,
        sixesRolled: ranked.sixesRolled,
      });
    }

    await tx
      .insert(matchEvents)
      .values({
        matchId: state.matchId,
        eventsJson: parsedEvents,
      })
      .onConflictDoNothing();

    const balancesByUser = new Map<string, number>();
    if (humanUserIds.length > 0) {
      const wallets = await tx
        .select({
          userId: walletAccounts.userId,
          balance: walletAccounts.balance,
        })
        .from(walletAccounts)
        .where(
          and(
            inArray(walletAccounts.userId, humanUserIds),
            eq(walletAccounts.accountType, 'USER_COINS'),
          ),
        );
      for (const wallet of wallets) {
        if (wallet.userId) {
          balancesByUser.set(wallet.userId, toSafeCoinNumber(wallet.balance));
        }
      }
    }

    return {
      alreadySettled: false as const,
      winnerUserId,
      prizePool,
      rankings: rankingEntries,
      balancesByUser,
    };
  });

  if (txOutcome.alreadySettled) {
    return {
      alreadySettled: true,
      winnerUserId: txOutcome.winnerUserId,
      prizePool: txOutcome.prizePool,
    };
  }

  // Release active_match pointers & active set after DB settlement commits.
  await deps.redis.srem(redisKeys.activeMatchesSet(), state.matchId);
  for (const player of state.players) {
    if (!player.isBot && player.userId) {
      const activeKey = redisKeys.userActiveMatch(player.userId);
      const currentActive = await deps.redis.get(activeKey);
      if (currentActive === state.matchId) {
        await deps.redis.del(activeKey);
      }

      const payload: MatchEndedEvent = {
        matchId: state.matchId,
        winnerSeat: state.winnerSeat,
        rankings: txOutcome.rankings,
        newWalletBalance: txOutcome.balancesByUser.get(player.userId) ?? 0,
      };
      await deps.emitToUser(player.userId, 'match:ended', payload);
    }
  }

  return {
    alreadySettled: false,
    winnerUserId: txOutcome.winnerUserId,
    prizePool: txOutcome.prizePool,
  };
}
