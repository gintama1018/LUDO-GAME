import { randomInt } from 'node:crypto';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SocketData,
} from '@ludo/shared';
import type { Server, Socket } from 'socket.io';

export type TypedIoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export type TypedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export interface RealtimeTimingConfig {
  readonly turnDurationMs: number;
  readonly autoMoveDelayMs: number;
  readonly botDelayMinMs: number;
  readonly botDelayMaxMs: number;
  readonly matchmakingTickMs: number;
  readonly botFallbackMs: number;
  readonly wsAbuseViolationLimit: number;
  readonly diceRng: () => number;
  readonly nowMs: () => number;
}

export const DEFAULT_REALTIME_TIMING: RealtimeTimingConfig = {
  turnDurationMs: 15_000,
  autoMoveDelayMs: 350,
  botDelayMinMs: 900,
  botDelayMaxMs: 1_600,
  matchmakingTickMs: 1_000,
  botFallbackMs: 12_000,
  wsAbuseViolationLimit: 5,
  diceRng: () => randomInt(1, 7),
  nowMs: () => Date.now(),
};

export interface RealtimeAdminStats {
  readonly onlineSockets: number;
  readonly activeMatches: number;
  readonly queuedPlayers: number;
}

export interface RealtimeService {
  readonly io: TypedIoServer;
  readonly getOverviewStats: () => Promise<RealtimeAdminStats>;
  readonly disconnectBannedUser: (userId: string, reason: string) => Promise<void>;
  readonly close: () => Promise<void>;
}
