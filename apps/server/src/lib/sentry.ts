interface ParsedDsn {
  endpoint: string;
  publicKey: string;
}

function parseDsn(dsn: string): ParsedDsn | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, '');
    const publicKey = url.username;
    if (!projectId || !publicKey) return null;
    return {
      endpoint: `${url.protocol}//${url.host}/api/${projectId}/store/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

export interface ServerSentryClient {
  readonly enabled: boolean;
  readonly captureException: (error: unknown, context?: Record<string, unknown>) => void;
}

/**
 * Lightweight zero-dependency Sentry reporter.
 * Strictly no-ops when SENTRY_DSN is empty.
 */
export function createServerSentryClient(dsn: string, environment: string): ServerSentryClient {
  const parsed = parseDsn(dsn.trim());
  if (!parsed) {
    return {
      enabled: false,
      captureException: () => {},
    };
  }

  return {
    enabled: true,
    captureException(error, context) {
      const err = error instanceof Error ? error : new Error(String(error));
      const payload = {
        platform: 'node',
        environment,
        level: 'error',
        timestamp: Date.now() / 1000,
        exception: {
          values: [
            {
              type: err.name || 'Error',
              value: err.message,
              stacktrace: err.stack ? { frames: [{ filename: 'server', function: err.stack.slice(0, 1500) }] } : undefined,
            },
          ],
        },
        extra: context ?? {},
      };

      void fetch(parsed.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.publicKey}`,
        },
        body: JSON.stringify(payload),
      }).catch(() => {});
    },
  };
}
