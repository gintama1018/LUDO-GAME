import { ROUTES, routeTo } from '@ludo/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { Avatar } from '../components/Avatar';
import { BrandLogo } from '../components/BrandLogo';
import { api } from '../lib/api';
import { prefetchMatchPage } from '../lib/prefetch';
import { useAuthStore } from '../stores/useAuthStore';
import { useSettingsStore, type QuickMatchModePref, type QuickMatchTierPref } from '../stores/useSettingsStore';

const TIERS: readonly QuickMatchTierPref[] = [0, 100, 500];

export function HomePage() {
  const user = useAuthStore((s) => s.user);
  const walletBalance = useAuthStore((s) => s.walletBalance);
  const activeMatchId = useAuthStore((s) => s.activeMatchId);
  const lastQuickMode = useSettingsStore((s) => s.lastQuickMode);
  const lastQuickTier = useSettingsStore((s) => s.lastQuickTier);
  const setLastQuickSelection = useSettingsStore((s) => s.setLastQuickSelection);
  const navigate = useNavigate();

  const [tier, setTier] = useState<QuickMatchTierPref>(lastQuickTier);
  const [joinCode, setJoinCode] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [roomMaxPlayers, setRoomMaxPlayers] = useState<2 | 4>(2);
  const [roomEntryFee, setRoomEntryFee] = useState<QuickMatchTierPref>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    prefetchMatchPage();
  }, []);

  const launchQuickMatch = (mode: QuickMatchModePref, selectedTier: QuickMatchTierPref) => {
    setLastQuickSelection(mode, selectedTier);
    navigate(`${routeTo.queue(mode)}?tier=${selectedTier}`);
  };

  const handleCreateRoom = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createRoom({ maxPlayers: roomMaxPlayers, entryFee: roomEntryFee });
      setShowCreateModal(false);
      navigate(routeTo.room(res.roomCode));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create room');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = (e: FormEvent) => {
    e.preventDefault();
    const clean = joinCode.trim().toUpperCase();
    if (clean.length !== 6) {
      setError('Enter a valid 6-character room code.');
      return;
    }
    setError(null);
    navigate(routeTo.room(clean));
  };

  return (
    <AppShell>
      {/* Sticky Top Bar */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-[#2A1D4A] bg-[#0D081C]/90 px-4 backdrop-blur-md">
        <Link to={ROUTES.PROFILE} className="flex min-w-0 items-center gap-2.5">
          <Avatar avatarId={user?.avatarId ?? 1} size={34} />
          <div className="min-w-0">
            <div className="truncate text-sm font-bold text-[#F8FAFC]">{user?.displayName}</div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8B5CF6]">
              Ludo Thunder
            </div>
          </div>
        </Link>

        <Link
          to={ROUTES.WALLET}
          className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#8B5CF6]/50 bg-[#1B1333] px-3 py-1.5 text-sm font-extrabold text-[#F8FAFC]"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-gradient-to-br from-[#FACC15] to-[#EA580C] text-[10px] font-black text-[#090612]">
            C
          </span>
          <span className="tabular-nums">{walletBalance.toLocaleString('en-IN')}</span>
          <span className="text-[#EC4899]">+</span>
        </Link>
      </header>

      <div className="space-y-4 p-4">
        {/* Live Match Rejoin Banner */}
        {activeMatchId && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#EC4899]/60 bg-gradient-to-r from-[#3B0764]/80 to-[#831843]/70 p-3.5 shadow-lg">
            <div>
              <div className="text-xs font-extrabold uppercase tracking-wide text-[#F0ABFC]">
                Live Match in Progress
              </div>
              <div className="text-xs text-[#F8FAFC]/80">Jump right back into your seat!</div>
            </div>
            <button
              type="button"
              onClick={() => navigate(routeTo.match(activeMatchId))}
              className="touch-target shrink-0 rounded-xl bg-[#F8FAFC] px-4 py-2 text-xs font-extrabold text-[#090612]"
            >
              REJOIN
            </button>
          </div>
        )}

        {/* Compact Brand Hero */}
        <div className="flex items-center justify-between rounded-2xl border border-[#2A1D4A] bg-[#130D24]/80 px-4 py-3">
          <div>
            <h1 className="text-lg font-extrabold text-[#F8FAFC]">Pick Your Arena</h1>
            <p className="text-xs text-[#A7A0BD]">Free-to-play virtual coins • Instant matchmaking</p>
          </div>
          <BrandLogo size="sm" />
        </div>

        {/* 1-Tap Quick Play Hero CTA (persists last mode & tier) */}
        <button
          type="button"
          onClick={() => launchQuickMatch(lastQuickMode, lastQuickTier)}
          className="thunder-glow flex w-full items-center justify-between rounded-2xl bg-gradient-to-r from-[#8B5CF6] via-[#A855F7] to-[#EC4899] px-5 py-4 text-left text-white shadow-lg transition hover:brightness-110 active:scale-[0.99]"
        >
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-widest text-white/85">
              1-Tap Quick Play
            </div>
            <div className="mt-0.5 text-lg font-extrabold">
              {lastQuickMode === 'QUICK_4P' ? '4-Player Battle' : '2-Player 1v1'} •{' '}
              {lastQuickTier === 0 ? 'Free' : `${lastQuickTier} C`}
            </div>
          </div>
          <span className="touch-target inline-flex items-center rounded-xl bg-white px-4 text-xs font-extrabold text-[#090612]">
            PLAY →
          </span>
        </button>

        {/* Tier Selector */}
        <div className="flex items-center gap-2 rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-2">
          <span className="pl-2 text-[11px] font-bold uppercase tracking-wider text-[#A7A0BD]">
            Entry
          </span>
          <div className="flex flex-1 gap-1.5">
            {TIERS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setTier(t);
                  setLastQuickSelection(lastQuickMode, t);
                }}
                className={`touch-target tabular-nums flex-1 rounded-xl text-xs font-extrabold transition ${
                  tier === t
                    ? 'bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] text-white shadow'
                    : 'bg-[#090612] text-[#A7A0BD] hover:text-[#F8FAFC]'
                }`}
              >
                {t === 0 ? 'Free' : `${t} C`}
              </button>
            ))}
          </div>
        </div>

        {/* 2P Quick Match */}
        <button
          type="button"
          onClick={() => launchQuickMatch('QUICK_2P', tier)}
          className="thunder-glow flex w-full items-center justify-between rounded-2xl border border-[#8B5CF6]/60 bg-gradient-to-br from-[#2E1065] via-[#1B1333] to-[#4A044E] p-5 text-left transition hover:brightness-110 active:scale-[0.99]"
        >
          <div>
            <span className="rounded-full bg-[#EC4899]/20 px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#F0ABFC]">
              Fast 1v1
            </span>
            <div className="mt-2 text-lg font-extrabold text-[#F8FAFC]">2-Player Quick Match</div>
            <div className="tabular-nums mt-0.5 text-xs text-[#C4B5FD]">
              Entry: {tier === 0 ? 'Free' : `${tier} Coins`} • Pool: {tier === 0 ? 'Fun' : `${tier * 2} Coins`}
            </div>
          </div>
          <span className="touch-target inline-flex items-center rounded-xl bg-[#F8FAFC] px-3.5 text-xs font-extrabold text-[#090612]">
            PLAY →
          </span>
        </button>

        {/* 4P Quick Match */}
        <button
          type="button"
          onClick={() => launchQuickMatch('QUICK_4P', tier)}
          className="flex w-full items-center justify-between rounded-2xl border border-[#3B82F6]/50 bg-gradient-to-br from-[#172554] via-[#130D24] to-[#2E1065] p-5 text-left transition hover:brightness-110 active:scale-[0.99]"
        >
          <div>
            <span className="rounded-full bg-[#3B82F6]/20 px-2 py-0.5 text-[10px] font-extrabold uppercase text-[#93C5FD]">
              4-Way Battle
            </span>
            <div className="mt-2 text-lg font-extrabold text-[#F8FAFC]">4-Player Quick Match</div>
            <div className="tabular-nums mt-0.5 text-xs text-[#A7A0BD]">
              Entry: {tier === 0 ? 'Free' : `${tier} Coins`} • Pool: {tier === 0 ? 'Fun' : `${tier * 4} Coins`}
            </div>
          </div>
          <span className="touch-target inline-flex items-center rounded-xl border border-[#3B82F6]/60 bg-[#3B82F6]/20 px-3.5 text-xs font-extrabold text-[#DBEAFE]">
            PLAY →
          </span>
        </button>

        {/* Play with Friends Split Cards */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowCreateModal(true);
            }}
            className="flex flex-col justify-between rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4 text-left transition hover:border-[#8B5CF6]/60"
          >
            <div className="text-xs font-extrabold uppercase tracking-wide text-[#C4B5FD]">
              Create Room
            </div>
            <div className="mt-1 text-xs text-[#A7A0BD]">Invite friends via WhatsApp code</div>
            <span className="mt-3 inline-flex w-fit rounded-lg bg-[#8B5CF6]/20 px-2.5 py-1 text-[11px] font-bold text-[#DDD6FE]">
              + Create
            </span>
          </button>

          <form
            onSubmit={handleJoinSubmit}
            className="flex flex-col justify-between rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4"
          >
            <div className="text-xs font-extrabold uppercase tracking-wide text-[#F0ABFC]">
              Join Code
            </div>
            <input
              type="text"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().slice(0, 6))}
              placeholder="K7M9PQ"
              aria-label="Room code"
              className="tabular-nums mt-2 w-full rounded-lg border border-[#2A1D4A] bg-[#090612] px-2.5 py-2 text-center text-sm font-bold tracking-widest text-[#F8FAFC] outline-none focus:border-[#EC4899]"
            />
            <button
              type="submit"
              className="touch-target mt-2 w-full rounded-lg bg-[#EC4899]/20 py-1.5 text-xs font-bold text-[#FBCFE8]"
            >
              Join →
            </button>
          </form>
        </div>

        {error && (
          <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}
      </div>

      {/* Create Private Room Modal */}
      {showCreateModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-40 flex items-end justify-center bg-[#090612]/80 p-4 sm:items-center"
        >
          <div className="w-full max-w-[398px] rounded-2xl border border-[#8B5CF6]/50 bg-[#130D24] p-5">
            <h2 className="text-base font-extrabold text-[#F8FAFC]">Create Private Room</h2>
            <p className="mt-1 text-xs text-[#A7A0BD]">
              Share the 6-character code directly on WhatsApp.
            </p>

            <div className="mt-4">
              <div className="mb-1.5 text-xs font-semibold text-[#C4B5FD]">Players</div>
              <div className="grid grid-cols-2 gap-2">
                {([2, 4] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRoomMaxPlayers(n)}
                    className={`touch-target rounded-xl border text-sm font-bold ${
                      roomMaxPlayers === n
                        ? 'border-[#8B5CF6] bg-[#8B5CF6]/20 text-[#F8FAFC]'
                        : 'border-[#2A1D4A] bg-[#090612] text-[#A7A0BD]'
                    }`}
                  >
                    {n} Players
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4">
              <div className="mb-1.5 text-xs font-semibold text-[#C4B5FD]">Entry Fee</div>
              <div className="grid grid-cols-3 gap-2">
                {TIERS.map((fee) => (
                  <button
                    key={fee}
                    type="button"
                    onClick={() => setRoomEntryFee(fee)}
                    className={`touch-target tabular-nums rounded-xl border text-xs font-bold ${
                      roomEntryFee === fee
                        ? 'border-[#EC4899] bg-[#EC4899]/20 text-[#F8FAFC]'
                        : 'border-[#2A1D4A] bg-[#090612] text-[#A7A0BD]'
                    }`}
                  >
                    {fee === 0 ? 'Friendly' : `${fee} C`}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="touch-target flex-1 rounded-xl border border-[#2A1D4A] bg-[#090612] text-sm font-semibold text-[#A7A0BD]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCreateRoom()}
                className="touch-target flex-1 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] text-sm font-extrabold text-white disabled:opacity-60"
              >
                {busy ? 'Creating...' : 'Create Room'}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
