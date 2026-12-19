import type { FastifyInstance } from 'fastify';
import type { ServerDeps } from './deps.js';

export async function registerHealthRoutes(app: FastifyInstance, deps: ServerDeps): Promise<void> {
  app.get('/healthz', async (_req, reply) => {
    const [postgres, redis] = await Promise.all([deps.pingDb(), deps.pingRedis()]);
    const healthy = postgres && redis;

    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      service: 'ludo-thunder-server',
      checks: { postgres, redis },
      timestamp: new Date().toISOString(),
    });
  });
}
