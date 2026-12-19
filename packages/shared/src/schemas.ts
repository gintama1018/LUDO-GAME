import { z } from 'zod';
import {
  COLORS,
  ERROR_CODES,
  GAME_CONFIG,
  MATCH_MODES,
  QUICK_MATCH_MODES,
  TURN_PHASES,
} from './constants.js';

const errorCodeValues = Object.values(ERROR_CODES) as [
  (typeof ERROR_CODES)[keyof typeof ERROR_CODES],
  ...(typeof ERROR_CODES)[keyof typeof ERROR_CODES][],
];

const roomCodeRegex = new RegExp(
  `^[${GAME_CONFIG.PRIVATE_ROOM_ALPHABET}]{${GAME_CONFIG.PRIVATE_ROOM_CODE_LENGTH}}$`,
);

export const ColorSchema = z.enum(COLORS);
export const MatchModeSchema = z.enum(MATCH_MODES);
export const QuickMatchModeSchema = z.enum(QUICK_MATCH_MODES);
export const TurnPhaseSchema = z.enum(TURN_PHASES);
export const ErrorCodeSchema = z.enum(errorCodeValues);

export const SeatIndexSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export const TokenIndexSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export const DiceValueSchema = z.number().int().min(1).max(6);
export const NonNegativeIntSchema = z.number().int().min(0);

export const RoomCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(roomCodeRegex, `Room code must be ${GAME_CONFIG.PRIVATE_ROOM_CODE_LENGTH} valid characters`);

export const MatchIdSchema = z.string().trim().min(1).max(128);

export const TokenStateSchema = z.object({
  index: TokenIndexSchema,
  progress: z.number().int().min(-1).max(56),
});

export const CapturedTokenSchema = z.object({
  seat: SeatIndexSchema,
  tokenIndex: TokenIndexSchema,
});

export const PlayerStateSchema = z.object({
  seatIndex: SeatIndexSchema,
  userId: z.string().nullable(),
  isBot: z.boolean(),
  displayName: z.string().min(1).max(32),
  avatarId: z.number().int().min(1).max(32),
  color: ColorSchema,
  startOffset: z.number().int().min(0).max(51),
  tokens: z.tuple([TokenStateSchema, TokenStateSchema, TokenStateSchema, TokenStateSchema]),
  connected: z.boolean(),
  missedTurns: z.number().int().min(0).max(3),
  forfeited: z.boolean(),
  finishRank: z.number().int().min(1).max(4).nullable(),
  capturesMade: z.number().int().min(0),
  sixesRolled: z.number().int().min(0),
});

export const MatchStateSchema = z.object({
  matchId: MatchIdSchema,
  mode: MatchModeSchema,
  stateVersion: NonNegativeIntSchema,
  phase: TurnPhaseSchema,
  players: z.array(PlayerStateSchema).min(2).max(4),
  activeSeat: SeatIndexSchema,
  currentDice: DiceValueSchema.nullable(),
  consecutiveSixes: z.number().int().min(0).max(2),
  legalTokenIndices: z.array(TokenIndexSchema),
  turnNumber: z.number().int().min(1),
  turnDurationMs: z.number().int().positive(),
  turnExpiresAtMs: z.number().finite(),
  serverNowMs: z.number().finite(),
  winnerSeat: SeatIndexSchema.nullable(),
  protectStackedPairs: z.boolean(),
});

export const DISPLAY_NAME_REGEX = /^[a-zA-Z0-9 _.-]{2,24}$/;

export const DisplayNameSchema = z
  .string()
  .trim()
  .regex(
    DISPLAY_NAME_REGEX,
    'Display name must be 2-24 chars using letters, numbers, spaces, _, ., or -',
  );

// REST API Request Schemas (all .strict() to reject injected extra fields)
export const GoogleAuthBodySchema = z
  .object({
    idToken: z.string().min(1).max(4096),
    ageConfirmed: z.literal(true),
    termsAccepted: z.literal(true),
  })
  .strict();

export const DevAuthBodySchema = z
  .object({
    username: z
      .string()
      .trim()
      .min(2)
      .max(24)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, _ and -'),
    role: z.enum(['PLAYER', 'ADMIN']).default('PLAYER'),
    displayName: DisplayNameSchema.optional(),
    ageConfirmed: z.boolean().default(true),
    termsAccepted: z.boolean().default(true),
  })
  .strict();

export const OtpSendBodySchema = z
  .object({
    phone: z.string().regex(/^\+91[6-9]\d{9}$/, 'Phone must be a valid Indian E.164 number'),
  })
  .strict();

export const OtpVerifyBodySchema = z
  .object({
    phone: z.string().regex(/^\+91[6-9]\d{9}$/),
    otp: z.string().regex(/^\d{6}$/),
    ageConfirmed: z.literal(true),
    termsAccepted: z.literal(true),
  })
  .strict();

export const ProfileUpdateBodySchema = z
  .object({
    displayName: DisplayNameSchema.optional(),
    avatarId: z.number().int().min(1).max(8).optional(),
  })
  .strict();

export const CreateRoomBodySchema = z
  .object({
    maxPlayers: z.union([z.literal(2), z.literal(3), z.literal(4)]),
    entryFee: z.number().int().min(0).max(10_000),
  })
  .strict();

export const BanUserBodySchema = z
  .object({
    banned: z.boolean(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();

export const LedgerQuerySchema = z
  .object({
    cursor: z.string().max(256).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const HistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

// Socket.IO Client -> Server Payload Schemas (all .strict() against parameter tampering)
export const QueueJoinPayloadSchema = z
  .object({
    mode: QuickMatchModeSchema,
    tier: z.number().int().min(0).max(10_000),
  })
  .strict();

export const QueueLeavePayloadSchema = z.object({}).strict();

export const RoomJoinPayloadSchema = z
  .object({
    roomCode: RoomCodeSchema,
  })
  .strict();

export const RoomLeavePayloadSchema = z
  .object({
    roomCode: RoomCodeSchema,
  })
  .strict();

export const RoomStartPayloadSchema = z
  .object({
    roomCode: RoomCodeSchema,
  })
  .strict();

export const MatchSyncPayloadSchema = z
  .object({
    matchId: MatchIdSchema,
  })
  .strict();

export const MatchRollPayloadSchema = z
  .object({
    matchId: MatchIdSchema,
    expectedVersion: NonNegativeIntSchema,
  })
  .strict();

export const MatchMovePayloadSchema = z
  .object({
    matchId: MatchIdSchema,
    tokenIndex: TokenIndexSchema,
    expectedVersion: NonNegativeIntSchema,
  })
  .strict();

export const MatchForfeitPayloadSchema = z
  .object({
    matchId: MatchIdSchema,
  })
  .strict();

export type QueueJoinPayload = z.infer<typeof QueueJoinPayloadSchema>;
export type QueueLeavePayload = z.infer<typeof QueueLeavePayloadSchema>;
export type RoomJoinPayload = z.infer<typeof RoomJoinPayloadSchema>;
export type RoomLeavePayload = z.infer<typeof RoomLeavePayloadSchema>;
export type RoomStartPayload = z.infer<typeof RoomStartPayloadSchema>;
export type MatchSyncPayload = z.infer<typeof MatchSyncPayloadSchema>;
export type MatchRollPayload = z.infer<typeof MatchRollPayloadSchema>;
export type MatchMovePayload = z.infer<typeof MatchMovePayloadSchema>;
export type MatchForfeitPayload = z.infer<typeof MatchForfeitPayloadSchema>;
export type GoogleAuthBody = z.infer<typeof GoogleAuthBodySchema>;
export type DevAuthBody = z.infer<typeof DevAuthBodySchema>;
export type ProfileUpdateBody = z.infer<typeof ProfileUpdateBodySchema>;
export type CreateRoomBody = z.infer<typeof CreateRoomBodySchema>;
export type BanUserBody = z.infer<typeof BanUserBodySchema>;
