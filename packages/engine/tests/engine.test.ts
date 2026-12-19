import { describe, expect, it } from 'vitest';
import {
  EngineError,
  HOME_PROGRESS,
  SAFE_GLOBAL_TILES,
  YARD_PROGRESS,
  applyDiceRoll,
  applyTokenMove,
  applyTurnTimeout,
  chooseBotMove,
  computeFinalRankings,
  createInitialMatch,
  forfeitPlayer,
  getLegalTokenIndices,
  getPlayerBySeat,
  scoreBotMove,
  shouldAutoMove,
  toGlobalTile,
  type MatchState,
  type PlayerState,
  type SeatIndex,
  type TokenIndex,
} from '../src/index.js';

const BASE_TIME = 1_700_000_000_000;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function make2PMatch(overrides?: Partial<MatchState>): MatchState {
  const base = createInitialMatch({
    matchId: 'match-2p',
    mode: 'QUICK_2P',
    nowMs: BASE_TIME,
    players: [
      { userId: 'u-red', isBot: false, displayName: 'Red', avatarId: 1 },
      { userId: 'u-yellow', isBot: false, displayName: 'Yellow', avatarId: 2 },
    ],
  });
  return overrides ? { ...base, ...overrides } : base;
}

function make4PMatch(overrides?: Partial<MatchState>): MatchState {
  const base = createInitialMatch({
    matchId: 'match-4p',
    mode: 'QUICK_4P',
    nowMs: BASE_TIME,
    players: [
      { userId: 'u-red', isBot: false, displayName: 'Red', avatarId: 1 },
      { userId: 'u-green', isBot: false, displayName: 'Green', avatarId: 2 },
      { userId: 'u-yellow', isBot: false, displayName: 'Yellow', avatarId: 3 },
      { userId: 'u-blue', isBot: false, displayName: 'Blue', avatarId: 4 },
    ],
  });
  return overrides ? { ...base, ...overrides } : base;
}

function withPlayerTokens(
  state: MatchState,
  seat: SeatIndex,
  progresses: readonly [number, number, number, number],
  extras?: Partial<PlayerState>,
): MatchState {
  return {
    ...state,
    players: state.players.map((p) =>
      p.seatIndex === seat
        ? {
            ...p,
            ...extras,
            tokens: [
              { index: 0, progress: progresses[0] },
              { index: 1, progress: progresses[1] },
              { index: 2, progress: progresses[2] },
              { index: 3, progress: progresses[3] },
            ],
          }
        : p,
    ),
  };
}

function expectEngineError(fn: () => unknown, code: EngineError['code']): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).code).toBe(code);
    return;
  }
  expect.unreachable(`Expected EngineError(${code}) to be thrown`);
}

function diceToRng(dice: number): () => number {
  return () => (dice - 0.5) / 6;
}

describe('@ludo/engine — rules & FSM unit matrix', () => {
  // #1 Yard entry requires exact 6
  it('1. yard entry requires exact 6; rolls 1..5 yield no legal tokens and pass turn', () => {
    const state = deepFreeze(make2PMatch());
    for (const dice of [1, 2, 3, 4, 5]) {
      expect(getLegalTokenIndices(state, dice)).toEqual([]);
      const roll = applyDiceRoll(state, dice, BASE_TIME + 100);
      expect(roll.legalTokenIndices).toEqual([]);
      expect(roll.turnPassed).toBe(true);
      expect(roll.nextActiveSeat).toBe(2);
      expect(roll.state.phase).toBe('AWAITING_ROLL');
      expect(roll.state.activeSeat).toBe(2);
    }

    expect(getLegalTokenIndices(state, 6)).toEqual([0, 1, 2, 3]);
    const roll6 = applyDiceRoll(state, 6, BASE_TIME + 100);
    expect(roll6.turnPassed).toBe(false);
    expect(roll6.state.phase).toBe('AWAITING_MOVE');
    const move = applyTokenMove(roll6.state, 0, BASE_TIME + 200);
    expect(getPlayerBySeat(move.state, 0).tokens[0].progress).toBe(0);
    expect(move.bonusTurn).toBe(true);
    expect(move.nextActiveSeat).toBe(0);
  });

  // #2 Global tile wrap-around math
  it('2. computes seat 0..3 global tile wrap-around math accurately', () => {
    expect(toGlobalTile(0, 0)).toBe(0);
    expect(toGlobalTile(13, 0)).toBe(13);
    expect(toGlobalTile(26, 0)).toBe(26);
    expect(toGlobalTile(39, 15)).toBe(2); // (39 + 15) % 52 === 2
    expect(toGlobalTile(26, 30)).toBe(4);
    expect(toGlobalTile(0, -1)).toBeNull();
    expect(toGlobalTile(0, 51)).toBeNull();
    expect(toGlobalTile(0, 56)).toBeNull();
  });

  // #3 2-Player opposite corners
  it('3. QUICK_2P assigns opposite seats RED (0, offset 0) and YELLOW (2, offset 26)', () => {
    const state = make2PMatch();
    expect(state.players.map((p) => [p.seatIndex, p.color, p.startOffset])).toEqual([
      [0, 'RED', 0],
      [2, 'YELLOW', 26],
    ]);
    expect(state.activeSeat).toBe(0);
  });

  // #4 Home column entry at progress 50 -> 51
  it('4. token at progress 50 rolling 1 enters private home column 51, not global tile 51', () => {
    let state = withPlayerTokens(make2PMatch(), 0, [50, -1, -1, -1]);
    state = withPlayerTokens(state, 2, [25, -1, -1, -1]); // Yellow global (26+25)%52 = 51

    const roll = applyDiceRoll(state, 1, BASE_TIME + 100);
    const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
    expect(move.toProgress).toBe(51);
    expect(move.captured).toEqual([]);
    expect(getPlayerBySeat(move.state, 2).tokens[0].progress).toBe(25);
  });

  // #5 Exact roll required for Home (56)
  it('5. requires exact roll to reach Home (56); overshooting rolls are illegal', () => {
    const state = withPlayerTokens(make2PMatch(), 0, [54, -1, -1, -1]);
    expect(getLegalTokenIndices(state, 3)).toEqual([]);
    expect(getLegalTokenIndices(state, 2)).toEqual([0]);

    const roll = applyDiceRoll(state, 2, BASE_TIME + 100);
    const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
    expect(move.toProgress).toBe(HOME_PROGRESS);
    expect(move.reachedHome).toBe(true);
    expect(move.bonusTurn).toBe(true);
  });

  // #6 Capture on non-safe tile resets opponent and grants bonus turn
  it('6. captures single opponent token on non-safe tile, increments capturesMade, grants bonus turn', () => {
    // Red start 0 + 3 = global 3 (non-safe). Yellow start 26 + 29 = 55 % 52 = 3.
    let state = withPlayerTokens(make2PMatch(), 0, [1, -1, -1, -1]);
    state = withPlayerTokens(state, 2, [29, -1, -1, -1]);

    const roll = applyDiceRoll(state, 2, BASE_TIME + 100);
    const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
    expect(move.captured).toEqual([{ seat: 2, tokenIndex: 0 }]);
    expect(move.bonusTurn).toBe(true);
    expect(move.nextActiveSeat).toBe(0);
    expect(getPlayerBySeat(move.state, 2).tokens[0].progress).toBe(YARD_PROGRESS);
    expect(getPlayerBySeat(move.state, 0).capturesMade).toBe(1);
  });

  // #7 All 8 SAFE_GLOBAL_TILES prevent capture
  it('7. landing on any of the 8 SAFE_GLOBAL_TILES never triggers a capture', () => {
    expect(SAFE_GLOBAL_TILES.size).toBe(8);
    for (const safeTile of SAFE_GLOBAL_TILES) {
      // Place Red at global (safeTile - 1) mod 52 and Yellow right on safeTile.
      const redProgress = (safeTile - 1 + 52) % 52;
      const yellowProgress = (safeTile - 26 + 52) % 52;
      if (redProgress > 50 || yellowProgress > 50) continue;

      let state = withPlayerTokens(make2PMatch(), 0, [redProgress, -1, -1, -1]);
      state = withPlayerTokens(state, 2, [yellowProgress, -1, -1, -1]);

      const roll = applyDiceRoll(state, 1, BASE_TIME + 100);
      const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
      expect(move.captured).toEqual([]);
      expect(getPlayerBySeat(move.state, 2).tokens[0].progress).toBe(yellowProgress);
    }

    // Explicitly verify Red Start (0) via Yellow wrap-around onto global 0 (yellow progress 26).
    let wrapState = withPlayerTokens(make2PMatch(), 0, [0, -1, -1, -1]);
    wrapState = withPlayerTokens(wrapState, 2, [25, -1, -1, -1], {});
    wrapState = { ...wrapState, activeSeat: 2 };
    const wrapRoll = applyDiceRoll(wrapState, 1, BASE_TIME + 100);
    const wrapMove = applyTokenMove(wrapRoll.state, 0, BASE_TIME + 200);
    expect(toGlobalTile(26, wrapMove.toProgress)).toBe(0);
    expect(wrapMove.captured).toEqual([]);
  });

  // #8 Home column isolation
  it('8. tokens inside private Home Columns cannot capture or be captured', () => {
    let state = withPlayerTokens(make4PMatch(), 0, [51, -1, -1, -1]);
    state = withPlayerTokens(state, 1, [52, -1, -1, -1]);
    state = withPlayerTokens(state, 2, [52, -1, -1, -1]);
    state = withPlayerTokens(state, 3, [52, -1, -1, -1]);

    const roll = applyDiceRoll(state, 1, BASE_TIME + 100);
    const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
    expect(move.toProgress).toBe(52);
    expect(move.captured).toEqual([]);
  });

  // #9 Triple-6 rule
  it('9. allows 1st and 2nd 6 with bonus turns; cancels 3rd consecutive 6 and passes turn', () => {
    let state = make2PMatch();

    const r1 = applyDiceRoll(state, 6, BASE_TIME + 100);
    expect(r1.tripleSixCancelled).toBe(false);
    expect(r1.state.consecutiveSixes).toBe(1);
    state = applyTokenMove(r1.state, 0, BASE_TIME + 150).state;
    expect(state.activeSeat).toBe(0);
    expect(state.consecutiveSixes).toBe(1);
    expect(state.turnNumber).toBe(1);

    const r2 = applyDiceRoll(state, 6, BASE_TIME + 200);
    expect(r2.tripleSixCancelled).toBe(false);
    expect(r2.state.consecutiveSixes).toBe(2);
    state = applyTokenMove(r2.state, 0, BASE_TIME + 250).state;
    expect(state.activeSeat).toBe(0);
    expect(state.consecutiveSixes).toBe(2);
    expect(state.turnNumber).toBe(1);

    const r3 = applyDiceRoll(state, 6, BASE_TIME + 300);
    expect(r3.tripleSixCancelled).toBe(true);
    expect(r3.turnPassed).toBe(true);
    expect(r3.legalTokenIndices).toEqual([]);
    expect(r3.state.consecutiveSixes).toBe(0);
    expect(r3.state.activeSeat).toBe(2);
    expect(r3.state.turnNumber).toBe(2);
    expect(r3.state.phase).toBe('AWAITING_ROLL');
    expect(getPlayerBySeat(r3.state, 0).sixesRolled).toBe(3);
  });

  // #10 Bonus turn from capture does not increment consecutiveSixes
  it('10. bonus turn from capture resets or preserves consecutiveSixes without incrementing', () => {
    // Case A: rolled 3 after a 6 -> consecutiveSixes becomes 0, capture bonus keeps 0.
    let state = withPlayerTokens(make2PMatch(), 0, [1, -1, -1, -1]);
    state = withPlayerTokens(state, 2, [30, -1, -1, -1]); // global (26+30)%52 = 4
    state = { ...state, consecutiveSixes: 1 };

    const r3 = applyDiceRoll(state, 3, BASE_TIME + 100);
    expect(r3.state.consecutiveSixes).toBe(0);
    const m3 = applyTokenMove(r3.state, 0, BASE_TIME + 200);
    expect(m3.captured).toHaveLength(1);
    expect(m3.bonusTurn).toBe(true);
    expect(m3.state.consecutiveSixes).toBe(0);

    // Case B: rolled 6 and captured on entry-adjacent tile -> stays 1, NOT 2.
    let state6 = withPlayerTokens(make2PMatch(), 0, [1, -1, -1, -1]);
    state6 = withPlayerTokens(state6, 2, [33, -1, -1, -1]); // global (26+33)%52 = 7
    const r6 = applyDiceRoll(state6, 6, BASE_TIME + 300);
    expect(r6.state.consecutiveSixes).toBe(1);
    const m6 = applyTokenMove(r6.state, 0, BASE_TIME + 400);
    expect(m6.captured).toHaveLength(1);
    expect(m6.bonusTurn).toBe(true);
    expect(m6.state.consecutiveSixes).toBe(1);
  });

  // #11 Home bonus turn until 4th token
  it('11. reaching Home grants a bonus turn for tokens 1..3 but not the 4th winning token', () => {
    const state = withPlayerTokens(make2PMatch(), 0, [56, 56, 54, 54]);
    const r1 = applyDiceRoll(state, 2, BASE_TIME + 100);
    const m1 = applyTokenMove(r1.state, 2, BASE_TIME + 200);
    expect(m1.reachedHome).toBe(true);
    expect(m1.bonusTurn).toBe(true);
    expect(m1.matchCompleted).toBe(false);
    expect(m1.nextActiveSeat).toBe(0);
  });

  // #12 4th token completes match
  it('12. 4th token reaching 56 completes match, sets winnerSeat, and computes final ranks', () => {
    let state = withPlayerTokens(make2PMatch(), 0, [56, 56, 56, 55]);
    state = withPlayerTokens(state, 2, [10, 5, -1, -1]);

    const r = applyDiceRoll(state, 1, BASE_TIME + 100);
    const m = applyTokenMove(r.state, 3, BASE_TIME + 200);
    expect(m.matchCompleted).toBe(true);
    expect(m.bonusTurn).toBe(false);
    expect(m.state.phase).toBe('COMPLETED');
    expect(m.state.winnerSeat).toBe(0);
    expect(getPlayerBySeat(m.state, 0).finishRank).toBe(1);
    expect(getPlayerBySeat(m.state, 2).finishRank).toBe(2);
  });

  // #13 Reject applyDiceRoll on wrong phase or wrong seat
  it('13. rejects applyDiceRoll when phase !== AWAITING_ROLL or wrong seat', () => {
    const awaitingMove = applyDiceRoll(make2PMatch(), 6, BASE_TIME + 100).state;
    expectEngineError(() => applyDiceRoll(awaitingMove, 3, BASE_TIME + 200), 'INVALID_PHASE');
    expectEngineError(
      () => applyDiceRoll(make2PMatch(), 3, BASE_TIME + 200, { expectedSeat: 2 }),
      'NOT_YOUR_TURN',
    );
    expectEngineError(() => applyDiceRoll(make2PMatch(), 7, BASE_TIME + 200), 'INVALID_DICE');
    expectEngineError(() => applyDiceRoll(make2PMatch(), 0, BASE_TIME + 200), 'INVALID_DICE');
  });

  // #14 Reject illegal tokenIndex and stale stateVersion
  it('14. rejects applyTokenMove for illegal tokenIndex, invalid phase, or stale stateVersion', () => {
    const fresh = make2PMatch();
    expectEngineError(() => applyTokenMove(fresh, 0, BASE_TIME + 100), 'INVALID_PHASE');
    expectEngineError(
      () => applyDiceRoll(fresh, 3, BASE_TIME + 100, { expectedVersion: 99 }),
      'STALE_VERSION',
    );

    const state = withPlayerTokens(fresh, 0, [54, 1, -1, -1]);
    const rolled = applyDiceRoll(state, 3, BASE_TIME + 100).state;
    expect(rolled.legalTokenIndices).toEqual([1]);

    expectEngineError(() => applyTokenMove(rolled, 0, BASE_TIME + 200), 'ILLEGAL_MOVE');
    expectEngineError(() => applyTokenMove(rolled, 2, BASE_TIME + 200), 'ILLEGAL_MOVE');
    expectEngineError(() => applyTokenMove(rolled, 4, BASE_TIME + 200), 'ILLEGAL_MOVE');
    expectEngineError(
      () => applyTokenMove(rolled, 1, BASE_TIME + 200, { expectedVersion: rolled.stateVersion - 1 }),
      'STALE_VERSION',
    );
    expectEngineError(
      () => applyTokenMove(rolled, 1, BASE_TIME + 200, { expectedSeat: 2 }),
      'NOT_YOUR_TURN',
    );
  });

  // #15 Turn timeout auto-plays and increments missedTurns
  it('15. turn timeout increments missedTurns and auto-plays a legal move', () => {
    const state = make2PMatch();
    const t = applyTurnTimeout(state, diceToRng(6), BASE_TIME + 15_000);
    expect(t.forfeited).toBe(false);
    expect(t.missedTurns).toBe(1);
    expect(t.rollResult?.dice).toBe(6);
    expect(t.moveResult?.toProgress).toBe(0);
    expect(getPlayerBySeat(t.state, 0).missedTurns).toBe(1);
    expect(getPlayerBySeat(t.state, 0).tokens[0].progress).toBe(0);
  });

  // #16 Manual move/roll resets missedTurns
  it('16. manual move and manual roll reset missedTurns back to 0', () => {
    const state = withPlayerTokens(make2PMatch(), 0, [2, -1, -1, -1], { missedTurns: 2 });
    const roll = applyDiceRoll(state, 3, BASE_TIME + 100);
    expect(getPlayerBySeat(roll.state, 0).missedTurns).toBe(0);

    const midMove = withPlayerTokens(roll.state, 0, [2, -1, -1, -1], { missedTurns: 2 });
    const move = applyTokenMove(midMove, 0, BASE_TIME + 200);
    expect(getPlayerBySeat(move.state, 0).missedTurns).toBe(0);
  });

  // #17 3rd consecutive timeout forfeits and skips seat
  it('17. 3rd consecutive timeout forfeits player, clears tokens to -1, and skips seat', () => {
    let state = withPlayerTokens(make4PMatch(), 0, [10, 20, -1, -1], { missedTurns: 2 });
    const t3 = applyTurnTimeout(state, diceToRng(4), BASE_TIME + 45_000);
    expect(t3.forfeited).toBe(true);
    expect(t3.missedTurns).toBe(3);
    expect(t3.rollResult).toBeNull();
    expect(t3.moveResult).toBeNull();

    const p0 = getPlayerBySeat(t3.state, 0);
    expect(p0.forfeited).toBe(true);
    expect(p0.tokens.every((tok) => tok.progress === YARD_PROGRESS)).toBe(true);
    expect(t3.state.activeSeat).toBe(1);

    // Seat 3 rolling non-6 should wrap past forfeited seat 0 straight to seat 1.
    state = { ...t3.state, activeSeat: 3 };
    const r3 = applyDiceRoll(state, 2, BASE_TIME + 46_000);
    expect(r3.nextActiveSeat).toBe(1);
  });

  // #18 2P forfeit awards immediate win
  it('18. in 2P mode, 3rd timeout or explicit forfeit immediately awards win to opponent', () => {
    const state = withPlayerTokens(make2PMatch(), 0, [15, -1, -1, -1], { missedTurns: 2 });
    const t3 = applyTurnTimeout(state, diceToRng(1), BASE_TIME + 45_000);
    expect(t3.forfeited).toBe(true);
    expect(t3.state.phase).toBe('COMPLETED');
    expect(t3.state.winnerSeat).toBe(2);
    expect(getPlayerBySeat(t3.state, 2).finishRank).toBe(1);
    expect(getPlayerBySeat(t3.state, 0).finishRank).toBe(2);

    const explicit = forfeitPlayer(make2PMatch(), 2, BASE_TIME + 5_000);
    expect(explicit.matchCompleted).toBe(true);
    expect(explicit.winnerSeat).toBe(0);
    expect(explicit.state.phase).toBe('COMPLETED');
  });

  // #19 4P forfeit removes players until only 1 remains
  it('19. in 4P mode, forfeits remove seats from rotation and end match when 1 player remains', () => {
    let state = make4PMatch();
    state = forfeitPlayer(state, 0, BASE_TIME + 1_000).state;
    expect(state.phase).toBe('AWAITING_ROLL');
    expect(state.activeSeat).toBe(1);

    state = forfeitPlayer(state, 2, BASE_TIME + 2_000).state;
    expect(state.phase).toBe('AWAITING_ROLL');
    expect(state.activeSeat).toBe(1);

    // Forfeiting non-active seat 3 leaves seat 1 as sole survivor -> match ends.
    const finalForfeit = forfeitPlayer(state, 3, BASE_TIME + 3_000);
    expect(finalForfeit.matchCompleted).toBe(true);
    expect(finalForfeit.winnerSeat).toBe(1);
    expect(finalForfeit.state.phase).toBe('COMPLETED');
    expect(getPlayerBySeat(finalForfeit.state, 1).finishRank).toBe(1);
  });

  // #20+ Additional unit tests covering locked spec decisions & edge cases
  it('20. captures ALL opponent tokens sharing a non-safe tile (multi-token capture)', () => {
    // Target global tile 6 (non-safe):
    // Red start 0 -> progress 6
    // Green start 13 -> (13 + 45) % 52 = 6 (2 tokens stacked!)
    // Yellow start 26 -> (26 + 32) % 52 = 6 (1 token)
    let state = withPlayerTokens(make4PMatch(), 0, [2, -1, -1, -1]);
    state = withPlayerTokens(state, 1, [45, 45, -1, -1]);
    state = withPlayerTokens(state, 2, [32, -1, -1, -1]);

    const roll = applyDiceRoll(state, 4, BASE_TIME + 100);
    const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
    expect(move.captured).toEqual([
      { seat: 1, tokenIndex: 0 },
      { seat: 1, tokenIndex: 1 },
      { seat: 2, tokenIndex: 0 },
    ]);
    expect(getPlayerBySeat(move.state, 0).capturesMade).toBe(3);
    expect(getPlayerBySeat(move.state, 1).tokens[0].progress).toBe(YARD_PROGRESS);
    expect(getPlayerBySeat(move.state, 1).tokens[1].progress).toBe(YARD_PROGRESS);
    expect(getPlayerBySeat(move.state, 2).tokens[0].progress).toBe(YARD_PROGRESS);
  });

  it('21. respects optional protectStackedPairs flag when enabled', () => {
    let state = createInitialMatch({
      matchId: 'match-protected',
      mode: 'QUICK_2P',
      nowMs: BASE_TIME,
      protectStackedPairs: true,
      players: [
        { userId: 'u-red', isBot: false, displayName: 'Red', avatarId: 1 },
        { userId: 'u-yellow', isBot: false, displayName: 'Yellow', avatarId: 2 },
      ],
    });
    state = withPlayerTokens(state, 0, [2, -1, -1, -1]);
    state = withPlayerTokens(state, 2, [32, 32, -1, -1]); // global 6 stacked pair

    const roll = applyDiceRoll(state, 4, BASE_TIME + 100);
    const move = applyTokenMove(roll.state, 0, BASE_TIME + 200);
    expect(move.captured).toEqual([]);
    expect(getPlayerBySeat(move.state, 2).tokens[0].progress).toBe(32);
    expect(getPlayerBySeat(move.state, 2).tokens[1].progress).toBe(32);
  });

  it('22. timeout during AWAITING_MOVE auto-moves using chooseBotMove', () => {
    let state = withPlayerTokens(make2PMatch(), 0, [53, 5, -1, -1]);
    state = applyDiceRoll(state, 3, BASE_TIME + 100).state;
    expect(state.phase).toBe('AWAITING_MOVE');

    const t = applyTurnTimeout(state, () => 0.99, BASE_TIME + 15_100);
    expect(t.rollResult).toBeNull();
    expect(t.moveResult?.tokenIndex).toBe(0); // prefers reaching Home (56)
    expect(t.moveResult?.toProgress).toBe(56);
    expect(t.missedTurns).toBe(1);
    expect(t.forfeited).toBe(false);
  });

  it('23. bot heuristic prioritizes Home > Capture > Safe tile > Yard deploy', () => {
    // Token 0 reaches Home (56), token 1 captures Yellow on global 5, token 2 lands on safe 8, token 3 deploys.
    let state = withPlayerTokens(make2PMatch(), 0, [50, -1, 2, -1]);
    state = withPlayerTokens(state, 2, [31, -1, -1, -1]); // global (26+31)%52 = 5
    state = applyDiceRoll(state, 6, BASE_TIME + 100).state;
    expect(chooseBotMove(state)).toBe(0);

    // Without Home option: capture on global 4 beats safe tile 8 and yard deploy.
    let state2 = withPlayerTokens(make2PMatch(), 0, [2, 1, -1, -1]);
    state2 = withPlayerTokens(state2, 2, [30, -1, -1, -1]); // global (26+30)%52 = 4 (non-safe!)
    const r2 = applyDiceRoll(state2, 3, BASE_TIME + 100).state;
    expect(scoreBotMove(r2, 1, 3)).toBeGreaterThan(scoreBotMove(r2, 0, 3));
    expect(chooseBotMove(r2)).toBe(1);
  });

  it('24. bot heuristic penalizes leaving a safe tile into opponent range and rewards escaping danger', () => {
    // Red token 0 on safe tile 8; Red token 1 on non-safe tile 10 with Yellow at global 7 (3 behind!).
    // With dice 2: token 0 moves 8->10 (leaves safe into danger), token 1 moves 10->12 (still 5 behind Yellow)
    // Better setup: Yellow at global 6 -> threatens 7..12. Red token 0 on safe tile 8 moves 8->11 (into danger).
    // Red token 1 on tile 11 moves 11->14 (escapes danger!).
    let state = withPlayerTokens(make2PMatch(), 0, [8, 11, -1, -1]);
    state = withPlayerTokens(state, 2, [32, -1, -1, -1]); // global 6
    const rolled = applyDiceRoll(state, 3, BASE_TIME + 100).state;
    expect(chooseBotMove(rolled)).toBe(1);
    expect(scoreBotMove(rolled, 1, 3)).toBeGreaterThan(scoreBotMove(rolled, 0, 3));
  });

  it('25. bot winning a match sets winnerSeat to the bot seat with isBot=true ranking', () => {
    const state = createInitialMatch({
      matchId: 'match-bot-win',
      mode: 'QUICK_2P',
      nowMs: BASE_TIME,
      players: [
        { userId: 'u-human', isBot: false, displayName: 'Sonu', avatarId: 1 },
        { userId: null, isBot: true, displayName: 'Bot_Arjun', avatarId: 2 },
      ],
    });
    let ready = withPlayerTokens(state, 0, [10, 5, -1, -1]);
    ready = withPlayerTokens(ready, 2, [56, 56, 56, 54]);
    ready = { ...ready, activeSeat: 2 };

    const rolled = applyDiceRoll(ready, 2, BASE_TIME + 100).state;
    const chosen: TokenIndex = chooseBotMove(rolled);
    expect(chosen).toBe(3);
    const move = applyTokenMove(rolled, chosen, BASE_TIME + 200);
    expect(move.matchCompleted).toBe(true);
    expect(move.state.winnerSeat).toBe(2);
    const rankings = computeFinalRankings(move.state.players, 2);
    expect(rankings[0]?.isBot).toBe(true);
    expect(rankings[0]?.userId).toBeNull();
    expect(rankings[0]?.rank).toBe(1);
    expect(rankings[1]?.userId).toBe('u-human');
    expect(rankings[1]?.rank).toBe(2);
  });

  it('26. shouldAutoMove detects single legal move and identical-progress yard moves', () => {
    const allInYard = applyDiceRoll(make2PMatch(), 6, BASE_TIME + 100).state;
    expect(shouldAutoMove(allInYard)).toBe(true);

    const singleMove = applyDiceRoll(
      withPlayerTokens(make2PMatch(), 0, [10, -1, -1, -1]),
      3,
      BASE_TIME + 100,
    ).state;
    expect(shouldAutoMove(singleMove)).toBe(true);

    const distinctMoves = applyDiceRoll(
      withPlayerTokens(make2PMatch(), 0, [10, 15, -1, -1]),
      3,
      BASE_TIME + 100,
    ).state;
    expect(shouldAutoMove(distinctMoves)).toBe(false);
    expect(shouldAutoMove(make2PMatch())).toBe(false);
  });

  it('27. enforces input validation on createInitialMatch', () => {
    expectEngineError(
      () =>
        createInitialMatch({
          matchId: ' ',
          mode: 'QUICK_2P',
          nowMs: BASE_TIME,
          players: [
            { userId: 'u1', isBot: false, displayName: 'A', avatarId: 1 },
            { userId: 'u2', isBot: false, displayName: 'B', avatarId: 2 },
          ],
        }),
      'INVALID_MATCH_CONFIG',
    );
    expectEngineError(
      () =>
        createInitialMatch({
          matchId: 'bad-seats',
          mode: 'QUICK_2P',
          nowMs: BASE_TIME,
          players: [
            { userId: 'u1', isBot: false, displayName: 'A', avatarId: 1, seatIndex: 0 },
            { userId: 'u2', isBot: false, displayName: 'B', avatarId: 2, seatIndex: 1 },
          ],
        }),
      'INVALID_MATCH_CONFIG',
    );
    expectEngineError(
      () =>
        createInitialMatch({
          matchId: 'dup-seats',
          mode: 'PRIVATE',
          nowMs: BASE_TIME,
          players: [
            { userId: 'u1', isBot: false, displayName: 'A', avatarId: 1, seatIndex: 0 },
            { userId: 'u2', isBot: false, displayName: 'B', avatarId: 2, seatIndex: 0 },
          ],
        }),
      'INVALID_MATCH_CONFIG',
    );
    expectEngineError(
      () =>
        createInitialMatch({
          matchId: 'bad-count',
          mode: 'QUICK_4P',
          nowMs: BASE_TIME,
          players: [
            { userId: 'u1', isBot: false, displayName: 'A', avatarId: 1 },
            { userId: 'u2', isBot: false, displayName: 'B', avatarId: 2 },
          ],
        }),
      'INVALID_MATCH_CONFIG',
    );
  });

  it('28. ranks tied players cleanly with Start (0) ahead of Yard (-1), then captures and sixes', () => {
    let state = make4PMatch();
    state = withPlayerTokens(state, 0, [56, 56, 56, 56]); // winner
    state = withPlayerTokens(state, 1, [0, -1, -1, -1], { capturesMade: 0, sixesRolled: 1 }); // total progress 1
    state = withPlayerTokens(state, 2, [-1, -1, -1, -1], { capturesMade: 5, sixesRolled: 5 }); // total progress 0
    state = withPlayerTokens(state, 3, [0, -1, -1, -1], { capturesMade: 2, sixesRolled: 1 }); // total progress 1, more captures!

    const rankings = computeFinalRankings(state.players, 0);
    expect(rankings.map((r) => [r.seatIndex, r.rank])).toEqual([
      [0, 1],
      [3, 2],
      [1, 3],
      [2, 4],
    ]);
  });

  it('29. supports 3-player PRIVATE room matches and preserves pure immutability', () => {
    const state = deepFreeze(
      createInitialMatch({
        matchId: 'match-3p-priv',
        mode: 'PRIVATE',
        nowMs: BASE_TIME,
        players: [
          { userId: 'u1', isBot: false, displayName: 'A', avatarId: 1 },
          { userId: 'u2', isBot: false, displayName: 'B', avatarId: 2 },
          { userId: 'u3', isBot: false, displayName: 'C', avatarId: 3 },
        ],
      }),
    );
    expect(state.players.map((p) => p.seatIndex)).toEqual([0, 1, 2]);
    const r0 = applyDiceRoll(state, 2, BASE_TIME + 100);
    expect(r0.nextActiveSeat).toBe(1);
    const r1 = applyDiceRoll(deepFreeze(r0.state), 3, BASE_TIME + 200);
    expect(r1.nextActiveSeat).toBe(2);
    const r2 = applyDiceRoll(deepFreeze(r1.state), 4, BASE_TIME + 300);
    expect(r2.nextActiveSeat).toBe(0);
    expect(state.stateVersion).toBe(0);
  });

  it('30. rejects invalid RNG outputs in applyTurnTimeout and double forfeits', () => {
    expectEngineError(
      () => applyTurnTimeout(make2PMatch(), () => 1.0, BASE_TIME + 15_000),
      'INVALID_DICE',
    );
    expectEngineError(
      () => applyTurnTimeout(make2PMatch(), () => -0.1, BASE_TIME + 15_000),
      'INVALID_DICE',
    );
    const state = forfeitPlayer(make4PMatch(), 0, BASE_TIME + 1_000).state;
    expectEngineError(() => forfeitPlayer(state, 0, BASE_TIME + 2_000), 'PLAYER_FORFEITED');
    const completed = forfeitPlayer(make2PMatch(), 0, BASE_TIME + 1_000).state;
    expectEngineError(() => forfeitPlayer(completed, 2, BASE_TIME + 2_000), 'INVALID_PHASE');
    expectEngineError(
      () => applyTurnTimeout(completed, diceToRng(3), BASE_TIME + 2_000),
      'INVALID_PHASE',
    );
  });

  it('31. covers chooseBotMove error guards and forfeited-last ranking tie-breakers', () => {
    const fresh = make2PMatch();
    expectEngineError(() => chooseBotMove(fresh), 'INVALID_PHASE');
    expectEngineError(
      () => chooseBotMove({ ...fresh, phase: 'AWAITING_MOVE', currentDice: 4, legalTokenIndices: [] }),
      'ILLEGAL_MOVE',
    );

    let state = make4PMatch();
    state = withPlayerTokens(state, 0, [56, 56, 56, 56]); // winner
    state = withPlayerTokens(state, 1, [10, -1, -1, -1], { capturesMade: 0, sixesRolled: 1 });
    state = withPlayerTokens(state, 2, [10, -1, -1, -1], { capturesMade: 0, sixesRolled: 3 });
    state = withPlayerTokens(state, 3, [-1, -1, -1, -1], { forfeited: true, capturesMade: 9 });

    const rankings = computeFinalRankings(state.players, 0);
    expect(rankings.map((r) => r.seatIndex)).toEqual([0, 2, 1, 3]);
  });

  it('32. timeout auto-roll with no legal moves passes turn cleanly with moveResult=null', () => {
    const fresh = make2PMatch();
    const timeout = applyTurnTimeout(fresh, diceToRng(2), BASE_TIME + 15_000);
    expect(timeout.forfeited).toBe(false);
    expect(timeout.missedTurns).toBe(1);
    expect(timeout.rollResult?.dice).toBe(2);
    expect(timeout.rollResult?.turnPassed).toBe(true);
    expect(timeout.moveResult).toBeNull();
    expect(timeout.state.activeSeat).toBe(2);
    expect(timeout.state.phase).toBe('AWAITING_ROLL');
  });
});
