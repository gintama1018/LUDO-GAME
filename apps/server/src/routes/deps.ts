import { ERROR_CODES } from '@ludo/shared';
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { AppDatabase } from '../db/client.js';
import { users, type UserRow } from '../db/schema.js';
import type { FullRealtimeService } from '../realtime/gateway.js';
import type { PrivateRoomService } from '../realtime/rooms.js';
import type { RedisCommandClient } from '../redis/client.js';
import { REDIS_TTLS, redisKeys } from '../redis/keys.js';
import {
  getUserPrimaryEmail,
  verifySessionToken,
  type GoogleTokenVerifier,
} from '../services/auth.js';
import { AppError } from '../services/errors.js';

export interface ServerDeps {
  readonly config: AppConfig;
  readonly db: AppDatabase;
  readonly redis: RedisCommandClient;
  readonly pingDb: () => Promise<boolean>;
  readonly pingRedis: () => Promise<boolean>;
  readonly googleVerifier: GoogleTokenVerifier;
  realtime?: FullRealtimeService | undefined;
  rooms?: PrivateRoomService | undefined;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: UserRow;
    authEmail?: string | null;
  }
}

function extractSessionToken(req: FastifyRequest, cookieName: string): string | null {
  const fromCookie = req.cookies[cookieName];
  if (typeof fromCookie === 'string' && fromCookie.length > 0) {
    return fromCookie;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    return bearer.length > 0 ? bearer : null;
  }
  return null;
}

export function createAuthGuards(deps: ServerDeps) {
  const requireAuth = async (req: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const token = extractSessionToken(req, deps.config.cookieName);
    if (!token) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Authentication required', 401);
    }

    const claims = await verifySessionToken(deps.config, token);

    // Fast Redis ban cache check kills unexpired 7-day cookies immediately.
    const cachedBan = await deps.redis.get(redisKeys.bannedUser(claims.userId));
    if (cachedBan) {
      throw new AppError(ERROR_CODES.USER_BANNED, 'Account is banned', 403);
    }

    const [user] = await deps.db
      .select()
      .from(users)
      .where(eq(users.id, claims.userId))
      .limit(1);

    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'User account not found', 401);
    }
    if (user.status === 'BANNED') {
      await deps.redis.setEx(redisKeys.bannedUser(user.id), '1', REDIS_TTLS.BANNED_USER_SEC);
      throw new AppError(ERROR_CODES.USER_BANNED, 'Account is banned', 403);
    }

    req.authUser = user;
  };

  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(req, reply);
    const user = req.authUser;
    if (!user || user.role !== 'ADMIN') {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Admin privileges required', 403);
    }

    const email = await getUserPrimaryEmail(deps.db, user.id);
    if (!email || !deps.config.adminEmails.has(email)) {
      throw new AppError(
        ERROR_CODES.UNAUTHORIZED,
        'Account email is not on the admin allowlist',
        403,
      );
    }
    req.authEmail = email;
  };

  return { requireAuth, requireAdmin };
}
