import {
  computeFinalRankings,
  findCapturableTokens,
  getLegalTokenIndicesForPlayer,
  getNextActiveSeat,
  getPlayerBySeat,
  hasAllTokensHome,
  isValidDice,
  isValidSeatIndex,
  isValidTokenIndex,
  toGlobalTile,
} from './board.js';
import { chooseBotMove } from './bot.js';
import {
  DEFAULT_SEATS_BY_COUNT,
  DEFAULT_TURN_DURATION_MS,
  HOME_PROGRESS,
  MAX_CONSECUTIVE_SIXES,
  MAX_MISSED_TURNS,
  REQUIRED_PLAYER_COUNT_BY_MODE,
  SEAT_COLORS,
  SEAT_START_OFFSETS,
  YARD_PROGRESS,
} from './constants.js';
import {
  EngineError,
  type ActionOptions,
  type CreateMatchParams,
  type ForfeitResult,
  type MatchState,
  type MoveResult,
  type PlayerState,
  type RollResult,
  type SeatIndex,
  type TimeoutResult,
  type TokenIndex,
  type TokenState,
} from './types.js';

function createInitialTokens(): readonly [TokenState, TokenState, TokenState, TokenState] {
  return [
    { index: 0, progress: YARD_PROGRESS },
    { index: 1, progress: YARD_PROGRESS },
    { index: 2, progress: YARD_PROGRESS },
    { index: 3, progress: YARD_PROGRESS },
  ];
}

function updatePlayer(
  players: readonly PlayerState[],
  seat: SeatIndex,
  updater: (player: PlayerState) => PlayerState,
): readonly PlayerState[] {
  return players.map((player) => (player.seatIndex === seat ? updater(player) : player));
}

function updateTokenProgress(
  tokens: readonly [TokenState, TokenState, TokenState, TokenState],
  tokenIndex: TokenIndex,
  progress: number,
): readonly [TokenState, TokenState, TokenState, TokenState] {
  return [
    tokenIndex === 0 ? { index: 0, progress } : tokens[0],
    tokenIndex === 1 ? { index: 1, progress } : tokens[1],
    tokenIndex === 2 ? { index: 2, progress } : tokens[2],
    tokenIndex === 3 ? { index: 3, progress } : tokens[3],
  ];
}

function assertActionOptions(state: MatchState, options?: ActionOptions): void {
  if (options?.expectedVersion !== undefined && options.expectedVersion !== state.stateVersion) {
    throw new EngineError(
      'STALE_VERSION',
      `Expected stateVersion ${options.expectedVersion}, actual is ${state.stateVersion}`,
    );
  }
  if (options?.expectedSeat !== undefined && options.expectedSeat !== state.activeSeat) {
    throw new EngineError(
      'NOT_YOUR_TURN',
      `Seat ${options.expectedSeat} cannot act; active seat is ${state.activeSeat}`,
    );
  }
}

function applyRankingsToPlayers(
  players: readonly PlayerState[],
  winnerSeat: SeatIndex,
): readonly PlayerState[] {
  const rankings = computeFinalRankings(players, winnerSeat);
  const rankBySeat = new Map<SeatIndex, number>();
  for (const entry of rankings) {
    rankBySeat.set(entry.seatIndex, entry.rank);
  }
  return players.map((player) => ({
    ...player,
    finishRank: rankBySeat.get(player.seatIndex) ?? null,
  }));
}

export function createInitialMatch(params: CreateMatchParams): MatchState {
  if (!params.matchId || params.matchId.trim().length === 0) {
    throw new EngineError('INVALID_MATCH_CONFIG', 'matchId must be a non-empty string');
  }
  if (!Number.isFinite(params.nowMs)) {
    throw new EngineError('INVALID_MATCH_CONFIG', 'nowMs must be a finite number');
  }

  const turnDurationMs = params.turnDurationMs ?? DEFAULT_TURN_DURATION_MS;
  if (!Number.isFinite(turnDurationMs) || turnDurationMs <= 0) {
    throw new EngineError('INVALID_MATCH_CONFIG', 'turnDurationMs must be a positive finite number');
  }

  const requirements = REQUIRED_PLAYER_COUNT_BY_MODE[params.mode];
  const playerCount = params.players.length;
  if (playerCount < requirements.min || playerCount > requirements.max) {
    throw new EngineError(
      'INVALID_MATCH_CONFIG',
      `Mode ${params.mode} requires ${requirements.min}..${requirements.max} players, got ${playerCount}`,
    );
  }

  const defaultSeats = DEFAULT_SEATS_BY_COUNT[playerCount];
  if (!defaultSeats) {
    throw new EngineError('INVALID_MATCH_CONFIG', `Unsupported player count: ${playerCount}`);
  }

  const usedSeats = new Set<SeatIndex>();
  const players: PlayerState[] = [];

  for (let i = 0; i < playerCount; i++) {
    const input = params.players[i];
    if (!input) {
      throw new EngineError('INVALID_MATCH_CONFIG', `Missing player entry at index ${i}`);
    }
    const defaultSeat = defaultSeats[i];
    const seatIndex = input.seatIndex ?? defaultSeat;
    if (seatIndex === undefined || !isValidSeatIndex(seatIndex)) {
      throw new EngineError('INVALID_MATCH_CONFIG', `Invalid seatIndex: ${String(seatIndex)}`);
    }
    if (usedSeats.has(seatIndex)) {
      throw new EngineError('INVALID_MATCH_CONFIG', `Duplicate seatIndex: ${seatIndex}`);
    }
    if (params.mode === 'QUICK_2P' && seatIndex !== 0 && seatIndex !== 2) {
      throw new EngineError(
        'INVALID_MATCH_CONFIG',
        `QUICK_2P must assign opposite seats 0 (RED) and 2 (YELLOW), got ${seatIndex}`,
      );
    }

    usedSeats.add(seatIndex);
    players.push({
      seatIndex,
      userId: input.userId,
      isBot: input.isBot,
      displayName: input.displayName,
      avatarId: input.avatarId,
      color: SEAT_COLORS[seatIndex],
      startOffset: SEAT_START_OFFSETS[seatIndex],
      tokens: createInitialTokens(),
      connected: input.connected ?? true,
      missedTurns: 0,
      forfeited: false,
      finishRank: null,
      capturesMade: 0,
      sixesRolled: 0,
    });
  }

  players.sort((a, b) => a.seatIndex - b.seatIndex);
  const firstSeat = players[0]?.seatIndex;
  if (firstSeat === undefined) {
    throw new EngineError('INVALID_MATCH_CONFIG', 'No players created');
  }

  return {
    matchId: params.matchId,
    mode: params.mode,
    stateVersion: 0,
    phase: 'AWAITING_ROLL',
    players,
    activeSeat: firstSeat,
    currentDice: null,
    consecutiveSixes: 0,
    legalTokenIndices: [],
    turnNumber: 1,
    turnDurationMs,
    turnExpiresAtMs: params.nowMs + turnDurationMs,
    serverNowMs: params.nowMs,
    winnerSeat: null,
    protectStackedPairs: params.protectStackedPairs ?? false,
  };
}

export function applyDiceRoll(
  state: MatchState,
  dice: number,
  nowMs: number,
  options?: ActionOptions,
): RollResult {
  assertActionOptions(state, options);

  if (state.phase !== 'AWAITING_ROLL') {
    throw new EngineError(
      'INVALID_PHASE',
      `Cannot roll dice during phase ${state.phase}`,
    );
  }
  if (!isValidDice(dice)) {
    throw new EngineError('INVALID_DICE', `Dice value must be an integer 1..6, got ${dice}`);
  }

  const activePlayer = getPlayerBySeat(state, state.activeSeat);
  if (activePlayer.forfeited) {
    throw new EngineError('PLAYER_FORFEITED', `Active seat ${state.activeSeat} has forfeited`);
  }

  const isAutoPlay = options?.isAutoPlay === true;
  const nextSixesRolled = dice === 6 ? activePlayer.sixesRolled + 1 : activePlayer.sixesRolled;
  const nextMissedTurns = isAutoPlay ? activePlayer.missedTurns : 0;

  const updatedPlayers = updatePlayer(state.players, state.activeSeat, (p) => ({
    ...p,
    sixesRolled: nextSixesRolled,
    missedTurns: nextMissedTurns,
  }));

  const nextConsecutiveSixes = dice === 6 ? state.consecutiveSixes + 1 : 0;
  const turnExpiresAtMs = nowMs + state.turnDurationMs;

  if (nextConsecutiveSixes >= MAX_CONSECUTIVE_SIXES) {
    const nextActiveSeat = getNextActiveSeat(updatedPlayers, state.activeSeat);
    const nextState: MatchState = {
      ...state,
      stateVersion: state.stateVersion + 1,
      phase: 'AWAITING_ROLL',
      players: updatedPlayers,
      activeSeat: nextActiveSeat,
      currentDice: null,
      consecutiveSixes: 0,
      legalTokenIndices: [],
      turnNumber: state.turnNumber + 1,
      turnExpiresAtMs,
      serverNowMs: nowMs,
    };
    return {
      state: nextState,
      seat: state.activeSeat,
      dice,
      legalTokenIndices: [],
      tripleSixCancelled: true,
      turnPassed: true,
      nextActiveSeat,
      turnExpiresAtMs,
    };
  }

  const updatedActivePlayer = updatedPlayers.find((p) => p.seatIndex === state.activeSeat);
  if (!updatedActivePlayer) {
    throw new EngineError('INVALID_MATCH_CONFIG', 'Active player missing after update');
  }
  const legalTokenIndices = getLegalTokenIndicesForPlayer(updatedActivePlayer, dice);

  if (legalTokenIndices.length === 0) {
    const nextActiveSeat = getNextActiveSeat(updatedPlayers, state.activeSeat);
    const nextState: MatchState = {
      ...state,
      stateVersion: state.stateVersion + 1,
      phase: 'AWAITING_ROLL',
      players: updatedPlayers,
      activeSeat: nextActiveSeat,
      currentDice: null,
      consecutiveSixes: 0,
      legalTokenIndices: [],
      turnNumber: state.turnNumber + 1,
      turnExpiresAtMs,
      serverNowMs: nowMs,
    };
    return {
      state: nextState,
      seat: state.activeSeat,
      dice,
      legalTokenIndices: [],
      tripleSixCancelled: false,
      turnPassed: true,
      nextActiveSeat,
      turnExpiresAtMs,
    };
  }

  const nextState: MatchState = {
    ...state,
    stateVersion: state.stateVersion + 1,
    phase: 'AWAITING_MOVE',
    players: updatedPlayers,
    currentDice: dice,
    consecutiveSixes: nextConsecutiveSixes,
    legalTokenIndices,
    turnExpiresAtMs,
    serverNowMs: nowMs,
  };

  return {
    state: nextState,
    seat: state.activeSeat,
    dice,
    legalTokenIndices,
    tripleSixCancelled: false,
    turnPassed: false,
    nextActiveSeat: state.activeSeat,
    turnExpiresAtMs,
  };
}

export function applyTokenMove(
  state: MatchState,
  tokenIndex: number,
  nowMs: number,
  options?: ActionOptions,
): MoveResult {
  assertActionOptions(state, options);

  if (state.phase !== 'AWAITING_MOVE' || state.currentDice === null) {
    throw new EngineError(
      'INVALID_PHASE',
      `Cannot move token during phase ${state.phase}`,
    );
  }
  if (!isValidTokenIndex(tokenIndex)) {
    throw new EngineError('ILLEGAL_MOVE', `Invalid tokenIndex: ${tokenIndex}`);
  }
  if (!state.legalTokenIndices.includes(tokenIndex)) {
    throw new EngineError(
      'ILLEGAL_MOVE',
      `Token ${tokenIndex} is not a legal move for dice ${state.currentDice}`,
    );
  }

  const activePlayer = getPlayerBySeat(state, state.activeSeat);
  if (activePlayer.forfeited) {
    throw new EngineError('PLAYER_FORFEITED', `Active seat ${state.activeSeat} has forfeited`);
  }

  const dice = state.currentDice;
  const fromProgress = activePlayer.tokens[tokenIndex].progress;
  const toProgress = fromProgress === YARD_PROGRESS ? 0 : fromProgress + dice;

  if (toProgress > HOME_PROGRESS || (fromProgress === YARD_PROGRESS && dice !== 6)) {
    throw new EngineError(
      'ILLEGAL_MOVE',
      `Illegal move from ${fromProgress} with dice ${dice}`,
    );
  }

  const targetGlobal = toGlobalTile(activePlayer.startOffset, toProgress);
  const captured =
    targetGlobal !== null
      ? findCapturableTokens(
          state.players,
          activePlayer.seatIndex,
          targetGlobal,
          state.protectStackedPairs,
        )
      : [];

  const isAutoPlay = options?.isAutoPlay === true;
  const nextMissedTurns = isAutoPlay ? activePlayer.missedTurns : 0;

  let nextPlayers: readonly PlayerState[] = state.players.map((player) => {
    if (player.seatIndex === activePlayer.seatIndex) {
      return {
        ...player,
        tokens: updateTokenProgress(player.tokens, tokenIndex, toProgress),
        capturesMade: player.capturesMade + captured.length,
        missedTurns: nextMissedTurns,
      };
    }

    const playerCaptures = captured.filter((c) => c.seat === player.seatIndex);
    if (playerCaptures.length === 0) {
      return player;
    }

    let updatedTokens = player.tokens;
    for (const c of playerCaptures) {
      updatedTokens = updateTokenProgress(updatedTokens, c.tokenIndex, YARD_PROGRESS);
    }
    return {
      ...player,
      tokens: updatedTokens,
    };
  });

  const movedPlayer = nextPlayers.find((p) => p.seatIndex === activePlayer.seatIndex);
  if (!movedPlayer) {
    throw new EngineError('INVALID_MATCH_CONFIG', 'Active player missing after move');
  }

  const reachedHome = toProgress === HOME_PROGRESS;
  const matchCompleted = hasAllTokensHome(movedPlayer);

  if (matchCompleted) {
    nextPlayers = applyRankingsToPlayers(nextPlayers, activePlayer.seatIndex);
    const nextState: MatchState = {
      ...state,
      stateVersion: state.stateVersion + 1,
      phase: 'COMPLETED',
      players: nextPlayers,
      activeSeat: activePlayer.seatIndex,
      currentDice: null,
      consecutiveSixes: 0,
      legalTokenIndices: [],
      turnExpiresAtMs: nowMs,
      serverNowMs: nowMs,
      winnerSeat: activePlayer.seatIndex,
    };
    return {
      state: nextState,
      seat: activePlayer.seatIndex,
      tokenIndex,
      fromProgress,
      toProgress,
      captured,
      reachedHome,
      bonusTurn: false,
      matchCompleted: true,
      nextActiveSeat: activePlayer.seatIndex,
      turnExpiresAtMs: nowMs,
    };
  }

  const bonusTurn = dice === 6 || captured.length > 0 || reachedHome;
  const nextActiveSeat = bonusTurn
    ? activePlayer.seatIndex
    : getNextActiveSeat(nextPlayers, activePlayer.seatIndex);
  const nextConsecutiveSixes = bonusTurn ? state.consecutiveSixes : 0;
  const turnExpiresAtMs = nowMs + state.turnDurationMs;

  const nextState: MatchState = {
    ...state,
    stateVersion: state.stateVersion + 1,
    phase: 'AWAITING_ROLL',
    players: nextPlayers,
    activeSeat: nextActiveSeat,
    currentDice: null,
    consecutiveSixes: nextConsecutiveSixes,
    legalTokenIndices: [],
    turnNumber: bonusTurn ? state.turnNumber : state.turnNumber + 1,
    turnExpiresAtMs,
    serverNowMs: nowMs,
  };

  return {
    state: nextState,
    seat: activePlayer.seatIndex,
    tokenIndex,
    fromProgress,
    toProgress,
    captured,
    reachedHome,
    bonusTurn,
    matchCompleted: false,
    nextActiveSeat,
    turnExpiresAtMs,
  };
}

function executeForfeit(
  state: MatchState,
  seat: SeatIndex,
  nowMs: number,
  missedTurnsOverride?: number,
): ForfeitResult {
  if (state.phase === 'COMPLETED') {
    throw new EngineError('INVALID_PHASE', 'Cannot forfeit a completed match');
  }

  const targetPlayer = getPlayerBySeat(state, seat);
  if (targetPlayer.forfeited) {
    throw new EngineError('PLAYER_FORFEITED', `Seat ${seat} is already forfeited`);
  }

  // Per locked 4P/2P forfeit rule: mark forfeited and clear player's tokens back to yard (-1).
  let nextPlayers = updatePlayer(state.players, seat, (p) => ({
    ...p,
    forfeited: true,
    connected: false,
    missedTurns: missedTurnsOverride ?? p.missedTurns,
    tokens: createInitialTokens(),
  }));

  const remaining = nextPlayers.filter((p) => !p.forfeited);

  if (remaining.length <= 1) {
    const winner = remaining[0];
    if (!winner) {
      throw new EngineError('INVALID_PHASE', 'No remaining non-forfeited winner');
    }
    nextPlayers = applyRankingsToPlayers(nextPlayers, winner.seatIndex);
    const nextState: MatchState = {
      ...state,
      stateVersion: state.stateVersion + 1,
      phase: 'COMPLETED',
      players: nextPlayers,
      activeSeat: winner.seatIndex,
      currentDice: null,
      consecutiveSixes: 0,
      legalTokenIndices: [],
      turnExpiresAtMs: nowMs,
      serverNowMs: nowMs,
      winnerSeat: winner.seatIndex,
    };
    return {
      state: nextState,
      seat,
      matchCompleted: true,
      winnerSeat: winner.seatIndex,
      nextActiveSeat: winner.seatIndex,
      turnExpiresAtMs: nowMs,
    };
  }

  const wasActiveSeat = state.activeSeat === seat;
  const nextActiveSeat = wasActiveSeat
    ? getNextActiveSeat(nextPlayers, seat)
    : state.activeSeat;
  const turnExpiresAtMs = wasActiveSeat ? nowMs + state.turnDurationMs : state.turnExpiresAtMs;

  const nextState: MatchState = {
    ...state,
    stateVersion: state.stateVersion + 1,
    phase: wasActiveSeat ? 'AWAITING_ROLL' : state.phase,
    players: nextPlayers,
    activeSeat: nextActiveSeat,
    currentDice: wasActiveSeat ? null : state.currentDice,
    consecutiveSixes: wasActiveSeat ? 0 : state.consecutiveSixes,
    legalTokenIndices: wasActiveSeat ? [] : state.legalTokenIndices,
    turnNumber: wasActiveSeat ? state.turnNumber + 1 : state.turnNumber,
    turnExpiresAtMs,
    serverNowMs: nowMs,
  };

  return {
    state: nextState,
    seat,
    matchCompleted: false,
    winnerSeat: null,
    nextActiveSeat,
    turnExpiresAtMs,
  };
}

export function forfeitPlayer(state: MatchState, seat: SeatIndex, nowMs: number): ForfeitResult {
  return executeForfeit(state, seat, nowMs);
}

export function applyTurnTimeout(
  state: MatchState,
  rng: () => number,
  nowMs: number,
): TimeoutResult {
  if (state.phase === 'COMPLETED') {
    throw new EngineError('INVALID_PHASE', 'Cannot apply turn timeout to a completed match');
  }

  const activePlayer = getPlayerBySeat(state, state.activeSeat);
  const nextMissedTurns = activePlayer.missedTurns + 1;

  if (nextMissedTurns >= MAX_MISSED_TURNS) {
    const forfeitResult = executeForfeit(state, activePlayer.seatIndex, nowMs, nextMissedTurns);
    return {
      state: forfeitResult.state,
      seat: activePlayer.seatIndex,
      missedTurns: nextMissedTurns,
      forfeited: true,
      rollResult: null,
      moveResult: null,
    };
  }

  const stateWithStrike: MatchState = {
    ...state,
    players: updatePlayer(state.players, activePlayer.seatIndex, (p) => ({
      ...p,
      missedTurns: nextMissedTurns,
    })),
    serverNowMs: nowMs,
  };

  if (stateWithStrike.phase === 'AWAITING_ROLL') {
    const raw = rng();
    if (!Number.isFinite(raw) || raw < 0 || raw >= 1) {
      throw new EngineError(
        'INVALID_DICE',
        `RNG must return a finite number in [0, 1), got ${String(raw)}`,
      );
    }
    const dice = Math.floor(raw * 6) + 1;
    const rollResult = applyDiceRoll(stateWithStrike, dice, nowMs, { isAutoPlay: true });

    if (rollResult.state.phase === 'AWAITING_MOVE') {
      const tokenIndex = chooseBotMove(rollResult.state);
      const moveResult = applyTokenMove(rollResult.state, tokenIndex, nowMs, { isAutoPlay: true });
      return {
        state: moveResult.state,
        seat: activePlayer.seatIndex,
        missedTurns: nextMissedTurns,
        forfeited: false,
        rollResult,
        moveResult,
      };
    }

    return {
      state: rollResult.state,
      seat: activePlayer.seatIndex,
      missedTurns: nextMissedTurns,
      forfeited: false,
      rollResult,
      moveResult: null,
    };
  }

  const tokenIndex = chooseBotMove(stateWithStrike);
  const moveResult = applyTokenMove(stateWithStrike, tokenIndex, nowMs, { isAutoPlay: true });
  return {
    state: moveResult.state,
    seat: activePlayer.seatIndex,
    missedTurns: nextMissedTurns,
    forfeited: false,
    rollResult: null,
    moveResult,
  };
}
