import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { loadConfig, type AppConfig } from '../src/config.js';
import type { AppDatabase } from '../src/db/client.js';
import { loadInitMigrationSql } from '../src/db/migrate.js';
import * as schema from '../src/db/schema.js';
import { seedSystemWallets } from '../src/db/seed.js';
import { createInMemoryRedis, type InMemoryRedisClient } from '../src/redis/inMemory.js';

export interface TestDbHandle {
  readonly db: AppDatabase;
  readonly pg: PGlite;
  readonly close: () => Promise<void>;
}

export async function createTestDb(): Promise<TestDbHandle> {
  const pg = new PGlite();
  const migrationSql = await loadInitMigrationSql();
  await pg.exec(migrationSql);

  const db = drizzle(pg, { schema }) as unknown as AppDatabase;
  // Run seed twice immediately to prove idempotency on every test suite startup.
  await seedSystemWallets(db);
  await seedSystemWallets(db);

  return {
    db,
    pg,
    async close(): Promise<void> {
      await pg.close();
    },
  };
}

export type FakeRedisHandle = InMemoryRedisClient;

export function createFakeRedis(nowProvider: () => number = () => Date.now()): FakeRedisHandle {
  return createInMemoryRedis(nowProvider);
}

export function makeTestConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    HOST: '127.0.0.1',
    PORT: '3001',
    LOG_LEVEL: 'silent',
    CORS_ORIGINS: 'http://localhost:5173',
    PUBLIC_APP_URL: 'http://localhost:5173',
    DATABASE_URL: 'postgres://test:test@localhost:5432/test',
    REDIS_URL: 'redis://localhost:6379',
    JWT_SESSION_SECRET: 'test-session-secret-at-least-32-chars-long',
    JWT_SOCKET_SECRET: 'test-socket-secret-at-least-32-characters',
    GOOGLE_CLIENT_ID: 'test-google-client-id.apps.googleusercontent.com',
    ENABLE_DEV_AUTH: 'false',
    DEV_EMBEDDED_STORES: 'false',
    ADMIN_EMAILS: 'admin@dev.local,founder@ludothunder.in',
    ...overrides,
  });
}
