import { describe, expect, it } from 'vitest';
import {
  HOME_PROGRESS,
  YARD_PROGRESS,
  applyDiceRoll,
  applyTokenMove,
  chooseBotMove,
  createInitialMatch,
  type MatchMode,
  type MatchState,
} from '../src/index.js';

// Deterministic Mulberry32 PRNG so fuzz failures are 100% reproducible.
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertInvariants(state: MatchState): void {
  if (state.stateVersion < 0) {
    throw new Error(`Negative stateVersion: ${state.stateVersion}`);
  }
  if (state.consecutiveSixes < 0 || state.consecutiveSixes > 2) {
    throw new Error(`Out-of-range consecutiveSixes: ${state.consecutiveSixes}`);
  }

  for (const player of state.players) {
    if (player.capturesMade < 0 || player.sixesRolled < 0) {
      throw new Error(`Negative player stats on seat ${player.seatIndex}`);
    }
    for (const token of player.tokens) {
      if (token.progress !== YARD_PROGRESS && (token.progress < 0 || token.progress > HOME_PROGRESS)) {
        throw new Error(`Invalid token progress ${token.progress} on seat ${player.seatIndex}`);
      }
    }
  }
}

function runSimulatedMatch(
  mode: MatchMode,
  seed: number,
): { turns: number; rollCycles: number; captures: number } {
  const rng = createSeededRng(seed);
  const playerCount = mode === 'QUICK_2P' ? 2 : 4;
  let nowMs = 1_700_000_000_000;

  let state = createInitialMatch({
    matchId: `fuzz-${mode}-${seed}`,
    mode,
    nowMs,
    players: Array.from({ length: playerCount }, (_, idx) => ({
      userId: null,
      isBot: true,
      displayName: `Bot_${idx + 1}`,
      avatarId: idx + 1,
    })),
  });

  let actions = 0;
  let rollCycles = 0;
  while (state.phase !== 'COMPLETED') {
    if (state.turnNumber >= 600 || rollCycles >= 1_000 || actions >= 2_000) {
      throw new Error(
        `Match stuck in ${mode} seed=${seed}: turn=${state.turnNumber}, rolls=${rollCycles}, actions=${actions}`,
      );
    }
    assertInvariants(state);

    nowMs += 500;
    if (state.phase === 'AWAITING_ROLL') {
      const dice = Math.floor(rng() * 6) + 1;
      const roll = applyDiceRoll(state, dice, nowMs, {
        expectedSeat: state.activeSeat,
        expectedVersion: state.stateVersion,
      });
      if (roll.state.stateVersion !== state.stateVersion + 1) {
        throw new Error(`stateVersion mismatch on roll: ${roll.state.stateVersion}`);
      }
      state = roll.state;
      rollCycles += 1;
    } else {
      const tokenIndex = chooseBotMove(state);
      if (!state.legalTokenIndices.includes(tokenIndex)) {
        throw new Error(`Bot chose illegal token ${tokenIndex} in ${mode} seed=${seed}`);
      }
      const move = applyTokenMove(state, tokenIndex, nowMs, {
        expectedSeat: state.activeSeat,
        expectedVersion: state.stateVersion,
      });
      if (move.state.stateVersion !== state.stateVersion + 1) {
        throw new Error(`stateVersion mismatch on move: ${move.state.stateVersion}`);
      }
      state = move.state;
    }
    actions += 1;
  }

  assertInvariants(state);
  if (state.winnerSeat === null) {
    throw new Error(`Completed match missing winnerSeat: ${mode} seed=${seed}`);
  }
  const ranks = state.players.map((p) => p.finishRank).sort((a, b) => (a ?? 0) - (b ?? 0));
  for (let i = 0; i < playerCount; i++) {
    if (ranks[i] !== i + 1) {
      throw new Error(`Invalid final ranks ${String(ranks)} for ${mode} seed=${seed}`);
    }
  }
  const winner = state.players.find((p) => p.seatIndex === state.winnerSeat);
  if (!winner || winner.finishRank !== 1 || !winner.tokens.every((t) => t.progress === HOME_PROGRESS)) {
    throw new Error(`Invalid winner state for ${mode} seed=${seed}`);
  }

  const captures = state.players.reduce((sum, p) => sum + p.capturesMade, 0);
  return { turns: state.turnNumber, rollCycles, captures };
}

describe('@ludo/engine — 1,000-game deterministic fuzz suite', () => {
  it('simulates 500 2P + 500 4P matches with zero stuck states or invariant violations', { timeout: 20_000 }, () => {
    const startMs = performance.now();
    let maxTurns2P = 0;
    let maxTurns4P = 0;
    let maxRolls2P = 0;
    let maxRolls4P = 0;
    let totalCaptures2P = 0;
    let totalCaptures4P = 0;

    for (let i = 0; i < 500; i++) {
      const res2p = runSimulatedMatch('QUICK_2P', 10_000 + i);
      maxTurns2P = Math.max(maxTurns2P, res2p.turns);
      maxRolls2P = Math.max(maxRolls2P, res2p.rollCycles);
      totalCaptures2P += res2p.captures;

      const res4p = runSimulatedMatch('QUICK_4P', 20_000 + i);
      maxTurns4P = Math.max(maxTurns4P, res4p.turns);
      maxRolls4P = Math.max(maxRolls4P, res4p.rollCycles);
      totalCaptures4P += res4p.captures;
    }

    const elapsedMs = performance.now() - startMs;
    console.info(
      `Fuzz OK: 1,000 games (500 2P + 500 4P) in ${elapsedMs.toFixed(1)}ms | ` +
        `2P maxTurns=${maxTurns2P} maxRolls=${maxRolls2P} avgCaps=${(totalCaptures2P / 500).toFixed(1)} | ` +
        `4P maxTurns=${maxTurns4P} maxRolls=${maxRolls4P} avgCaps=${(totalCaptures4P / 500).toFixed(1)}`,
    );
    expect(maxTurns2P).toBeLessThan(600);
    expect(maxTurns4P).toBeLessThan(600);
    expect(maxRolls2P).toBeLessThan(1_000);
    expect(maxRolls4P).toBeLessThan(1_000);
  });
});
