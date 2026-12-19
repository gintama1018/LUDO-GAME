import { RATE_LIMITS } from '@ludo/shared';
import type { RedisCommandClient } from './client.js';
import { redisKeys } from './keys.js';

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterMs: number;
}

// Atomic fixed-window counter with TTL set on first hit.
export const FIXED_WINDOW_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
return { current, ttl }
`;

// Atomic token bucket stored as a Redis hash (tokens, updatedAtMs).
export const TOKEN_BUCKET_LUA = `
local capacity = tonumber(ARGV[1])
local refillPerMs = tonumber(ARGV[2])
local nowMs = tonumber(ARGV[3])
local cost = tonumber(ARGV[4])
local ttlMs = tonumber(ARGV[5])

local data = redis.call("HMGET", KEYS[1], "tokens", "updatedAtMs")
local tokens = tonumber(data[1])
local updatedAtMs = tonumber(data[2])

if tokens == nil or updatedAtMs == nil then
  tokens = capacity
  updatedAtMs = nowMs
else
  local elapsed = math.max(0, nowMs - updatedAtMs)
  tokens = math.min(capacity, tokens + elapsed * refillPerMs)
  updatedAtMs = nowMs
end

local allowed = 0
local retryAfterMs = 0

if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retryAfterMs = math.ceil((cost - tokens) / refillPerMs)
end

redis.call("HMSET", KEYS[1], "tokens", tostring(tokens), "updatedAtMs", tostring(updatedAtMs))
redis.call("PEXPIRE", KEYS[1], ttlMs)

return { allowed, math.floor(tokens), retryAfterMs }
`;

export async function checkFixedWindowRateLimit(
  redis: RedisCommandClient,
  scope: string,
  subject: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitResult> {
  const key = redisKeys.rateLimit(scope, subject);
  const raw = (await redis.eval(FIXED_WINDOW_LUA, 1, key, windowMs)) as [number, number];
  const current = Number(raw[0] ?? 0);
  const ttlMs = Math.max(0, Number(raw[1] ?? windowMs));
  const allowed = current <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - current),
    retryAfterMs: allowed ? 0 : ttlMs,
  };
}

export async function checkTokenBucketRateLimit(
  redis: RedisCommandClient,
  scope: string,
  subject: string,
  refillPerSec: number = RATE_LIMITS.WS_EVENTS_PER_SEC,
  burstCapacity: number = RATE_LIMITS.WS_BURST,
  nowMs: number = Date.now(),
  cost: number = 1,
): Promise<RateLimitResult> {
  const key = redisKeys.rateLimit(scope, subject);
  const refillPerMs = refillPerSec / 1000;
  const ttlMs = Math.ceil((burstCapacity / refillPerSec) * 1000) + 5_000;
  const raw = (await redis.eval(
    TOKEN_BUCKET_LUA,
    1,
    key,
    burstCapacity,
    refillPerMs,
    nowMs,
    cost,
    ttlMs,
  )) as [number, number, number];

  return {
    allowed: Number(raw[0] ?? 0) === 1,
    remaining: Math.max(0, Number(raw[1] ?? 0)),
    retryAfterMs: Math.max(0, Number(raw[2] ?? 0)),
  };
}

export async function checkWsEventRateLimit(
  redis: RedisCommandClient,
  socketOrUserId: string,
  nowMs: number = Date.now(),
): Promise<RateLimitResult> {
  return checkTokenBucketRateLimit(
    redis,
    'ws',
    socketOrUserId,
    RATE_LIMITS.WS_EVENTS_PER_SEC,
    RATE_LIMITS.WS_BURST,
    nowMs,
  );
}
