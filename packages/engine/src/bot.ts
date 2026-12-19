import {
  findCapturableTokens,
  getPlayerBySeat,
  isSafeGlobalTile,
  toGlobalTile,
} from './board.js';
import {
  BOT_SCORE_WEIGHTS,
  HOME_COLUMN_START,
  HOME_PROGRESS,
  TRACK_LENGTH,
  YARD_PROGRESS,
} from './constants.js';
import { EngineError, type MatchState, type PlayerState, type TokenIndex } from './types.js';

function isPositionInDanger(
  state: MatchState,
  activePlayer: PlayerState,
  progress: number,
): boolean {
  const globalTile = toGlobalTile(activePlayer.startOffset, progress);
  if (globalTile === null || isSafeGlobalTile(globalTile)) {
    return false;
  }

  for (const opponent of state.players) {
    if (opponent.seatIndex === activePlayer.seatIndex || opponent.forfeited) {
      continue;
    }
    for (const oppToken of opponent.tokens) {
      const oppGlobal = toGlobalTile(opponent.startOffset, oppToken.progress);
      if (oppGlobal === null) {
        continue;
      }
      const distanceAhead = (globalTile - oppGlobal + TRACK_LENGTH) % TRACK_LENGTH;
      if (distanceAhead >= 1 && distanceAhead <= 6) {
        return true;
      }
    }
  }
  return false;
}

export function scoreBotMove(state: MatchState, tokenIndex: TokenIndex, dice: number): number {
  const activePlayer = getPlayerBySeat(state, state.activeSeat);
  const fromProgress = activePlayer.tokens[tokenIndex].progress;
  const toProgress = fromProgress === YARD_PROGRESS ? 0 : fromProgress + dice;

  let score = 0;

  if (toProgress === HOME_PROGRESS) {
    score += BOT_SCORE_WEIGHTS.REACH_HOME;
  }

  const targetGlobal = toGlobalTile(activePlayer.startOffset, toProgress);
  if (targetGlobal !== null) {
    const captures = findCapturableTokens(
      state.players,
      activePlayer.seatIndex,
      targetGlobal,
      state.protectStackedPairs,
    );
    if (captures.length > 0) {
      score += BOT_SCORE_WEIGHTS.CAPTURE_OPPONENT * captures.length;
    }
    if (isSafeGlobalTile(targetGlobal)) {
      score += BOT_SCORE_WEIGHTS.LAND_SAFE_TILE;
    }
  }

  if (fromProgress < HOME_COLUMN_START && toProgress >= HOME_COLUMN_START && toProgress < HOME_PROGRESS) {
    score += BOT_SCORE_WEIGHTS.ENTER_HOME_COLUMN;
  }

  if (fromProgress === YARD_PROGRESS) {
    score += BOT_SCORE_WEIGHTS.DEPLOY_FROM_YARD;
  }

  const currentlyInDanger = isPositionInDanger(state, activePlayer, fromProgress);
  const targetInDanger = isPositionInDanger(state, activePlayer, toProgress);

  if (currentlyInDanger && !targetInDanger) {
    score += BOT_SCORE_WEIGHTS.ESCAPE_DANGER;
  }

  const fromGlobal = toGlobalTile(activePlayer.startOffset, fromProgress);
  if (fromGlobal !== null && isSafeGlobalTile(fromGlobal) && targetInDanger) {
    score += BOT_SCORE_WEIGHTS.LEAVE_SAFE_INTO_DANGER;
  }

  score += Math.max(0, toProgress) * BOT_SCORE_WEIGHTS.PROGRESS_TIEBREAK;
  return score;
}

export function chooseBotMove(state: MatchState): TokenIndex {
  if (state.phase !== 'AWAITING_MOVE' || state.currentDice === null) {
    throw new EngineError(
      'INVALID_PHASE',
      `chooseBotMove requires AWAITING_MOVE with active dice, got phase=${state.phase}`,
    );
  }
  if (state.legalTokenIndices.length === 0) {
    throw new EngineError('ILLEGAL_MOVE', 'No legal tokens available for bot move');
  }

  let bestToken: TokenIndex = state.legalTokenIndices[0] as TokenIndex;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const tokenIndex of state.legalTokenIndices) {
    const candidateScore = scoreBotMove(state, tokenIndex, state.currentDice);
    if (candidateScore > bestScore) {
      bestScore = candidateScore;
      bestToken = tokenIndex;
    }
  }

  return bestToken;
}
