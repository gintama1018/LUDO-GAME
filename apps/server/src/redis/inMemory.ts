import type { RedisCommandClient, ZSetEntry } from './client.js';
import { RELEASE_LOCK_LUA } from './lock.js';
import { FIXED_WINDOW_LUA, TOKEN_BUCKET_LUA } from './rate-limit.js';

interface StoredString {
  value: string;
  expiresAtMs: number | null;
}

interface StoredBucket {
  tokens: number;
  updatedAtMs: number;
  expiresAtMs: number;
}

export interface InMemoryRedisClient extends RedisCommandClient {
  readonly rawStrings: Map<string, StoredString>;
}

/**
 * In-memory Lua-equivalent Redis adapter used strictly by automated tests
 * and local dev mode (DEV_EMBEDDED_STORES=true && NODE_ENV=development).
 */
export function createInMemoryRedis(nowProvider: () => number = () => Date.now()): InMemoryRedisClient {
  const strings = new Map<string, StoredString>();
  const buckets = new Map<string, StoredBucket>();
  const sets = new Map<string, Set<string>>();
  const zsets = new Map<string, Map<string, number>>();
  const lists = new Map<string, { items: string[]; expiresAtMs: number | null }>();

  function getActiveString(key: string): StoredString | null {
    const entry = strings.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs !== null && nowProvider() >= entry.expiresAtMs) {
      strings.delete(key);
      return null;
    }
    return entry;
  }

  function getActiveList(key: string): { items: string[]; expiresAtMs: number | null } | null {
    const entry = lists.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs !== null && nowProvider() >= entry.expiresAtMs) {
      lists.delete(key);
      return null;
    }
    return entry;
  }

  return {
    rawStrings: strings,

    async get(key: string): Promise<string | null> {
      return getActiveString(key)?.value ?? null;
    },

    async set(key: string, value: string): Promise<'OK' | null> {
      strings.set(key, { value, expiresAtMs: null });
      return 'OK';
    },

    async setEx(key: string, value: string, ttlSec: number): Promise<'OK' | null> {
      strings.set(key, { value, expiresAtMs: nowProvider() + ttlSec * 1000 });
      return 'OK';
    },

    async setNxPx(key: string, value: string, ttlMs: number): Promise<'OK' | null> {
      if (getActiveString(key) !== null) {
        return null;
      }
      strings.set(key, { value, expiresAtMs: nowProvider() + ttlMs });
      return 'OK';
    },

    async del(key: string): Promise<number> {
      const removedStr = strings.delete(key);
      const removedBucket = buckets.delete(key);
      const removedSet = sets.delete(key);
      const removedZSet = zsets.delete(key);
      const removedList = lists.delete(key);
      return removedStr || removedBucket || removedSet || removedZSet || removedList ? 1 : 0;
    },

    async incr(key: string): Promise<number> {
      const current = getActiveString(key);
      const next = current ? Number(current.value) + 1 : 1;
      strings.set(key, {
        value: String(next),
        expiresAtMs: current?.expiresAtMs ?? null,
      });
      return next;
    },

    async expire(key: string, seconds: number): Promise<number> {
      const exp = nowProvider() + seconds * 1000;
      const currentStr = getActiveString(key);
      if (currentStr) {
        currentStr.expiresAtMs = exp;
        return 1;
      }
      const currentList = getActiveList(key);
      if (currentList) {
        currentList.expiresAtMs = exp;
        return 1;
      }
      return 0;
    },

    async pttl(key: string): Promise<number> {
      const current = getActiveString(key);
      if (!current) return -2;
      if (current.expiresAtMs === null) return -1;
      return Math.max(0, current.expiresAtMs - nowProvider());
    },

    async sadd(key: string, member: string): Promise<number> {
      let set = sets.get(key);
      if (!set) {
        set = new Set<string>();
        sets.set(key, set);
      }
      const before = set.size;
      set.add(member);
      return set.size - before;
    },

    async srem(key: string, member: string): Promise<number> {
      const set = sets.get(key);
      if (!set) return 0;
      return set.delete(member) ? 1 : 0;
    },

    async smembers(key: string): Promise<string[]> {
      return [...(sets.get(key) ?? [])];
    },

    async scard(key: string): Promise<number> {
      return sets.get(key)?.size ?? 0;
    },

    async zadd(key: string, score: number, member: string): Promise<number> {
      let zset = zsets.get(key);
      if (!zset) {
        zset = new Map<string, number>();
        zsets.set(key, zset);
      }
      const isNew = !zset.has(member);
      zset.set(member, score);
      return isNew ? 1 : 0;
    },

    async zrem(key: string, member: string): Promise<number> {
      const zset = zsets.get(key);
      if (!zset) return 0;
      return zset.delete(member) ? 1 : 0;
    },

    async zcard(key: string): Promise<number> {
      return zsets.get(key)?.size ?? 0;
    },

    async zscore(key: string, member: string): Promise<string | null> {
      const val = zsets.get(key)?.get(member);
      return val === undefined ? null : String(val);
    },

    async zrangeWithScores(key: string, start: number, stop: number): Promise<ZSetEntry[]> {
      const zset = zsets.get(key);
      if (!zset) return [];
      const sorted = [...zset.entries()]
        .map(([member, score]) => ({ member, score }))
        .sort((a, b) => (a.score !== b.score ? a.score - b.score : a.member < b.member ? -1 : 1));
      const end = stop < 0 ? sorted.length + stop + 1 : stop + 1;
      return sorted.slice(start, end);
    },

    async rpush(key: string, value: string): Promise<number> {
      let list = getActiveList(key);
      if (!list) {
        list = { items: [], expiresAtMs: null };
        lists.set(key, list);
      }
      list.items.push(value);
      return list.items.length;
    },

    async lrange(key: string, start: number, stop: number): Promise<string[]> {
      const list = getActiveList(key);
      if (!list) return [];
      const end = stop < 0 ? list.items.length + stop + 1 : stop + 1;
      return list.items.slice(start, end);
    },

    async eval(script: string, _numKeys: number, ...args: (string | number)[]): Promise<unknown> {
      if (script === RELEASE_LOCK_LUA) {
        const key = String(args[0]);
        const token = String(args[1]);
        const current = getActiveString(key);
        if (current && current.value === token) {
          strings.delete(key);
          return 1;
        }
        return 0;
      }

      if (script === FIXED_WINDOW_LUA) {
        const key = String(args[0]);
        const windowMs = Number(args[1]);
        const current = getActiveString(key);
        const nextCount = current ? Number(current.value) + 1 : 1;
        const expiresAtMs = current?.expiresAtMs ?? nowProvider() + windowMs;
        strings.set(key, { value: String(nextCount), expiresAtMs });
        return [nextCount, Math.max(0, expiresAtMs - nowProvider())];
      }

      if (script === TOKEN_BUCKET_LUA) {
        const key = String(args[0]);
        const capacity = Number(args[1]);
        const refillPerMs = Number(args[2]);
        const nowMs = Number(args[3]);
        const cost = Number(args[4]);
        const ttlMs = Number(args[5]);

        const existing = buckets.get(key);
        let tokens: number;
        if (!existing || nowMs >= existing.expiresAtMs) {
          tokens = capacity;
        } else {
          const elapsed = Math.max(0, nowMs - existing.updatedAtMs);
          tokens = Math.min(capacity, existing.tokens + elapsed * refillPerMs);
        }

        let allowed = 0;
        let retryAfterMs = 0;
        if (tokens >= cost) {
          tokens -= cost;
          allowed = 1;
        } else {
          retryAfterMs = Math.ceil((cost - tokens) / refillPerMs);
        }

        buckets.set(key, { tokens, updatedAtMs: nowMs, expiresAtMs: nowMs + ttlMs });
        return [allowed, Math.floor(tokens), retryAfterMs];
      }

      throw new Error('Unsupported Lua script in InMemoryRedis');
    },

    async ping(): Promise<string> {
      return 'PONG';
    },

    async quit(): Promise<string> {
      return 'OK';
    },
  };
}
