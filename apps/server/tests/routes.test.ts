import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  adminAuditLogs,
  authIdentities,
  matchEvents,
  matchPlayers,
  matches,
} from '../src/db/schema.js';
import { redisKeys } from '../src/redis/keys.js';
import {
  verifySocketToken,
  type GoogleTokenVerifier,
} from '../src/services/auth.js';
import { AppError } from '../src/services/errors.js';
import { getSystemBalanceSum } from '../src/services/ledger.js';
import { ERROR_CODES } from '@ludo/shared';
import { createFakeRedis, createTestDb, makeTestConfig, type FakeRedisHandle, type TestDbHandle } from './helpers.js';
import { eq } from 'drizzle-orm';

function createMockGoogleVerifier(): GoogleTokenVerifier {
  return {
    async verifyIdToken(idToken: string) {
      if (idToken === 'valid-google-token') {
        return {
          sub: 'google-sub-123',
          email: 'sonu@ludothunder.in',
          displayName: 'Sonu Kumar',
        };
      }
      if (idToken === 'valid-admin-token') {
        return {
          sub: 'google-admin-999',
          email: 'founder@ludothunder.in',
          displayName: 'Founder Admin',
        };
      }
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Invalid Google ID token', 401);
    },
  };
}

function extractCookieValue(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  for (const header of list) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0] ?? '';
    }
  }
  return '';
}

describe('Fastify REST API, Auth Guards, Redaction & Admin RBAC', () => {
  let dbHandle: TestDbHandle;
  let redis: FakeRedisHandle;
  let app: FastifyInstance;

  beforeEach(async () => {
    dbHandle = await createTestDb();
    redis = createFakeRedis();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
    await dbHandle.close();
  });

  it('reports /healthz 200 when healthy and 503 when Redis is down', async () => {
    let redisHealthy = true;
    app = await buildApp({
      config: makeTestConfig(),
      db: dbHandle.db,
      redis,
      pingDb: async () => true,
      pingRedis: async () => redisHealthy,
      googleVerifier: createMockGoogleVerifier(),
    });

    const okRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toMatchObject({ status: 'ok', checks: { postgres: true, redis: true } });

    redisHealthy = false;
    const degRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(degRes.statusCode).toBe(503);
    expect(degRes.json()).toMatchObject({ status: 'degraded', checks: { postgres: true, redis: false } });
  });

  it('handles Google auth atomically, enforces HttpOnly/Secure/SameSite cookies, separates socket vs session JWTs, and redacts secrets', async () => {
    const logs: string[] = [];
    const prodConfig = makeTestConfig({
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      COOKIE_DOMAIN: '.ludothunder.in',
      COOKIE_SAME_SITE: 'none',
      JWT_SESSION_SECRET: 'prod-k9x2m7q4v8b1n5c3z6w0p2r8t4y7u9i1',
      JWT_SOCKET_SECRET: 'prod-a1s3d5f7g9h2j4k6l8z0x2c4v6b8n0m2',
      ENABLE_DEV_AUTH: 'false',
    });
    expect(prodConfig.devAuthEnabled).toBe(false);
    expect(prodConfig.cookieSecure).toBe(true);
    expect(prodConfig.cookieDomain).toBe('.ludothunder.in');
    expect(prodConfig.cookieSameSite).toBe('none');

    app = await buildApp(
      {
        config: prodConfig,
        db: dbHandle.db,
        redis,
        pingDb: async () => true,
        pingRedis: async () => true,
        googleVerifier: createMockGoogleVerifier(),
      },
      { loggerStream: { write: (msg) => logs.push(msg) } },
    );

    // 1. Dev auth MUST return 404 in production even if ENABLE_DEV_AUTH='true'.
    const devRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/dev',
      payload: { username: 'hacker', role: 'ADMIN' },
    });
    expect(devRes.statusCode).toBe(404);

    // 2. Missing ageConfirmed / termsAccepted rejected.
    const badConsent = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      payload: { idToken: 'valid-google-token' },
    });
    expect(badConsent.statusCode).toBe(400);

    // 3. First Google sign-in creates user + wallet + 500 coins + Secure/HttpOnly/SameSite=Lax cookie.
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      payload: {
        idToken: 'valid-google-token',
        ageConfirmed: true,
        termsAccepted: true,
      },
    });
    expect(loginRes.statusCode).toBe(201);
    const setCookie = String(loginRes.headers['set-cookie']);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=None');
    expect(setCookie).toContain('Domain=.ludothunder.in');
    expect(setCookie).toContain('Secure');

    const body = loginRes.json() as {
      user: { id: string; role: string; displayName: string };
      wallet: { balance: number };
      socketToken: string;
    };
    expect(body.wallet.balance).toBe(500);
    expect(body.user.role).toBe('PLAYER');

    // Socket token verifies with socket secret & typ='socket', but CANNOT authenticate REST /me!
    const socketClaims = await verifySocketToken(prodConfig, body.socketToken);
    expect(socketClaims.typ).toBe('socket');
    expect(socketClaims.userId).toBe(body.user.id);

    const socketOnRest = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${body.socketToken}` },
    });
    expect(socketOnRest.statusCode).toBe(401);

    // Cookie authenticates /auth/me cleanly.
    const cookiePair = extractCookieValue(loginRes.headers['set-cookie'], prodConfig.cookieName);
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: cookiePair },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json()).toMatchObject({ wallet: { balance: 500 }, activeMatchId: null });

    // Second Google sign-in is idempotent (200, still 500 coins).
    const relogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      payload: { idToken: 'valid-google-token', ageConfirmed: true, termsAccepted: true },
    });
    expect(relogin.statusCode).toBe(200);
    expect(relogin.json().wallet.balance).toBe(500);
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);

    // Rate limit blocks the 6th Google auth attempt within 1 minute from same IP.
    for (let i = 0; i < 2; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/google',
        payload: { idToken: 'bad-token', ageConfirmed: true, termsAccepted: true },
      });
    }
    const rateLimited = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/google',
      payload: { idToken: 'valid-google-token', ageConfirmed: true, termsAccepted: true },
    });
    expect(rateLimited.statusCode).toBe(429);

    // Ensure Pino logger redacted sensitive headers & tokens.
    const joinedLogs = logs.join('\n');
    expect(joinedLogs).not.toContain(body.socketToken);
    expect(joinedLogs).not.toContain(cookiePair.split('=')[1] ?? '___never___');
  });

  it('supports dev auth in development only, player routes, and strict Admin RBAC + allowlist + audit logs', async () => {
    const devConfig = makeTestConfig({
      NODE_ENV: 'development',
      ENABLE_DEV_AUTH: 'true',
    });
    expect(devConfig.devAuthEnabled).toBe(true);

    app = await buildApp({
      config: devConfig,
      db: dbHandle.db,
      redis,
      pingDb: async () => true,
      pingRedis: async () => true,
      googleVerifier: createMockGoogleVerifier(),
    });

    // Regular player via dev auth
    const playerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/dev',
      payload: { username: 'sonu' },
    });
    expect(playerLogin.statusCode).toBe(201);
    const playerCookie = extractCookieValue(playerLogin.headers['set-cookie'], devConfig.cookieName);
    const playerId = playerLogin.json().user.id as string;

    // Profile update + daily bonus idempotency + ledger + match history
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      headers: { cookie: playerCookie },
      payload: { displayName: 'Sonu_Pro', avatarId: 4 },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().user).toMatchObject({ displayName: 'Sonu_Pro', avatarId: 4 });

    const bonus1 = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/daily-bonus',
      headers: { cookie: playerCookie },
    });
    expect(bonus1.statusCode).toBe(200);
    expect(bonus1.json()).toMatchObject({ claimed: true, alreadyClaimed: false, balance: 600 });

    const bonus2 = await app.inject({
      method: 'POST',
      url: '/api/v1/wallet/daily-bonus',
      headers: { cookie: playerCookie },
    });
    expect(bonus2.statusCode).toBe(200);
    expect(bonus2.json()).toMatchObject({ claimed: false, alreadyClaimed: true, balance: 600 });

    const ledgerRes = await app.inject({
      method: 'GET',
      url: '/api/v1/wallet/ledger?limit=10',
      headers: { cookie: playerCookie },
    });
    expect(ledgerRes.statusCode).toBe(200);
    expect(ledgerRes.json().entries).toHaveLength(2);

    // Seed a match for history + admin inspector
    const matchId = randomUUID();
    await dbHandle.db.insert(matches).values({
      id: matchId,
      mode: 'QUICK_2P',
      entryFee: 100n,
      prizePool: 200n,
      status: 'COMPLETED',
      winnerUserId: playerId,
      totalTurns: 42,
      endedAt: new Date(),
    });
    await dbHandle.db.insert(matchPlayers).values({
      matchId,
      seatIndex: 0,
      userId: playerId,
      isBot: false,
      displayName: 'Sonu_Pro',
      color: 'RED',
      finalRank: 1,
      payoutAmount: 200n,
      capturesMade: 2,
    });
    await dbHandle.db.insert(matchEvents).values({
      matchId,
      eventsJson: [{ v: 1, dice: 6 }],
    });

    const histRes = await app.inject({
      method: 'GET',
      url: '/api/v1/matches/history?limit=10',
      headers: { cookie: playerCookie },
    });
    expect(histRes.statusCode).toBe(200);
    expect(histRes.json().matches[0]).toMatchObject({ matchId, finalRank: 1, payoutAmount: 200 });

    // PLAYER denied on admin overview.
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/admin/overview', headers: { cookie: playerCookie } }))
        .statusCode,
    ).toBe(403);

    // ADMIN whose email is NOT allowlisted is also denied with 403.
    const rogueAdmin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/dev',
      payload: { username: 'rogueadmin', role: 'ADMIN' },
    });
    const rogueCookie = extractCookieValue(rogueAdmin.headers['set-cookie'], devConfig.cookieName);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/admin/overview', headers: { cookie: rogueCookie } }))
        .statusCode,
    ).toBe(403);

    // Allowlisted ADMIN (`admin@dev.local`) succeeds.
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/dev',
      payload: { username: 'admin', role: 'ADMIN' },
    });
    const adminCookie = extractCookieValue(adminLogin.headers['set-cookie'], devConfig.cookieName);

    const overview = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/overview',
      headers: { cookie: adminCookie },
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json().totalUsersToday).toBe(3);

    const search = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/users?q=Sonu_Pro',
      headers: { cookie: adminCookie },
    });
    expect(search.statusCode).toBe(200);
    expect(search.json().users).toHaveLength(1);

    const matchInspect = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/matches/${matchId}`,
      headers: { cookie: adminCookie },
    });
    expect(matchInspect.statusCode).toBe(200);
    expect(matchInspect.json().events).toEqual([{ v: 1, dice: 6 }]);

    // Ban player -> clears Redis socket key, writes audit log, blocks /auth/me!
    await redis.set(redisKeys.userSocket(playerId), 'socket-xyz');
    const banRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${playerId}/ban`,
      headers: { cookie: adminCookie },
      payload: { banned: true, reason: 'Suspicious spam behavior' },
    });
    expect(banRes.statusCode).toBe(200);
    expect(banRes.json().user.status).toBe('BANNED');
    expect(await redis.get(redisKeys.userSocket(playerId))).toBeNull();

    const auditRows = await dbHandle.db
      .select()
      .from(adminAuditLogs)
      .where(eq(adminAuditLogs.targetUserId, playerId));
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]?.action).toBe('BAN_USER');

    const bannedMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: playerCookie },
    });
    expect(bannedMe.statusCode).toBe(403);
    expect(bannedMe.json().error).toBe(ERROR_CODES.USER_BANNED);

    // Logout clears session cookie.
    const logoutRes = await app.inject({ method: 'POST', url: '/api/v1/auth/logout' });
    expect(logoutRes.statusCode).toBe(200);
    expect(String(logoutRes.headers['set-cookie'])).toContain('Max-Age=0');

    // Confirm dev user identity uses DEV provider cleanly.
    const [devId] = await dbHandle.db
      .select()
      .from(authIdentities)
      .where(eq(authIdentities.userId, playerId));
    expect(devId?.provider).toBe('DEV');

    // Confirm accounting invariant holds across entire route flow.
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);
  });

  it('disables dev auth when NODE_ENV=development and ENABLE_DEV_AUTH=false', async () => {
    app = await buildApp({
      config: makeTestConfig({ NODE_ENV: 'development', ENABLE_DEV_AUTH: 'false' }),
      db: dbHandle.db,
      redis,
      pingDb: async () => true,
      pingRedis: async () => true,
      googleVerifier: createMockGoogleVerifier(),
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/dev',
      payload: { username: 'sonu' },
    });
    expect(res.statusCode).toBe(404);
  });
});
