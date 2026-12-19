/**
 * Authoritative clock-skew helpers so mobile background timer throttling
 * never drifts the player's radial turn countdown ring.
 */
export function computeServerOffsetMs(serverNowMs: number, clientNowMs: number): number {
  return serverNowMs - clientNowMs;
}

export function computeRemainingMs(
  turnExpiresAtMs: number,
  serverOffsetMs: number,
  clientNowMs: number,
): number {
  const estimatedServerNow = clientNowMs + serverOffsetMs;
  return Math.max(0, turnExpiresAtMs - estimatedServerNow);
}

export function computeRemainingRatio(remainingMs: number, turnDurationMs: number): number {
  if (turnDurationMs <= 0) return 0;
  return Math.max(0, Math.min(1, remainingMs / turnDurationMs));
}

export function formatSeconds(ms: number): string {
  return String(Math.ceil(Math.max(0, ms) / 1000));
}
