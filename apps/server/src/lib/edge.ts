import { timingSafeEqual } from 'node:crypto';

/**
 * Constant-time comparison for shared edge secret headers (x-edge-secret)
 * so attackers cannot bypass Cloudflare WAF or infer secret bytes via timing.
 */
export function matchesEdgeSecret(
  provided: string | string[] | undefined,
  expected: string,
): boolean {
  if (!expected) return true;
  const candidate = Array.isArray(provided) ? provided[0] : provided;
  if (typeof candidate !== 'string' || candidate.length === 0) {
    return false;
  }
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}
