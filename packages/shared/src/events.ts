import type { CapturedToken, MatchState, SeatIndex, TokenIndex } from '@ludo/engine';
import type { ErrorCode } from './constants.js';
import type {
  MatchForfeitPayload,
  MatchMovePayload,
  MatchRollPayload,
  MatchSyncPayload,
  QueueJoinPayload,
  QueueLeavePayload,
  RoomJoinPayload,
  RoomLeavePayload,
  RoomStartPayload,
} from './schemas.js';

export type AckResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: ErrorCode; message?: string | undefined };

export interface PrivateRoomPlayerSummary {
  userId: string;
  displayName: string;
  avatarId: number;
  seatIndex: SeatIndex;
  ready: boolean;
}

export interface PrivateRoomSnapshot {
  roomCode: string;
  hostId: string;
  maxPlayers: 2 | 3 | 4;
  entryFee: number;
  players: PrivateRoomPlayerSummary[];
  expiresAtMs: number;
}

export interface MatchRankingEntry {
  seat: SeatIndex;
  userId: string | null;
  isBot: boolean;
  displayName: string;
  rank: number;
  payout: number;
  forfeited: boolean;
  capturesMade: number;
  sixesRolled: number;
}

export interface MatchStateSnapshotEvent {
  state: MatchState;
}

export interface MatchDiceRolledEvent {
  matchId: string;
  stateVersion: number;
  seat: SeatIndex;
  dice: number;
  legalTokenIndices: TokenIndex[];
  tripleSixCancelled: boolean;
  turnPassed: boolean;
  nextActiveSeat: SeatIndex;
  turnExpiresAtMs: number;
  serverNowMs: number;
}

export interface MatchTokenMovedEvent {
  matchId: string;
  stateVersion: number;
  seat: SeatIndex;
  tokenIndex: TokenIndex;
  fromProgress: number;
  toProgress: number;
  captured: CapturedToken[];
  bonusTurn: boolean;
  nextActiveSeat: SeatIndex;
  turnExpiresAtMs: number;
  serverNowMs: number;
}

export interface MatchAutoPlayedEvent {
  matchId: string;
  seat: SeatIndex;
  missedTurns: number;
  reason: 'TIMEOUT';
}

export interface MatchPlayerStatusEvent {
  matchId: string;
  seat: SeatIndex;
  connected: boolean;
  forfeited: boolean;
}

export interface MatchEndedEvent {
  matchId: string;
  winnerSeat: SeatIndex;
  rankings: MatchRankingEntry[];
  newWalletBalance: number;
}

export interface ClientToServerEvents {
  'queue:join': (payload: QueueJoinPayload, ack: (res: AckResult) => void) => void;
  'queue:leave': (payload: QueueLeavePayload, ack: (res: AckResult) => void) => void;
  'room:join': (
    payload: RoomJoinPayload,
    ack: (res: AckResult<{ room: PrivateRoomSnapshot }>) => void,
  ) => void;
  'room:leave': (payload: RoomLeavePayload, ack: (res: AckResult) => void) => void;
  'room:start': (payload: RoomStartPayload, ack: (res: AckResult) => void) => void;
  'match:sync': (
    payload: MatchSyncPayload,
    ack: (res: AckResult<{ state: MatchState }>) => void,
  ) => void;
  'match:roll': (payload: MatchRollPayload, ack: (res: AckResult) => void) => void;
  'match:move': (payload: MatchMovePayload, ack: (res: AckResult) => void) => void;
  'match:forfeit': (payload: MatchForfeitPayload, ack: (res: AckResult) => void) => void;
}

export interface ServerToClientEvents {
  'queue:matched': (payload: { matchId: string }) => void;
  'room:updated': (payload: PrivateRoomSnapshot) => void;
  'match:state_snapshot': (payload: MatchStateSnapshotEvent) => void;
  'match:dice_rolled': (payload: MatchDiceRolledEvent) => void;
  'match:token_moved': (payload: MatchTokenMovedEvent) => void;
  'match:auto_played': (payload: MatchAutoPlayedEvent) => void;
  'match:player_status': (payload: MatchPlayerStatusEvent) => void;
  'match:ended': (payload: MatchEndedEvent) => void;
  'session:replaced': (payload: { reason: string }) => void;
  'session:kicked': (payload: { reason: string }) => void;
}

export interface SocketData {
  userId: string;
  displayName: string;
  avatarId: number;
  role: 'PLAYER' | 'ADMIN';
}
