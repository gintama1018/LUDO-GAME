import { BanUserBodySchema, ERROR_CODES } from '@ludo/shared';
import { asc, desc, eq, gte, ilike, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  adminAuditLogs,
  authIdentities,
  matchEvents,
  matchPlayers,
  matches,
  users,
} from '../db/schema.js';
import { REDIS_TTLS, redisKeys } from '../redis/keys.js';
import { toPublicUser } from '../services/auth.js';
import { AppError } from '../services/errors.js';
import { toSafeCoinNumber } from '../services/ledger.js';
import { createAuthGuards, type ServerDeps } from './deps.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IdParamSchema = z.object({
  id: z.string().regex(UUID_REGEX, 'Must be a valid UUID'),
});

const SearchQuerySchema = z.object({
  q: z.string().trim().max(128).default(''),
});

function escapeLikePattern(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

export async function registerAdminRoutes(app: FastifyInstance, deps: ServerDeps): Promise<void> {
  const { requireAdmin } = createAuthGuards(deps);

  app.get('/api/v1/admin/overview', { preHandler: requireAdmin }, async () => {
    const startOfUtcDay = new Date();
    startOfUtcDay.setUTCHours(0, 0, 0, 0);

    const [[activeMatchCount], [todayUserCount], liveStats] = await Promise.all([
      deps.db
        .select({ count: sql<string>`COUNT(*)::text` })
        .from(matches)
        .where(eq(matches.status, 'ACTIVE')),
      deps.db
        .select({ count: sql<string>`COUNT(*)::text` })
        .from(users)
        .where(gte(users.createdAt, startOfUtcDay)),
      deps.realtime ? deps.realtime.getOverviewStats() : Promise.resolve(null),
    ]);

    return {
      onlineSockets: liveStats?.onlineSockets ?? 0,
      activeMatches: liveStats?.activeMatches ?? Number(activeMatchCount?.count ?? '0'),
      queuedPlayers: liveStats?.queuedPlayers ?? 0,
      totalUsersToday: Number(todayUserCount?.count ?? '0'),
    };
  });

  app.get('/api/v1/admin/users', { preHandler: requireAdmin }, async (req) => {
    const { q } = SearchQuerySchema.parse(req.query);

    if (q.length === 0) {
      const rows = await deps.db
        .select()
        .from(users)
        .orderBy(desc(users.createdAt))
        .limit(50);
      return { users: rows.map(toPublicUser) };
    }

    const pattern = `%${escapeLikePattern(q)}%`;
    const isUuid = UUID_REGEX.test(q);

    const matchedUsers = await deps.db
      .select({
        user: users,
      })
      .from(users)
      .leftJoin(authIdentities, eq(authIdentities.userId, users.id))
      .where(
        isUuid
          ? eq(users.id, q)
          : or(
              ilike(users.displayName, pattern),
              ilike(authIdentities.email, pattern),
              ilike(authIdentities.phone, pattern),
            ),
      )
      .orderBy(desc(users.createdAt))
      .limit(50);

    const seen = new Set<string>();
    const uniqueUsers = [];
    for (const row of matchedUsers) {
      if (!seen.has(row.user.id)) {
        seen.add(row.user.id);
        uniqueUsers.push(toPublicUser(row.user));
      }
    }

    return { users: uniqueUsers };
  });

  app.post('/api/v1/admin/users/:id/ban', { preHandler: requireAdmin }, async (req) => {
    const adminUser = req.authUser!;
    const params = IdParamSchema.parse(req.params);
    const body = BanUserBodySchema.parse(req.body);

    const updated = await deps.db.transaction(async (tx) => {
      const [user] = await tx
        .update(users)
        .set({
          status: body.banned ? 'BANNED' : 'ACTIVE',
          banReason: body.banned ? body.reason : null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, params.id))
        .returning();

      if (!user) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Target user not found', 404);
      }

      await tx.insert(adminAuditLogs).values({
        adminUserId: adminUser.id,
        action: body.banned ? 'BAN_USER' : 'UNBAN_USER',
        targetUserId: params.id,
        details: {
          reason: body.reason,
          adminEmail: req.authEmail ?? null,
        },
      });

      return user;
    });

    if (body.banned) {
      await deps.redis.setEx(redisKeys.bannedUser(params.id), '1', REDIS_TTLS.BANNED_USER_SEC);
      if (deps.realtime) {
        await deps.realtime.disconnectBannedUser(params.id, 'Account suspended');
      } else {
        await deps.redis.del(redisKeys.userSocket(params.id));
      }
    } else {
      await deps.redis.del(redisKeys.bannedUser(params.id));
    }

    return { user: toPublicUser(updated) };
  });

  app.get('/api/v1/admin/matches/:id', { preHandler: requireAdmin }, async (req) => {
    const params = IdParamSchema.parse(req.params);

    const [match] = await deps.db
      .select()
      .from(matches)
      .where(eq(matches.id, params.id))
      .limit(1);

    if (!match) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'Match not found', 404);
    }

    const [players, [events]] = await Promise.all([
      deps.db
        .select()
        .from(matchPlayers)
        .where(eq(matchPlayers.matchId, match.id))
        .orderBy(asc(matchPlayers.seatIndex)),
      deps.db
        .select()
        .from(matchEvents)
        .where(eq(matchEvents.matchId, match.id))
        .limit(1),
    ]);

    return {
      match: {
        id: match.id,
        mode: match.mode,
        roomCode: match.roomCode,
        entryFee: toSafeCoinNumber(match.entryFee),
        prizePool: toSafeCoinNumber(match.prizePool),
        status: match.status,
        winnerUserId: match.winnerUserId,
        totalTurns: match.totalTurns,
        startedAt: match.startedAt.toISOString(),
        endedAt: match.endedAt?.toISOString() ?? null,
      },
      players: players.map((p) => ({
        seatIndex: p.seatIndex,
        userId: p.userId,
        isBot: p.isBot,
        displayName: p.displayName,
        color: p.color,
        finalRank: p.finalRank,
        payoutAmount: toSafeCoinNumber(p.payoutAmount),
        forfeited: p.forfeited,
        capturesMade: p.capturesMade,
      })),
      events: events?.eventsJson ?? [],
    };
  });
}
