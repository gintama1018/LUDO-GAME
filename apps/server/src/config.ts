import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SESSION_SECRET: z.string().min(16),
  JWT_SOCKET_SECRET: z.string().min(16),
  JWT_ISSUER: z.string().default('ludo-thunder'),
  JWT_AUDIENCE: z.string().default('ludo-thunder-web'),
  COOKIE_NAME: z.string().default('lt_session'),
  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  GOOGLE_CLIENT_ID: z.string().default(''),
  SENTRY_DSN: z.string().default(''),
  EDGE_ORIGIN_SECRET: z.string().default(''),
  ENABLE_DEV_AUTH: z.enum(['true', 'false']).default('false'),
  DEV_EMBEDDED_STORES: z.enum(['true', 'false']).default('false'),
  ADMIN_EMAILS: z.string().default(''),
});

export interface AppConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  readonly corsOrigins: readonly string[];
  readonly publicAppUrl: string;
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly jwtSessionSecret: string;
  readonly jwtSocketSecret: string;
  readonly jwtIssuer: string;
  readonly jwtAudience: string;
  readonly cookieName: string;
  readonly cookieDomain: string | undefined;
  readonly cookieSameSite: 'lax' | 'none';
  readonly cookieSecure: boolean;
  readonly googleClientId: string;
  readonly sentryDsn: string;
  readonly edgeOriginSecret: string;
  readonly devAuthEnabled: boolean;
  readonly devEmbeddedStores: boolean;
  readonly adminEmails: ReadonlySet<string>;
}

const WEAK_SECRET_MARKERS = ['replace-with', 'dev-only', 'changeme', 'default-secret', 'example'];

function isWeakOrDefaultSecret(secret: string): boolean {
  if (secret.length < 32) return true;
  const lower = secret.toLowerCase();
  if (WEAK_SECRET_MARKERS.some((marker) => lower.includes(marker))) return true;
  return false;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);

  if (parsed.JWT_SESSION_SECRET === parsed.JWT_SOCKET_SECRET) {
    throw new Error('JWT_SESSION_SECRET and JWT_SOCKET_SECRET must be distinct');
  }
  if (parsed.NODE_ENV === 'production') {
    if (parsed.ENABLE_DEV_AUTH === 'true') {
      throw new Error('ENABLE_DEV_AUTH=true is strictly forbidden in production');
    }
    if (parsed.DEV_EMBEDDED_STORES === 'true') {
      throw new Error('DEV_EMBEDDED_STORES=true is strictly forbidden in production');
    }
    if (parsed.COOKIE_SECURE === false) {
      throw new Error('COOKIE_SECURE=false is strictly forbidden in production');
    }
    if (
      isWeakOrDefaultSecret(parsed.JWT_SESSION_SECRET) ||
      isWeakOrDefaultSecret(parsed.JWT_SOCKET_SECRET)
    ) {
      throw new Error('Production JWT secrets must be >= 32 chars and non-default');
    }
    if (parsed.GOOGLE_CLIENT_ID.trim().length === 0) {
      throw new Error('GOOGLE_CLIENT_ID is required in production');
    }
  }

  const corsOrigins = parsed.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);

  const adminEmails = new Set(
    parsed.ADMIN_EMAILS.split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );

  // Enforce Secure cookies in production OR whenever SameSite=None is selected.
  const cookieSecure =
    parsed.NODE_ENV === 'production' || parsed.COOKIE_SAME_SITE === 'none'
      ? true
      : (parsed.COOKIE_SECURE ?? false);
  const cookieDomain = parsed.COOKIE_DOMAIN?.trim() || undefined;

  // Dev auth is strictly allowed ONLY when NODE_ENV === 'development' && ENABLE_DEV_AUTH === 'true'.
  const devAuthEnabled = parsed.NODE_ENV === 'development' && parsed.ENABLE_DEV_AUTH === 'true';
  const devEmbeddedStores =
    parsed.NODE_ENV === 'development' && parsed.DEV_EMBEDDED_STORES === 'true';

  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    corsOrigins,
    publicAppUrl: parsed.PUBLIC_APP_URL,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    jwtSessionSecret: parsed.JWT_SESSION_SECRET,
    jwtSocketSecret: parsed.JWT_SOCKET_SECRET,
    jwtIssuer: parsed.JWT_ISSUER,
    jwtAudience: parsed.JWT_AUDIENCE,
    cookieName: parsed.COOKIE_NAME,
    cookieDomain,
    cookieSameSite: parsed.COOKIE_SAME_SITE,
    cookieSecure,
    googleClientId: parsed.GOOGLE_CLIENT_ID,
    sentryDsn: parsed.SENTRY_DSN.trim(),
    edgeOriginSecret: parsed.EDGE_ORIGIN_SECRET.trim(),
    devAuthEnabled,
    devEmbeddedStores,
    adminEmails,
  };
}
