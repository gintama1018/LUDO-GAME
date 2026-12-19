import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { ERROR_CODES } from '@ludo/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { matchesEdgeSecret } from './lib/edge.js';
import { createServerSentryClient } from './lib/sentry.js';
import { createRealtimeService, type RealtimeTimingConfig } from './realtime/index.js';
import { REDIS_TTLS, redisKeys } from './redis/keys.js';
import { checkFixedWindowRateLimit } from './redis/rate-limit.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import type { ServerDeps } from './routes/deps.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerPlayerRoutes } from './routes/player.js';
import { registerRoomRoutes } from './routes/rooms.js';
import { AppError, LedgerError } from './services/errors.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.idToken',
  '*.socketToken',
  'body.idToken',
];

export interface BuildAppOptions {
  readonly loggerStream?: { write: (msg: string) => void } | undefined;
  readonly attachRealtime?: boolean | undefined;
  readonly realtimeTiming?: Partial<RealtimeTimingConfig> | undefined;
}

export async function buildApp(
  deps: ServerDeps,
  options?: BuildAppOptions,
): Promise<FastifyInstance> {
  const loggerConfig = options?.loggerStream
    ? {
        level: deps.config.logLevel,
        redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
        stream: options.loggerStream,
      }
    : {
        level: deps.config.logLevel,
        redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      };

  const app = Fastify({
    logger: loggerConfig,
    trustProxy: true,
    bodyLimit: 32 * 1024,
    connectionTimeout: 10_000,
    requestTimeout: 15_000,
    keepAliveTimeout: 5_000,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      const allowed = deps.config.corsOrigins.includes(origin);
      callback(null, allowed);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  });

  await app.register(cookie);

  // Edge origin secret check + 404 scanner temporary block + CSRF Origin block on mutating endpoints.
  const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  app.addHook('onRequest', async (req, reply) => {
    const pathname = req.url.split('?')[0] ?? req.url;

    // /healthz stays open for Render & UptimeRobot monitoring.
    if (pathname !== '/healthz') {
      if (
        deps.config.edgeOriginSecret.length > 0 &&
        !matchesEdgeSecret(req.headers['x-edge-secret'], deps.config.edgeOriginSecret)
      ) {
        return reply.status(403).send({
          error: ERROR_CODES.FORBIDDEN,
          message: 'Direct origin access denied',
        });
      }

      const scanBlocked = await deps.redis.get(redisKeys.scannerBlock(req.ip));
      if (scanBlocked) {
        return reply.status(429).send({
          error: ERROR_CODES.RATE_LIMITED,
          message: 'Temporarily blocked due to suspicious activity',
        });
      }
    }

    if (!mutatingMethods.has(req.method)) return;
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0 && !deps.config.corsOrigins.includes(origin)) {
      return reply.status(403).send({
        error: ERROR_CODES.FORBIDDEN,
        message: 'Untrusted cross-origin request rejected',
      });
    }
  });

  // Never cache authenticated or dynamic API responses in shared proxies/browsers.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/v1/')) {
      reply.header('Cache-Control', 'no-store, private');
    }
    return payload;
  });

  app.setNotFoundHandler(async (req, reply) => {
    const rate = await checkFixedWindowRateLimit(deps.redis, 'scan404', req.ip, 20, 60_000);
    if (!rate.allowed) {
      await deps.redis.setEx(redisKeys.scannerBlock(req.ip), '1', REDIS_TTLS.SCANNER_BLOCK_SEC);
      return reply.status(429).send({
        error: ERROR_CODES.RATE_LIMITED,
        message: 'Temporarily blocked due to excessive unknown routes',
      });
    }
    return reply.status(404).send({
      error: ERROR_CODES.VALIDATION_ERROR,
      message: 'Route not found',
    });
  });

  const sentry = createServerSentryClient(deps.config.sentryDsn, deps.config.nodeEnv);

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: ERROR_CODES.INVALID_PAYLOAD,
        message: 'Invalid request payload',
        issues: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: error.code,
        message: error.message,
      });
    }

    if (error instanceof LedgerError) {
      const errorCode =
        error.code === 'INSUFFICIENT_COINS'
          ? ERROR_CODES.INSUFFICIENT_COINS
          : ERROR_CODES.VALIDATION_ERROR;
      return reply.status(error.statusCode).send({
        error: errorCode,
        code: error.code,
        message: error.message,
      });
    }

    const fastifyErr = error as { statusCode?: number; code?: string; message?: string };
    if (
      typeof fastifyErr.statusCode === 'number' &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 500
    ) {
      return reply.status(fastifyErr.statusCode).send({
        error:
          fastifyErr.statusCode === 400
            ? ERROR_CODES.INVALID_PAYLOAD
            : ERROR_CODES.VALIDATION_ERROR,
        code: fastifyErr.code,
        message: fastifyErr.message ?? 'Request rejected',
      });
    }

    req.log.error({ err: error }, 'Unhandled request error');
    sentry.captureException(error, { method: req.method, url: req.url });
    return reply.status(500).send({
      error: ERROR_CODES.INTERNAL_ERROR,
      message: deps.config.nodeEnv === 'production' ? 'Internal server error' : String(error),
    });
  });

  const routeDeps: ServerDeps = { ...deps };
  if (options?.attachRealtime) {
    const realtime = createRealtimeService({
      httpServer: app.server,
      config: deps.config,
      db: deps.db,
      redis: deps.redis,
      timing: options.realtimeTiming,
      logError: (err, msg) => app.log.error({ err }, msg),
    });
    routeDeps.realtime = realtime;
    routeDeps.rooms = realtime.rooms;

    app.addHook('onClose', async () => {
      await realtime.close();
    });
  }

  await registerHealthRoutes(app, routeDeps);
  await registerAuthRoutes(app, routeDeps);
  await registerPlayerRoutes(app, routeDeps);
  await registerRoomRoutes(app, routeDeps);
  await registerAdminRoutes(app, routeDeps);

  return app;
}
