import { computeRemainingMs, computeRemainingRatio, formatSeconds } from '../lib/timer';

const PIP_MAP: Readonly<Record<number, readonly [number, number][]>> = {
  1: [[50, 50]],
  2: [
    [28, 28],
    [72, 72],
  ],
  3: [
    [28, 28],
    [50, 50],
    [72, 72],
  ],
  4: [
    [28, 28],
    [72, 28],
    [28, 72],
    [72, 72],
  ],
  5: [
    [28, 28],
    [72, 28],
    [50, 50],
    [28, 72],
    [72, 72],
  ],
  6: [
    [28, 24],
    [72, 24],
    [28, 50],
    [72, 50],
    [28, 76],
    [72, 76],
  ],
};

interface DiceDockProps {
  value: number | null;
  canRoll: boolean;
  isRolling: boolean;
  phase: 'AWAITING_ROLL' | 'AWAITING_MOVE' | 'COMPLETED';
  isMyTurn: boolean;
  turnExpiresAtMs: number;
  turnDurationMs: number;
  serverOffsetMs: number;
  nowMs: number;
  onRoll: () => void;
}

export function DiceDock({
  value,
  canRoll,
  isRolling,
  phase,
  isMyTurn,
  turnExpiresAtMs,
  turnDurationMs,
  serverOffsetMs,
  nowMs,
  onRoll,
}: DiceDockProps) {
  const displayValue = value && value >= 1 && value <= 6 ? value : 6;
  const pips = PIP_MAP[displayValue] ?? PIP_MAP[6]!;
  const remainingMs = computeRemainingMs(turnExpiresAtMs, serverOffsetMs, nowMs);
  const ratio = computeRemainingRatio(remainingMs, turnDurationMs);

  const label = isRolling
    ? 'Rolling...'
    : canRoll
      ? 'TAP TO ROLL'
      : isMyTurn && phase === 'AWAITING_MOVE'
        ? 'TAP A GLOWING TOKEN'
        : 'OPPONENT TURN';

  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-[#2A1D4A] bg-[#130D24]/95 px-4 py-3">
      {/* 15s linear turn progress bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#2A1D4A]">
        <div
          className={`h-full transition-[width] duration-100 ${
            isMyTurn ? 'bg-gradient-to-r from-[#8B5CF6] to-[#EC4899]' : 'bg-[#3B82F6]/60'
          }`}
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </div>

      <div className="flex w-full items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className={`text-xs font-extrabold tracking-wide ${isMyTurn ? 'text-[#F0ABFC]' : 'text-[#A7A0BD]'}`}>
            {label}
          </div>
          <div className="tabular-nums mt-0.5 text-[11px] text-[#A7A0BD]">
            Turn timer: {formatSeconds(remainingMs)}s
          </div>
        </div>

        <button
          type="button"
          onClick={onRoll}
          disabled={!canRoll || isRolling}
          aria-label="Roll dice"
          className={`relative flex h-[72px] w-[72px] shrink-0 items-center justify-center rounded-2xl border-2 transition-transform active:scale-95 ${
            canRoll && !isRolling
              ? 'cursor-pointer border-[#EC4899] bg-gradient-to-br from-[#F8FAFC] to-[#E9D5FF] shadow-[0_0_24px_rgba(236,72,153,0.45)]'
              : 'cursor-not-allowed border-[#2A1D4A] bg-[#1E1633] opacity-75'
          } ${isRolling ? 'animate-dice-tumble' : ''}`}
        >
          <svg viewBox="0 0 100 100" className="h-12 w-12">
            {pips.map(([cx, cy], idx) => (
              <circle
                key={idx}
                cx={cx}
                cy={cy}
                r="9.5"
                fill={canRoll || isRolling ? (displayValue === 6 ? '#9333EA' : '#130D24') : '#A7A0BD'}
              />
            ))}
          </svg>
        </button>
      </div>
    </div>
  );
}
