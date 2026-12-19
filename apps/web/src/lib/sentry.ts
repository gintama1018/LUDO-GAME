import { webEnv } from './env';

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

const parsedDsn = parseDsn(webEnv.sentryDsn);

export function captureClientException(error: unknown, context?: Record<string, unknown>): void {
  if (!parsedDsn) return;
  const err = error instanceof Error ? error : new Error(String(error));

  void fetch(parsedDsn.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsedDsn.publicKey}`,
    },
    body: JSON.stringify({
      platform: 'javascript',
      level: 'error',
      timestamp: Date.now() / 1000,
      exception: {
        values: [
          {
            type: err.name || 'Error',
            value: err.message,
          },
        ],
      },
      extra: {
        url: typeof window !== 'undefined' ? window.location.pathname : '',
        ...(context ?? {}),
      },
    }),
  }).catch(() => {});
}

export function initClientErrorMonitoring(): void {
  if (!parsedDsn || typeof window === 'undefined') return;
  window.addEventListener('error', (event) => {
    captureClientException(event.error ?? event.message, { source: 'window.error' });
  });
  window.addEventListener('unhandledrejection', (event) => {
    captureClientException(event.reason, { source: 'unhandledrejection' });
  });
}
