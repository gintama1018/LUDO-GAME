import {
  SAFE_GLOBAL_TILES,
  type Color,
  type MatchState,
  type SeatIndex,
  type TokenIndex,
} from '@ludo/engine';
import { THEME_TOKENS } from '@ludo/shared';
import {
  GLOBAL_TRACK_COORDS,
  HOME_COLUMN_COORDS,
  START_TILE_COLOR_BY_GLOBAL,
  getStackedOffset,
  getTokenBoardPoint,
} from '../game/boardCoords';
import type { HopOverride } from '../stores/useMatchStore';

const COLOR_STYLES: Readonly<Record<Color, { fill: string; border: string; light: string }>> = {
  RED: {
    fill: THEME_TOKENS.colors.red,
    border: THEME_TOKENS.colors.redBorder,
    light: '#FEE2E2',
  },
  GREEN: {
    fill: THEME_TOKENS.colors.green,
    border: THEME_TOKENS.colors.greenBorder,
    light: '#DCFCE7',
  },
  YELLOW: {
    fill: THEME_TOKENS.colors.yellow,
    border: THEME_TOKENS.colors.yellowBorder,
    light: '#FEF9C3',
  },
  BLUE: {
    fill: THEME_TOKENS.colors.blue,
    border: THEME_TOKENS.colors.blueBorder,
    light: '#DBEAFE',
  },
};

function StarIcon({ cx, cy, color = '#64748B' }: { cx: number; cy: number; color?: string }) {
  return (
    <path
      d={`M${cx} ${cy - 0.3} L${cx + 0.08} ${cy - 0.09} L${cx + 0.3} ${cy - 0.07} L${cx + 0.13} ${cy + 0.07} L${cx + 0.18} ${cy + 0.28} L${cx} ${cy + 0.16} L${cx - 0.18} ${cy + 0.28} L${cx - 0.13} ${cy + 0.07} L${cx - 0.3} ${cy - 0.07} L${cx - 0.08} ${cy - 0.09} Z`}
      fill={color}
      opacity="0.72"
    />
  );
}

interface PositionedToken {
  key: string;
  seat: SeatIndex;
  tokenIndex: TokenIndex;
  color: Color;
  progress: number;
  baseX: number;
  baseY: number;
  movable: boolean;
  dimmed: boolean;
}

interface LudoBoardProps {
  matchState: MatchState;
  mySeat: SeatIndex | null;
  hopOverride: HopOverride | null;
  onMoveToken: (tokenIndex: TokenIndex) => void;
}

export function LudoBoard({ matchState, mySeat, hopOverride, onMoveToken }: LudoBoardProps) {
  const isMyMovePhase =
    mySeat !== null &&
    matchState.phase === 'AWAITING_MOVE' &&
    matchState.activeSeat === mySeat;

  const legalSet = new Set<number>(isMyMovePhase ? matchState.legalTokenIndices : []);

  const allTokens: PositionedToken[] = [];
  for (const player of matchState.players) {
    if (player.forfeited) continue;
    for (const token of player.tokens) {
      const displayProgress =
        hopOverride &&
        hopOverride.seat === player.seatIndex &&
        hopOverride.tokenIndex === token.index
          ? hopOverride.progress
          : token.progress;
      const point = getTokenBoardPoint(
        player.color,
        player.startOffset,
        token.index,
        displayProgress,
      );
      const movable = player.seatIndex === mySeat && legalSet.has(token.index);
      const dimmed = isMyMovePhase && player.seatIndex === mySeat && !movable && token.progress < 56;
      allTokens.push({
        key: `${player.seatIndex}:${token.index}`,
        seat: player.seatIndex,
        tokenIndex: token.index,
        color: player.color,
        progress: displayProgress,
        baseX: point.x,
        baseY: point.y,
        movable,
        dimmed,
      });
    }
  }

  // Group overlapping tokens sharing the exact same cell for crisp 2x2 micro-clusters + xN badge.
  const clusters = new Map<string, PositionedToken[]>();
  for (const tok of allTokens) {
    const cellKey = `${Math.round(tok.baseX * 10)},${Math.round(tok.baseY * 10)}`;
    const group = clusters.get(cellKey);
    if (group) group.push(tok);
    else clusters.set(cellKey, [tok]);
  }

  // Render immovable tokens first, movable tokens last so tap targets stay cleanly on top.
  const renderOrder: { token: PositionedToken; x: number; y: number; scale: number; badgeCount: number | null; badgeX: number; badgeY: number }[] = [];
  for (const group of clusters.values()) {
    group.forEach((tok, idx) => {
      const offset = getStackedOffset(idx, group.length);
      renderOrder.push({
        token: tok,
        x: tok.baseX + offset.dx,
        y: tok.baseY + offset.dy,
        scale: offset.scale,
        badgeCount: group.length >= 2 && idx === group.length - 1 ? group.length : null,
        badgeX: tok.baseX + 0.34,
        badgeY: tok.baseY - 0.32,
      });
    });
  }
  renderOrder.sort((a, b) => Number(a.token.movable) - Number(b.token.movable));

  const renderYard = (color: Color, x: number, y: number) => {
    const st = COLOR_STYLES[color];
    const pads = [
      { cx: x + 1.75, cy: y + 1.75 },
      { cx: x + 4.25, cy: y + 1.75 },
      { cx: x + 1.75, cy: y + 4.25 },
      { cx: x + 4.25, cy: y + 4.25 },
    ];
    return (
      <g key={`yard-${color}`}>
        <rect x={x} y={y} width={6} height={6} fill={st.fill} stroke={st.border} strokeWidth="0.06" />
        <rect x={x + 0.72} y={y + 0.72} width={4.56} height={4.56} rx="0.45" fill="#F8FAFC" stroke={st.border} strokeWidth="0.05" />
        {pads.map((pad, i) => (
          <circle key={i} cx={pad.cx} cy={pad.cy} r="0.62" fill={st.light} stroke={st.fill} strokeWidth="0.09" />
        ))}
      </g>
    );
  };

  return (
    <div className="relative mx-auto w-full aspect-square overflow-hidden rounded-2xl border-2 border-[#8B5CF6]/55 bg-[#F8FAFC] shadow-[0_0_28px_rgba(139,92,246,0.28)]">
      <svg
        viewBox="0 0 15 15"
        className="h-full w-full touch-manipulation select-none"
        role="img"
        aria-label="Ludo Thunder game board"
      >
        {/* Warm off-white board surface */}
        <rect x="0" y="0" width="15" height="15" fill="#F8FAFC" />

        {/* 4 Classic Corner Yards (Clockwise: RED TL, GREEN TR, YELLOW BR, BLUE BL) */}
        {renderYard('RED', 0, 0)}
        {renderYard('GREEN', 9, 0)}
        {renderYard('YELLOW', 9, 9)}
        {renderYard('BLUE', 0, 9)}

        {/* 52-Tile Outer Track */}
        {GLOBAL_TRACK_COORDS.map((coord, globalIdx) => {
          const startColor = START_TILE_COLOR_BY_GLOBAL[globalIdx];
          const isSafe = SAFE_GLOBAL_TILES.has(globalIdx);
          const fill = startColor
            ? COLOR_STYLES[startColor].fill
            : isSafe
              ? '#E2E8F0'
              : '#F8FAFC';
          return (
            <g key={`track-${globalIdx}`}>
              <rect
                x={coord.col}
                y={coord.row}
                width={1}
                height={1}
                fill={fill}
                stroke="#94A3B8"
                strokeWidth="0.045"
              />
              {isSafe && (
                <StarIcon
                  cx={coord.col + 0.5}
                  cy={coord.row + 0.5}
                  color={startColor ? '#FFFFFF' : '#475569'}
                />
              )}
            </g>
          );
        })}

        {/* Private 5-Tile Home Columns */}
        {(['RED', 'GREEN', 'YELLOW', 'BLUE'] as const).map((color) =>
          HOME_COLUMN_COORDS[color].map((coord, idx) => (
            <rect
              key={`hc-${color}-${idx}`}
              x={coord.col}
              y={coord.row}
              width={1}
              height={1}
              fill={COLOR_STYLES[color].fill}
              stroke="#FFFFFF"
              strokeWidth="0.05"
            />
          )),
        )}

        {/* Center Home Triangles */}
        <g>
          <polygon points="6,6 9,6 7.5,7.5" fill={COLOR_STYLES.GREEN.fill} stroke="#F8FAFC" strokeWidth="0.05" />
          <polygon points="9,6 9,9 7.5,7.5" fill={COLOR_STYLES.YELLOW.fill} stroke="#F8FAFC" strokeWidth="0.05" />
          <polygon points="6,9 9,9 7.5,7.5" fill={COLOR_STYLES.BLUE.fill} stroke="#F8FAFC" strokeWidth="0.05" />
          <polygon points="6,6 6,9 7.5,7.5" fill={COLOR_STYLES.RED.fill} stroke="#F8FAFC" strokeWidth="0.05" />
          <circle cx="7.5" cy="7.5" r="0.34" fill="#130D24" stroke="#F8FAFC" strokeWidth="0.08" />
          <path d="M7.5 7.22L7.62 7.45H7.45L7.56 7.78L7.36 7.52H7.52L7.42 7.22Z" fill="#EC4899" />
        </g>

        {/* Tokens */}
        {renderOrder.map(({ token, x, y, scale, badgeCount, badgeX, badgeY }) => {
          const style = COLOR_STYLES[token.color];
          const r = 0.34 * scale;
          return (
            <g
              key={token.key}
              className={token.dimmed ? 'opacity-50' : ''}
              style={{ transition: 'transform 90ms ease-out' }}
            >
              {/* Pulsing legal highlight ring */}
              {token.movable && (
                <circle
                  cx={x}
                  cy={y}
                  r={r + 0.19}
                  fill="none"
                  stroke="#8B5CF6"
                  strokeWidth="0.11"
                  className="animate-thunder-pulse"
                />
              )}

              {/* Pawn Shadow */}
              <ellipse cx={x} cy={y + r * 0.42} rx={r * 0.92} ry={r * 0.46} fill="rgba(15,23,42,0.28)" />

              {/* Pawn Body */}
              <circle
                cx={x}
                cy={y}
                r={r}
                fill={style.fill}
                stroke="#FFFFFF"
                strokeWidth="0.09"
              />
              <circle cx={x} cy={y} r={r * 0.68} fill={style.fill} stroke={style.border} strokeWidth="0.06" />
              <circle cx={x - r * 0.22} cy={y - r * 0.22} r={r * 0.19} fill="rgba(255,255,255,0.65)" />

              {/* Stacked count badge */}
              {badgeCount !== null && (
                <g pointerEvents="none">
                  <circle cx={badgeX} cy={badgeY} r="0.24" fill="#130D24" stroke="#F8FAFC" strokeWidth="0.05" />
                  <text
                    x={badgeX}
                    y={badgeY + 0.085}
                    textAnchor="middle"
                    fontSize="0.24"
                    fontWeight="800"
                    fill="#F8FAFC"
                  >
                    ×{badgeCount}
                  </text>
                </g>
              )}

              {/* Expanded invisible touch target (~44px equivalent on mobile) */}
              {token.movable && (
                <circle
                  cx={x}
                  cy={y}
                  r={0.85}
                  fill="transparent"
                  className="cursor-pointer"
                  role="button"
                  aria-label={`Move ${token.color} token ${token.tokenIndex + 1}`}
                  onClick={() => onMoveToken(token.tokenIndex)}
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
