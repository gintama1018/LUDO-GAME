import { createInitialMatch, type MatchState } from '@ludo/engine';
import { describe, expect, it } from 'vitest';
import {
  CapturedTokenSchema,
  GAME_CONFIG,
  IDEMPOTENCY_KEYS,
  MATCH_MODES,
  MatchStateSchema,
  QueueJoinPayloadSchema,
  RATE_LIMITS,
  ROUTES,
  RoomCodeSchema,
  THEME_TOKENS,
  routeTo,
} from '../src/index.js';

describe('@ludo/shared contracts', () => {
  it('locks canonical routes, modes, rate limits, and Ludo Thunder theme tokens', () => {
    expect(ROUTES.ROOM).toBe('/room/:code');
    expect(ROUTES.JOIN_REDIRECT).toBe('/join/:code');
    expect(routeTo.room('k7m9pq')).toBe('/room/K7M9PQ');
    expect(MATCH_MODES).toEqual(['QUICK_2P', 'QUICK_4P', 'PRIVATE']);
    expect(RATE_LIMITS.WS_EVENTS_PER_SEC).toBe(4);
    expect(RATE_LIMITS.WS_BURST).toBe(6);
    expect(THEME_TOKENS.colors.canvasPrimary).toBe('#090612');
    expect(THEME_TOKENS.colors.canvasElevated).toBe('#130D24');
    expect(THEME_TOKENS.colors.neonViolet).toBe('#8B5CF6');
    expect(THEME_TOKENS.colors.electricMagenta).toBe('#EC4899');
    expect(THEME_TOKENS.colors.electricBlue).toBe('#3B82F6');
    expect(GAME_CONFIG.QUICK_MATCH_BOT_FALLBACK_MS).toBe(12_000);
  });

  it('generates deterministic bot-win and ledger idempotency keys', () => {
    expect(IDEMPOTENCY_KEYS.matchBotWin('m-123')).toBe('match_bot_win:m-123');
    expect(IDEMPOTENCY_KEYS.matchEntry('m-123', 'u-1')).toBe('match_entry:m-123:u-1');
    expect(IDEMPOTENCY_KEYS.dailyBonus('u-1', '2026-12-19')).toBe('daily_bonus:u-1:2026-12-19');
  });

  it('validates MatchState produced by @ludo/engine including stats fields', () => {
    const state: MatchState = createInitialMatch({
      matchId: 'match-shared-test',
      mode: 'QUICK_2P',
      nowMs: 1_700_000_000_000,
      players: [
        { userId: 'u1', isBot: false, displayName: 'Sonu', avatarId: 1 },
        { userId: null, isBot: true, displayName: 'Bot_Ravi', avatarId: 2 },
      ],
    });

    const parsed = MatchStateSchema.parse(state);
    expect(parsed.players[0]?.capturesMade).toBe(0);
    expect(parsed.players[0]?.sixesRolled).toBe(0);
    expect(parsed.mode).toBe('QUICK_2P');
  });

  it('validates captured array entries and canonical queue/room schemas', () => {
    expect(CapturedTokenSchema.parse({ seat: 2, tokenIndex: 1 })).toEqual({
      seat: 2,
      tokenIndex: 1,
    });
    expect(RoomCodeSchema.parse(' k7m9pq ')).toBe('K7M9PQ');
    expect(() => RoomCodeSchema.parse('O0I1L9')).toThrow();
    expect(QueueJoinPayloadSchema.parse({ mode: 'QUICK_4P', tier: 100 })).toEqual({
      mode: 'QUICK_4P',
      tier: 100,
    });
    expect(() => QueueJoinPayloadSchema.parse({ mode: '4P', tier: 100 })).toThrow();
  });
});
