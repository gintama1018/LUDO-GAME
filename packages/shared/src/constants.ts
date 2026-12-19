import { DEFAULT_TURN_DURATION_MS, type MatchMode } from '@ludo/engine';

export const MATCH_MODES = ['QUICK_2P', 'QUICK_4P', 'PRIVATE'] as const satisfies readonly MatchMode[];
export const QUICK_MATCH_MODES = ['QUICK_2P', 'QUICK_4P'] as const;
export const COLORS = ['RED', 'GREEN', 'YELLOW', 'BLUE'] as const;
export const TURN_PHASES = ['AWAITING_ROLL', 'AWAITING_MOVE', 'COMPLETED'] as const;

export const USER_ROLES = ['PLAYER', 'ADMIN'] as const;
export const USER_STATUSES = ['ACTIVE', 'BANNED'] as const;
export const AUTH_PROVIDERS = ['GOOGLE', 'PHONE_OTP'] as const;

export const LEDGER_ACCOUNT_TYPES = [
  'USER_COINS',
  'MATCH_ESCROW',
  'SYSTEM_BONUS',
  'SYSTEM_FEE',
] as const;

export const LEDGER_ENTRY_TYPES = [
  'SIGNUP_BONUS',
  'DAILY_BONUS',
  'MATCH_ENTRY',
  'MATCH_REWARD',
  'MATCH_REFUND',
  'STORE_PURCHASE',
  'ADMIN_ADJUST',
  'BOT_WIN_SWEEP',
  'BOT_STAKE',
] as const;

export const ROUTES = {
  LOGIN: '/login',
  HOME: '/',
  QUEUE: '/queue/:mode',
  ROOM: '/room/:code',
  JOIN_REDIRECT: '/join/:code',
  MATCH: '/match/:id',
  MATCH_RESULT: '/match/:id/result',
  WALLET: '/wallet',
  PROFILE: '/profile',
  ADMIN: '/admin',
  TERMS: '/legal/terms',
  PRIVACY: '/legal/privacy',
  FAIR_PLAY: '/legal/fair-play',
} as const;

export const routeTo = {
  queue: (mode: (typeof QUICK_MATCH_MODES)[number]): string => `/queue/${mode}`,
  room: (code: string): string => `/room/${code.toUpperCase()}`,
  match: (matchId: string): string => `/match/${matchId}`,
  matchResult: (matchId: string): string => `/match/${matchId}/result`,
} as const;

export const RATE_LIMITS = {
  WS_EVENTS_PER_SEC: 4,
  WS_BURST: 6,
  MAX_SOCKETS_PER_IP: 5,
  AUTH_REQ_PER_MIN_IP: 5,
  DAILY_BONUS_REQ_PER_MIN_IP: 5,
  OTP_REQ_PER_10MIN: 3,
  ROOM_CREATE_PER_MIN: 5,
} as const;

export const GAME_CONFIG = {
  TURN_DURATION_MS: DEFAULT_TURN_DURATION_MS,
  QUICK_MATCH_BOT_FALLBACK_MS: 12_000,
  PRIVATE_ROOM_TTL_SEC: 900,
  PRIVATE_ROOM_CODE_LENGTH: 6,
  PRIVATE_ROOM_ALPHABET: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  SIGNUP_BONUS_COINS: 500,
  DAILY_BONUS_COINS: 100,
  ALLOWED_ENTRY_FEES: [0, 50, 100, 250, 500] as const,
} as const;

export const COMPLIANCE_CONFIG = {
  TRACK: 'TRACK_A_F2P',
  VIRTUAL_COINS_ONLY: true,
  CASH_OUT_ENABLED: false,
  MIN_AGE_CONFIRMATION: 18,
  PLAY_TIME_REMINDER_MINUTES: [30, 60, 120] as const,
  GRIEVANCE_SUPPORT_EMAIL: 'support@ludothunder.in',
} as const;

export const THEME_TOKENS = {
  brandName: 'Ludo Thunder',
  colors: {
    canvasPrimary: '#090612',
    canvasElevated: '#130D24',
    canvasBorder: '#2A1D4A',
    neonViolet: '#8B5CF6',
    electricMagenta: '#EC4899',
    electricBlue: '#3B82F6',
    textPrimary: '#F8FAFC',
    textMuted: '#A7A0BD',
    boardSurface: '#F8FAFC',
    boardGrid: '#CBD5E1',
    red: '#EF4444',
    redBorder: '#991B1B',
    green: '#22C55E',
    greenBorder: '#166534',
    yellow: '#EAB308',
    yellowBorder: '#854D0E',
    blue: '#3B82F6',
    blueBorder: '#1E40AF',
  },
} as const;

export const ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  INSUFFICIENT_COINS: 'INSUFFICIENT_COINS',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  INVALID_PHASE: 'INVALID_PHASE',
  ILLEGAL_MOVE: 'ILLEGAL_MOVE',
  STALE_VERSION: 'STALE_VERSION',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  RATE_LIMITED: 'RATE_LIMITED',
  ALREADY_IN_MATCH: 'ALREADY_IN_MATCH',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  USER_BANNED: 'USER_BANNED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const IDEMPOTENCY_KEYS = {
  signupBonus: (userId: string): string => `signup_bonus:${userId}`,
  dailyBonus: (userId: string, utcDateYmd: string): string => `daily_bonus:${userId}:${utcDateYmd}`,
  matchEntry: (matchId: string, userId: string): string => `match_entry:${matchId}:${userId}`,
  matchReward: (matchId: string, userId: string): string => `match_win:${matchId}:${userId}`,
  matchRefund: (matchId: string, userId: string): string => `match_refund:${matchId}:${userId}`,
  matchBotWin: (matchId: string): string => `match_bot_win:${matchId}`,
  matchBotStake: (matchId: string, seatIndex: number): string =>
    `match_bot_stake:${matchId}:seat:${seatIndex}`,
} as const;
