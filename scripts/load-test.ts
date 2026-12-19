import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
  ClientToServerEvents,
  MatchDiceRolledEvent,
  MatchEndedEvent,
  MatchState,
  MatchTokenMovedEvent,
  ServerToClientEvents,
} from '../packages/shared/dist/index.js';
import { buildApp } from '../apps/server/src/app.js';
import { loadConfig } from '../apps/server/src/config.js';
import type { AppDatabase } from '../apps/server/src/db/client.js';
import { loadInitMigrationSql } from '../apps/server/src/db/migrate.js';
import * as schema from '../apps/server/src/db/schema.js';
import { seedSystemWallets } from '../apps/server/src/db/seed.js';
import { createInMemoryRedis } from '../apps/server/src/redis/inMemory.js';
import { AppError } from '../apps/server/src/services/errors.js';
import { getSystemBalanceSum } from '../apps/server/src/services/ledger.js';

type LoadSocket = {
  connected: boolean;
  on: (event: string, listener: (...args: any[]) => void) => void;
  once: (event: string, listener: (...args: any[]) => void) => void;
  off: (event: string, listener: (...args: any[]) => void) => void;
  disconnect: () => void;
  emitWithAck: (event: string, payload: unknown) => Promise<any>;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPkgJson = path.resolve(__dirname, '../apps/server/package.json');
const serverRequire = createRequire(serverPkgJson);

async function loadServerDeps() {
  const socketClientPath = serverRequire.resolve('socket.io-client');
  const pglitePath = serverRequire.resolve('@electric-sql/pglite');
  const drizzlePglitePath = serverRequire.resolve('drizzle-orm/pglite');

  const [{ io: createSocket }, { PGlite }, { drizzle }] = await Promise.all([
    import(pathToFileURL(socketClientPath).href) as Promise<{
      io: (url: string, opts: Record<string, unknown>) => LoadSocket;
    }>,
    import(pathToFileURL(pglitePath).href) as Promise<{ PGlite: new () => { exec: (sql: string) => Promise<unknown>; close: () => Promise<void> } }>,
    import(pathToFileURL(drizzlePglitePath).href) as Promise<{ drizzle: (pg: unknown, cfg: unknown) => unknown }>,
  ]);

  return { createSocket, PGlite, drizzle };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function parseUrlArg(): string | null {
  const idx = process.argv.indexOf('--url');
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1]!.replace(/\/+$/, '');
  }
  return null;
}

interface PlayerSession {
  idx: number;
  userId: string;
  socketToken: string;
  socket: LoadSocket;
  matchId: string | null;
  seat: number | null;
  state: MatchState | null;
  ended: boolean;
  acting: boolean;
  recheckNeeded: boolean;
  chaosDone: boolean;
}

async function runLoadTest(): Promise<void> {
  const PLAYER_COUNT = 100;
  const ROOMS_EXPECTED = 25;
  const CHAOS_COUNT = 10; // 10% disconnect + match:sync rejoin chaos
  const TIER = 100;

  const { createSocket, PGlite, drizzle } = await loadServerDeps();
  const remoteUrl = parseUrlArg();

  let baseUrl = remoteUrl ?? '';
  let embeddedDb: AppDatabase | null = null;
  let closeEmbedded: (() => Promise<void>) | null = null;

  if (!remoteUrl) {
    const pg = new PGlite();
    await pg.exec(await loadInitMigrationSql());
    const db = drizzle(pg, { schema }) as AppDatabase;
    await seedSystemWallets(db);
    const redis = createInMemoryRedis();

    const config = loadConfig({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: '3001',
      LOG_LEVEL: 'silent',
      CORS_ORIGINS: 'http://127.0.0.1',
      PUBLIC_APP_URL: 'http://127.0.0.1',
      DATABASE_URL: 'postgres://embedded',
      REDIS_URL: 'redis://embedded',
      JWT_SESSION_SECRET: 'load-test-session-secret-32-chars-min',
      JWT_SOCKET_SECRET: 'load-test-socket-secret-32-chars-min1',
      ENABLE_DEV_AUTH: 'true',
      DEV_EMBEDDED_STORES: 'true',
      ADMIN_EMAILS: 'admin@dev.local',
    });

    const app = await buildApp(
      {
        config,
        db,
        redis,
        pingDb: async () => true,
        pingRedis: async () => true,
        googleVerifier: {
          async verifyIdToken() {
            throw new AppError('UNAUTHORIZED', 'Unused in load test', 401);
          },
        },
      },
      {
        attachRealtime: true,
        realtimeTiming: {
          turnDurationMs: 25_000,
          autoMoveDelayMs: 5,
          matchmakingTickMs: 50,
          botFallbackMs: 30_000,
          wsAbuseViolationLimit: 100,
        },
      },
    );

    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
    embeddedDb = db;
    closeEmbedded = async () => {
      await app.close();
      await pg.close();
    };
  }

  let peakRssBytes = process.memoryUsage().rss;
  const memSampler = setInterval(() => {
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
  }, 150);

  const latenciesMs: number[] = [];
  const completedMatches = new Set<string>();
  const chaosRejoined = new Set<number>();
  let errorCount = 0;
  const startedAt = performance.now();

  const sessions: PlayerSession[] = [];

  try {
    console.info(`Starting 100-CCU load test against ${baseUrl} (${ROOMS_EXPECTED} QUICK_4P rooms, ${CHAOS_COUNT} chaos reconnects)...`);

    // 1. Provision 100 players via dev login in batches of 10.
    for (let batch = 0; batch < PLAYER_COUNT; batch += 10) {
      const promises = Array.from({ length: 10 }, async (_, offset) => {
        const idx = batch + offset;
        const username = `load_p${String(idx + 1).padStart(3, '0')}`;
        const fakeIp = `10.10.${Math.floor(idx / 250)}.${(idx % 250) + 1}`;
        const res = await fetch(`${baseUrl}/api/v1/auth/dev`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': fakeIp,
          },
          body: JSON.stringify({ username, role: 'PLAYER' }),
        });
        if (!res.ok) {
          errorCount += 1;
          throw new Error(`Dev login failed for ${username}: ${res.status}`);
        }
        const json = (await res.json()) as { user: { id: string }; socketToken: string };
        return { idx, userId: json.user.id, socketToken: json.socketToken, fakeIp };
      });

      const created = await Promise.all(promises);
      for (const info of created) {
        const socket = await new Promise<LoadSocket>((resolve, reject) => {
          const s = createSocket(baseUrl, {
            auth: { token: info.socketToken },
            extraHeaders: { 'x-forwarded-for': info.fakeIp },
            transports: ['websocket'],
            forceNew: true,
            reconnection: false,
          });
          s.once('connect', () => resolve(s));
          s.once('connect_error', (err: Error) => reject(err));
        });

        sessions.push({
          idx: info.idx,
          userId: info.userId,
          socketToken: info.socketToken,
          socket,
          matchId: null,
          seat: null,
          state: null,
          ended: false,
          acting: false,
          recheckNeeded: false,
          chaosDone: false,
        });
      }
    }

    const measureAck = async (socket: LoadSocket, event: string, payload: unknown): Promise<any> => {
      const t0 = performance.now();
      const ack = await socket.emitWithAck(event, payload);
      latenciesMs.push(performance.now() - t0);
      return ack;
    };

    const maybeAct = async (session: PlayerSession): Promise<void> => {
      if (session.acting) {
        session.recheckNeeded = true;
        return;
      }
      if (session.ended || !session.matchId || !session.state || session.seat === null) return;
      if (!session.socket.connected) return;
      if (session.state.phase === 'COMPLETED' || session.state.activeSeat !== session.seat) return;

      session.acting = true;
      try {
        do {
          session.recheckNeeded = false;
          if (session.ended || !session.socket.connected || !session.state) break;
          if (session.state.phase === 'COMPLETED' || session.state.activeSeat !== session.seat) break;

          const snap = session.state;
          if (snap.phase === 'AWAITING_ROLL') {
            const ack = await measureAck(session.socket, 'match:roll', {
              matchId: session.matchId,
              expectedVersion: snap.stateVersion,
            });
            if (!ack.ok && ack.error === 'RATE_LIMITED') {
              await sleep(260);
              session.recheckNeeded = true;
            }
          } else if (snap.phase === 'AWAITING_MOVE') {
            const me = snap.players.find((p) => p.seatIndex === session.seat);
            const tok = [...snap.legalTokenIndices].sort(
              (a, b) => (me?.tokens[b]?.progress ?? -1) - (me?.tokens[a]?.progress ?? -1),
            )[0];
            if (tok === undefined) break;
            const ack = await measureAck(session.socket, 'match:move', {
              matchId: session.matchId,
              tokenIndex: tok,
              expectedVersion: snap.stateVersion,
            });
            if (!ack.ok && ack.error === 'RATE_LIMITED') {
              await sleep(260);
              session.recheckNeeded = true;
            }
          }
        } while (session.recheckNeeded && !session.ended && session.socket.connected);
      } catch {
        // Ignore transient disconnect error during chaos rejoin; match:sync recovers cleanly.
      } finally {
        session.acting = false;
      }
    };

    const wireSessionEvents = (session: PlayerSession): void => {
      session.socket.on('match:state_snapshot', ({ state }: { state: MatchState }) => {
        session.state = state;
        const me = state.players.find((p) => p.userId === session.userId);
        if (me) session.seat = me.seatIndex;
        void maybeAct(session);
      });

      session.socket.on('match:dice_rolled', (ev: MatchDiceRolledEvent) => {
        if (!session.state || ev.stateVersion <= session.state.stateVersion) return;
        session.state = {
          ...session.state,
          stateVersion: ev.stateVersion,
          phase: ev.turnPassed ? 'AWAITING_ROLL' : 'AWAITING_MOVE',
          activeSeat: ev.nextActiveSeat,
          currentDice: ev.turnPassed ? null : ev.dice,
          legalTokenIndices: ev.legalTokenIndices,
          turnExpiresAtMs: ev.turnExpiresAtMs,
          serverNowMs: ev.serverNowMs,
        };
        void maybeAct(session);
      });

      session.socket.on('match:token_moved', (ev: MatchTokenMovedEvent) => {
        if (!session.state || ev.stateVersion <= session.state.stateVersion) return;
        const capturedSet = new Set(ev.captured.map((c) => `${c.seat}:${c.tokenIndex}`));
        session.state = {
          ...session.state,
          stateVersion: ev.stateVersion,
          phase: 'AWAITING_ROLL',
          activeSeat: ev.nextActiveSeat,
          currentDice: null,
          legalTokenIndices: [],
          turnExpiresAtMs: ev.turnExpiresAtMs,
          serverNowMs: ev.serverNowMs,
          players: session.state.players.map((p) => {
            if (p.seatIndex === ev.seat) {
              return {
                ...p,
                tokens: p.tokens.map((t) =>
                  t.index === ev.tokenIndex ? { ...t, progress: ev.toProgress } : t,
                ) as MatchState['players'][number]['tokens'],
              };
            }
            if (ev.captured.some((c) => c.seat === p.seatIndex)) {
              return {
                ...p,
                tokens: p.tokens.map((t) =>
                  capturedSet.has(`${p.seatIndex}:${t.index}`) ? { ...t, progress: -1 } : t,
                ) as MatchState['players'][number]['tokens'],
              };
            }
            return p;
          }),
        };
        void maybeAct(session);
      });

      session.socket.on('match:ended', (ev: MatchEndedEvent) => {
        session.ended = true;
        completedMatches.add(ev.matchId);
      });
    };

    const chaosIndices = new Set(Array.from({ length: CHAOS_COUNT }, (_, i) => i * 10));

    // 2. Wire listeners + enqueue all 100 players into QUICK_4P tier 100.
    await Promise.all(
      sessions.map(async (session) => {
        wireSessionEvents(session);

        session.socket.on('queue:matched', ({ matchId }: { matchId: string }) => {
          session.matchId = matchId;
          void (async () => {
            const syncAck = await measureAck(session.socket, 'match:sync', { matchId });
            if (syncAck.ok) {
              session.state = syncAck.state;
              const me = (syncAck.state as MatchState).players.find((p) => p.userId === session.userId);
              if (me) session.seat = me.seatIndex;
              void maybeAct(session);
            } else {
              console.error(`Initial sync failed p${session.idx}:`, syncAck);
              errorCount += 1;
            }

            // Inject mid-match disconnect/reconnect chaos on 10% of clients.
            if (chaosIndices.has(session.idx) && !session.chaosDone) {
              session.chaosDone = true;
              await sleep(400);
              if (session.ended) return;
              session.socket.disconnect();
              await sleep(200);
              if (session.ended) return;
              const fakeIp = `10.10.${Math.floor(session.idx / 250)}.${(session.idx % 250) + 1}`;
              const nextSocket = await new Promise<LoadSocket>((resolve, reject) => {
                const s = createSocket(baseUrl, {
                  auth: { token: session.socketToken },
                  extraHeaders: { 'x-forwarded-for': fakeIp },
                  transports: ['websocket'],
                  forceNew: true,
                  reconnection: false,
                });
                s.once('connect', () => resolve(s));
                s.once('connect_error', (err: Error) => reject(err));
              });
              session.socket = nextSocket;
              wireSessionEvents(session);
              const rejoinAck = await measureAck(nextSocket, 'match:sync', { matchId });
              if (rejoinAck.ok) {
                chaosRejoined.add(session.idx);
                session.state = rejoinAck.state;
                const me = (rejoinAck.state as MatchState).players.find((p) => p.userId === session.userId);
                if (me) session.seat = me.seatIndex;
                void maybeAct(session);
              } else {
                console.error(`Chaos rejoin sync failed p${session.idx}:`, rejoinAck);
                errorCount += 1;
              }
            }
          })();
        });

        const ack = await measureAck(session.socket, 'queue:join', {
          mode: 'QUICK_4P',
          tier: TIER,
        });
        if (!ack.ok) {
          errorCount += 1;
          throw new Error(`queue:join failed for player ${session.idx}: ${JSON.stringify(ack)}`);
        }
      }),
    );

    // 3. Wait for all 25 QUICK_4P matches to complete (max 120s).
    const deadline = Date.now() + 120_000;
    while (completedMatches.size < ROOMS_EXPECTED && Date.now() < deadline) {
      await sleep(250);
    }

    const elapsedSec = (performance.now() - startedAt) / 1000;
    const sortedLat = [...latenciesMs].sort((a, b) => a - b);
    const systemSum = embeddedDb ? await getSystemBalanceSum(embeddedDb) : null;
    const peakRssMb = peakRssBytes / (1024 * 1024);

    console.info('\n================ 100-CCU LOAD TEST REPORT ================');
    console.info(`Target:              ${remoteUrl ?? 'Embedded PGlite + In-Memory Redis'}`);
    console.info(`Players / Rooms:     ${PLAYER_COUNT} CCU / ${ROOMS_EXPECTED} QUICK_4P matches`);
    console.info(`Completed Matches:   ${completedMatches.size}/${ROOMS_EXPECTED}`);
    console.info(`Chaos Reconnects:    ${chaosRejoined.size}/${CHAOS_COUNT} succeeded`);
    console.info(`Total WS Acks:       ${sortedLat.length}`);
    console.info(`Ack Latency p50:     ${percentile(sortedLat, 50).toFixed(2)} ms`);
    console.info(`Ack Latency p95:     ${percentile(sortedLat, 95).toFixed(2)} ms`);
    console.info(`Ack Latency p99:     ${percentile(sortedLat, 99).toFixed(2)} ms`);
    console.info(`Peak RSS Memory:     ${peakRssMb.toFixed(1)} MB`);
    console.info(`Elapsed Time:        ${elapsedSec.toFixed(2)} s`);
    console.info(`Errors:              ${errorCount}`);
    if (systemSum !== null) {
      console.info(`Ledger Sum (0 OK):   ${systemSum.toString()}`);
    }
    console.info('==========================================================\n');

    if (
      completedMatches.size !== ROOMS_EXPECTED ||
      chaosRejoined.size !== CHAOS_COUNT ||
      errorCount > 0 ||
      (systemSum !== null && systemSum !== 0n)
    ) {
      process.exitCode = 1;
    }
  } finally {
    clearInterval(memSampler);
    for (const s of sessions) {
      if (s.socket.connected) s.socket.disconnect();
    }
    if (closeEmbedded) {
      await closeEmbedded();
    }
  }
}

runLoadTest().catch((error: unknown) => {
  console.error('Load test crashed:', error);
  process.exit(1);
});
