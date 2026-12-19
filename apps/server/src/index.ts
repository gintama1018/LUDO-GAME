import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPgDatabase, type AppDatabase } from './db/client.js';
import { loadInitMigrationSql } from './db/migrate.js';
import * as schema from './db/schema.js';
import { seedSystemWallets } from './db/seed.js';
import { createServerSentryClient } from './lib/sentry.js';
import { createRedisConnection, type RedisCommandClient } from './redis/client.js';
import { createInMemoryRedis } from './redis/inMemory.js';
import { createGoogleTokenVerifier } from './services/auth.js';

export { buildApp } from './app.js';
export { loadConfig } from './config.js';
export * from './services/ledger.js';
export * from './services/auth.js';
export * from './redis/index.js';

interface BootedStores {
  db: AppDatabase;
  redis: RedisCommandClient;
  pingDb: () => Promise<boolean>;
  pingRedis: () => Promise<boolean>;
  close: () => Promise<void>;
}

async function createDevEmbeddedStores(): Promise<BootedStores> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');

  const pg = new PGlite();
  const migrationSql = await loadInitMigrationSql();
  await pg.exec(migrationSql);
  const db = drizzle(pg, { schema }) as unknown as AppDatabase;
  await seedSystemWallets(db);
  const redis = createInMemoryRedis();

  return {
    db,
    redis,
    pingDb: async () => true,
    pingRedis: async () => true,
    close: async () => {
      await pg.close();
    },
  };
}

async function startServer(): Promise<void> {
  const config = loadConfig();
  const sentry = createServerSentryClient(config.sentryDsn, config.nodeEnv);
  process.on('unhandledRejection', (reason) => {
    sentry.captureException(reason, { source: 'unhandledRejection' });
  });
  process.on('uncaughtException', (error) => {
    sentry.captureException(error, { source: 'uncaughtException' });
    console.error('Uncaught exception:', error);
    process.exit(1);
  });

  let stores: BootedStores;
  if (config.devEmbeddedStores) {
    if (config.nodeEnv !== 'development') {
      throw new Error('DEV_EMBEDDED_STORES is strictly allowed only in NODE_ENV=development');
    }
    console.warn('[DEV] Starting Ludo Thunder server with embedded PGlite + in-memory Redis (zero-Docker mode)');
    stores = await createDevEmbeddedStores();
  } else {
    const dbConn = createPgDatabase(config.databaseUrl);
    const redisConn = createRedisConnection(config.redisUrl);
    stores = {
      db: dbConn.db,
      redis: redisConn.client,
      pingDb: dbConn.ping,
      pingRedis: redisConn.ping,
      close: async () => {
        await Promise.allSettled([redisConn.close(), dbConn.close()]);
      },
    };
  }

  const googleVerifier = createGoogleTokenVerifier(config.googleClientId);
  const app = await buildApp(
    {
      config,
      db: stores.db,
      redis: stores.redis,
      pingDb: stores.pingDb,
      pingRedis: stores.pingRedis,
      googleVerifier,
    },
    { attachRealtime: true },
  );

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Graceful shutdown initiated');
    try {
      await app.close();
      await stores.close();
      app.log.info('Server closed cleanly');
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  startServer().catch((error: unknown) => {
    console.error('Failed to start server:', error);
    process.exit(1);
  });
}
