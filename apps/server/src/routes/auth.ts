import {
  DevAuthBodySchema,
  ERROR_CODES,
  GoogleAuthBodySchema,
  RATE_LIMITS,
} from '@ludo/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { redisKeys } from '../redis/keys.js';
import { checkFixedWindowRateLimit } from '../redis/rate-limit.js';
import {
  SESSION_MAX_AGE_SEC,
  findOrCreateIdentityUser,
  signSessionToken,
  signSocketToken,
  toPublicUser,
} from '../services/auth.js';
import { AppError } from '../services/errors.js';
import { getUserWallet, toSafeCoinNumber } from '../services/ledger.js';
import { createAuthGuards, type ServerDeps } from './deps.js';

function buildCookieOptions(deps: ServerDeps, includeMaxAge: boolean) {
  const base: {
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'lax' | 'none';
    path: string;
    domain?: string;
    maxAge?: number;
  } = {
    httpOnly: true,
    secure: deps.config.cookieSecure,
    sameSite: deps.config.cookieSameSite,
    path: '/',
  };
  if (deps.config.cookieDomain) {
    base.domain = deps.config.cookieDomain;
  }
  if (includeMaxAge) {
    base.maxAge = SESSION_MAX_AGE_SEC;
  }
  return base;
}

function setSessionCookie(
  reply: FastifyReply,
  deps: ServerDeps,
  sessionToken: string,
): void {
  reply.setCookie(deps.config.cookieName, sessionToken, buildCookieOptions(deps, true));
}

function clearSessionCookie(reply: FastifyReply, deps: ServerDeps): void {
  reply.clearCookie(deps.config.cookieName, buildCookieOptions(deps, false));
}

export async function registerAuthRoutes(app: FastifyInstance, deps: ServerDeps): Promise<void> {
  const { requireAuth } = createAuthGuards(deps);

  app.post('/api/v1/auth/google', async (req, reply) => {
    const rate = await checkFixedWindowRateLimit(
      deps.redis,
      'auth_google',
      req.ip,
      RATE_LIMITS.AUTH_REQ_PER_MIN_IP,
      60_000,
    );
    if (!rate.allowed) {
      throw new AppError(ERROR_CODES.RATE_LIMITED, 'Too many login attempts', 429);
    }

    const body = GoogleAuthBodySchema.parse(req.body);
    const verified = await deps.googleVerifier.verifyIdToken(body.idToken);
    const provisioned = await findOrCreateIdentityUser(deps.db, {
      provider: 'GOOGLE',
      providerUid: verified.sub,
      email: verified.email,
      displayName: verified.displayName,
    });

    const [sessionToken, socketToken] = await Promise.all([
      signSessionToken(deps.config, {
        userId: provisioned.user.id,
        role: provisioned.user.role,
      }),
      signSocketToken(deps.config, {
        userId: provisioned.user.id,
        role: provisioned.user.role,
      }),
    ]);

    setSessionCookie(reply, deps, sessionToken);
    return reply.status(provisioned.isNewUser ? 201 : 200).send({
      user: provisioned.user,
      wallet: provisioned.wallet,
      socketToken,
    });
  });

  // Ensure auth/dev also checks nothing leaks; edge secret + no-store handled globally in app.ts.
  if (deps.config.devAuthEnabled) {
    app.post('/api/v1/auth/dev', async (req, reply) => {
      const body = DevAuthBodySchema.parse(req.body);
      const normalized = body.username.toLowerCase();
      const provisioned = await findOrCreateIdentityUser(deps.db, {
        provider: 'DEV',
        providerUid: normalized,
        email: `${normalized}@dev.local`,
        displayName: body.displayName ?? body.username,
        role: body.role,
      });

      const [sessionToken, socketToken] = await Promise.all([
        signSessionToken(deps.config, {
          userId: provisioned.user.id,
          role: provisioned.user.role,
        }),
        signSocketToken(deps.config, {
          userId: provisioned.user.id,
          role: provisioned.user.role,
        }),
      ]);

      setSessionCookie(reply, deps, sessionToken);
      return reply.status(provisioned.isNewUser ? 201 : 200).send({
        user: provisioned.user,
        wallet: provisioned.wallet,
        socketToken,
      });
    });
  }

  app.get('/api/v1/auth/me', { preHandler: requireAuth }, async (req) => {
    const user = req.authUser!;
    const [wallet, activeMatchId, socketToken] = await Promise.all([
      getUserWallet(deps.db, user.id),
      deps.redis.get(redisKeys.userActiveMatch(user.id)),
      signSocketToken(deps.config, {
        userId: user.id,
        role: user.role === 'ADMIN' ? 'ADMIN' : 'PLAYER',
      }),
    ]);

    return {
      user: toPublicUser(user),
      wallet: { balance: toSafeCoinNumber(wallet.balance) },
      activeMatchId: activeMatchId ?? null,
      socketToken,
    };
  });

  app.post('/api/v1/auth/logout', async (_req, reply) => {
    clearSessionCookie(reply, deps);
    return reply.status(200).send({ ok: true });
  });
}
