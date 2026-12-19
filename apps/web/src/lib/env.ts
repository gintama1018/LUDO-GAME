export const webEnv = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, ''),
  socketUrl: (import.meta.env.VITE_SOCKET_URL ?? import.meta.env.VITE_API_BASE_URL ?? '').replace(
    /\/+$/,
    '',
  ),
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
  enableDevAuth: import.meta.env.VITE_ENABLE_DEV_AUTH === 'true',
  sentryDsn: (import.meta.env.VITE_SENTRY_DSN ?? '').trim(),
  brandLogoUrl: (import.meta.env.VITE_BRAND_LOGO_URL ?? '').trim(),
} as const;
