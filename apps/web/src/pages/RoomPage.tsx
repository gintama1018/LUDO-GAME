import { ROUTES, routeTo, type PrivateRoomSnapshot } from '@ludo/shared';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { Avatar } from '../components/Avatar';
import { useAuthStore } from '../stores/useAuthStore';
import { useSocketStore } from '../stores/useSocketStore';

export function RoomPage() {
  const { code = '' } = useParams<{ code: string }>();
  const roomCode = code.toUpperCase();
  const navigate = useNavigate();

  const user = useAuthStore((s) => s.user);
  const socketToken = useAuthStore((s) => s.socketToken);
  const setActiveMatchId = useAuthStore((s) => s.setActiveMatchId);
  const connect = useSocketStore((s) => s.connect);

  const [room, setRoom] = useState<PrivateRoomSnapshot | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!socketToken || !roomCode) return;
    const socket = connect(socketToken);

    const onUpdated = (snapshot: PrivateRoomSnapshot) => {
      if (snapshot.roomCode === roomCode) setRoom(snapshot);
    };
    const onMatched = ({ matchId }: { matchId: string }) => {
      setActiveMatchId(matchId);
      navigate(routeTo.match(matchId), { replace: true });
    };

    const join = () => {
      socket.emit('room:join', { roomCode }, (res) => {
        if (res.ok) {
          setRoom(res.room);
          setError(null);
        } else {
          setError(res.message ?? res.error);
        }
      });
    };

    socket.on('room:updated', onUpdated);
    socket.on('queue:matched', onMatched);
    if (socket.connected) join();
    else socket.once('connect', join);

    return () => {
      socket.off('room:updated', onUpdated);
      socket.off('queue:matched', onMatched);
      socket.off('connect', join);
    };
  }, [socketToken, roomCode, connect, navigate, setActiveMatchId]);

  const shareUrl = `${window.location.origin}${routeTo.room(roomCode)}`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(
    `Join my Ludo Thunder match! Code: ${roomCode} ${shareUrl}`,
  )}`;

  const isHost = room !== null && user?.id === room.hostId;
  const canStart = isHost && (room?.players.length ?? 0) >= 2;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleStart = () => {
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('room:start', { roomCode }, (res) => {
      if (!res.ok) setError(res.message ?? res.error);
    });
  };

  const handleLeave = () => {
    const socket = useSocketStore.getState().socket;
    if (socket?.connected) {
      socket.emit('room:leave', { roomCode }, () => {});
    }
    navigate(ROUTES.HOME, { replace: true });
  };

  return (
    <AppShell>
      <div className="space-y-4 p-4">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={handleLeave}
            className="touch-target rounded-xl border border-[#2A1D4A] bg-[#130D24] px-3 text-xs font-bold text-[#F8FAFC]"
          >
            ← Leave
          </button>
          <span className="text-xs font-bold uppercase tracking-wider text-[#C4B5FD]">
            Private Room
          </span>
          <span className="w-16" />
        </div>

        {/* Code Card */}
        <div className="thunder-glow rounded-2xl border border-[#8B5CF6]/50 bg-[#130D24] p-5 text-center">
          <div className="text-[11px] font-bold uppercase tracking-widest text-[#A7A0BD]">
            Room Code
          </div>
          <div className="tabular-nums mt-1 text-4xl font-extrabold tracking-[0.22em] text-[#F8FAFC]">
            {roomCode}
          </div>
          {room && (
            <div className="mt-2 text-xs text-[#C4B5FD]">
              {room.maxPlayers} Players • {room.entryFee === 0 ? 'Friendly Free' : `${room.entryFee} Coins`}
            </div>
          )}

          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="touch-target rounded-xl border border-[#2A1D4A] bg-[#1B1333] px-3 py-2.5 text-xs font-bold text-[#F8FAFC]"
            >
              {copied ? 'Copied!' : 'Copy Link'}
            </button>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noreferrer"
              className="touch-target flex items-center justify-center rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-extrabold text-white"
            >
              Share WhatsApp
            </a>
          </div>
        </div>

        {/* Seat Roster */}
        <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <div className="mb-3 flex items-center justify-between text-xs font-bold">
            <span className="text-[#C4B5FD]">
              Seats ({room?.players.length ?? 0}/{room?.maxPlayers ?? 2})
            </span>
            <span className="text-[#A7A0BD]">Expires in 15m</span>
          </div>

          <div className="space-y-2">
            {Array.from({ length: room?.maxPlayers ?? 2 }, (_, idx) => {
              const player = room?.players[idx];
              return (
                <div
                  key={idx}
                  className={`flex items-center justify-between rounded-xl border px-3 py-2.5 ${
                    player
                      ? 'border-emerald-500/40 bg-emerald-950/20'
                      : 'border-dashed border-[#2A1D4A] bg-[#090612]/60'
                  }`}
                >
                  {player ? (
                    <>
                      <div className="flex items-center gap-2.5">
                        <Avatar avatarId={player.avatarId} size={32} />
                        <div>
                          <div className="text-sm font-bold text-[#F8FAFC]">{player.displayName}</div>
                          <div className="text-[10px] font-semibold text-emerald-400">
                            {player.userId === room?.hostId ? 'HOST • READY' : 'READY'}
                          </div>
                        </div>
                      </div>
                      <span className="text-[10px] font-bold text-[#A7A0BD]">
                        Seat {player.seatIndex + 1}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-[#A7A0BD]">Waiting for friend...</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}

        {isHost ? (
          <button
            type="button"
            disabled={!canStart}
            onClick={handleStart}
            className="touch-target w-full rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] py-3.5 text-sm font-extrabold text-white shadow-lg disabled:opacity-45"
          >
            {canStart ? 'Start Match →' : 'Waiting for at least 2 players'}
          </button>
        ) : (
          <div className="rounded-xl border border-[#2A1D4A] bg-[#130D24] py-3 text-center text-xs font-semibold text-[#A7A0BD]">
            Waiting for host to start the match...
          </div>
        )}
      </div>
    </AppShell>
  );
}
