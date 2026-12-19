import { describe, expect, it } from 'vitest';
import {
  computeRemainingMs,
  computeRemainingRatio,
  computeServerOffsetMs,
  formatSeconds,
} from '../src/lib/timer';

describe('Server clock-skew countdown timer math', () => {
  it('compensates when client clock lags behind server clock', () => {
    const serverNow = 1_700_000_010_000;
    const clientNow = 1_700_000_006_000; // client is 4s behind server
    const offset = computeServerOffsetMs(serverNow, clientNow);
    expect(offset).toBe(4_000);

    const expiresAt = serverNow + 15_000;
    // 5s later on client clock -> 10s left on server clock!
    const remaining = computeRemainingMs(expiresAt, offset, clientNow + 5_000);
    expect(remaining).toBe(10_000);
    expect(formatSeconds(remaining)).toBe('10');
    expect(computeRemainingRatio(remaining, 15_000)).toBeCloseTo(2 / 3, 5);
  });

  it('compensates when client clock runs ahead of server and clamps to zero', () => {
    const serverNow = 1_700_000_010_000;
    const clientNow = 1_700_000_013_000; // client is 3s ahead
    const offset = computeServerOffsetMs(serverNow, clientNow);
    expect(offset).toBe(-3_000);

    const expiresAt = serverNow + 15_000;
    expect(computeRemainingMs(expiresAt, offset, clientNow)).toBe(15_000);
    expect(computeRemainingMs(expiresAt, offset, clientNow + 20_000)).toBe(0);
    expect(computeRemainingRatio(0, 15_000)).toBe(0);
    expect(formatSeconds(0)).toBe('0');
    expect(formatSeconds(1)).toBe('1');
  });
});
