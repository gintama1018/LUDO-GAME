import type {
  CapturedToken,
  MatchAutoPlayedEvent,
  MatchDiceRolledEvent,
  MatchEndedEvent,
  MatchPlayerStatusEvent,
  MatchState,
  MatchTokenMovedEvent,
  SeatIndex,
  TokenIndex,
  TokenState,
} from '@ludo/shared';

function mapTokenTuple(
  tokens: readonly [TokenState, TokenState, TokenState, TokenState],
  updater: (tok: TokenState) => TokenState,
): readonly [TokenState, TokenState, TokenState, TokenState] {
  return [updater(tokens[0]), updater(tokens[1]), updater(tokens[2]), updater(tokens[3])];
}
import { create } from 'zustand';
import { triggerFeedback } from '../lib/sound';
import { computeServerOffsetMs } from '../lib/timer';
import { useAuthStore } from './useAuthStore';
import type { GameClientSocket } from './useSocketStore';

export interface HopOverride {
  seat: SeatIndex;
  tokenIndex: TokenIndex;
  progress: number;
}

interface MatchStoreState {
  matchState: MatchState | null;
  serverOffsetMs: number;
  isRolling: boolean;
  lastDice: number | null;
  lastCaptured: CapturedToken[];
  autoPlayNotice: string | null;
  matchEnded: MatchEndedEvent | null;
  hopOverride: HopOverride | null;
  errorMessage: string | null;
  reconnectingBanner: boolean;
  applySnapshot: (state: MatchState, clientNowMs?: number) => void;
  applyDiceRolled: (event: MatchDiceRolledEvent, clientNowMs?: number) => void;
  applyTokenMoved: (event: MatchTokenMovedEvent, clientNowMs?: number) => void;
  applyPlayerStatus: (event: MatchPlayerStatusEvent) => void;
  applyAutoPlayed: (event: MatchAutoPlayedEvent) => void;
  applyMatchEnded: (event: MatchEndedEvent) => void;
  setReconnectingBanner: (visible: boolean) => void;
  setErrorMessage: (msg: string | null) => void;
  bindSocketEvents: (socket: GameClientSocket, matchId: string) => () => void;
  syncMatch: (socket: GameClientSocket, matchId: string) => Promise<void>;
  rollDice: (socket: GameClientSocket) => Promise<void>;
  moveToken: (socket: GameClientSocket, tokenIndex: TokenIndex) => Promise<void>;
  forfeitMatch: (socket: GameClientSocket) => Promise<void>;
  reset: () => void;
}

let activeHopTimer: ReturnType<typeof setInterval> | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let rollSafetyTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimers(): void {
  if (activeHopTimer) {
    clearInterval(activeHopTimer);
    activeHopTimer = null;
  }
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  if (rollSafetyTimer) {
    clearTimeout(rollSafetyTimer);
    rollSafetyTimer = null;
  }
}

export const useMatchStore = create<MatchStoreState>((set, get) => ({
  matchState: null,
  serverOffsetMs: 0,
  isRolling: false,
  lastDice: null,
  lastCaptured: [],
  autoPlayNotice: null,
  matchEnded: null,
  hopOverride: null,
  errorMessage: null,
  reconnectingBanner: false,

  applySnapshot: (state, clientNowMs = Date.now()) => {
    set({
      matchState: state,
      serverOffsetMs: computeServerOffsetMs(state.serverNowMs, clientNowMs),
      isRolling: false,
      lastDice: state.currentDice ?? get().lastDice,
      reconnectingBanner: false,
      errorMessage: null,
    });
  },

  applyDiceRolled: (event, clientNowMs = Date.now()) => {
    const current = get().matchState;
    if (!current || event.matchId !== current.matchId || event.stateVersion <= current.stateVersion) {
      return;
    }

    if (rollSafetyTimer) {
      clearTimeout(rollSafetyTimer);
      rollSafetyTimer = null;
    }

    const updatedPlayers = current.players.map((player) =>
      player.seatIndex === event.seat
        ? {
            ...player,
            sixesRolled: event.dice === 6 ? player.sixesRolled + 1 : player.sixesRolled,
          }
        : player,
    );

    const nextConsecutiveSixes = event.tripleSixCancelled || event.turnPassed
      ? 0
      : event.dice === 6
        ? Math.min(2, current.consecutiveSixes + 1)
        : 0;

    set({
      isRolling: false,
      lastDice: event.dice,
      serverOffsetMs: computeServerOffsetMs(event.serverNowMs, clientNowMs),
      autoPlayNotice: event.tripleSixCancelled
        ? 'Triple 6! Turn cancelled'
        : event.turnPassed
          ? 'No legal moves — turn passed'
          : null,
      matchState: {
        ...current,
        stateVersion: event.stateVersion,
        phase: event.turnPassed ? 'AWAITING_ROLL' : 'AWAITING_MOVE',
        players: updatedPlayers,
        activeSeat: event.nextActiveSeat,
        currentDice: event.turnPassed ? null : event.dice,
        consecutiveSixes: nextConsecutiveSixes,
        legalTokenIndices: event.legalTokenIndices,
        turnExpiresAtMs: event.turnExpiresAtMs,
        serverNowMs: event.serverNowMs,
      },
    });
    triggerFeedback('roll');

    if (event.tripleSixCancelled || event.turnPassed) {
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => set({ autoPlayNotice: null }), 1800);
    }
  },

  applyTokenMoved: (event, clientNowMs = Date.now()) => {
    const current = get().matchState;
    if (!current || event.matchId !== current.matchId || event.stateVersion <= current.stateVersion) {
      return;
    }

    const capturedSet = new Set(event.captured.map((c) => `${c.seat}:${c.tokenIndex}`));
    const updatedPlayers = current.players.map((player) => {
      if (player.seatIndex === event.seat) {
        return {
          ...player,
          capturesMade: player.capturesMade + event.captured.length,
          tokens: mapTokenTuple(player.tokens, (tok) =>
            tok.index === event.tokenIndex ? { ...tok, progress: event.toProgress } : tok,
          ),
        };
      }
      if (event.captured.some((c) => c.seat === player.seatIndex)) {
        return {
          ...player,
          tokens: mapTokenTuple(player.tokens, (tok) =>
            capturedSet.has(`${player.seatIndex}:${tok.index}`) ? { ...tok, progress: -1 } : tok,
          ),
        };
      }
      return player;
    });

    set({
      lastCaptured: event.captured,
      serverOffsetMs: computeServerOffsetMs(event.serverNowMs, clientNowMs),
      matchState: {
        ...current,
        stateVersion: event.stateVersion,
        phase: 'AWAITING_ROLL',
        players: updatedPlayers,
        activeSeat: event.nextActiveSeat,
        currentDice: null,
        legalTokenIndices: [],
        consecutiveSixes: event.bonusTurn ? current.consecutiveSixes : 0,
        turnExpiresAtMs: event.turnExpiresAtMs,
        serverNowMs: event.serverNowMs,
      },
    });

    if (event.captured.length > 0) {
      triggerFeedback('capture');
    } else {
      triggerFeedback('hop');
    }

    // Smooth step-by-step hop animation along progress values.
    if (activeHopTimer) {
      clearInterval(activeHopTimer);
      activeHopTimer = null;
    }
    const startProg = event.fromProgress === -1 ? 0 : event.fromProgress + 1;
    const endProg = event.toProgress;
    if (endProg > startProg && endProg - startProg <= 6) {
      let step = startProg;
      set({ hopOverride: { seat: event.seat, tokenIndex: event.tokenIndex, progress: step } });
      activeHopTimer = setInterval(() => {
        step += 1;
        if (step >= endProg) {
          if (activeHopTimer) {
            clearInterval(activeHopTimer);
            activeHopTimer = null;
          }
          set({ hopOverride: null });
          return;
        }
        set({ hopOverride: { seat: event.seat, tokenIndex: event.tokenIndex, progress: step } });
        triggerFeedback('hop');
      }, 95);
    }
  },

  applyPlayerStatus: (event) => {
    const current = get().matchState;
    if (!current || event.matchId !== current.matchId) return;
    set({
      matchState: {
        ...current,
        players: current.players.map((p) => {
          if (p.seatIndex !== event.seat) return p;
          return {
            ...p,
            connected: event.connected,
            forfeited: event.forfeited,
            tokens: event.forfeited
              ? mapTokenTuple(p.tokens, (t) => ({ ...t, progress: -1 }))
              : p.tokens,
          };
        }),
      },
    });
  },

  applyAutoPlayed: (event) => {
    const current = get().matchState;
    if (!current || event.matchId !== current.matchId) return;
    set({
      autoPlayNotice: `Turn auto-played (Strike ${event.missedTurns}/3)`,
      matchState: {
        ...current,
        players: current.players.map((p) =>
          p.seatIndex === event.seat ? { ...p, missedTurns: event.missedTurns } : p,
        ),
      },
    });
    triggerFeedback('alert');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => set({ autoPlayNotice: null }), 2200);
  },

  applyMatchEnded: (event) => {
    clearTimers();
    const current = get().matchState;
    set({
      matchEnded: event,
      isRolling: false,
      hopOverride: null,
      matchState: current
        ? {
            ...current,
            phase: 'COMPLETED',
            winnerSeat: event.winnerSeat,
            legalTokenIndices: [],
          }
        : null,
    });
    useAuthStore.getState().setWalletBalance(event.newWalletBalance);
    useAuthStore.getState().setActiveMatchId(null);
    triggerFeedback('win');
  },

  setReconnectingBanner: (reconnectingBanner) => set({ reconnectingBanner }),
  setErrorMessage: (errorMessage) => set({ errorMessage }),

  bindSocketEvents: (socket, matchId) => {
    const onSnapshot = ({ state }: { state: MatchState }) => {
      if (state.matchId === matchId) get().applySnapshot(state);
    };
    const onDice = (e: MatchDiceRolledEvent) => get().applyDiceRolled(e);
    const onMove = (e: MatchTokenMovedEvent) => get().applyTokenMoved(e);
    const onStatus = (e: MatchPlayerStatusEvent) => get().applyPlayerStatus(e);
    const onAuto = (e: MatchAutoPlayedEvent) => get().applyAutoPlayed(e);
    const onEnded = (e: MatchEndedEvent) => {
      if (e.matchId === matchId) get().applyMatchEnded(e);
    };
    const onConnect = () => {
      set({ reconnectingBanner: false });
      void get().syncMatch(socket, matchId);
    };
    const onDisconnect = () => {
      set({ reconnectingBanner: true });
    };

    socket.on('match:state_snapshot', onSnapshot);
    socket.on('match:dice_rolled', onDice);
    socket.on('match:token_moved', onMove);
    socket.on('match:player_status', onStatus);
    socket.on('match:auto_played', onAuto);
    socket.on('match:ended', onEnded);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);

    return () => {
      socket.off('match:state_snapshot', onSnapshot);
      socket.off('match:dice_rolled', onDice);
      socket.off('match:token_moved', onMove);
      socket.off('match:player_status', onStatus);
      socket.off('match:auto_played', onAuto);
      socket.off('match:ended', onEnded);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  },

  syncMatch: async (socket, matchId) => {
    const res = await socket.emitWithAck('match:sync', { matchId });
    if (res.ok) {
      get().applySnapshot(res.state);
    } else {
      set({ errorMessage: res.message ?? res.error });
    }
  },

  rollDice: async (socket) => {
    const state = get().matchState;
    if (!state || get().isRolling || state.phase !== 'AWAITING_ROLL') return;

    set({ isRolling: true, errorMessage: null });
    if (rollSafetyTimer) clearTimeout(rollSafetyTimer);
    rollSafetyTimer = setTimeout(() => set({ isRolling: false }), 3000);

    try {
      const res = await socket.emitWithAck('match:roll', {
        matchId: state.matchId,
        expectedVersion: state.stateVersion,
      });
      if (!res.ok) {
        if (rollSafetyTimer) clearTimeout(rollSafetyTimer);
        set({ isRolling: false, errorMessage: res.message ?? res.error });
      }
    } catch {
      if (rollSafetyTimer) clearTimeout(rollSafetyTimer);
      set({ isRolling: false, errorMessage: 'Connection issue. Retrying...' });
    }
  },

  moveToken: async (socket, tokenIndex) => {
    const state = get().matchState;
    if (!state || state.phase !== 'AWAITING_MOVE') return;
    if (!state.legalTokenIndices.includes(tokenIndex)) return;

    const res = await socket.emitWithAck('match:move', {
      matchId: state.matchId,
      tokenIndex,
      expectedVersion: state.stateVersion,
    });
    if (!res.ok) {
      set({ errorMessage: res.message ?? res.error });
    }
  },

  forfeitMatch: async (socket) => {
    const state = get().matchState;
    if (!state) return;
    const res = await socket.emitWithAck('match:forfeit', { matchId: state.matchId });
    if (!res.ok) {
      set({ errorMessage: res.message ?? res.error });
    }
  },

  reset: () => {
    clearTimers();
    set({
      matchState: null,
      serverOffsetMs: 0,
      isRolling: false,
      lastDice: null,
      lastCaptured: [],
      autoPlayNotice: null,
      matchEnded: null,
      hopOverride: null,
      errorMessage: null,
      reconnectingBanner: false,
    });
  },
}));
