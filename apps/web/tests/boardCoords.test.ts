import { SAFE_GLOBAL_TILES } from '@ludo/engine';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_TRACK_COORDS,
  HOME_CENTER_POINTS,
  HOME_COLUMN_COORDS,
  SEAT_OFFSETS,
  YARD_TOKEN_CENTERS,
  getStackedOffset,
  getTokenBoardPoint,
} from '../src/game/boardCoords';

describe('15x15 SVG Ludo board coordinate mapper', () => {
  it('defines a closed, duplicate-free 52-tile outer track with unit-step adjacency', () => {
    expect(GLOBAL_TRACK_COORDS).toHaveLength(52);
    const seen = new Set<string>();

    for (let i = 0; i < 52; i++) {
      const curr = GLOBAL_TRACK_COORDS[i]!;
      const next = GLOBAL_TRACK_COORDS[(i + 1) % 52]!;
      expect(curr.col).toBeGreaterThanOrEqual(0);
      expect(curr.col).toBeLessThanOrEqual(14);
      expect(curr.row).toBeGreaterThanOrEqual(0);
      expect(curr.row).toBeLessThanOrEqual(14);

      const key = `${curr.col},${curr.row}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);

      // Adjacent tiles on outer loop must share an edge (Manhattan distance 1) or be diagonal corner turn (distance 2).
      const dist = Math.abs(curr.col - next.col) + Math.abs(curr.row - next.row);
      expect(dist === 1 || dist === 2).toBe(true);
    }
  });

  it('maps all 4 colors across yard, wrap-around track, private home columns, and center home', () => {
    // Yard (-1)
    expect(getTokenBoardPoint('RED', SEAT_OFFSETS.RED, 0, -1)).toEqual(YARD_TOKEN_CENTERS.RED[0]);
    expect(getTokenBoardPoint('YELLOW', SEAT_OFFSETS.YELLOW, 3, -1)).toEqual(YARD_TOKEN_CENTERS.YELLOW[3]);

    // Start tiles (progress = 0)
    expect(getTokenBoardPoint('RED', 0, 0, 0)).toEqual({ x: 1.5, y: 6.5 });
    expect(getTokenBoardPoint('GREEN', 13, 0, 0)).toEqual({ x: 8.5, y: 1.5 });
    expect(getTokenBoardPoint('YELLOW', 26, 0, 0)).toEqual({ x: 13.5, y: 8.5 });
    expect(getTokenBoardPoint('BLUE', 39, 0, 0)).toEqual({ x: 6.5, y: 13.5 });

    // Blue wrap-around: (39 + 15) % 52 = 2 -> (3, 6)
    expect(getTokenBoardPoint('BLUE', 39, 0, 15)).toEqual({ x: 3.5, y: 6.5 });

    // All 8 SAFE_GLOBAL_TILES map to distinct valid track squares
    expect(SAFE_GLOBAL_TILES.size).toBe(8);
    for (const safe of SAFE_GLOBAL_TILES) {
      expect(GLOBAL_TRACK_COORDS[safe]).toBeDefined();
    }

    // Home columns (51..55) never collide across colors
    const hcSet = new Set<string>();
    for (const color of ['RED', 'GREEN', 'YELLOW', 'BLUE'] as const) {
      expect(HOME_COLUMN_COORDS[color]).toHaveLength(5);
      for (let p = 51; p <= 55; p++) {
        const pt = getTokenBoardPoint(color, SEAT_OFFSETS[color], 0, p);
        const key = `${pt.x},${pt.y}`;
        expect(hcSet.has(key)).toBe(false);
        hcSet.add(key);
      }
      expect(getTokenBoardPoint(color, SEAT_OFFSETS[color], 0, 56)).toEqual(HOME_CENTER_POINTS[color]);
    }
  });

  it('produces distinct offsets for stacked token micro-clusters', () => {
    expect(getStackedOffset(0, 1)).toEqual({ dx: 0, dy: 0, scale: 1 });

    const pair0 = getStackedOffset(0, 2);
    const pair1 = getStackedOffset(1, 2);
    expect(pair0.dx).not.toBe(pair1.dx);
    expect(pair0.scale).toBeLessThan(1);

    const trio = [0, 1, 2].map((i) => getStackedOffset(i, 3));
    expect(new Set(trio.map((t) => `${t.dx},${t.dy}`)).size).toBe(3);

    const quad = [0, 1, 2, 3].map((i) => getStackedOffset(i, 4));
    expect(new Set(quad.map((q) => `${q.dx},${q.dy}`)).size).toBe(4);
  });
});
