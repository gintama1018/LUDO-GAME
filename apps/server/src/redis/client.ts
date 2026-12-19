import { Redis } from 'ioredis';

export interface ZSetEntry {
  readonly member: string;
  readonly score: number;
}

export interface RedisCommandClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<'OK' | null>;
  setEx(key: string, value: string, ttlSec: number): Promise<'OK' | null>;
  setNxPx(key: string, value: string, ttlMs: number): Promise<'OK' | null>;
  del(key: string): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  pttl(key: string): Promise<number>;
  sadd(key: string, member: string): Promise<number>;
  srem(key: string, member: string): Promise<number>;
  smembers(key: string): Promise<string[]>;
  scard(key: string): Promise<number>;
  zadd(key: string, score: number, member: string): Promise<number>;
  zrem(key: string, member: string): Promise<number>;
  zcard(key: string): Promise<number>;
  zscore(key: string, member: string): Promise<string | null>;
  zrangeWithScores(key: string, start: number, stop: number): Promise<ZSetEntry[]>;
  rpush(key: string, value: string): Promise<number>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
  ping(): Promise<string>;
  quit(): Promise<string>;
}

export interface RedisConnection {
  readonly raw: Redis;
  readonly client: RedisCommandClient;
  readonly ping: () => Promise<boolean>;
  readonly close: () => Promise<void>;
}

export function wrapRedisClient(raw: Redis): RedisCommandClient {
  return {
    get: (key) => raw.get(key),
    set: (key, value) => raw.set(key, value),
    setEx: (key, value, ttlSec) => raw.set(key, value, 'EX', ttlSec),
    setNxPx: (key, value, ttlMs) => raw.set(key, value, 'PX', ttlMs, 'NX'),
    del: (key) => raw.del(key),
    incr: (key) => raw.incr(key),
    expire: (key, seconds) => raw.expire(key, seconds),
    pttl: (key) => raw.pttl(key),
    sadd: (key, member) => raw.sadd(key, member),
    srem: (key, member) => raw.srem(key, member),
    smembers: (key) => raw.smembers(key),
    scard: (key) => raw.scard(key),
    zadd: (key, score, member) => raw.zadd(key, score, member),
    zrem: (key, member) => raw.zrem(key, member),
    zcard: (key) => raw.zcard(key),
    zscore: (key, member) => raw.zscore(key, member),
    async zrangeWithScores(key, start, stop) {
      const flat = await raw.zrange(key, start, stop, 'WITHSCORES');
      const entries: ZSetEntry[] = [];
      for (let i = 0; i < flat.length; i += 2) {
        const member = flat[i];
        const score = flat[i + 1];
        if (member !== undefined && score !== undefined) {
          entries.push({ member, score: Number(score) });
        }
      }
      return entries;
    },
    rpush: (key, value) => raw.rpush(key, value),
    lrange: (key, start, stop) => raw.lrange(key, start, stop),
    eval: (script, numKeys, ...args) => raw.eval(script, numKeys, ...args),
    ping: () => raw.ping(),
    quit: () => raw.quit(),
  };
}

function sanitizeRedisErrorMessage(message: string, secret: string): string {
  return secret ? message.replaceAll(secret, '[REDACTED]') : message;
}

export function createRedisConnection(redisUrl: string): RedisConnection {
  const cleanedUrl = redisUrl.trim();
  if (cleanedUrl.startsWith('redis-cli') || cleanedUrl.startsWith('REDIS_URL=')) {
    throw new Error(
      'Invalid REDIS_URL format: paste only the rediss://default:<password>@<host>:6379 URI without prefixes or quotes',
    );
  }
  const parsed = new URL(cleanedUrl);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(`Unsupported REDIS_URL protocol "${parsed.protocol}" (expected rediss:// or redis://)`);
  }
  if (parsed.hostname.endsWith('.upstash.io') && parsed.protocol !== 'rediss:') {
    console.warn('[redis] Upstash host detected without TLS; use rediss:// (double s) instead of redis://');
  }
  console.info(
    `[redis] Connecting to ${parsed.protocol}//${parsed.hostname}:${parsed.port || '6379'} (tls=${parsed.protocol === 'rediss:'})`,
  );

  const raw = new Redis(cleanedUrl, {
    maxRetriesPerRequest: 2,
    connectTimeout: 5_000,
    enableReadyCheck: false,
    lazyConnect: false,
    ...(parsed.protocol === 'rediss:' ? { tls: { servername: parsed.hostname } } : {}),
    retryStrategy: (times) => Math.min(times * 250, 5_000),
  });

  raw.on('ready', () => {
    console.info('[redis] Connection ready');
  });

  let lastErrorLogMs = 0;
  raw.on('error', (err: NodeJS.ErrnoException) => {
    const now = Date.now();
    if (now - lastErrorLogMs < 5_000) return;
    lastErrorLogMs = now;
    const safeMsg = sanitizeRedisErrorMessage(err.message || String(err), parsed.password);
    console.error(`[redis] Error (${err.code ?? err.name}): ${safeMsg}`);
  });

  return {
    raw,
    client: wrapRedisClient(raw),
    async ping(): Promise<boolean> {
      try {
        const res = await raw.ping();
        return res === 'PONG';
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      if (raw.status !== 'end') {
        await raw.quit();
      }
    },
  };
}
