import { describe, expect, it } from 'vitest';
import { redisKeys } from '../src/redis/keys.js';
import { acquireMatchLock, withMatchLock } from '../src/redis/lock.js';
import { checkFixedWindowRateLimit, checkWsEventRateLimit } from '../src/redis/rate-limit.js';
import { createFakeRedis } from './helpers.js';

describe('Redis keys, Lua match locks, and rate limiters', () => {
  it('builds canonical Redis keys matching api_and_db_spec.md', () => {
    expect(redisKeys.matchState('m1')).toBe('match:m1:state');
    expect(redisKeys.matchEvents('m1')).toBe('match:m1:events');
    expect(redisKeys.matchLock('m1')).toBe('lock:match:m1');
    expect(redisKeys.userActiveMatch('u1')).toBe('user:u1:active_match');
    expect(redisKeys.userSocket('u1')).toBe('user:u1:socket');
    expect(redisKeys.queue('QUICK_2P', 100)).toBe('queue:QUICK_2P:100');
    expect(redisKeys.roomCode('k7m9pq')).toBe('room:code:K7M9PQ');
    expect(redisKeys.otp('+919876543210')).toBe('otp:+919876543210');
    expect(redisKeys.rateLimit('ws', 'u1')).toBe('rl:ws:u1');
  });

  it('prevents stale lock holders from releasing another owner lock via Lua compare-and-delete', async () => {
    let now = 1_000;
    const redis = createFakeRedis(() => now);

    const lock1 = await acquireMatchLock(redis, 'match-1', 2000);
    expect(lock1).not.toBeNull();
    expect(await acquireMatchLock(redis, 'match-1', 2000)).toBeNull();

    // Advance past TTL so lock1 expires and lock2 legitimately acquires the same key.
    now += 2500;
    const lock2 = await acquireMatchLock(redis, 'match-1', 2000);
    expect(lock2).not.toBeNull();
    expect(lock2!.token).not.toBe(lock1!.token);

    // lock1 release MUST return false and MUST NOT delete lock2.
    expect(await lock1!.release()).toBe(false);
    expect(await redis.get(redisKeys.matchLock('match-1'))).toBe(lock2!.token);

    // lock2 release succeeds cleanly.
    expect(await lock2!.release()).toBe(true);
    expect(await redis.get(redisKeys.matchLock('match-1'))).toBeNull();

    // withMatchLock releases even if callback throws.
    await expect(
      withMatchLock(redis, 'match-2', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await redis.get(redisKeys.matchLock('match-2'))).toBeNull();
  });

  it('enforces WS token bucket rate limit (4 events/sec, burst 6)', async () => {
    const redis = createFakeRedis();
    const baseMs = 1_700_000_000_000;

    for (let i = 0; i < 6; i++) {
      const res = await checkWsEventRateLimit(redis, 'sock-1', baseMs);
      expect(res.allowed).toBe(true);
    }

    const blocked = await checkWsEventRateLimit(redis, 'sock-1', baseMs);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);

    // After 250ms, exactly 1 token refills at 4 events/sec.
    expect((await checkWsEventRateLimit(redis, 'sock-1', baseMs + 250)).allowed).toBe(true);
    expect((await checkWsEventRateLimit(redis, 'sock-1', baseMs + 250)).allowed).toBe(false);

    // After another 500ms, 2 tokens refill.
    expect((await checkWsEventRateLimit(redis, 'sock-1', baseMs + 750)).allowed).toBe(true);
    expect((await checkWsEventRateLimit(redis, 'sock-1', baseMs + 750)).allowed).toBe(true);
    expect((await checkWsEventRateLimit(redis, 'sock-1', baseMs + 750)).allowed).toBe(false);
  });

  it('enforces fixed-window rate limits for REST endpoints', async () => {
    let now = 5_000;
    const redis = createFakeRedis(() => now);

    for (let i = 0; i < 5; i++) {
      const res = await checkFixedWindowRateLimit(redis, 'auth_google', '1.2.3.4', 5, 60_000);
      expect(res.allowed).toBe(true);
    }
    const denied = await checkFixedWindowRateLimit(redis, 'auth_google', '1.2.3.4', 5, 60_000);
    expect(denied.allowed).toBe(false);
    expect(denied.remaining).toBe(0);
    expect(denied.retryAfterMs).toBe(60_000);

    // After window expires, requests are allowed again.
    now += 61_000;
    const reset = await checkFixedWindowRateLimit(redis, 'auth_google', '1.2.3.4', 5, 60_000);
    expect(reset.allowed).toBe(true);
  });
});
