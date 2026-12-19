import { ROUTES, routeTo, type PlayerState, type TokenIndex } from '@ludo/shared';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { DiceDock } from '../components/DiceDock';
import { LudoBoard } from '../components/LudoBoard';
import { PlayerHudCard } from '../components/PlayerHudCard';
import { useAuthStore } from '../stores/useAuthStore';
import { useMatchStore } from '../stores/useMatchStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useSocketStore } from '../stores/useSocketStore';

export function MatchPage() {
  const { id: matchId = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const user = useAuthStore((s) => s.user);
  const socketToken = useAuthStore((s) => s.socketToken);
  const connect = useSocketStore((s) => s.connect);
  const socketConnected = useSocketStore((s) => s.connected);

  const soundEnabled = useSettingsStore((s) => s.soundEnabled);
  const vibrationEnabled = useSettingsStore((s) => s.vibrationEnabled);
  const toggleSound = useSettingsStore((s) => s.toggleSound);
  const toggleVibration = useSettingsStore((s) => s.toggleVibration);

  const matchState = useMatchStore((s) => s.matchState);
  const serverOffsetMs = useMatchStore((s) => s.serverOffsetMs);
  const isRolling = useMatchStore((s) => s.isRolling);
  const lastDice = useMatchStore((s) => s.lastDice);
  const autoPlayNotice = useMatchStore((s) => s.autoPlayNotice);
  const matchEnded = useMatchStore((s) => s.matchEnded);
  const hopOverride = useMatchStore((s) => s.hopOverride);
  const errorMessage = useMatchStore((s) => s.errorMessage);
  const reconnectingBanner = useMatchStore((s) => s.reconnectingBanner);
  const bindSocketEvents = useMatchStore((s) => s.bindSocketEvents);
  const syncMatch = useMatchStore((s) => s.syncMatch);
  const rollDice = useMatchStore((s) => s.rollDice);
  const moveToken = useMatchStore((s) => s.moveToken);
  const forfeitMatch = useMatchStore((s) => s.forfeitMatch);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showLeaveModal, setShowLeaveModal] = useState(false);

  // Smooth countdown ring refresh.
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 120);
    return () => clearInterval(id);
  }, []);

  // Connect socket, bind match events, sync immediately, and re-sync on visibilitychange.
  useEffect(() => {
    if (!socketToken || !matchId) return;
    const socket = connect(socketToken);
    const unbind = bindSocketEvents(socket, matchId);

    if (socket.connected) {
      void syncMatch(socket, matchId);
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && socket.connected) {
        void syncMatch(socket, matchId);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      unbind();
    };
  }, [socketToken, matchId, connect, bindSocketEvents, syncMatch]);

  // Navigate to result screen when match completes.
  useEffect(() => {
    if (matchEnded && matchEnded.matchId === matchId) {
      const t = setTimeout(() => {
        navigate(routeTo.matchResult(matchId), { replace: true });
      }, 650);
      return () => clearTimeout(t);
    }
  }, [matchEnded, matchId, navigate]);

  const myPlayer = matchState?.players.find((p) => p.userId === user?.id);
  const mySeat = myPlayer?.seatIndex ?? null;
  const isMyTurn = matchState !== null && mySeat !== null && matchState.activeSeat === mySeat;
  const canRoll = isMyTurn && matchState.phase === 'AWAITING_ROLL';

  const seatPlayer = (seat: number): PlayerState | undefined =>
    matchState?.players.find((p) => p.seatIndex === seat);

  const handleRoll = () => {
    const socket = useSocketStore.getState().socket;
    if (socket && canRoll) void rollDice(socket);
  };

  const handleMove = (tokenIndex: TokenIndex) => {
    const socket = useSocketStore.getState().socket;
    if (socket) void moveToken(socket, tokenIndex);
  };

  const handleForfeitConfirm = async () => {
    const socket = useSocketStore.getState().socket;
    if (socket) await forfeitMatch(socket);
    setShowLeaveModal(false);
    navigate(ROUTES.HOME, { replace: true });
  };

  return (
    <AppShell hideNav>
      <div className="flex min-h-dvh flex-col justify-between gap-2 px-2 pb-3 pt-2">
        {/* Non-blocking Reconnecting Top Pill */}
        {(reconnectingBanner || !socketConnected) && matchState && (
          <div
            role="status"
            className="mx-auto flex items-center gap-2 rounded-full border border-amber-400/60 bg-amber-500/20 px-4 py-1 text-xs font-bold text-amber-200"
          >
            <span className="h-2 w-2 animate-ping rounded-full bg-amber-400" />
            Reconnecting...
          </div>
        )}

        {/* Slim Header */}
        <header className="flex h-11 items-center justify-between px-1">
          <button
            type="button"
            onClick={() => setShowLeaveModal(true)}
            className="touch-target rounded-xl border border-[#2A1D4A] bg-[#130D24] px-3 text-xs font-bold text-[#F8FAFC]"
          >
            ← Leave
          </button>
          <span className="tabular-nums text-xs font-bold text-[#C4B5FD]">
            #{matchId.slice(0, 6).toUpperCase()}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleSound}
              aria-label={soundEnabled ? 'Mute sound' : 'Unmute sound'}
              className={`touch-target flex h-9 w-9 items-center justify-center rounded-xl border text-xs font-bold ${
                soundEnabled ? 'border-[#8B5CF6]/50 bg-[#1B1333] text-[#F8FAFC]' : 'border-[#2A1D4A] bg-[#090612] text-[#A7A0BD]'
              }`}
            >
              {soundEnabled ? 'SFX' : 'OFF'}
            </button>
            <button
              type="button"
              onClick={toggleVibration}
              aria-label={vibrationEnabled ? 'Disable vibration' : 'Enable vibration'}
              className={`touch-target flex h-9 w-9 items-center justify-center rounded-xl border text-xs font-bold ${
                vibrationEnabled ? 'border-[#8B5CF6]/50 bg-[#1B1333] text-[#F8FAFC]' : 'border-[#2A1D4A] bg-[#090612] text-[#A7A0BD]'
              }`}
            >
              {vibrationEnabled ? 'VIB' : 'NO'}
            </button>
          </div>
        </header>

        {!matchState ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-[#A7A0BD]">
            <div>Syncing live board...</div>
            {errorMessage && <div className="text-xs text-rose-300">{errorMessage}</div>}
          </div>
        ) : (
          <>
            {/* Top Corner Player HUDs: RED (0) | GREEN (1) */}
            <div className="flex gap-2">
              <PlayerHudCard
                player={seatPlayer(0)}
                isActive={matchState.activeSeat === 0}
                isSelf={mySeat === 0}
                turnExpiresAtMs={matchState.turnExpiresAtMs}
                turnDurationMs={matchState.turnDurationMs}
                serverOffsetMs={serverOffsetMs}
                nowMs={nowMs}
                align="left"
              />
              <PlayerHudCard
                player={seatPlayer(1)}
                isActive={matchState.activeSeat === 1}
                isSelf={mySeat === 1}
                turnExpiresAtMs={matchState.turnExpiresAtMs}
                turnDurationMs={matchState.turnDurationMs}
                serverOffsetMs={serverOffsetMs}
                nowMs={nowMs}
                align="right"
              />
            </div>

            {/* Toast notice (auto-play / triple-6 / no moves) */}
            {autoPlayNotice && (
              <div className="mx-auto rounded-full border border-[#8B5CF6]/50 bg-[#1B1333] px-3.5 py-1 text-[11px] font-bold text-[#F0ABFC]">
                {autoPlayNotice}
              </div>
            )}

            {/* 15x15 SVG Ludo Board */}
            <LudoBoard
              matchState={matchState}
              mySeat={mySeat}
              hopOverride={hopOverride}
              onMoveToken={handleMove}
            />

            {/* Bottom Corner Player HUDs: BLUE (3) | YELLOW (2) */}
            <div className="flex gap-2">
              <PlayerHudCard
                player={seatPlayer(3)}
                isActive={matchState.activeSeat === 3}
                isSelf={mySeat === 3}
                turnExpiresAtMs={matchState.turnExpiresAtMs}
                turnDurationMs={matchState.turnDurationMs}
                serverOffsetMs={serverOffsetMs}
                nowMs={nowMs}
                align="left"
              />
              <PlayerHudCard
                player={seatPlayer(2)}
                isActive={matchState.activeSeat === 2}
                isSelf={mySeat === 2}
                turnExpiresAtMs={matchState.turnExpiresAtMs}
                turnDurationMs={matchState.turnDurationMs}
                serverOffsetMs={serverOffsetMs}
                nowMs={nowMs}
                align="right"
              />
            </div>

            {/* Dedicated Thumb-Zone Dice Dock */}
            <DiceDock
              value={matchState.currentDice ?? lastDice}
              canRoll={canRoll}
              isRolling={isRolling}
              phase={matchState.phase}
              isMyTurn={isMyTurn}
              turnExpiresAtMs={matchState.turnExpiresAtMs}
              turnDurationMs={matchState.turnDurationMs}
              serverOffsetMs={serverOffsetMs}
              nowMs={nowMs}
              onRoll={handleRoll}
            />

            {errorMessage && (
              <div className="text-center text-xs font-semibold text-rose-300">{errorMessage}</div>
            )}
          </>
        )}
      </div>

      {/* Leave Match Confirmation Modal */}
      {showLeaveModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-40 flex items-center justify-center bg-[#090612]/80 p-5"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[#8B5CF6]/50 bg-[#130D24] p-5 text-center">
            <h2 className="text-base font-extrabold text-[#F8FAFC]">Leave Active Match?</h2>
            <p className="mt-2 text-xs text-[#A7A0BD]">
              Leaving will forfeit this match and its entry coins.
            </p>
            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={() => setShowLeaveModal(false)}
                className="touch-target flex-1 rounded-xl border border-[#2A1D4A] bg-[#1B1333] text-sm font-bold text-[#F8FAFC]"
              >
                Stay
              </button>
              <button
                type="button"
                onClick={() => void handleForfeitConfirm()}
                className="touch-target flex-1 rounded-xl bg-rose-600 text-sm font-extrabold text-white"
              >
                Forfeit
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
