import type { Server as HttpServer } from 'node:http';
import {
  ERROR_CODES,
  MatchForfeitPayloadSchema,
  MatchMovePayloadSchema,
  MatchRollPayloadSchema,
  MatchSyncPayloadSchema,
  QueueJoinPayloadSchema,
  QueueLeavePayloadSchema,
  RATE_LIMITS,
  RoomJoinPayloadSchema,
  RoomLeavePayloadSchema,
  RoomStartPayloadSchema,
  type ClientToServerEvents,
  type ErrorCode,
  type ServerToClientEvents,
  type SocketData,
} from '@ludo/shared';
import { eq } from 'drizzle-orm';
import { Server } from 'socket.io';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/client.js';
import { users } from '../db/schema.js';
import { matchesEdgeSecret } from '../lib/edge.js';
import type { RedisCommandClient } from '../redis/client.js';
import { REDIS_TTLS, redisKeys } from '../redis/keys.js';
import { checkFixedWindowRateLimit, checkWsEventRateLimit } from '../redis/rate-limit.js';
import { verifySocketToken } from '../services/auth.js';
import { MatchManager } from './matchManager.js';
import { MatchmakingService } from './matchmaking.js';
import { PrivateRoomService } from './rooms.js';
import {
  DEFAULT_REALTIME_TIMING,
  type RealtimeAdminStats,
  type RealtimeService,
  type RealtimeTimingConfig,
  type TypedIoServer,
  type TypedSocket,
} from './types.js';

export interface FullRealtimeService extends RealtimeService {
  readonly matchManager: MatchManager;
  readonly matchmaking: MatchmakingService;
  readonly rooms: PrivateRoomService;
}

export interface CreateRealtimeDeps {
  readonly httpServer: HttpServer;
  readonly config: AppConfig;
  readonly db: AppDatabase;
  readonly redis: RedisCommandClient;
  readonly timing?: Partial<RealtimeTimingConfig> | undefined;
  readonly logError?: ((err: unknown, message: string) => void) | undefined;
}

function resolveHandshakeIp(headers: Record<string, string | string[] | undefined>, fallback: string): string {
  const cfIp = headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim().length > 0) return cfIp.trim();
  const xff = headers['x-forwarded-for'];
  const rawXff = Array.isArray(xff) ? xff[0] : xff;
  if (typeof rawXff === 'string' && rawXff.trim().length > 0) {
    const first = rawXff.split(',')[0]?.trim();
    if (first) return first;
  }
  return fallback || 'unknown';
}

export function createRealtimeService(deps: CreateRealtimeDeps): FullRealtimeService {
  const timing: RealtimeTimingConfig = {
    ...DEFAULT_REALTIME_TIMING,
    ...(deps.timing ?? {}),
  };
  const logError = deps.logError ?? ((err, msg) => console.error(msg, err));
  const allowedOrigins = new Set(deps.config.corsOrigins);
  const activeCountByIp = new Map<string, number>();

  const decrementIp = (ip: string): void => {
    const current = activeCountByIp.get(ip) ?? 0;
    if (current <= 1) activeCountByIp.delete(ip);
    else activeCountByIp.set(ip, current - 1);
  };

  const io: TypedIoServer = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >(deps.httpServer, {
    cors: {
      origin: [...deps.config.corsOrigins],
      credentials: true,
    },
    maxHttpBufferSize: 16 * 1024, // 16 KB hard cap against WS memory bombs
    pingInterval: 10_000,
    pingTimeout: 8_000,
    allowRequest: (req, callback) => {
      if (
        deps.config.edgeOriginSecret.length > 0 &&
        !matchesEdgeSecret(req.headers['x-edge-secret'], deps.config.edgeOriginSecret)
      ) {
        callback('Direct origin access denied', false);
        return;
      }
      const origin = req.headers.origin;
      // Reject untrusted cross-site browser origins before WebSocket upgrade (CSWSH defense).
      if (typeof origin === 'string' && origin.length > 0 && !allowedOrigins.has(origin)) {
        callback('Origin not allowed', false);
        return;
      }
      callback(null, true);
    },
  });

  const emitToUser = async (
    userId: string,
    event: 'match:ended' | 'queue:matched',
    payload: unknown,
  ): Promise<void> => {
    const socketId = await deps.redis.get(redisKeys.userSocket(userId));
    if (!socketId) return;
    const sock = io.sockets.sockets.get(socketId);
    if (!sock) return;
    if (event === 'queue:matched') {
      sock.emit('queue:matched', payload as Parameters<ServerToClientEvents['queue:matched']>[0]);
    } else {
      sock.emit('match:ended', payload as Parameters<ServerToClientEvents['match:ended']>[0]);
    }
  };

  const matchManager = new MatchManager(deps.db, deps.redis, io, timing, emitToUser, logError);
  const matchmaking = new MatchmakingService(deps.db, deps.redis, matchManager, timing, logError);
  const rooms = new PrivateRoomService(
    deps.db,
    deps.redis,
    io,
    matchManager,
    deps.config.publicAppUrl,
    timing,
  );

  // Handshake Auth: per-IP cap + 15m socket JWT + Redis ban cache + DB active status.
  io.use(async (socket, next) => {
    const clientIp = resolveHandshakeIp(socket.handshake.headers, socket.handshake.address);
    const currentForIp = activeCountByIp.get(clientIp) ?? 0;
    if (currentForIp >= RATE_LIMITS.MAX_SOCKETS_PER_IP) {
      next(new Error(ERROR_CODES.RATE_LIMITED));
      return;
    }
    activeCountByIp.set(clientIp, currentForIp + 1);
    (socket.data as SocketData & { __clientIp?: string }).__clientIp = clientIp;

    let admitted = false;
    try {
      const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      if (typeof token !== 'string' || token.length === 0) {
        next(new Error(ERROR_CODES.UNAUTHORIZED));
        return;
      }

      const claims = await verifySocketToken(deps.config, token);
      const cachedBan = await deps.redis.get(redisKeys.bannedUser(claims.userId));
      if (cachedBan) {
        next(new Error(ERROR_CODES.USER_BANNED));
        return;
      }

      const [user] = await deps.db
        .select()
        .from(users)
        .where(eq(users.id, claims.userId))
        .limit(1);

      if (!user) {
        next(new Error(ERROR_CODES.UNAUTHORIZED));
        return;
      }
      if (user.status === 'BANNED') {
        await deps.redis.setEx(redisKeys.bannedUser(user.id), '1', REDIS_TTLS.BANNED_USER_SEC);
        next(new Error(ERROR_CODES.USER_BANNED));
        return;
      }

      socket.data = {
        userId: user.id,
        displayName: user.displayName,
        avatarId: user.avatarId,
        role: user.role === 'ADMIN' ? 'ADMIN' : 'PLAYER',
      };
      (socket.data as SocketData & { __clientIp?: string }).__clientIp = clientIp;
      admitted = true;
      next();
    } catch {
      next(new Error(ERROR_CODES.UNAUTHORIZED));
    } finally {
      if (!admitted) {
        decrementIp(clientIp);
      }
    }
  });

  const guardEvent = async (
    socket: TypedSocket,
    violationsRef: { count: number },
    ack: (res: { ok: false; error: ErrorCode; message?: string | undefined }) => void,
  ): Promise<boolean> => {
    const rate = await checkWsEventRateLimit(deps.redis, socket.data.userId, timing.nowMs());
    if (!rate.allowed) {
      violationsRef.count += 1;
      ack({ ok: false, error: ERROR_CODES.RATE_LIMITED, message: 'Too many events' });
      if (violationsRef.count >= timing.wsAbuseViolationLimit) {
        socket.emit('session:kicked', { reason: 'Rate limit exceeded' });
        socket.disconnect(true);
      }
      return false;
    }
    return true;
  };

  io.on('connection', (socket) => {
    const userId = socket.data.userId;
    const clientIp =
      (socket.data as SocketData & { __clientIp?: string }).__clientIp ??
      resolveHandshakeIp(socket.handshake.headers, socket.handshake.address);
    let ipReleased = false;
    const releaseIpSlot = () => {
      if (ipReleased) return;
      ipReleased = true;
      decrementIp(clientIp);
    };
    const violationsRef = { count: 0 };

    // Single active session enforcement: notify & disconnect older tab/device cleanly.
    const sessionReady = (async () => {
      try {
        const previousSocketId = await deps.redis.get(redisKeys.userSocket(userId));
        if (previousSocketId && previousSocketId !== socket.id) {
          const previousSocket = io.sockets.sockets.get(previousSocketId);
          if (previousSocket) {
            previousSocket.emit('session:replaced', {
              reason: 'Connected from another tab or device',
            });
            previousSocket.disconnect(true);
          }
        }
        await deps.redis.setEx(
          redisKeys.userSocket(userId),
          socket.id,
          REDIS_TTLS.USER_SOCKET_SEC,
        );
      } catch (err) {
        logError(err, `Failed registering active socket for user ${userId}`);
      }
    })();

    socket.on('queue:join', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = QueueJoinPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD, message: 'Invalid queue payload' });
          return;
        }
        const res = await matchmaking.enqueue(socket, parsed.data.mode, parsed.data.tier);
        safeAck(res);
      } catch (err) {
        logError(err, 'queue:join error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('queue:leave', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = QueueLeavePayloadSchema.safeParse(rawPayload ?? {});
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        await matchmaking.dequeue(userId);
        safeAck({ ok: true });
      } catch (err) {
        logError(err, 'queue:leave error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('room:join', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;

        const priorMisses = Number(
          (await deps.redis.get(redisKeys.rateLimit('room_miss', clientIp))) ?? '0',
        );
        if (priorMisses >= 10) {
          safeAck({
            ok: false,
            error: ERROR_CODES.RATE_LIMITED,
            message: 'Too many failed room lookups',
          });
          return;
        }

        const parsed = RoomJoinPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          const missRate = await checkFixedWindowRateLimit(
            deps.redis,
            'room_miss',
            clientIp,
            10,
            60_000,
          );
          if (!missRate.allowed) {
            safeAck({ ok: false, error: ERROR_CODES.RATE_LIMITED, message: 'Too many failed room lookups' });
            return;
          }
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD, message: 'Invalid room code' });
          return;
        }
        const res = await rooms.joinRoom(socket, parsed.data.roomCode);
        if (!res.ok && res.error === ERROR_CODES.ROOM_NOT_FOUND) {
          const missRate = await checkFixedWindowRateLimit(
            deps.redis,
            'room_miss',
            clientIp,
            10,
            60_000,
          );
          if (!missRate.allowed) {
            safeAck({ ok: false, error: ERROR_CODES.RATE_LIMITED, message: 'Too many failed room lookups' });
            return;
          }
        }
        safeAck(res);
      } catch (err) {
        logError(err, 'room:join error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('room:leave', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = RoomLeavePayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        const res = await rooms.leaveRoom(socket, parsed.data.roomCode);
        safeAck(res);
      } catch (err) {
        logError(err, 'room:leave error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('room:start', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = RoomStartPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        const res = await rooms.startRoom(socket, parsed.data.roomCode);
        safeAck(res);
      } catch (err) {
        logError(err, 'room:start error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('match:sync', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = MatchSyncPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        const res = await matchManager.handleSync(socket, parsed.data.matchId);
        safeAck(res);
      } catch (err) {
        logError(err, 'match:sync error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('match:roll', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = MatchRollPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        const res = await matchManager.handleRoll(socket, parsed.data);
        safeAck(res);
      } catch (err) {
        logError(err, 'match:roll error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('match:move', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = MatchMovePayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        const res = await matchManager.handleMove(socket, parsed.data);
        safeAck(res);
      } catch (err) {
        logError(err, 'match:move error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('match:forfeit', async (rawPayload, ack) => {
      const safeAck = typeof ack === 'function' ? ack : () => {};
      try {
        await sessionReady;
        if (!(await guardEvent(socket, violationsRef, safeAck))) return;
        const parsed = MatchForfeitPayloadSchema.safeParse(rawPayload);
        if (!parsed.success) {
          safeAck({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });
          return;
        }
        const res = await matchManager.handleForfeit(socket, parsed.data.matchId);
        safeAck(res);
      } catch (err) {
        logError(err, 'match:forfeit error');
        safeAck({ ok: false, error: ERROR_CODES.INTERNAL_ERROR });
      }
    });

    socket.on('disconnect', () => {
      releaseIpSlot();
      void (async () => {
        try {
          await sessionReady;
          const activeSocketId = await deps.redis.get(redisKeys.userSocket(userId));
          // Avoid dequeuing a newer tab that replaced this socket.
          if (!activeSocketId || activeSocketId === socket.id) {
            await matchmaking.dequeue(userId);
          }
          await matchManager.handleDisconnect(userId, socket.id);
        } catch (err) {
          logError(err, `Disconnect cleanup error for user ${userId}`);
        }
      })();
    });
  });

  matchmaking.start();

  const getOverviewStats = async (): Promise<RealtimeAdminStats> => {
    const [activeMatches, queuedPlayers] = await Promise.all([
      deps.redis.scard(redisKeys.activeMatchesSet()),
      matchmaking.getQueuedPlayerCount(),
    ]);
    return {
      onlineSockets: io.sockets.sockets.size,
      activeMatches,
      queuedPlayers,
    };
  };

  const disconnectBannedUser = async (userId: string, reason: string): Promise<void> => {
    await matchmaking.dequeue(userId);
    const socketId = await deps.redis.get(redisKeys.userSocket(userId));
    if (socketId) {
      const sock = io.sockets.sockets.get(socketId);
      if (sock) {
        sock.emit('session:kicked', { reason });
        sock.disconnect(true);
      }
      await deps.redis.del(redisKeys.userSocket(userId));
    }
    // Also scan live sockets in case Redis mapping was temporarily stale.
    for (const sock of io.sockets.sockets.values()) {
      if (sock.data.userId === userId) {
        sock.emit('session:kicked', { reason });
        sock.disconnect(true);
      }
    }
  };

  const close = async (): Promise<void> => {
    matchmaking.stop();
    matchManager.clearAllTimers();
    await new Promise<void>((resolve) => {
      void io.close(() => resolve());
    });
  };

  return {
    io,
    matchManager,
    matchmaking,
    rooms,
    getOverviewStats,
    disconnectBannedUser,
    close,
  };
}
