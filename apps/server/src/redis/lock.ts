import { randomUUID } from 'node:crypto';
import type { RedisCommandClient } from './client.js';
import { REDIS_TTLS, redisKeys } from './keys.js';

export const RELEASE_LOCK_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export interface MatchLockHandle {
  readonly key: string;
  readonly token: string;
  readonly release: () => Promise<boolean>;
}

export async function acquireMatchLock(
  redis: RedisCommandClient,
  matchId: string,
  ttlMs: number = REDIS_TTLS.MATCH_LOCK_MS,
): Promise<MatchLockHandle | null> {
  const key = redisKeys.matchLock(matchId);
  const token = randomUUID();
  const res = await redis.setNxPx(key, token, ttlMs);
  if (res !== 'OK') {
    return null;
  }

  let released = false;
  return {
    key,
    token,
    async release(): Promise<boolean> {
      if (released) {
        return false;
      }
      released = true;
      const result = await redis.eval(RELEASE_LOCK_LUA, 1, key, token);
      return Number(result) === 1;
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withMatchLock<T>(
  redis: RedisCommandClient,
  matchId: string,
  fn: () => Promise<T>,
  ttlMs: number = REDIS_TTLS.MATCH_LOCK_MS,
  options?: { readonly retries?: number | undefined; readonly retryDelayMs?: number | undefined },
): Promise<T> {
  const maxAttempts = (options?.retries ?? 0) + 1;
  const baseDelayMs = options?.retryDelayMs ?? 20;

  let lock: MatchLockHandle | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    lock = await acquireMatchLock(redis, matchId, ttlMs);
    if (lock) break;
    if (attempt + 1 < maxAttempts) {
      await sleep(baseDelayMs + Math.floor(Math.random() * 15));
    }
  }

  if (!lock) {
    throw new Error(`Could not acquire lock for match ${matchId}`);
  }
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}
