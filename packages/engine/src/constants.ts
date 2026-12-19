import type { Color, MatchMode, SeatIndex } from './types.js';

export const TRACK_LENGTH = 52;
export const YARD_PROGRESS = -1;
export const TRACK_START_PROGRESS = 0;
export const TRACK_END_PROGRESS = 50;
export const HOME_COLUMN_START = 51;
export const HOME_COLUMN_END = 55;
export const HOME_PROGRESS = 56;

export const TOKENS_PER_PLAYER = 4;
export const MAX_CONSECUTIVE_SIXES = 3;
export const MAX_MISSED_TURNS = 3;
export const DEFAULT_TURN_DURATION_MS = 15_000;

export const SEAT_START_OFFSETS: Readonly<Record<SeatIndex, number>> = {
  0: 0,
  1: 13,
  2: 26,
  3: 39,
};

export const SEAT_COLORS: Readonly<Record<SeatIndex, Color>> = {
  0: 'RED',
  1: 'GREEN',
  2: 'YELLOW',
  3: 'BLUE',
};

export const SAFE_GLOBAL_TILES: ReadonlySet<number> = new Set<number>([
  0, // Red Start
  8, // Red Star
  13, // Green Start
  21, // Green Star
  26, // Yellow Start
  34, // Yellow Star
  39, // Blue Start
  47, // Blue Star
]);

export const DEFAULT_SEATS_BY_COUNT: Readonly<Record<number, readonly SeatIndex[]>> = {
  2: [0, 2],
  3: [0, 1, 2],
  4: [0, 1, 2, 3],
};

export const REQUIRED_PLAYER_COUNT_BY_MODE: Readonly<
  Record<MatchMode, { readonly min: number; readonly max: number }>
> = {
  QUICK_2P: { min: 2, max: 2 },
  QUICK_4P: { min: 4, max: 4 },
  PRIVATE: { min: 2, max: 4 },
};

export const BOT_SCORE_WEIGHTS = {
  REACH_HOME: 100,
  CAPTURE_OPPONENT: 85,
  LAND_SAFE_TILE: 50,
  ENTER_HOME_COLUMN: 45,
  DEPLOY_FROM_YARD: 35,
  ESCAPE_DANGER: 25,
  LEAVE_SAFE_INTO_DANGER: -20,
  PROGRESS_TIEBREAK: 0.3,
} as const;
