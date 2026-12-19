import type { AddressInfo } from 'node:net';
import {
  ERROR_CODES,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@ludo/shared';
import type { FastifyInstance } from 'fastify';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { redisKeys } from '../src/redis/keys.js';
import type { GoogleTokenVerifier } from '../src/services/auth.js';
import { AppError } from '../src/services/errors.js';
import {
  createFakeRedis,
  createTestDb,
  makeTestConfig,
  type FakeRedisHandle,
  type TestDbHandle,
} from './helpers.js';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function mockGoogle(): GoogleTokenVerifier {
  return {
    async verifyIdToken() {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Unused in security tests', 401);
    },
  };
}

function extractCookie(setCookie: string | string[] | undefined, name: string): string {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const h of arr) {
    if (h.startsWith(`${name}=`)) return h.split(';')[0] ?? '';
  }
  return '';
}

async function loginDev(
  app: FastifyInstance,
  cookieName: string,
  username: string,
  role: 'PLAYER' | 'ADMIN' = 'PLAYER',
): Promise<{ userId: string; socketToken: string; cookie: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/dev',
    payload: { username, role },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as { user: { id: string }; socketToken: string };
  return {
    userId: body.user.id,
    socketToken: body.socketToken,
    cookie: extractCookie(res.headers['set-cookie'], cookieName),
  };
}

function connectSocket(
  baseUrl: string,
  token: string,
  extraHeaders?: Record<string, string>,
): Promise<TestSocket> {
  return new Promise((resolve, reject) => {
    const opts: Record<string, unknown> = {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    };
    if (extraHeaders) {
      opts.extraHeaders = extraHeaders;
    }
    const socket = createClient(baseUrl, opts) as TestSocket;
    const onConnect = () => {
      socket.off('connect_error', onError);
      resolve(socket);
    };
    const onError = (err: Error) => {
      socket.off('connect', onConnect);
      socket.close();
      reject(err);
    };
    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
  });
}

function waitForEvent<K extends keyof ServerToClientEvents>(
  socket: TestSocket,
  event: K,
  timeoutMs = 5_000,
): Promise<Parameters<ServerToClientEvents[K]>[0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for "${String(event)}"`));
    }, timeoutMs);
    const listener = (payload: Parameters<ServerToClientEvents[K]>[0]) => {
      clearTimeout(timer);
      resolve(payload);
    };
    (socket as unknown as { once: (ev: string, fn: (p: Parameters<ServerToClientEvents[K]>[0]) => void) => void }).once(
      event,
      listener,
    );
  });
}

describe('Adversarial Security Hardening Suite', () => {
  let dbHandle: TestDbHandle;
  let redis: FakeRedisHandle;
  let app: FastifyInstance | null = null;
  const openSockets: TestSocket[] = [];

  const track = (s: TestSocket): TestSocket => {
    openSockets.push(s);
    return s;
  };

  async function boot(): Promise<{ baseUrl: string; cookieName: string }> {
    const config = makeTestConfig({
      NODE_ENV: 'development',
      ENABLE_DEV_AUTH: 'true',
      CORS_ORIGINS: 'http://localhost:5173',
    });
    app = await buildApp(
      {
        config,
        db: dbHandle.db,
        redis,
        pingDb: async () => true,
        pingRedis: async () => true,
        googleVerifier: mockGoogle(),
      },
      {
        attachRealtime: true,
        realtimeTiming: {
          turnDurationMs: 15_000,
          autoMoveDelayMs: 50,
          matchmakingTickMs: 30,
          botFallbackMs: 20_000,
          diceRng: () => 6,
        },
      },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    return { baseUrl: `http://127.0.0.1:${port}`, cookieName: config.cookieName };
  }

  beforeEach(async () => {
    dbHandle = await createTestDb();
    redis = createFakeRedis();
  });

  afterEach(async () => {
    while (openSockets.length > 0) {
      const s = openSockets.pop();
      if (s && s.connected) s.disconnect();
    }
    if (app) {
      await app.close();
      app = null;
    }
    await dbHandle.close();
  });

  it('IDOR lock: blocks outsider User C from syncing, rolling, moving, or forfeiting A vs B match & leaks no PII', async () => {
    const { baseUrl, cookieName } = await boot();
    const a = await loginDev(app!, cookieName, 'alice_sec');
    const b = await loginDev(app!, cookieName, 'bob_sec');
    const c = await loginDev(app!, cookieName, 'mallory_sec');

    const sA = track(await connectSocket(baseUrl, a.socketToken, { 'x-forwarded-for': '198.51.100.1' }));
    const sB = track(await connectSocket(baseUrl, b.socketToken, { 'x-forwarded-for': '198.51.100.2' }));
    const sC = track(await connectSocket(baseUrl, c.socketToken, { 'x-forwarded-for': '198.51.100.3' }));

    const mA = waitForEvent(sA, 'queue:matched');
    const mB = waitForEvent(sB, 'queue:matched');
    await sA.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 0 });
    await sB.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 0 });
    const [{ matchId }] = await Promise.all([mA, mB]);

    // Verify MatchState payload leaks zero emails, IPs, or wallet balances.
    const syncA = await sA.emitWithAck('match:sync', { matchId });
    expect(syncA.ok).toBe(true);
    if (syncA.ok) {
      const serialized = JSON.stringify(syncA.state);
      expect(serialized).not.toContain('email');
      expect(serialized).not.toContain('@dev.local');
      expect(serialized).not.toContain('198.51.100');
      expect(serialized).not.toContain('balance');
    }

    // Outsider C tries every match event -> ALL rejected with FORBIDDEN.
    expect(await sC.emitWithAck('match:sync', { matchId })).toMatchObject({
      ok: false,
      error: ERROR_CODES.FORBIDDEN,
    });
    expect(await sC.emitWithAck('match:roll', { matchId, expectedVersion: 0 })).toMatchObject({
      ok: false,
      error: ERROR_CODES.FORBIDDEN,
    });
    expect(
      await sC.emitWithAck('match:move', { matchId, tokenIndex: 0, expectedVersion: 0 }),
    ).toMatchObject({
      ok: false,
      error: ERROR_CODES.FORBIDDEN,
    });
    expect(await sC.emitWithAck('match:forfeit', { matchId })).toMatchObject({
      ok: false,
      error: ERROR_CODES.FORBIDDEN,
    });
  });

  it('Payload tamper defense: rejects extra injected fields via .strict() Zod schemas with INVALID_PAYLOAD', async () => {
    const { baseUrl, cookieName } = await boot();
    const a = await loginDev(app!, cookieName, 'tamper_a');
    const b = await loginDev(app!, cookieName, 'tamper_b');

    const sA = track(await connectSocket(baseUrl, a.socketToken, { 'x-forwarded-for': '198.51.100.11' }));
    const sB = track(await connectSocket(baseUrl, b.socketToken, { 'x-forwarded-for': '198.51.100.12' }));

    const mA = waitForEvent(sA, 'queue:matched');
    const mB = waitForEvent(sB, 'queue:matched');
    await sA.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 0 });
    await sB.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 0 });
    const [{ matchId }] = await Promise.all([mA, mB]);

    const rawRoll = await (sA as unknown as { emitWithAck: (e: string, p: unknown) => Promise<unknown> }).emitWithAck(
      'match:roll',
      { matchId, expectedVersion: 0, dice: 6 },
    );
    expect(rawRoll).toMatchObject({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });

    const rawMove = await (sA as unknown as { emitWithAck: (e: string, p: unknown) => Promise<unknown> }).emitWithAck(
      'match:move',
      { matchId, expectedVersion: 0, tokenIndex: 0, toProgress: 56 },
    );
    expect(rawMove).toMatchObject({ ok: false, error: ERROR_CODES.INVALID_PAYLOAD });

    // REST extra field injection (role escalation attempt) blocked!
    const escalateRes = await app!.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      headers: { cookie: a.cookie },
      payload: { displayName: 'SafeName', role: 'ADMIN' },
    });
    expect(escalateRes.statusCode).toBe(400);
    expect(escalateRes.json().error).toBe(ERROR_CODES.INVALID_PAYLOAD);
  });

  it('CSWSH & CSRF defense: rejects untrusted Origin headers on Socket.IO handshake and mutating REST routes', async () => {
    const { baseUrl, cookieName } = await boot();
    const user = await loginDev(app!, cookieName, 'origin_victim');

    await expect(
      connectSocket(baseUrl, user.socketToken, { Origin: 'https://evil-phishing.site' }),
    ).rejects.toThrow();

    const csrfRes = await app!.inject({
      method: 'POST',
      url: '/api/v1/wallet/daily-bonus',
      headers: {
        cookie: user.cookie,
        origin: 'https://evil-phishing.site',
      },
    });
    expect(csrfRes.statusCode).toBe(403);
    expect(csrfRes.json().error).toBe(ERROR_CODES.FORBIDDEN);

    // Trusted origin succeeds normally.
    const trusted = track(
      await connectSocket(baseUrl, user.socketToken, { Origin: 'http://localhost:5173' }),
    );
    expect(trusted.connected).toBe(true);
  });

  it('Buffer bomb (>16KB WS, >32KB REST) and per-IP socket flood (6th socket blocked)', async () => {
    const { baseUrl, cookieName } = await boot();

    // 1. REST body > 32 KB returns 413.
    const user0 = await loginDev(app!, cookieName, 'flood_u0');
    const hugeRest = await app!.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      headers: { cookie: user0.cookie },
      payload: { displayName: 'A'.repeat(40 * 1024) },
    });
    expect(hugeRest.statusCode).toBe(413);

    // 2. Oversized > 16 KB WS event disconnects client cleanly without harming server health.
    const bombSock = track(
      await connectSocket(baseUrl, user0.socketToken, { 'x-forwarded-for': '203.0.113.10' }),
    );
    const disconnectPromise = new Promise<void>((resolve) => {
      bombSock.once('disconnect', () => resolve());
    });
    (bombSock as unknown as { emit: (e: string, p: unknown) => void }).emit('match:sync', {
      matchId: 'X'.repeat(20 * 1024),
    });
    await disconnectPromise;
    expect((await app!.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);

    // 3. Open 5 concurrent sockets from the same IP -> 6th MUST be rejected with RATE_LIMITED!
    const sharedIp = { 'x-forwarded-for': '203.0.113.50' };
    const usersList = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) => loginDev(app!, cookieName, `ipcap_u${n}`)),
    );
    const kept: TestSocket[] = [];
    for (let i = 0; i < 5; i++) {
      kept.push(track(await connectSocket(baseUrl, usersList[i]!.socketToken, sharedIp)));
    }
    await expect(connectSocket(baseUrl, usersList[5]!.socketToken, sharedIp)).rejects.toThrow(
      ERROR_CODES.RATE_LIMITED,
    );

    // Releasing one slot allows the 6th socket to connect cleanly.
    const closedOne = new Promise<void>((resolve) => {
      kept[0]!.once('disconnect', () => resolve());
    });
    kept[0]!.disconnect();
    await closedOne;
    await new Promise((r) => setTimeout(r, 30));
    const recovered = track(await connectSocket(baseUrl, usersList[5]!.socketToken, sharedIp));
    expect(recovered.connected).toBe(true);
  });

  it('XSS & spoofing defense: rejects <script>, control chars, and homograph display names', async () => {
    const { cookieName } = await boot();
    const u = await loginDev(app!, cookieName, 'xss_tester');

    for (const badName of ['<script>alert(1)</script>', 'ok\x00name', 'Ｓｏｎｕ', 'a']) {
      const res = await app!.inject({
        method: 'PATCH',
        url: '/api/v1/profile',
        headers: { cookie: u.cookie },
        payload: { displayName: badName },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe(ERROR_CODES.INVALID_PAYLOAD);
    }

    const ok = await app!.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      headers: { cookie: u.cookie },
      payload: { displayName: 'Sonu_Pro.1' },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('Banned token reuse & daily-bonus rate limit: caches banned:{userId}, kills cookies/sockets instantly', async () => {
    const { baseUrl, cookieName } = await boot();
    const admin = await loginDev(app!, cookieName, 'admin', 'ADMIN');
    const target = await loginDev(app!, cookieName, 'ban_target');

    // Daily bonus endpoint rate limit (5 req/min/IP) -> 6th returns 429.
    for (let i = 0; i < 5; i++) {
      const res = await app!.inject({
        method: 'POST',
        url: '/api/v1/wallet/daily-bonus',
        headers: { cookie: target.cookie, 'x-forwarded-for': '198.51.100.77' },
      });
      expect(res.statusCode).toBe(200);
    }
    const bonusLimited = await app!.inject({
      method: 'POST',
      url: '/api/v1/wallet/daily-bonus',
      headers: { cookie: target.cookie, 'x-forwarded-for': '198.51.100.77' },
    });
    expect(bonusLimited.statusCode).toBe(429);

    // Connect live socket, then ban -> Redis ban cache populated, cookie & socket dead immediately!
    const liveSock = track(await connectSocket(baseUrl, target.socketToken));
    const kickedPromise = waitForEvent(liveSock, 'session:kicked');

    const banRes = await app!.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${target.userId}/ban`,
      headers: { cookie: admin.cookie },
      payload: { banned: true, reason: 'Security test ban' },
    });
    expect(banRes.statusCode).toBe(200);
    await kickedPromise;
    expect(await redis.get(redisKeys.bannedUser(target.userId))).toBe('1');

    expect(
      (await app!.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: target.cookie } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app!.inject({
          method: 'POST',
          url: '/api/v1/wallet/daily-bonus',
          headers: { cookie: target.cookie, 'x-forwarded-for': '198.51.100.78' },
        })
      ).statusCode,
    ).toBe(403);
    await expect(connectSocket(baseUrl, target.socketToken)).rejects.toThrow(ERROR_CODES.USER_BANNED);

    // Unbanning clears Redis ban cache and restores access.
    await app!.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${target.userId}/ban`,
      headers: { cookie: admin.cookie },
      payload: { banned: false, reason: 'Ban lifted' },
    });
    expect(await redis.get(redisKeys.bannedUser(target.userId))).toBeNull();
    expect(
      (await app!.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: target.cookie } }))
        .statusCode,
    ).toBe(200);
  });

  it('Production safety gates: loadConfig hard-fails on unsafe production env combinations', () => {
    const validProd = {
      NODE_ENV: 'production',
      JWT_SESSION_SECRET: 'prod-k9x2m7q4v8b1n5c3z6w0p2r8t4y7u9i1',
      JWT_SOCKET_SECRET: 'prod-a1s3d5f7g9h2j4k6l8z0x2c4v6b8n0m2',
      ENABLE_DEV_AUTH: 'false',
      DEV_EMBEDDED_STORES: 'false',
      COOKIE_SECURE: 'true',
    };

    expect(() => makeTestConfig({ ...validProd })).not.toThrow();
    expect(() => makeTestConfig({ ...validProd, ENABLE_DEV_AUTH: 'true' })).toThrow(
      /ENABLE_DEV_AUTH/,
    );
    expect(() => makeTestConfig({ ...validProd, DEV_EMBEDDED_STORES: 'true' })).toThrow(
      /DEV_EMBEDDED_STORES/,
    );
    expect(() => makeTestConfig({ ...validProd, COOKIE_SECURE: 'false' })).toThrow(
      /COOKIE_SECURE/,
    );
    expect(() => makeTestConfig({ ...validProd, JWT_SESSION_SECRET: 'too-short-secret-123' })).toThrow(
      /JWT secrets/,
    );
    expect(() =>
      makeTestConfig({
        ...validProd,
        JWT_SESSION_SECRET: 'replace-with-a-random-32-byte-session-secret-dev-only',
      }),
    ).toThrow(/JWT secrets/);
  });

  it('Edge origin secret guard & Cache-Control: blocks direct origin hits missing x-edge-secret while allowing /healthz', async () => {
    const edgeSecret = 'cf-edge-shared-secret-9876543210';
    const config = makeTestConfig({
      NODE_ENV: 'development',
      ENABLE_DEV_AUTH: 'true',
      EDGE_ORIGIN_SECRET: edgeSecret,
      CORS_ORIGINS: 'http://localhost:5173',
    });
    app = await buildApp(
      {
        config,
        db: dbHandle.db,
        redis,
        pingDb: async () => true,
        pingRedis: async () => true,
        googleVerifier: mockGoogle(),
      },
      { attachRealtime: true },
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // /healthz remains accessible without x-edge-secret for Render/UptimeRobot.
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);

    // Direct REST call missing or mismatching x-edge-secret -> 403 FORBIDDEN.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me' })).statusCode).toBe(403);
    const badEdge = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { 'x-edge-secret': 'wrong-secret' },
    });
    expect(badEdge.statusCode).toBe(403);
    expect(badEdge.json().error).toBe(ERROR_CODES.FORBIDDEN);

    // Valid x-edge-secret passes edge guard and returns Cache-Control: no-store, private on /api/v1/*.
    const devLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/dev',
      headers: { 'x-edge-secret': edgeSecret },
      payload: { username: 'edge_ok' },
    });
    expect(devLogin.statusCode).toBe(201);
    expect(devLogin.headers['cache-control']).toBe('no-store, private');
    const token = (devLogin.json() as { socketToken: string }).socketToken;

    // Socket.IO handshake missing/wrong x-edge-secret rejected; valid connects!
    await expect(connectSocket(baseUrl, token)).rejects.toThrow();
    await expect(
      connectSocket(baseUrl, token, { 'x-edge-secret': 'wrong-secret' }),
    ).rejects.toThrow();
    const okSock = track(await connectSocket(baseUrl, token, { 'x-edge-secret': edgeSecret }));
    expect(okSock.connected).toBe(true);
  });

  it('404 scanner burst guard: >20 unknown routes in 60s triggers 15m IP block (429)', async () => {
    const { cookieName } = await boot();
    const user = await loginDev(app!, cookieName, 'scan_check');
    const scannerIp = '198.51.100.200';

    for (let i = 0; i < 20; i++) {
      const res = await app!.inject({
        method: 'GET',
        url: `/wp-admin-probe-${i}`,
        headers: { 'x-forwarded-for': scannerIp },
      });
      expect(res.statusCode).toBe(404);
    }

    // 21st unknown route trips temporary block and returns 429.
    const tripped = await app!.inject({
      method: 'GET',
      url: '/.env',
      headers: { 'x-forwarded-for': scannerIp },
    });
    expect(tripped.statusCode).toBe(429);
    expect(await redis.get(redisKeys.scannerBlock(scannerIp))).toBe('1');

    // Subsequent valid route from the blocked IP is also rejected with 429.
    const blockedValid = await app!.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: user.cookie, 'x-forwarded-for': scannerIp },
    });
    expect(blockedValid.statusCode).toBe(429);

    // /healthz stays reachable regardless.
    expect(
      (await app!.inject({ method: 'GET', url: '/healthz', headers: { 'x-forwarded-for': scannerIp } }))
        .statusCode,
    ).toBe(200);
  });

  it('Room-code brute-force lockout: >10 failed lookups/min/IP across REST & WS returns 429/RATE_LIMITED', async () => {
    const { baseUrl, cookieName } = await boot();
    const user = await loginDev(app!, cookieName, 'brute_room');
    const attackerIp = '198.51.100.210';
    const sock = track(
      await connectSocket(baseUrl, user.socketToken, { 'x-forwarded-for': attackerIp }),
    );

    // 6 failed REST lookups (valid 6-char codes from safe alphabet)
    for (let i = 0; i < 6; i++) {
      const res = await app!.inject({
        method: 'GET',
        url: `/api/v1/rooms/AAAAA${i + 2}`,
        headers: { cookie: user.cookie, 'x-forwarded-for': attackerIp },
      });
      expect(res.statusCode).toBe(404);
    }

    // 4 failed WS lookups (total 10 misses shared across REST + WS)
    for (let i = 0; i < 4; i++) {
      const ack = await sock.emitWithAck('room:join', { roomCode: `BBBBB${i + 2}` });
      expect(ack).toMatchObject({ ok: false, error: ERROR_CODES.ROOM_NOT_FOUND });
    }

    // 11th attempt hits shared brute-force lockout on BOTH WS and REST!
    const blockedWs = await sock.emitWithAck('room:join', { roomCode: 'CCCC23' });
    expect(blockedWs).toMatchObject({ ok: false, error: ERROR_CODES.RATE_LIMITED });

    const blockedRest = await app!.inject({
      method: 'GET',
      url: '/api/v1/rooms/CCCC23',
      headers: { cookie: user.cookie, 'x-forwarded-for': attackerIp },
    });
    expect(blockedRest.statusCode).toBe(429);
  });
});
