import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { api, type LedgerEntryDto } from '../lib/api';
import { useAuthStore } from '../stores/useAuthStore';

export function WalletPage() {
  const walletBalance = useAuthStore((s) => s.walletBalance);
  const setWalletBalance = useAuthStore((s) => s.setWalletBalance);

  const [entries, setEntries] = useState<LedgerEntryDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [claiming, setClaiming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(
    async (cursor?: string) => {
      try {
        const res = await api.getLedger(cursor, 20);
        setWalletBalance(res.balance);
        setEntries((prev) => (cursor ? [...prev, ...res.entries] : res.entries));
        setNextCursor(res.nextCursor);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load wallet ledger');
      } finally {
        setLoading(false);
      }
    },
    [setWalletBalance],
  );

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const handleDailyBonus = async () => {
    setClaiming(true);
    setNotice(null);
    setError(null);
    try {
      const res = await api.claimDailyBonus();
      setWalletBalance(res.balance);
      setNotice(res.claimed ? '+100 daily virtual coins claimed!' : 'Daily bonus already claimed for today.');
      await loadPage();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not claim daily bonus');
    } finally {
      setClaiming(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-4 p-4">
        <header className="flex items-center justify-between">
          <h1 className="text-xl font-extrabold text-[#F8FAFC]">Coins & Ledger</h1>
          <span className="rounded-full border border-[#8B5CF6]/40 bg-[#1B1333] px-2.5 py-0.5 text-[10px] font-bold text-[#E879F9]">
            Virtual Only
          </span>
        </header>

        <div className="thunder-glow rounded-2xl border border-[#8B5CF6]/50 bg-gradient-to-br from-[#2E1065] via-[#130D24] to-[#4A044E] p-5">
          <div className="text-xs font-bold uppercase tracking-wider text-[#C4B5FD]">
            Available Balance
          </div>
          <div className="tabular-nums mt-1 text-4xl font-extrabold text-[#F8FAFC]">
            {walletBalance.toLocaleString('en-IN')}{' '}
            <span className="text-lg font-bold text-[#FACC15]">C</span>
          </div>
          <button
            type="button"
            disabled={claiming}
            onClick={() => void handleDailyBonus()}
            className="touch-target mt-4 w-full rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] py-3 text-sm font-extrabold text-white shadow-lg disabled:opacity-60"
          >
            {claiming ? 'Claiming...' : 'Claim Daily Bonus (+100 Coins)'}
          </button>
          {notice && <p className="mt-2.5 text-center text-xs font-semibold text-emerald-300">{notice}</p>}
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}

        <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <h2 className="mb-3 text-xs font-extrabold uppercase tracking-wider text-[#C4B5FD]">
            Immutable Transaction History
          </h2>

          {loading ? (
            <div className="py-6 text-center text-xs text-[#A7A0BD]">Loading ledger...</div>
          ) : entries.length === 0 ? (
            <div className="py-6 text-center text-xs text-[#A7A0BD]">No transactions yet.</div>
          ) : (
            <div className="space-y-2">
              {entries.map((entry) => {
                const isCredit = entry.direction === 'CREDIT';
                return (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between rounded-xl border border-[#2A1D4A] bg-[#090612]/70 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#F8FAFC]">
                        {entry.entryType.replaceAll('_', ' ')}
                      </div>
                      <div className="tabular-nums mt-0.5 text-[10px] text-[#A7A0BD]">
                        {new Date(entry.createdAt).toLocaleString()} • Bal: {entry.balanceAfter}
                      </div>
                    </div>
                    <div
                      className={`tabular-nums text-sm font-extrabold ${
                        isCredit ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {isCredit ? '+' : '-'}
                      {entry.amount}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {nextCursor && (
            <button
              type="button"
              onClick={() => void loadPage(nextCursor)}
              className="touch-target mt-3 w-full rounded-xl border border-[#2A1D4A] bg-[#1B1333] py-2.5 text-xs font-bold text-[#F8FAFC]"
            >
              Load more
            </button>
          )}
        </div>
      </div>
    </AppShell>
  );
}
