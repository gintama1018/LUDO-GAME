export type Color = 'RED' | 'GREEN' | 'YELLOW' | 'BLUE';
export type MatchMode = 'QUICK_2P' | 'QUICK_4P' | 'PRIVATE';
export type TurnPhase = 'AWAITING_ROLL' | 'AWAITING_MOVE' | 'COMPLETED';
export type SeatIndex = 0 | 1 | 2 | 3;
export type TokenIndex = 0 | 1 | 2 | 3;

export interface TokenState {
  readonly index: TokenIndex;
  /**
   * -1      = In Home Yard (needs a 6 to enter at progress = 0)
   * 0..50   = On shared 52-tile outer track: (startOffset + progress) % 52
   * 51..55  = Inside player's private 5-tile Home Column (safe from capture)
   * 56      = Finished in Center Home Triangle
   */
  readonly progress: number;
}

export interface CapturedToken {
  readonly seat: SeatIndex;
  readonly tokenIndex: TokenIndex;
}

export interface PlayerState {
  readonly seatIndex: SeatIndex;
  readonly userId: string | null;
  readonly isBot: boolean;
  readonly displayName: string;
  readonly avatarId: number;
  readonly color: Color;
  readonly startOffset: number;
  readonly tokens: readonly [TokenState, TokenState, TokenState, TokenState];
  readonly connected: boolean;
  readonly missedTurns: number;
  readonly forfeited: boolean;
  readonly finishRank: number | null;
  readonly capturesMade: number;
  readonly sixesRolled: number;
}

export interface MatchState {
  readonly matchId: string;
  readonly mode: MatchMode;
  readonly stateVersion: number;
  readonly phase: TurnPhase;
  readonly players: readonly PlayerState[];
  readonly activeSeat: SeatIndex;
  readonly currentDice: number | null;
  readonly consecutiveSixes: number;
  readonly legalTokenIndices: readonly TokenIndex[];
  readonly turnNumber: number;
  readonly turnDurationMs: number;
  readonly turnExpiresAtMs: number;
  readonly serverNowMs: number;
  readonly winnerSeat: SeatIndex | null;
  readonly protectStackedPairs: boolean;
}

export interface CreatePlayerInput {
  readonly userId: string | null;
  readonly isBot: boolean;
  readonly displayName: string;
  readonly avatarId: number;
  readonly seatIndex?: SeatIndex | undefined;
  readonly connected?: boolean | undefined;
}

export interface CreateMatchParams {
  readonly matchId: string;
  readonly mode: MatchMode;
  readonly players: readonly CreatePlayerInput[];
  readonly nowMs: number;
  readonly turnDurationMs?: number | undefined;
  readonly protectStackedPairs?: boolean | undefined;
}

export interface ActionOptions {
  readonly expectedSeat?: SeatIndex | undefined;
  readonly expectedVersion?: number | undefined;
  readonly isAutoPlay?: boolean | undefined;
}

export interface RollResult {
  readonly state: MatchState;
  readonly seat: SeatIndex;
  readonly dice: number;
  readonly legalTokenIndices: readonly TokenIndex[];
  readonly tripleSixCancelled: boolean;
  readonly turnPassed: boolean;
  readonly nextActiveSeat: SeatIndex;
  readonly turnExpiresAtMs: number;
}

export interface MoveResult {
  readonly state: MatchState;
  readonly seat: SeatIndex;
  readonly tokenIndex: TokenIndex;
  readonly fromProgress: number;
  readonly toProgress: number;
  readonly captured: readonly CapturedToken[];
  readonly reachedHome: boolean;
  readonly bonusTurn: boolean;
  readonly matchCompleted: boolean;
  readonly nextActiveSeat: SeatIndex;
  readonly turnExpiresAtMs: number;
}

export interface TimeoutResult {
  readonly state: MatchState;
  readonly seat: SeatIndex;
  readonly missedTurns: number;
  readonly forfeited: boolean;
  readonly rollResult: RollResult | null;
  readonly moveResult: MoveResult | null;
}

export interface ForfeitResult {
  readonly state: MatchState;
  readonly seat: SeatIndex;
  readonly matchCompleted: boolean;
  readonly winnerSeat: SeatIndex | null;
  readonly nextActiveSeat: SeatIndex;
  readonly turnExpiresAtMs: number;
}

export interface RankedPlayer {
  readonly seatIndex: SeatIndex;
  readonly userId: string | null;
  readonly isBot: boolean;
  readonly rank: number;
  readonly forfeited: boolean;
  readonly totalProgress: number;
  readonly capturesMade: number;
  readonly sixesRolled: number;
}

export type EngineErrorCode =
  | 'INVALID_MATCH_CONFIG'
  | 'NOT_YOUR_TURN'
  | 'INVALID_PHASE'
  | 'INVALID_DICE'
  | 'ILLEGAL_MOVE'
  | 'STALE_VERSION'
  | 'PLAYER_FORFEITED';

export class EngineError extends Error {
  public readonly code: EngineErrorCode;

  public constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}
