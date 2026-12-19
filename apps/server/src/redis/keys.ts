import type { MatchMode } from '@ludo/shared';

export const REDIS_TTLS = {
  MATCH_STATE_SEC: 7200,
  MATCH_EVENTS_SEC: 7200,
  MATCH_LOCK_MS: 2000,
  USER_ACTIVE_MATCH_SEC: 7200,
  USER_SOCKET_SEC: 3600,
  QUEUE_META_SEC: 600,
  ROOM_CODE_SEC: 900,
  OTP_SEC: 300,
  BANNED_USER_SEC: 7 * 24 * 60 * 60,
  SCANNER_BLOCK_SEC: 15 * 60,
  RATE_LIMIT_DEFAULT_SEC: 60,
} as const;

export const redisKeys = {
  matchState: (matchId: string): string => `match:${matchId}:state`,
  matchEvents: (matchId: string): string => `match:${matchId}:events`,
  matchLock: (matchId: string): string => `lock:match:${matchId}`,
  activeMatchesSet: (): string => 'realtime:active_matches',
  queueMeta: (userId: string): string => `queue:meta:${userId}`,
  bannedUser: (userId: string): string => `banned:${userId}`,
  scannerBlock: (ip: string): string => `block:scan:${ip}`,
  userActiveMatch: (userId: string): string => `user:${userId}:active_match`,
  userSocket: (userId: string): string => `user:${userId}:socket`,
  queue: (mode: Exclude<MatchMode, 'PRIVATE'>, tier: number): string => `queue:${mode}:${tier}`,
  roomCode: (code: string): string => `room:code:${code.toUpperCase()}`,
  otp: (phoneE164: string): string => `otp:${phoneE164}`,
  rateLimit: (scope: string, subject: string): string => `rl:${scope}:${subject}`,
} as const;
