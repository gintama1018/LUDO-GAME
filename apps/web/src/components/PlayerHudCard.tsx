import type { Color, PlayerState } from '@ludo/engine';
import { THEME_TOKENS } from '@ludo/shared';
import { computeRemainingMs, computeRemainingRatio, formatSeconds } from '../lib/timer';
import { Avatar } from './Avatar';

const COLOR_HEX: Readonly<Record<Color, string>> = {
  RED: THEME_TOKENS.colors.red,
  GREEN: THEME_TOKENS.colors.green,
  YELLOW: THEME_TOKENS.colors.yellow,
  BLUE: THEME_TOKENS.colors.blue,
};

interface PlayerHudCardProps {
  player: PlayerState | undefined;
  isActive: boolean;
  isSelf: boolean;
  turnExpiresAtMs: number;
  turnDurationMs: number;
  serverOffsetMs: number;
  nowMs: number;
  align?: 'left' | 'right';
}

export function PlayerHudCard({
  player,
  isActive,
  isSelf,
  turnExpiresAtMs,
  turnDurationMs,
  serverOffsetMs,
  nowMs,
  align = 'left',
}: PlayerHudCardProps) {
  if (!player) {
    return <div className="h-14 flex-1" />;
  }

  const remainingMs = isActive ? computeRemainingMs(turnExpiresAtMs, serverOffsetMs, nowMs) : 0;
  const ratio = isActive ? computeRemainingRatio(remainingMs, turnDurationMs) : 0;
  const ringRadius = 19;
  const circumference = 2 * Math.PI * ringRadius;
  const dashOffset = circumference * (1 - ratio);
  const accent = COLOR_HEX[player.color];
  const isUrgent = isActive && remainingMs <= 5_000;

  return (
    <div
      className={`flex flex-1 items-center gap-2 rounded-xl border px-2.5 py-2 transition-all ${
        align === 'right' ? 'flex-row-reverse text-right' : ''
      } ${
        player.forfeited
          ? 'border-[#2A1D4A]/60 bg-[#130D24]/40 opacity-50'
          : isActive
            ? 'border-[#8B5CF6] bg-[#1B1333] shadow-[0_0_16px_rgba(139,92,246,0.35)]'
            : 'border-[#2A1D4A] bg-[#130D24]/90'
      }`}
    >
      <div className="relative h-11 w-11 shrink-0">
        <svg viewBox="0 0 44 44" className="absolute inset-0 -rotate-90">
          <circle cx="22" cy="22" r={ringRadius} fill="none" stroke="#2A1D4A" strokeWidth="3" />
          {isActive && (
            <circle
              cx="22"
              cy="22"
              r={ringRadius}
              fill="none"
              stroke={isUrgent ? '#EC4899' : '#8B5CF6'}
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          )}
        </svg>
        <div className="absolute inset-[5px]">
          <Avatar avatarId={player.avatarId} size={34} isBot={player.isBot} />
        </div>
        {/* Online/offline indicator dot */}
        <span
          title={player.connected ? 'Online' : 'Offline'}
          className={`absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border border-[#090612] ${
            player.forfeited ? 'bg-rose-500' : player.connected ? 'bg-emerald-400' : 'bg-slate-400'
          }`}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className={`flex items-center gap-1.5 ${align === 'right' ? 'justify-end' : ''}`}>
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/60"
            style={{ backgroundColor: accent }}
          />
          <span className="truncate text-xs font-bold text-[#F8FAFC]">
            {player.displayName}
            {isSelf ? ' (You)' : ''}
          </span>
        </div>

        <div className={`mt-1 flex items-center gap-1.5 ${align === 'right' ? 'justify-end' : ''}`}>
          {/* 3 missed-turn strike dots */}
          <div className="flex gap-1" aria-label={`Missed turns: ${player.missedTurns} of 3`}>
            {[0, 1, 2].map((idx) => (
              <span
                key={idx}
                className={`h-1.5 w-1.5 rounded-full ${
                  idx < player.missedTurns ? 'bg-[#EC4899]' : 'bg-[#2A1D4A]'
                }`}
              />
            ))}
          </div>
          {player.forfeited ? (
            <span className="text-[10px] font-bold uppercase text-rose-400">Out</span>
          ) : isActive ? (
            <span
              className={`tabular-nums text-[10px] font-bold ${
                isUrgent ? 'text-[#EC4899]' : 'text-[#C4B5FD]'
              }`}
            >
              {formatSeconds(remainingMs)}s
            </span>
          ) : player.isBot ? (
            <span className="text-[10px] font-semibold text-[#3B82F6]">BOT</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
