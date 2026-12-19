import { CreateRoomBodySchema, ERROR_CODES, RATE_LIMITS, RoomCodeSchema } from '@ludo/shared';
import type { FastifyInstance } from 'fastify';
import { redisKeys } from '../redis/keys.js';
import { checkFixedWindowRateLimit } from '../redis/rate-limit.js';
import { AppError } from '../services/errors.js';
import { createAuthGuards, type ServerDeps } from './deps.js';

const MAX_ROOM_MISSES_PER_MIN = 10;

export async function registerRoomRoutes(app: FastifyInstance, deps: ServerDeps): Promise<void> {
  const { requireAuth } = createAuthGuards(deps);

  app.post('/api/v1/rooms/create', { preHandler: requireAuth }, async (req, reply) => {
    if (!deps.rooms) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Private rooms service unavailable', 503);
    }

    const user = req.authUser!;
    const rate = await checkFixedWindowRateLimit(
      deps.redis,
      'room_create',
      user.id,
      RATE_LIMITS.ROOM_CREATE_PER_MIN,
      60_000,
    );
    if (!rate.allowed) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, 'Too many rooms created; try again shortly', 429);
    }

    const body = CreateRoomBodySchema.parse(req.body);
    const created = await deps.rooms.createRoom(
      {
        userId: user.id,
        displayName: user.displayName,
        avatarId: user.avatarId,
      },
      { maxPlayers: body.maxPlayers, entryFee: body.entryFee },
    );

    return reply.status(201).send(created);
  });

  app.get('/api/v1/rooms/:code', { preHandler: requireAuth }, async (req) => {
    if (!deps.rooms) {
      throw new AppError(ERROR_CODES.INTERNAL_ERROR, 'Private rooms service unavailable', 503);
    }

    const priorMisses = Number((await deps.redis.get(redisKeys.rateLimit('room_miss', req.ip))) ?? '0');
    if (priorMisses >= MAX_ROOM_MISSES_PER_MIN) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, 'Too many failed room lookups', 429);
    }

    const { code } = req.params as { code: string };
    const parsedCode = RoomCodeSchema.safeParse(code);
    if (!parsedCode.success) {
      const rate = await checkFixedWindowRateLimit(
        deps.redis,
        'room_miss',
        req.ip,
        MAX_ROOM_MISSES_PER_MIN,
        60_000,
      );
      if (!rate.allowed) {
        throw new AppError(ERROR_CODES.RATE_LIMITED, 'Too many failed room lookups', 429);
      }
      throw new AppError(ERROR_CODES.ROOM_NOT_FOUND, 'Room not found or expired', 404);
    }

    const room = await deps.rooms.getRoom(parsedCode.data);
    if (!room) {
      const rate = await checkFixedWindowRateLimit(
        deps.redis,
        'room_miss',
        req.ip,
        MAX_ROOM_MISSES_PER_MIN,
        60_000,
      );
      if (!rate.allowed) {
        throw new AppError(ERROR_CODES.RATE_LIMITED, 'Too many failed room lookups', 429);
      }
      throw new AppError(ERROR_CODES.ROOM_NOT_FOUND, 'Room not found or expired', 404);
    }

    return { room };
  });
}
