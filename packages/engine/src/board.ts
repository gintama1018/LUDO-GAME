import {
  HOME_PROGRESS,
  SAFE_GLOBAL_TILES,
  TRACK_END_PROGRESS,
  TRACK_LENGTH,
  TRACK_START_PROGRESS,
  YARD_PROGRESS,
} from './constants.js';
import {
  EngineError,
  type MatchState,
  type PlayerState,
  type RankedPlayer,
  type SeatIndex,
  type TokenIndex,
} from './types.js';

export function isValidDice(dice: number): boolean {
  return Number.isInteger(dice) && dice >= 1 && dice <= 6;
}

export function isValidSeatIndex(seat: number): seat is SeatIndex {
  return Number.isInteger(seat) && seat >= 0 && seat <= 3;
}

export function isValidTokenIndex(index: number): index is TokenIndex {
  return Number.isInteger(index) && index >= 0 && index <= 3;
}

export function toGlobalTile(startOffset: number, progress: number): number | null {
  if (progress < TRACK_START_PROGRESS || progress > TRACK_END_PROGRESS) {
    return null;
  }
  return (startOffset + progress) % TRACK_LENGTH;
}

export function isSafeGlobalTile(globalTile: number): boolean {
  return SAFE_GLOBAL_TILES.has(globalTile);
}

export function getPlayerBySeat(state: MatchState, seat: SeatIndex): PlayerState {
  const player = state.players.find((p) => p.seatIndex === seat);
  if (!player) {
    throw new EngineError('INVALID_MATCH_CONFIG', `No player seated at index ${seat}`);
  }
  return player;
}

export function hasAllTokensHome(player: PlayerState): boolean {
  return player.tokens.every((token) => token.progress === HOME_PROGRESS);
}

export function getPlayerTotalProgress(player: PlayerState): number {
  // Shift by +1 so a token on Start (progress 0) ranks ahead of Yard (progress -1).
  let total = 0;
  for (const token of player.tokens) {
    total += token.progress + 1;
  }
  return total;
}

export function getLegalTokenIndicesForPlayer(player: PlayerState, dice: number): TokenIndex[] {
  if (!isValidDice(dice)) {
    throw new EngineError('INVALID_DICE', `Dice value must be an integer 1..6, got ${dice}`);
  }
  if (player.forfeited) {
    return [];
  }

  const legal: TokenIndex[] = [];
  for (const token of player.tokens) {
    if (token.progress === YARD_PROGRESS) {
      if (dice === 6) {
        legal.push(token.index);
      }
      continue;
    }

    if (token.progress >= TRACK_START_PROGRESS && token.progress < HOME_PROGRESS) {
      if (token.progress + dice <= HOME_PROGRESS) {
        legal.push(token.index);
      }
    }
  }
  return legal;
}

export function getLegalTokenIndices(state: MatchState, dice: number): TokenIndex[] {
  const activePlayer = getPlayerBySeat(state, state.activeSeat);
  return getLegalTokenIndicesForPlayer(activePlayer, dice);
}

export function shouldAutoMove(state: MatchState): boolean {
  if (state.phase !== 'AWAITING_MOVE' || state.legalTokenIndices.length === 0) {
    return false;
  }
  if (state.legalTokenIndices.length === 1) {
    return true;
  }
  const activePlayer = getPlayerBySeat(state, state.activeSeat);
  const firstIdx = state.legalTokenIndices[0];
  if (firstIdx === undefined) {
    return false;
  }
  const firstProgress = activePlayer.tokens[firstIdx].progress;
  return state.legalTokenIndices.every(
    (tokenIdx) => activePlayer.tokens[tokenIdx].progress === firstProgress,
  );
}

export function getNextActiveSeat(players: readonly PlayerState[], currentSeat: SeatIndex): SeatIndex {
  const sorted = [...players].sort((a, b) => a.seatIndex - b.seatIndex);
  const eligible = sorted.filter((p) => !p.forfeited && p.finishRank === null);
  if (eligible.length === 0) {
    throw new EngineError('INVALID_PHASE', 'No eligible active seats remaining');
  }

  const nextClockwise = eligible.find((p) => p.seatIndex > currentSeat);
  const target = nextClockwise ?? eligible[0];
  if (!target) {
    throw new EngineError('INVALID_PHASE', 'Unable to determine next active seat');
  }
  return target.seatIndex;
}

export function computeFinalRankings(
  players: readonly PlayerState[],
  winnerSeat: SeatIndex,
): RankedPlayer[] {
  const sorted = [...players].sort((a, b) => {
    if (a.seatIndex === winnerSeat) return -1;
    if (b.seatIndex === winnerSeat) return 1;

    if (a.forfeited !== b.forfeited) {
      return a.forfeited ? 1 : -1;
    }

    const progressDiff = getPlayerTotalProgress(b) - getPlayerTotalProgress(a);
    if (progressDiff !== 0) return progressDiff;

    const captureDiff = b.capturesMade - a.capturesMade;
    if (captureDiff !== 0) return captureDiff;

    const sixesDiff = b.sixesRolled - a.sixesRolled;
    if (sixesDiff !== 0) return sixesDiff;

    return a.seatIndex - b.seatIndex;
  });

  return sorted.map((player, idx) => ({
    seatIndex: player.seatIndex,
    userId: player.userId,
    isBot: player.isBot,
    rank: idx + 1,
    forfeited: player.forfeited,
    totalProgress: getPlayerTotalProgress(player),
    capturesMade: player.capturesMade,
    sixesRolled: player.sixesRolled,
  }));
}

export function findCapturableTokens(
  players: readonly PlayerState[],
  activeSeat: SeatIndex,
  targetGlobalTile: number,
  protectStackedPairs: boolean,
): { seat: SeatIndex; tokenIndex: TokenIndex }[] {
  if (isSafeGlobalTile(targetGlobalTile)) {
    return [];
  }

  const captured: { seat: SeatIndex; tokenIndex: TokenIndex }[] = [];
  for (const opponent of players) {
    if (opponent.seatIndex === activeSeat || opponent.forfeited) {
      continue;
    }

    const onTile: TokenIndex[] = [];
    for (const oppToken of opponent.tokens) {
      const oppGlobal = toGlobalTile(opponent.startOffset, oppToken.progress);
      if (oppGlobal === targetGlobalTile) {
        onTile.push(oppToken.index);
      }
    }

    if (protectStackedPairs && onTile.length >= 2) {
      continue;
    }

    for (const tokenIndex of onTile) {
      captured.push({ seat: opponent.seatIndex, tokenIndex });
    }
  }
  return captured;
}
