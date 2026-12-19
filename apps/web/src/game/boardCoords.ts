import { SAFE_GLOBAL_TILES, toGlobalTile, type Color, type TokenIndex } from '@ludo/engine';

export interface GridCoord {
  readonly col: number;
  readonly row: number;
}

export interface BoardPoint {
  readonly x: number;
  readonly y: number;
}

export const SEAT_OFFSETS: Readonly<Record<Color, number>> = {
  RED: 0,
  GREEN: 13,
  YELLOW: 26,
  BLUE: 39,
};

/**
 * Clockwise 52-tile shared outer track on a 15x15 grid (0..14 cols/rows).
 * Tile 0 = Red Start (1,6), 13 = Green Start (8,1), 26 = Yellow Start (13,8), 39 = Blue Start (6,13).
 */
export const GLOBAL_TRACK_COORDS: readonly GridCoord[] = [
  // 0..4 (Red Start -> right along row 6)
  { col: 1, row: 6 },
  { col: 2, row: 6 },
  { col: 3, row: 6 },
  { col: 4, row: 6 },
  { col: 5, row: 6 },
  // 5..10 (up col 6)
  { col: 6, row: 5 },
  { col: 6, row: 4 },
  { col: 6, row: 3 },
  { col: 6, row: 2 }, // 8: Red Star (safe)
  { col: 6, row: 1 },
  { col: 6, row: 0 },
  // 11..12 (top arm)
  { col: 7, row: 0 },
  { col: 8, row: 0 },
  // 13..17 (Green Start -> down col 8)
  { col: 8, row: 1 }, // 13: Green Start (safe)
  { col: 8, row: 2 },
  { col: 8, row: 3 },
  { col: 8, row: 4 },
  { col: 8, row: 5 },
  // 18..23 (right row 6)
  { col: 9, row: 6 },
  { col: 10, row: 6 },
  { col: 11, row: 6 },
  { col: 12, row: 6 }, // 21: Green Star (safe)
  { col: 13, row: 6 },
  { col: 14, row: 6 },
  // 24..25 (right arm)
  { col: 14, row: 7 },
  { col: 14, row: 8 },
  // 26..30 (Yellow Start -> left row 8)
  { col: 13, row: 8 }, // 26: Yellow Start (safe)
  { col: 12, row: 8 },
  { col: 11, row: 8 },
  { col: 10, row: 8 },
  { col: 9, row: 8 },
  // 31..36 (down col 8)
  { col: 8, row: 9 },
  { col: 8, row: 10 },
  { col: 8, row: 11 },
  { col: 8, row: 12 }, // 34: Yellow Star (safe)
  { col: 8, row: 13 },
  { col: 8, row: 14 },
  // 37..38 (bottom arm)
  { col: 7, row: 14 },
  { col: 6, row: 14 },
  // 39..43 (Blue Start -> up col 6)
  { col: 6, row: 13 }, // 39: Blue Start (safe)
  { col: 6, row: 12 },
  { col: 6, row: 11 },
  { col: 6, row: 10 },
  { col: 6, row: 9 },
  // 44..49 (left row 8)
  { col: 5, row: 8 },
  { col: 4, row: 8 },
  { col: 3, row: 8 },
  { col: 2, row: 8 }, // 47: Blue Star (safe)
  { col: 1, row: 8 },
  { col: 0, row: 8 },
  // 50..51 (left arm back toward Red Start)
  { col: 0, row: 7 },
  { col: 0, row: 6 },
];

export const HOME_COLUMN_COORDS: Readonly<Record<Color, readonly GridCoord[]>> = {
  RED: [
    { col: 1, row: 7 },
    { col: 2, row: 7 },
    { col: 3, row: 7 },
    { col: 4, row: 7 },
    { col: 5, row: 7 },
  ],
  GREEN: [
    { col: 7, row: 1 },
    { col: 7, row: 2 },
    { col: 7, row: 3 },
    { col: 7, row: 4 },
    { col: 7, row: 5 },
  ],
  YELLOW: [
    { col: 13, row: 7 },
    { col: 12, row: 7 },
    { col: 11, row: 7 },
    { col: 10, row: 7 },
    { col: 9, row: 7 },
  ],
  BLUE: [
    { col: 7, row: 13 },
    { col: 7, row: 12 },
    { col: 7, row: 11 },
    { col: 7, row: 10 },
    { col: 7, row: 9 },
  ],
};

export const YARD_TOKEN_CENTERS: Readonly<Record<Color, readonly [BoardPoint, BoardPoint, BoardPoint, BoardPoint]>> = {
  RED: [
    { x: 1.75, y: 1.75 },
    { x: 4.25, y: 1.75 },
    { x: 1.75, y: 4.25 },
    { x: 4.25, y: 4.25 },
  ],
  GREEN: [
    { x: 10.75, y: 1.75 },
    { x: 13.25, y: 1.75 },
    { x: 10.75, y: 4.25 },
    { x: 13.25, y: 4.25 },
  ],
  YELLOW: [
    { x: 10.75, y: 10.75 },
    { x: 13.25, y: 10.75 },
    { x: 10.75, y: 13.25 },
    { x: 13.25, y: 13.25 },
  ],
  BLUE: [
    { x: 1.75, y: 10.75 },
    { x: 4.25, y: 10.75 },
    { x: 1.75, y: 13.25 },
    { x: 4.25, y: 13.25 },
  ],
};

export const HOME_CENTER_POINTS: Readonly<Record<Color, BoardPoint>> = {
  RED: { x: 6.55, y: 7.5 },
  GREEN: { x: 7.5, y: 6.55 },
  YELLOW: { x: 8.45, y: 7.5 },
  BLUE: { x: 7.5, y: 8.45 },
};

export const START_TILE_COLOR_BY_GLOBAL: Readonly<Record<number, Color>> = {
  0: 'RED',
  13: 'GREEN',
  26: 'YELLOW',
  39: 'BLUE',
};

export function isSafeCoord(globalTileIndex: number): boolean {
  return SAFE_GLOBAL_TILES.has(globalTileIndex);
}

/**
 * Pure read-only coordinate mapper from engine progress (-1..56) to SVG center (x, y) in 0..15 space.
 */
export function getTokenBoardPoint(
  color: Color,
  startOffset: number,
  tokenIndex: TokenIndex,
  progress: number,
): BoardPoint {
  if (progress <= -1) {
    return YARD_TOKEN_CENTERS[color][tokenIndex];
  }
  if (progress >= 56) {
    return HOME_CENTER_POINTS[color];
  }
  if (progress >= 51) {
    const colIdx = progress - 51;
    const coord = HOME_COLUMN_COORDS[color][colIdx]!;
    return { x: coord.col + 0.5, y: coord.row + 0.5 };
  }

  const globalTile = toGlobalTile(startOffset, progress);
  if (globalTile === null) {
    return YARD_TOKEN_CENTERS[color][tokenIndex];
  }
  const coord = GLOBAL_TRACK_COORDS[globalTile]!;
  return { x: coord.col + 0.5, y: coord.row + 0.5 };
}

export interface StackOffset {
  readonly dx: number;
  readonly dy: number;
  readonly scale: number;
}

export function getStackedOffset(indexInCluster: number, clusterSize: number): StackOffset {
  if (clusterSize <= 1) {
    return { dx: 0, dy: 0, scale: 1 };
  }
  if (clusterSize === 2) {
    return indexInCluster === 0
      ? { dx: -0.19, dy: 0, scale: 0.78 }
      : { dx: 0.19, dy: 0, scale: 0.78 };
  }
  if (clusterSize === 3) {
    const positions = [
      { dx: -0.2, dy: -0.16, scale: 0.7 },
      { dx: 0.2, dy: -0.16, scale: 0.7 },
      { dx: 0, dy: 0.2, scale: 0.7 },
    ];
    return positions[indexInCluster % 3]!;
  }
  const quad = [
    { dx: -0.21, dy: -0.21, scale: 0.64 },
    { dx: 0.21, dy: -0.21, scale: 0.64 },
    { dx: -0.21, dy: 0.21, scale: 0.64 },
    { dx: 0.21, dy: 0.21, scale: 0.64 },
  ];
  return quad[indexInCluster % 4]!;
}
