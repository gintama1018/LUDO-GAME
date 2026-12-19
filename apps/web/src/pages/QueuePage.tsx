import { GAME_CONFIG, ROUTES, routeTo } from '@ludo/shared';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { prefetchMatchPage } from '../lib/prefetch';
import { useAuthStore } from '../stores/useAuthStore';
import { useSocketStore } from '../stores/useSocketStore';

export function QueuePage() {
  const { mode = 'QUICK_2P' } = useParams<{ mode: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const quickMode = mode === 'QUICK_4P' ? 'QUICK_4P' : 'QUICK_2P';
  const tier = Number(searchParams.get('tier') ?? '0');

  const socketToken = useAuthStore((s) => s.socketToken);
  const setActiveMatchId = useAuthStore((s) => s.setActiveMatchId);
  const connect = useSocketStore((s) => s.connect);

  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    prefetchMatchPage();
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!socketToken) return;
    const socket = connect(socketToken);

    const onMatched = ({ matchId }: { matchId: string }) => {
      setActiveMatchId(matchId);
      navigate(routeTo.match(matchId), { replace: true });
    };

    const joinQueue = () => {
      socket.emit('queue:join', { mode: quickMode, tier }, (res) => {
        if (!res.ok) {
          setError(res.message ?? res.error);
        }
      });
    };

    socket.on('queue:matched', onMatched);
    if (socket.connected) {
      joinQueue();
    } else {
      socket.once('connect', joinQueue);
    }

    return () => {
      socket.off('queue:matched', onMatched);
      socket.off('connect', joinQueue);
    };
  }, [socketToken, quickMode, tier, connect, navigate, setActiveMatchId]);

  const handleCancel = () => {
    const socket = useSocketStore.getState().socket;
    if (socket?.connected) {
      socket.emit('queue:leave', {}, () => {});
    }
    navigate(ROUTES.HOME, { replace: true });
  };

  const botFallbackSec = Math.round(GAME_CONFIG.QUICK_MATCH_BOT_FALLBACK_MS / 1000);

  return (
    <AppShell hideNav>
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        {/* Neon-lightning radar */}
        <div className="relative flex h-44 w-44 items-center justify-center">
          <span className="animate-radar-ping absolute inset-4 rounded-full border-2 border-[#8B5CF6]/70" />
          <span
            className="animate-radar-ping absolute inset-4 rounded-full border-2 border-[#EC4899]/60"
            style={{ animationDelay: '0.6s' }}
          />
          <div className="thunder-glow relative flex h-24 w-24 items-center justify-center rounded-full border-2 border-[#8B5CF6] bg-[#130D24]">
            <svg width="42" height="42" viewBox="0 0 24 24" fill="none">
              <path
                d="M13 2L4 14h7l-1 8 10-12h-7l0-8Z"
                fill="url(#q-bolt)"
                stroke="#F0ABFC"
                strokeWidth="1"
              />
              <defs>
                <linearGradient id="q-bolt" x1="4" y1="2" x2="20" y2="22">
                  <stop offset="0%" stopColor="#8B5CF6" />
                  <stop offset="100%" stopColor="#EC4899" />
                </linearGradient>
              </defs>
            </svg>
          </div>
        </div>

        <h1 className="mt-6 text-xl font-extrabold text-[#F8FAFC]">
          Finding {quickMode === 'QUICK_4P' ? '4-Player' : '2-Player'} Match...
        </h1>
        <p className="mt-1.5 text-xs text-[#C4B5FD]">
          {tier === 0 ? 'Friendly Free Match' : `Entry: ${tier} Virtual Coins`}
        </p>

        <div className="tabular-nums mt-5 rounded-full border border-[#2A1D4A] bg-[#130D24] px-4 py-1.5 text-sm font-bold text-[#F8FAFC]">
          Elapsed: {elapsedSec}s
        </div>
        <p className="mt-2 max-w-[260px] text-[11px] text-[#A7A0BD]">
          {elapsedSec < botFallbackSec
            ? `Smart bot fills empty seats after ${botFallbackSec}s so you never wait.`
            : 'Filling remaining seat with a bot — starting momentarily!'}
        </p>

        {error && (
          <div role="alert" className="mt-4 rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleCancel}
          className="touch-target mt-8 rounded-xl border border-[#2A1D4A] bg-[#130D24] px-8 py-3 text-sm font-bold text-[#F8FAFC] hover:border-[#EC4899]"
        >
          Cancel
        </button>
      </div>
    </AppShell>
  );
}
