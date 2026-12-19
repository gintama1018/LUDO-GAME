import { randomUUID } from 'node:crypto';
import {
  EngineError,
  applyDiceRoll,
  applyTokenMove,
  applyTurnTimeout,
  chooseBotMove,
  createInitialMatch,
  forfeitPlayer,
  getPlayerBySeat,
  shouldAutoMove,
  type CreatePlayerInput,
  type MatchMode,
  type MatchState,
  type SeatIndex,
  type TokenIndex,
} from '@ludo/engine';
import {
  ERROR_CODES,
  type AckResult,
  type ErrorCode,
  type MatchMovePayload,
  type MatchRollPayload,
} from '@ludo/shared';
import type { AppDatabase } from '../db/client.js';
import { matchPlayers, matches } from '../db/schema.js';
import type { RedisCommandClient } from '../redis/client.js';
import { REDIS_TTLS, redisKeys } from '../redis/keys.js';
import { withMatchLock } from '../redis/lock.js';
import { debitMatchEntries } from '../services/ledger.js';
import { settleCompletedMatch } from './settlement.js';
import type { RealtimeTimingConfig, TypedIoServer, TypedSocket } from './types.js';

export interface StartMatchInput {
  readonly mode: MatchMode;
  readonly roomCode?: string | null | undefined;
  readonly entryFee: number;
  readonly players: readonly CreatePlayerInput[];
}

export function matchRoomName(matchId: string): string {
  return `match:${matchId}`;
}

function mapEngineError(error: EngineError): ErrorCode {
  switch (error.code) {
    case 'NOT_YOUR_TURN':
      return ERROR_CODES.NOT_YOUR_TURN;
    case 'INVALID_PHASE':
      return ERROR_CODES.INVALID_PHASE;
    case 'ILLEGAL_MOVE':
      return ERROR_CODES.ILLEGAL_MOVE;
    case 'STALE_VERSION':
      return ERROR_CODES.STALE_VERSION;
    default:
      return ERROR_CODES.VALIDATION_ERROR;
  }
}

export class MatchManager {
  private readonly turnTimers = new Map<string, NodeJS.Timeout>();
  private readonly actionTimers = new Map<string, NodeJS.Timeout>();
  private closed = false;

  public constructor(
    private readonly db: AppDatabase,
    private readonly redis: RedisCommandClient,
    private readonly io: TypedIoServer,
    private readonly timing: RealtimeTimingConfig,
    private readonly emitToUser: (userId: string, event: 'match:ended' | 'queue:matched', payload: unknown) => Promise<void>,
    private readonly logError: (err: unknown, message: string) => void,
  ) {}

  private pickBotDelayMs(): number {
    const min = this.timing.botDelayMinMs;
    const max = Math.max(min, this.timing.botDelayMaxMs);
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  private clearTimers(matchId: string): void {
    const turn = this.turnTimers.get(matchId);
    if (turn) {
      clearTimeout(turn);
      this.turnTimers.delete(matchId);
    }
    const action = this.actionTimers.get(matchId);
    if (action) {
      clearTimeout(action);
      this.actionTimers.delete(matchId);
    }
  }

  public clearAllTimers(): void {
    this.closed = true;
    for (const timer of this.turnTimers.values()) clearTimeout(timer);
    for (const timer of this.actionTimers.values()) clearTimeout(timer);
    this.turnTimers.clear();
    this.actionTimers.clear();
  }

  private async loadState(matchId: string): Promise<MatchState | null> {
    const raw = await this.redis.get(redisKeys.matchState(matchId));
    if (!raw) return null;
    return JSON.parse(raw) as MatchState;
  }

  private async saveState(state: MatchState): Promise<void> {
    await this.redis.setEx(
      redisKeys.matchState(state.matchId),
      JSON.stringify(state),
      REDIS_TTLS.MATCH_STATE_SEC,
    );
  }

  private async appendEvent(matchId: string, event: Record<string, unknown>): Promise<void> {
    const key = redisKeys.matchEvents(matchId);
    await this.redis.rpush(key, JSON.stringify(event));
    await this.redis.expire(key, REDIS_TTLS.MATCH_EVENTS_SEC);
  }

  private async runSettlement(state: MatchState): Promise<void> {
    this.clearTimers(state.matchId);
    await settleCompletedMatch(
      {
        db: this.db,
        redis: this.redis,
        emitToUser: async (userId, event, payload) => {
          await this.emitToUser(userId, event, payload);
        },
      },
      state,
    );
  }

  private scheduleTurnOrBot(state: MatchState): void {
    if (this.closed) return;
    this.clearTimers(state.matchId);
    if (state.phase === 'COMPLETED') {
      return;
    }

    const activePlayer = getPlayerBySeat(state, state.activeSeat);
    const expectedVersion = state.stateVersion;

    if (activePlayer.isBot) {
      const delay = this.pickBotDelayMs();
      const timer = setTimeout(() => {
        void this.handleBotStep(state.matchId, expectedVersion).catch((err) => {
          this.logError(err, `Bot step error for match ${state.matchId}`);
        });
      }, delay);
      this.actionTimers.set(state.matchId, timer);
      return;
    }

    if (state.phase === 'AWAITING_MOVE' && shouldAutoMove(state)) {
      const timer = setTimeout(() => {
        void this.handleAutoMove(state.matchId, expectedVersion).catch((err) => {
          this.logError(err, `Auto-move error for match ${state.matchId}`);
        });
      }, this.timing.autoMoveDelayMs);
      this.actionTimers.set(state.matchId, timer);
      return;
    }

    const remainingMs = Math.max(25, state.turnExpiresAtMs - this.timing.nowMs());
    const timer = setTimeout(() => {
      void this.handleTurnTimeout(state.matchId, expectedVersion).catch((err) => {
        this.logError(err, `Turn timeout error for match ${state.matchId}`);
      });
    }, remainingMs);
    this.turnTimers.set(state.matchId, timer);
  }

  public async createAndStartMatch(input: StartMatchInput): Promise<MatchState> {
    const matchId = randomUUID();
    const nowMs = this.timing.nowMs();
    const initialState = createInitialMatch({
      matchId,
      mode: input.mode,
      nowMs,
      turnDurationMs: this.timing.turnDurationMs,
      players: input.players,
    });

    const entryFeeBig = BigInt(input.entryFee);
    const humanPlayers = initialState.players.filter((p) => !p.isBot && p.userId !== null);
    const botPlayers = initialState.players.filter((p) => p.isBot);
    // Fund bot stakes from SYSTEM_BONUS so every seated player contributes equally to the pool.
    const prizePool = entryFeeBig * BigInt(initialState.players.length);

    // Atomically debit all human entry fees + bot stakes + create DB match records in a single transaction.
    await this.db.transaction(async (tx) => {
      if (entryFeeBig > 0n && (humanPlayers.length > 0 || botPlayers.length > 0)) {
        await debitMatchEntries(
          tx,
          matchId,
          humanPlayers.map((p) => ({
            userId: p.userId!,
            entryFee: entryFeeBig,
          })),
          botPlayers.map((b) => ({
            seatIndex: b.seatIndex,
            entryFee: entryFeeBig,
          })),
        );
      }

      await tx.insert(matches).values({
        id: matchId,
        mode: input.mode,
        roomCode: input.roomCode ?? null,
        entryFee: entryFeeBig,
        prizePool,
        status: 'ACTIVE',
        totalTurns: 0,
      });

      await tx.insert(matchPlayers).values(
        initialState.players.map((p) => ({
          matchId,
          seatIndex: p.seatIndex,
          userId: p.userId,
          isBot: p.isBot,
          displayName: p.displayName,
          color: p.color,
          forfeited: false,
          capturesMade: 0,
          payoutAmount: 0n,
        })),
      );
    });

    await this.saveState(initialState);
    await this.redis.sadd(redisKeys.activeMatchesSet(), matchId);
    for (const player of humanPlayers) {
      await this.redis.setEx(
        redisKeys.userActiveMatch(player.userId!),
        matchId,
        REDIS_TTLS.USER_ACTIVE_MATCH_SEC,
      );
    }

    // Join any currently online human sockets straight into the match room before announcing match.
    for (const player of humanPlayers) {
      const socketId = await this.redis.get(redisKeys.userSocket(player.userId!));
      if (socketId) {
        const sock = this.io.sockets.sockets.get(socketId);
        if (sock) {
          await sock.join(matchRoomName(matchId));
        }
      }
      await this.emitToUser(player.userId!, 'queue:matched', { matchId });
    }

    this.scheduleTurnOrBot(initialState);
    return initialState;
  }

  public async handleSync(
    socket: TypedSocket,
    matchId: string,
  ): Promise<AckResult<{ state: MatchState }>> {
    return withMatchLock(
      this.redis,
      matchId,
      async () => {
        const state = await this.loadState(matchId);
        if (!state) {
          return { ok: false, error: ERROR_CODES.VALIDATION_ERROR, message: 'Match not found' };
        }

        const userId = socket.data.userId;
        const player = state.players.find((p) => p.userId === userId);
        if (!player) {
          return { ok: false, error: ERROR_CODES.FORBIDDEN, message: 'Not seated in match' };
        }

        await socket.join(matchRoomName(matchId));

        let syncedState = state;
        const nowMs = this.timing.nowMs();
        if (!player.connected && !player.forfeited && state.phase !== 'COMPLETED') {
          syncedState = {
            ...state,
            players: state.players.map((p) =>
              p.seatIndex === player.seatIndex ? { ...p, connected: true } : p,
            ),
            serverNowMs: nowMs,
          };
          await this.saveState(syncedState);
          this.io.to(matchRoomName(matchId)).emit('match:player_status', {
            matchId,
            seat: player.seatIndex,
            connected: true,
            forfeited: player.forfeited,
          });
        } else {
          syncedState = { ...state, serverNowMs: nowMs };
        }

        // Re-arm timer if server restarted and lost in-process timers while match is live.
        if (
          syncedState.phase !== 'COMPLETED' &&
          !this.turnTimers.has(matchId) &&
          !this.actionTimers.has(matchId)
        ) {
          this.scheduleTurnOrBot(syncedState);
        }

        socket.emit('match:state_snapshot', { state: syncedState });
        return { ok: true, state: syncedState };
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  public async handleRoll(socket: TypedSocket, payload: MatchRollPayload): Promise<AckResult> {
    return withMatchLock(
      this.redis,
      payload.matchId,
      async () => {
        const state = await this.loadState(payload.matchId);
        if (!state) {
          return { ok: false, error: ERROR_CODES.VALIDATION_ERROR, message: 'Match not found' };
        }

        const player = state.players.find((p) => p.userId === socket.data.userId);
        if (!player) {
          return { ok: false, error: ERROR_CODES.FORBIDDEN, message: 'Not seated in match' };
        }

        const nowMs = this.timing.nowMs();
        const dice = this.timing.diceRng();

        try {
          const roll = applyDiceRoll(state, dice, nowMs, {
            expectedSeat: player.seatIndex,
            expectedVersion: payload.expectedVersion,
          });
          await this.saveState(roll.state);
          await this.appendEvent(payload.matchId, {
            v: roll.state.stateVersion,
            type: 'ROLL',
            turn: roll.state.turnNumber,
            seat: roll.seat,
            dice: roll.dice,
            tripleSixCancelled: roll.tripleSixCancelled,
            turnPassed: roll.turnPassed,
            ts: nowMs,
          });

          this.io.to(matchRoomName(payload.matchId)).emit('match:dice_rolled', {
            matchId: payload.matchId,
            stateVersion: roll.state.stateVersion,
            seat: roll.seat,
            dice: roll.dice,
            legalTokenIndices: [...roll.legalTokenIndices],
            tripleSixCancelled: roll.tripleSixCancelled,
            turnPassed: roll.turnPassed,
            nextActiveSeat: roll.nextActiveSeat,
            turnExpiresAtMs: roll.turnExpiresAtMs,
            serverNowMs: nowMs,
          });

          this.scheduleTurnOrBot(roll.state);
          return { ok: true };
        } catch (error) {
          if (error instanceof EngineError) {
            return { ok: false, error: mapEngineError(error), message: error.message };
          }
          throw error;
        }
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  public async handleMove(socket: TypedSocket, payload: MatchMovePayload): Promise<AckResult> {
    return withMatchLock(
      this.redis,
      payload.matchId,
      async () => {
        const state = await this.loadState(payload.matchId);
        if (!state) {
          return { ok: false, error: ERROR_CODES.VALIDATION_ERROR, message: 'Match not found' };
        }

        const player = state.players.find((p) => p.userId === socket.data.userId);
        if (!player) {
          return { ok: false, error: ERROR_CODES.FORBIDDEN, message: 'Not seated in match' };
        }

        const nowMs = this.timing.nowMs();
        try {
          const move = applyTokenMove(state, payload.tokenIndex, nowMs, {
            expectedSeat: player.seatIndex,
            expectedVersion: payload.expectedVersion,
          });
          await this.persistAndBroadcastMove(payload.matchId, move, nowMs);
          return { ok: true };
        } catch (error) {
          if (error instanceof EngineError) {
            return { ok: false, error: mapEngineError(error), message: error.message };
          }
          throw error;
        }
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  public async handleForfeit(socket: TypedSocket, matchId: string): Promise<AckResult> {
    return withMatchLock(
      this.redis,
      matchId,
      async () => {
        const state = await this.loadState(matchId);
        if (!state) {
          return { ok: false, error: ERROR_CODES.VALIDATION_ERROR, message: 'Match not found' };
        }

        const player = state.players.find((p) => p.userId === socket.data.userId);
        if (!player) {
          return { ok: false, error: ERROR_CODES.FORBIDDEN, message: 'Not seated in match' };
        }

        const nowMs = this.timing.nowMs();
        try {
          const result = forfeitPlayer(state, player.seatIndex, nowMs);
          await this.saveState(result.state);
          await this.appendEvent(matchId, {
            v: result.state.stateVersion,
            type: 'FORFEIT',
            seat: player.seatIndex,
            matchCompleted: result.matchCompleted,
            ts: nowMs,
          });

          this.io.to(matchRoomName(matchId)).emit('match:player_status', {
            matchId,
            seat: player.seatIndex,
            connected: false,
            forfeited: true,
          });

          if (result.matchCompleted) {
            await this.runSettlement(result.state);
          } else {
            this.scheduleTurnOrBot(result.state);
          }
          return { ok: true };
        } catch (error) {
          if (error instanceof EngineError) {
            return { ok: false, error: mapEngineError(error), message: error.message };
          }
          throw error;
        }
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  public async handleDisconnect(userId: string, socketId: string): Promise<void> {
    const currentSocketId = await this.redis.get(redisKeys.userSocket(userId));
    if (currentSocketId && currentSocketId !== socketId) {
      // A newer tab replaced this socket; do not mark the player offline.
      return;
    }
    if (currentSocketId === socketId) {
      await this.redis.del(redisKeys.userSocket(userId));
    }

    const matchId = await this.redis.get(redisKeys.userActiveMatch(userId));
    if (!matchId) return;

    await withMatchLock(
      this.redis,
      matchId,
      async () => {
        const state = await this.loadState(matchId);
        if (!state || state.phase === 'COMPLETED') return;

        const player = state.players.find((p) => p.userId === userId);
        if (!player || player.forfeited || !player.connected) return;

        const nextState: MatchState = {
          ...state,
          players: state.players.map((p) =>
            p.seatIndex === player.seatIndex ? { ...p, connected: false } : p,
          ),
          serverNowMs: this.timing.nowMs(),
        };
        await this.saveState(nextState);
        this.io.to(matchRoomName(matchId)).emit('match:player_status', {
          matchId,
          seat: player.seatIndex,
          connected: false,
          forfeited: false,
        });
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  private async persistAndBroadcastMove(
    matchId: string,
    move: ReturnType<typeof applyTokenMove>,
    nowMs: number,
  ): Promise<void> {
    await this.saveState(move.state);
    await this.appendEvent(matchId, {
      v: move.state.stateVersion,
      type: 'MOVE',
      turn: move.state.turnNumber,
      seat: move.seat,
      tokenIndex: move.tokenIndex,
      from: move.fromProgress,
      to: move.toProgress,
      captured: [...move.captured],
      bonusTurn: move.bonusTurn,
      ts: nowMs,
    });

    this.io.to(matchRoomName(matchId)).emit('match:token_moved', {
      matchId,
      stateVersion: move.state.stateVersion,
      seat: move.seat,
      tokenIndex: move.tokenIndex,
      fromProgress: move.fromProgress,
      toProgress: move.toProgress,
      captured: [...move.captured],
      bonusTurn: move.bonusTurn,
      nextActiveSeat: move.nextActiveSeat,
      turnExpiresAtMs: move.turnExpiresAtMs,
      serverNowMs: nowMs,
    });

    if (move.matchCompleted) {
      await this.runSettlement(move.state);
    } else {
      this.scheduleTurnOrBot(move.state);
    }
  }

  private async handleAutoMove(matchId: string, expectedVersion: number): Promise<void> {
    if (this.closed) return;
    await withMatchLock(
      this.redis,
      matchId,
      async () => {
        const state = await this.loadState(matchId);
        if (
          !state ||
          state.phase !== 'AWAITING_MOVE' ||
          state.stateVersion !== expectedVersion ||
          !shouldAutoMove(state)
        ) {
          return;
        }
        const tokenIndex = state.legalTokenIndices[0] as TokenIndex;
        const nowMs = this.timing.nowMs();
        const move = applyTokenMove(state, tokenIndex, nowMs, {
          expectedSeat: state.activeSeat,
          expectedVersion,
        });
        await this.persistAndBroadcastMove(matchId, move, nowMs);
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  private async handleBotStep(matchId: string, expectedVersion: number): Promise<void> {
    if (this.closed) return;
    await withMatchLock(
      this.redis,
      matchId,
      async () => {
        const state = await this.loadState(matchId);
        if (!state || state.phase === 'COMPLETED' || state.stateVersion !== expectedVersion) {
          return;
        }
        const activePlayer = getPlayerBySeat(state, state.activeSeat);
        if (!activePlayer.isBot) return;

        const nowMs = this.timing.nowMs();
        if (state.phase === 'AWAITING_ROLL') {
          const dice = this.timing.diceRng();
          const roll = applyDiceRoll(state, dice, nowMs, {
            expectedSeat: activePlayer.seatIndex,
            expectedVersion,
          });
          await this.saveState(roll.state);
          await this.appendEvent(matchId, {
            v: roll.state.stateVersion,
            type: 'ROLL',
            turn: roll.state.turnNumber,
            seat: roll.seat,
            dice: roll.dice,
            tripleSixCancelled: roll.tripleSixCancelled,
            turnPassed: roll.turnPassed,
            isBot: true,
            ts: nowMs,
          });
          this.io.to(matchRoomName(matchId)).emit('match:dice_rolled', {
            matchId,
            stateVersion: roll.state.stateVersion,
            seat: roll.seat,
            dice: roll.dice,
            legalTokenIndices: [...roll.legalTokenIndices],
            tripleSixCancelled: roll.tripleSixCancelled,
            turnPassed: roll.turnPassed,
            nextActiveSeat: roll.nextActiveSeat,
            turnExpiresAtMs: roll.turnExpiresAtMs,
            serverNowMs: nowMs,
          });
          this.scheduleTurnOrBot(roll.state);
          return;
        }

        const tokenIndex = chooseBotMove(state);
        const move = applyTokenMove(state, tokenIndex, nowMs, {
          expectedSeat: activePlayer.seatIndex,
          expectedVersion,
        });
        await this.persistAndBroadcastMove(matchId, move, nowMs);
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  private async handleTurnTimeout(matchId: string, expectedVersion: number): Promise<void> {
    if (this.closed) return;
    await withMatchLock(
      this.redis,
      matchId,
      async () => {
        const state = await this.loadState(matchId);
        if (!state || state.phase === 'COMPLETED' || state.stateVersion !== expectedVersion) {
          return;
        }

        const nowMs = this.timing.nowMs();
        if (nowMs < state.turnExpiresAtMs) {
          this.scheduleTurnOrBot(state);
          return;
        }

        const timeout = applyTurnTimeout(
          state,
          () => (this.timing.diceRng() - 0.5) / 6,
          nowMs,
        );

        await this.saveState(timeout.state);
        await this.appendEvent(matchId, {
          v: timeout.state.stateVersion,
          type: 'TIMEOUT',
          seat: timeout.seat,
          missedTurns: timeout.missedTurns,
          forfeited: timeout.forfeited,
          ts: nowMs,
        });

        this.io.to(matchRoomName(matchId)).emit('match:auto_played', {
          matchId,
          seat: timeout.seat,
          missedTurns: timeout.missedTurns,
          reason: 'TIMEOUT',
        });

        if (timeout.forfeited) {
          this.io.to(matchRoomName(matchId)).emit('match:player_status', {
            matchId,
            seat: timeout.seat,
            connected: getPlayerBySeat(timeout.state, timeout.seat).connected,
            forfeited: true,
          });
        } else {
          if (timeout.rollResult) {
            await this.appendEvent(matchId, {
              v: timeout.rollResult.state.stateVersion,
              type: 'ROLL',
              turn: timeout.rollResult.state.turnNumber,
              seat: timeout.rollResult.seat,
              dice: timeout.rollResult.dice,
              tripleSixCancelled: timeout.rollResult.tripleSixCancelled,
              turnPassed: timeout.rollResult.turnPassed,
              auto: true,
              ts: nowMs,
            });
            this.io.to(matchRoomName(matchId)).emit('match:dice_rolled', {
              matchId,
              stateVersion: timeout.rollResult.state.stateVersion,
              seat: timeout.rollResult.seat,
              dice: timeout.rollResult.dice,
              legalTokenIndices: [...timeout.rollResult.legalTokenIndices],
              tripleSixCancelled: timeout.rollResult.tripleSixCancelled,
              turnPassed: timeout.rollResult.turnPassed,
              nextActiveSeat: timeout.rollResult.nextActiveSeat,
              turnExpiresAtMs: timeout.rollResult.turnExpiresAtMs,
              serverNowMs: nowMs,
            });
          }

          if (timeout.moveResult) {
            await this.appendEvent(matchId, {
              v: timeout.moveResult.state.stateVersion,
              type: 'MOVE',
              turn: timeout.moveResult.state.turnNumber,
              seat: timeout.moveResult.seat,
              tokenIndex: timeout.moveResult.tokenIndex,
              from: timeout.moveResult.fromProgress,
              to: timeout.moveResult.toProgress,
              captured: [...timeout.moveResult.captured],
              bonusTurn: timeout.moveResult.bonusTurn,
              auto: true,
              ts: nowMs,
            });
            this.io.to(matchRoomName(matchId)).emit('match:token_moved', {
              matchId,
              stateVersion: timeout.moveResult.state.stateVersion,
              seat: timeout.moveResult.seat,
              tokenIndex: timeout.moveResult.tokenIndex,
              fromProgress: timeout.moveResult.fromProgress,
              toProgress: timeout.moveResult.toProgress,
              captured: [...timeout.moveResult.captured],
              bonusTurn: timeout.moveResult.bonusTurn,
              nextActiveSeat: timeout.moveResult.nextActiveSeat,
              turnExpiresAtMs: timeout.moveResult.turnExpiresAtMs,
              serverNowMs: nowMs,
            });
          }
        }

        if (timeout.state.phase === 'COMPLETED') {
          await this.runSettlement(timeout.state);
        } else {
          this.scheduleTurnOrBot(timeout.state);
        }
      },
      REDIS_TTLS.MATCH_LOCK_MS,
      { retries: 8 },
    );
  }

  public async getActiveSeatByUser(matchId: string, userId: string): Promise<SeatIndex | null> {
    const state = await this.loadState(matchId);
    const p = state?.players.find((pl) => pl.userId === userId);
    return p?.seatIndex ?? null;
  }
}
