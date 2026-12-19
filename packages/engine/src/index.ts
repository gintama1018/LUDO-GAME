export {
  BOT_SCORE_WEIGHTS,
  DEFAULT_SEATS_BY_COUNT,
  DEFAULT_TURN_DURATION_MS,
  HOME_COLUMN_END,
  HOME_COLUMN_START,
  HOME_PROGRESS,
  MAX_CONSECUTIVE_SIXES,
  MAX_MISSED_TURNS,
  REQUIRED_PLAYER_COUNT_BY_MODE,
  SAFE_GLOBAL_TILES,
  SEAT_COLORS,
  SEAT_START_OFFSETS,
  TOKENS_PER_PLAYER,
  TRACK_END_PROGRESS,
  TRACK_LENGTH,
  TRACK_START_PROGRESS,
  YARD_PROGRESS,
} from './constants.js';

export {
  computeFinalRankings,
  findCapturableTokens,
  getLegalTokenIndices,
  getLegalTokenIndicesForPlayer,
  getNextActiveSeat,
  getPlayerBySeat,
  getPlayerTotalProgress,
  hasAllTokensHome,
  isSafeGlobalTile,
  isValidDice,
  isValidSeatIndex,
  isValidTokenIndex,
  shouldAutoMove,
  toGlobalTile,
} from './board.js';

export { chooseBotMove, scoreBotMove } from './bot.js';

export {
  applyDiceRoll,
  applyTokenMove,
  applyTurnTimeout,
  createInitialMatch,
  forfeitPlayer,
} from './engine.js';

export {
  EngineError,
  type ActionOptions,
  type CapturedToken,
  type Color,
  type CreateMatchParams,
  type CreatePlayerInput,
  type EngineErrorCode,
  type ForfeitResult,
  type MatchMode,
  type MatchState,
  type MoveResult,
  type PlayerState,
  type RankedPlayer,
  type RollResult,
  type SeatIndex,
  type TimeoutResult,
  type TokenIndex,
  type TokenState,
  type TurnPhase,
} from './types.js';
