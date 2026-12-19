import { ROUTES, routeTo } from '@ludo/shared';
import { useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { useAuthStore } from '../stores/useAuthStore';
import { useMatchStore } from '../stores/useMatchStore';
import { useSettingsStore } from '../stores/useSettingsStore';

export function ResultPage() {
  const { id: matchId = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const user = useAuthStore((s) => s.user);
  const matchEnded = useMatchStore((s) => s.matchEnded);
  const matchState = useMatchStore((s) => s.matchState);
  const resetMatch = useMatchStore((s) => s.reset);
  const lastQuickMode = useSettingsStore((s) => s.lastQuickMode);
  const lastQuickTier = useSettingsStore((s) => s.lastQuickTier);

  const summary = matchEnded && matchEnded.matchId === matchId ? matchEnded : null;
  const myRanking = summary?.rankings.find((r) => r.userId === user?.id);
  const iWon = myRanking?.rank === 1;
  const replayMode =
    matchState?.mode === 'QUICK_4P'
      ? 'QUICK_4P'
      : matchState?.mode === 'QUICK_2P'
        ? 'QUICK_2P'
        : lastQuickMode;

  const handleGoHome = () => {
    resetMatch();
    navigate(ROUTES.HOME, { replace: true });
  };

  const handlePlayAgain = () => {
    resetMatch();
    navigate(`${routeTo.queue(replayMode)}?tier=${lastQuickTier}`, { replace: true });
  };

  return (
    <AppShell>
      <div className="space-y-4 p-4">
        <div className="thunder-glow rounded-2xl border border-[#8B5CF6]/60 bg-gradient-to-br from-[#2E1065] via-[#130D24] to-[#4A044E] p-6 text-center">
          <div className="text-xs font-extrabold uppercase tracking-widest text-[#F0ABFC]">
            Match Complete
          </div>
          <h1 className="mt-2 text-3xl font-extrabold text-[#F8FAFC]">
            {summary ? (iWon ? 'VICTORY!' : `Rank #${myRanking?.rank ?? '-'}`) : 'Results Saved'}
          </h1>
          {summary && (
            <div className="tabular-nums mt-3 inline-flex items-center gap-2 rounded-full border border-[#8B5CF6]/50 bg-[#090612]/60 px-4 py-1.5 text-sm font-bold text-[#FDE047]">
              <span>Wallet: {summary.newWalletBalance.toLocaleString('en-IN')} C</span>
              {myRanking && myRanking.payout > 0 && (
                <span className="text-emerald-400">(+{myRanking.payout})</span>
              )}
            </div>
          )}
        </div>

        {summary && (
          <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
            <h2 className="mb-3 text-xs font-extrabold uppercase tracking-wider text-[#C4B5FD]">
              Final Standings & Stats
            </h2>
            <div className="space-y-2">
              {summary.rankings.map((entry) => (
                <div
                  key={entry.seat}
                  className={`flex items-center justify-between rounded-xl border px-3 py-2.5 ${
                    entry.rank === 1
                      ? 'border-amber-400/50 bg-amber-950/20'
                      : 'border-[#2A1D4A] bg-[#090612]/60'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="tabular-nums text-sm font-extrabold text-[#F8FAFC]">
                        #{entry.rank}
                      </span>
                      <span className="truncate text-sm font-bold text-[#F8FAFC]">
                        {entry.displayName}
                      </span>
                      {entry.isBot && (
                        <span className="rounded bg-[#3B82F6]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#93C5FD]">
                          BOT
                        </span>
                      )}
                      {entry.forfeited && (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-300">
                          FORFEIT
                        </span>
                      )}
                    </div>
                    <div className="tabular-nums mt-0.5 text-[11px] text-[#A7A0BD]">
                      Captures: {entry.capturesMade} • Sixes: {entry.sixesRolled}
                    </div>
                  </div>
                  <div className="tabular-nums text-right text-sm font-extrabold text-emerald-400">
                    {entry.payout > 0 ? `+${entry.payout} C` : '0 C'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={handleGoHome}
            className="touch-target rounded-xl border border-[#2A1D4A] bg-[#130D24] py-3 text-sm font-bold text-[#F8FAFC]"
          >
            Home Lobby
          </button>
          <button
            type="button"
            onClick={handlePlayAgain}
            className="touch-target rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] py-3 text-sm font-extrabold text-white"
          >
            Play Again →
          </button>
        </div>
      </div>
    </AppShell>
  );
}
