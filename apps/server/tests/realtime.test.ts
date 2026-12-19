import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  ERROR_CODES,
  type ClientToServerEvents,
  type MatchEndedEvent,
  type MatchState,
  type ServerToClientEvents,
} from '@ludo/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { io as createClient, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ledgerEntries, matchEvents, matches, users, walletAccounts } from '../src/db/schema.js';
import { redisKeys } from '../src/redis/keys.js';
import { AppError } from '../src/services/errors.js';
import type { GoogleTokenVerifier } from '../src/services/auth.js';
import {
  debitMatchEntries,
  getSystemBalanceSum,
  getUserWallet,
} from '../src/services/ledger.js';
import {
  createFakeRedis,
  createTestDb,
  makeTestConfig,
  type FakeRedisHandle,
  type TestDbHandle,
} from './helpers.js';

type TestClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function mockGoogle(): GoogleTokenVerifier {
  return {
    async verifyIdToken() {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'Unused in realtime tests', 401);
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

function connectSocket(baseUrl: string, token: string): Promise<TestClientSocket> {
  return new Promise((resolve, reject) => {
    const socket: TestClientSocket = createClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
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
  socket: TestClientSocket,
  event: K,
  timeoutMs = 5_000,
): Promise<Parameters<ServerToClientEvents[K]>[0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${String(event)}"`));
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Phase 3: Socket.IO v4 Real-Time, Matchmaking, Rooms & Settlement', () => {
  let dbHandle: TestDbHandle;
  let redis: FakeRedisHandle;
  let app: FastifyInstance | null = null;
  const openSockets: TestClientSocket[] = [];

  const track = (s: TestClientSocket): TestClientSocket => {
    openSockets.push(s);
    return s;
  };

  async function bootServer(
    diceRng: () => number,
    timingOverrides: Record<string, number> = {},
  ): Promise<{ baseUrl: string; cookieName: string }> {
    const config = makeTestConfig({ NODE_ENV: 'development', ENABLE_DEV_AUTH: 'true' });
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
          turnDurationMs: 10_000,
          autoMoveDelayMs: 10,
          botDelayMinMs: 10,
          botDelayMaxMs: 10,
          matchmakingTickMs: 30,
          botFallbackMs: 120,
          wsAbuseViolationLimit: 3,
          diceRng,
          ...timingOverrides,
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

  it('Test 1: 2 real socket.io-client users match via QUICK_2P, play to victory, and settle zero-sum payout', async () => {
    // Deterministic fast dice: Seat 0 sprints all 4 tokens home cleanly (exact home finish inside 51..55), Seat 2 rolls 1.
    let activeMatchId: string | null = null;
    const { baseUrl, cookieName } = await bootServer(
      () => {
        if (!activeMatchId) return 6;
        const raw = redis.rawStrings.get(redisKeys.matchState(activeMatchId))?.value;
        if (!raw) return 6;
        const st = JSON.parse(raw) as MatchState;
        if (st.activeSeat !== 0) return 1;

        const p0 = st.players.find((p) => p.seatIndex === 0)!;
        const finishing = p0.tokens.find((t) => t.progress >= 50 && t.progress < 56);
        if (finishing) {
          return 56 - finishing.progress;
        }
        return st.consecutiveSixes >= 2 ? 5 : 6;
      },
      { autoMoveDelayMs: 5 },
    );

    const p1 = await loginDev(app!, cookieName, 'sonu');
    const p2 = await loginDev(app!, cookieName, 'ananya');
    const s1 = track(await connectSocket(baseUrl, p1.socketToken));
    const s2 = track(await connectSocket(baseUrl, p2.socketToken));

    const matchP1 = waitForEvent(s1, 'queue:matched');
    const matchP2 = waitForEvent(s2, 'queue:matched');

    expect((await s1.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 100 })).ok).toBe(true);
    expect((await s2.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 100 })).ok).toBe(true);

    const [{ matchId }, m2] = await Promise.all([matchP1, matchP2]);
    expect(m2.matchId).toBe(matchId);
    activeMatchId = matchId;

    // Check /auth/me reflects activeMatchId during live game.
    const meRes = await app!.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: p1.cookie },
    });
    expect(meRes.json().activeMatchId).toBe(matchId);

    // Drive match to completion over real Socket.IO events (both clients act only on their turns).
    const endedP1 = waitForEvent(s1, 'match:ended', 25_000);
    const endedP2 = waitForEvent(s2, 'match:ended', 25_000);

    const sync1 = await s1.emitWithAck('match:sync', { matchId });
    const sync2 = await s2.emitWithAck('match:sync', { matchId });
    expect(sync1.ok && sync2.ok).toBe(true);

    const socketsByUser = new Map<string, TestClientSocket>([
      [p1.userId, s1],
      [p2.userId, s2],
    ]);
    let matchOver = false;
    s1.once('match:ended', () => {
      matchOver = true;
    });

    while (!matchOver) {
      const raw = await redis.get(redisKeys.matchState(matchId));
      if (!raw) break;
      const st = JSON.parse(raw) as MatchState;
      if (st.phase === 'COMPLETED') break;
      const active = st.players.find((p) => p.seatIndex === st.activeSeat);
      if (!active || !active.userId) break;
      const sock = socketsByUser.get(active.userId)!;

      // Pace actions cleanly within the 4 events/sec token bucket (Seat 0 gets the majority of turns).
      if (st.phase === 'AWAITING_ROLL') {
        const ack = await sock.emitWithAck('match:roll', { matchId, expectedVersion: st.stateVersion });
        if (!ack.ok && ack.error === ERROR_CODES.RATE_LIMITED) {
          await sleep(270);
        }
      } else if (st.phase === 'AWAITING_MOVE') {
        // Move the furthest-progressed legal token so each token reaches 56 quickly.
        const tok = [...st.legalTokenIndices].sort(
          (a, b) => (active.tokens[b]?.progress ?? -1) - (active.tokens[a]?.progress ?? -1),
        )[0];
        if (tok !== undefined) {
          const ack = await sock.emitWithAck('match:move', {
            matchId,
            tokenIndex: tok,
            expectedVersion: st.stateVersion,
          });
          if (!ack.ok && ack.error === ERROR_CODES.RATE_LIMITED) {
            await sleep(270);
          }
        }
      }
      await sleep(active.seatIndex === 0 ? 260 : 20);
    }

    const [end1, end2]: [MatchEndedEvent, MatchEndedEvent] = await Promise.all([endedP1, endedP2]);
    const winnerId = end1.rankings[0]?.userId;
    expect(winnerId).toBeTruthy();

    const winnerEnd = winnerId === p1.userId ? end1 : end2;
    const loserEnd = winnerId === p1.userId ? end2 : end1;
    expect(winnerEnd.newWalletBalance).toBe(600);
    expect(loserEnd.newWalletBalance).toBe(400);

    // Verify Postgres cold records & zero-sum ledger invariant.
    const [matchRow] = await dbHandle.db.select().from(matches).where(eq(matches.id, matchId));
    expect(matchRow?.status).toBe('COMPLETED');
    expect(matchRow?.winnerUserId).toBe(winnerId);

    const [eventsRow] = await dbHandle.db
      .select()
      .from(matchEvents)
      .where(eq(matchEvents.matchId, matchId));
    expect(Array.isArray(eventsRow?.eventsJson)).toBe(true);
    expect((eventsRow?.eventsJson as unknown[]).length).toBeGreaterThan(10);

    const [winnerUser] = await dbHandle.db.select().from(users).where(eq(users.id, winnerId!));
    expect(winnerUser?.gamesPlayed).toBe(1);
    expect(winnerUser?.gamesWon).toBe(1);
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);

    // Active match cleared after settlement.
    expect(await redis.get(redisKeys.userActiveMatch(p1.userId))).toBeNull();
    expect(await redis.get(redisKeys.userActiveMatch(p2.userId))).toBeNull();
  }, 45_000);

  it('Test 2: forced disconnect notifies opponent, timeout auto-plays, and reconnect syncs cleanly', async () => {
    const { baseUrl, cookieName } = await bootServer(() => 6, { turnDurationMs: 250 });
    const p1 = await loginDev(app!, cookieName, 'disc_p1');
    const p2 = await loginDev(app!, cookieName, 'disc_p2');

    let s1 = track(await connectSocket(baseUrl, p1.socketToken));
    const s2 = track(await connectSocket(baseUrl, p2.socketToken));

    const matchP1 = waitForEvent(s1, 'queue:matched');
    const matchP2 = waitForEvent(s2, 'queue:matched');
    await s1.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 0 });
    await s2.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 0 });
    const [{ matchId }] = await Promise.all([matchP1, matchP2]);

    await s1.emitWithAck('match:sync', { matchId });
    await s2.emitWithAck('match:sync', { matchId });

    // Force p1 disconnect -> p2 observes offline status -> turn timeout triggers auto-play!
    const offlinePromise = waitForEvent(s2, 'match:player_status');
    const autoPlayPromise = waitForEvent(s2, 'match:auto_played');
    s1.disconnect();

    const offline = await offlinePromise;
    expect(offline).toMatchObject({ matchId, seat: 0, connected: false, forfeited: false });

    const autoPlayed = await autoPlayPromise;
    expect(autoPlayed).toMatchObject({ matchId, seat: 0, missedTurns: 1, reason: 'TIMEOUT' });

    // Reconnect p1 and sync -> p2 sees connected: true!
    const onlinePromise = waitForEvent(s2, 'match:player_status');
    s1 = track(await connectSocket(baseUrl, p1.socketToken));
    const syncRes = await s1.emitWithAck('match:sync', { matchId });
    expect(syncRes.ok).toBe(true);
    if (syncRes.ok) {
      expect(syncRes.state.players[0]?.connected).toBe(true);
      expect(syncRes.state.players[0]?.missedTurns).toBe(1);
    }
    const online = await onlinePromise;
    expect(online).toMatchObject({ matchId, seat: 0, connected: true, forfeited: false });
  });

  it('Test 3: 3 consecutive turn timeouts forfeit player in 2P and immediately settle winner', async () => {
    // Roll 2 so active seat 0 passes turn after auto-play? No: keep active seat 0 rolling 6 -> keeps turn -> hits 3 misses fast!
    const { baseUrl, cookieName } = await bootServer(() => 6, { turnDurationMs: 120 });
    const p1 = await loginDev(app!, cookieName, 'afk_p1');
    const p2 = await loginDev(app!, cookieName, 'stay_p2');

    const s1 = track(await connectSocket(baseUrl, p1.socketToken));
    const s2 = track(await connectSocket(baseUrl, p2.socketToken));

    const matchP1 = waitForEvent(s1, 'queue:matched');
    const matchP2 = waitForEvent(s2, 'queue:matched');
    await s1.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 100 });
    await s2.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 100 });
    const [{ matchId }] = await Promise.all([matchP1, matchP2]);

    const endedP2 = waitForEvent(s2, 'match:ended', 5_000);
    await s1.emitWithAck('match:sync', { matchId });
    await s2.emitWithAck('match:sync', { matchId });

    // p1 sits idle on bonus 6s until 3rd consecutive timeout triggers forfeit.
    const ended = await endedP2;
    expect(ended.winnerSeat).toBe(2);
    expect(ended.newWalletBalance).toBe(600);
    expect((await getUserWallet(dbHandle.db, p1.userId)).balance).toBe(400n);
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);

    const [escrow] = await dbHandle.db
      .select({ balance: walletAccounts.balance })
      .from(walletAccounts)
      .where(sql`${walletAccounts.accountType} = 'MATCH_ESCROW' AND ${walletAccounts.userId} IS NULL`);
    expect(escrow?.balance).toBe(0n);
  });

  it('Test 4: QUICK_2P bot fallback triggers, bot wins, and escrow sweeps to SYSTEM_FEE via match_bot_win', async () => {
    // Alternate 6, 5 whenever Bot (Seat 2) rolls; give Human (Seat 0) 1 so human stays in yard!
    let botRollToggle = 0;
    let activeMatchId: string | null = null;
    const { baseUrl, cookieName } = await bootServer(
      () => {
        if (!activeMatchId) return 1;
        // Peek synchronously via rawStrings map to determine active seat.
        const raw = redis.rawStrings.get(redisKeys.matchState(activeMatchId))?.value;
        if (!raw) return 1;
        const st = JSON.parse(raw) as MatchState;
        if (st.activeSeat === 2) {
          return botRollToggle++ % 2 === 0 ? 6 : 5;
        }
        return 1;
      },
      { botFallbackMs: 80, matchmakingTickMs: 25, turnDurationMs: 60, botDelayMinMs: 5, botDelayMaxMs: 5 },
    );

    const human = await loginDev(app!, cookieName, 'solo_human');
    const sHuman = track(await connectSocket(baseUrl, human.socketToken));

    const matchedPromise = waitForEvent(sHuman, 'queue:matched', 3_000);
    const endedPromise = waitForEvent(sHuman, 'match:ended', 15_000);

    expect((await sHuman.emitWithAck('queue:join', { mode: 'QUICK_2P', tier: 100 })).ok).toBe(true);
    const { matchId } = await matchedPromise;
    activeMatchId = matchId;

    const sync = await sHuman.emitWithAck('match:sync', { matchId });
    expect(sync.ok).toBe(true);
    if (sync.ok) {
      expect(sync.state.players.some((p) => p.isBot)).toBe(true);
    }

    const ended = await endedPromise;
    expect(ended.winnerSeat).toBe(2); // Bot seat won!
    expect(ended.newWalletBalance).toBe(400);

    const [fee] = await dbHandle.db
      .select({ balance: walletAccounts.balance })
      .from(walletAccounts)
      .where(sql`${walletAccounts.accountType} = 'SYSTEM_FEE' AND ${walletAccounts.userId} IS NULL`);
    // Full 2-seat pool (human 100 + bot stake 100 from SYSTEM_BONUS) swept to SYSTEM_FEE!
    expect(fee?.balance).toBe(200n);

    const [bonusAcct] = await dbHandle.db
      .select({ balance: walletAccounts.balance })
      .from(walletAccounts)
      .where(sql`${walletAccounts.accountType} = 'SYSTEM_BONUS' AND ${walletAccounts.userId} IS NULL`);
    expect(bonusAcct?.balance).toBe(-600n); // -500 signup bonus + -100 bot stake

    const [escrow] = await dbHandle.db
      .select({ balance: walletAccounts.balance })
      .from(walletAccounts)
      .where(sql`${walletAccounts.accountType} = 'MATCH_ESCROW' AND ${walletAccounts.userId} IS NULL`);
    expect(escrow?.balance).toBe(0n);

    const botStakeEntries = await dbHandle.db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.entryType, 'BOT_STAKE'));
    expect(botStakeEntries).toHaveLength(2);
    expect(botStakeEntries[0]?.idempotencyKey).toBe(`match_bot_stake:${matchId}:seat:2:leg:0`);

    const botEntries = await dbHandle.db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.entryType, 'BOT_WIN_SWEEP'));
    expect(botEntries).toHaveLength(2);
    expect(botEntries[0]?.idempotencyKey).toBe(`match_bot_win:${matchId}:leg:0`);
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);
  }, 20_000);

  it('Test 5: Private room REST create -> friend join -> non-host start rejected -> host start launches match', async () => {
    const { baseUrl, cookieName } = await bootServer(() => 3);
    const host = await loginDev(app!, cookieName, 'host_user');
    const friend = await loginDev(app!, cookieName, 'friend_user');

    const createRes = await app!.inject({
      method: 'POST',
      url: '/api/v1/rooms/create',
      headers: { cookie: host.cookie },
      payload: { maxPlayers: 2, entryFee: 100 },
    });
    expect(createRes.statusCode).toBe(201);
    const { roomCode, shareUrl } = createRes.json() as { roomCode: string; shareUrl: string };
    expect(roomCode).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
    expect(shareUrl).toContain(`/room/${roomCode}`);

    const getRes = await app!.inject({
      method: 'GET',
      url: `/api/v1/rooms/${roomCode}`,
      headers: { cookie: friend.cookie },
    });
    expect(getRes.statusCode).toBe(200);

    const sHost = track(await connectSocket(baseUrl, host.socketToken));
    const sFriend = track(await connectSocket(baseUrl, friend.socketToken));

    expect((await sHost.emitWithAck('room:join', { roomCode })).ok).toBe(true);
    const updatedPromise = waitForEvent(sHost, 'room:updated');
    const friendJoin = await sFriend.emitWithAck('room:join', { roomCode });
    expect(friendJoin.ok).toBe(true);
    const roomUpdate = await updatedPromise;
    expect(roomUpdate.players).toHaveLength(2);

    // Non-host cannot start!
    const deniedStart = await sFriend.emitWithAck('room:start', { roomCode });
    expect(deniedStart).toEqual({
      ok: false,
      error: ERROR_CODES.UNAUTHORIZED,
      message: 'Only the host can start the match',
    });

    // Host starts -> both receive queue:matched and debits happen cleanly.
    const matchedHost = waitForEvent(sHost, 'queue:matched');
    const matchedFriend = waitForEvent(sFriend, 'queue:matched');
    expect((await sHost.emitWithAck('room:start', { roomCode })).ok).toBe(true);
    const [mH, mF] = await Promise.all([matchedHost, matchedFriend]);
    expect(mH.matchId).toBe(mF.matchId);
    expect((await getUserWallet(dbHandle.db, host.userId)).balance).toBe(400n);
    expect((await getUserWallet(dbHandle.db, friend.userId)).balance).toBe(400n);
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);
  });

  it('Test 6: WS rate limit triggers RATE_LIMITED, admin overview shows live stats, ban disconnects & blocks reconnect', async () => {
    const { baseUrl, cookieName } = await bootServer(() => 4, { wsAbuseViolationLimit: 5 });
    const admin = await loginDev(app!, cookieName, 'admin', 'ADMIN');
    const abuser = await loginDev(app!, cookieName, 'abuser');

    const sAbuser = track(await connectSocket(baseUrl, abuser.socketToken));
    await sAbuser.emitWithAck('queue:join', { mode: 'QUICK_4P', tier: 0 });
    await sleep(50);

    // Admin overview reports real live socket & queued player count.
    const overview = await app!.inject({
      method: 'GET',
      url: '/api/v1/admin/overview',
      headers: { cookie: admin.cookie },
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toMatchObject({ onlineSockets: 1, queuedPlayers: 1 });

    // Burst past 6 events rapidly -> hits RATE_LIMITED!
    const acks = await Promise.all(
      Array.from({ length: 8 }, () => sAbuser.emitWithAck('queue:leave', {})),
    );
    expect(acks.some((a) => !a.ok && a.error === ERROR_CODES.RATE_LIMITED)).toBe(true);

    // Admin bans abuser -> live socket kicked immediately!
    const kickedPromise = waitForEvent(sAbuser, 'session:kicked');
    const banRes = await app!.inject({
      method: 'POST',
      url: `/api/v1/admin/users/${abuser.userId}/ban`,
      headers: { cookie: admin.cookie },
      payload: { banned: true, reason: 'Flooding events' },
    });
    expect(banRes.statusCode).toBe(200);
    const kicked = await kickedPromise;
    expect(kicked.reason).toContain('suspended');

    // Reconnection handshake is blocked with USER_BANNED.
    await expect(connectSocket(baseUrl, abuser.socketToken)).rejects.toThrow(ERROR_CODES.USER_BANNED);
  });

  it('Test 7: single-session replacement kicks older tab & debitMatchEntries rolls back atomically on partial insolvency', async () => {
    const { baseUrl, cookieName } = await bootServer(() => 2);
    const u1 = await loginDev(app!, cookieName, 'tab_user');
    const u2 = await loginDev(app!, cookieName, 'rich_user');

    // Confirm production config rejects DEV_EMBEDDED_STORES=true cleanly.
    expect(() =>
      makeTestConfig({ NODE_ENV: 'production', DEV_EMBEDDED_STORES: 'true' }),
    ).toThrow(/DEV_EMBEDDED_STORES/);

    // Atomic multi-debit rollback: u1 cannot afford 600, so u2 (who could afford 400) MUST NOT be charged!
    await expect(
      debitMatchEntries(dbHandle.db, randomUUID(), [
        { userId: u2.userId, entryFee: 400 },
        { userId: u1.userId, entryFee: 600 },
      ]),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_COINS' });
    expect((await getUserWallet(dbHandle.db, u1.userId)).balance).toBe(500n);
    expect((await getUserWallet(dbHandle.db, u2.userId)).balance).toBe(500n);
    expect(await getSystemBalanceSum(dbHandle.db)).toBe(0n);

    // Single active session: second tab emits session:replaced on first tab!
    const firstTab = track(await connectSocket(baseUrl, u1.socketToken));
    const replacedPromise = waitForEvent(firstTab, 'session:replaced');
    const secondTab = track(await connectSocket(baseUrl, u1.socketToken));
    const replaced = await replacedPromise;
    expect(replaced.reason).toContain('another tab');
    expect(secondTab.connected).toBe(true);
  });
});
