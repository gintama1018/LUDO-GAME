import { COMPLIANCE_CONFIG, ROUTES } from '@ludo/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { Avatar } from '../components/Avatar';
import { api, type MatchHistoryDto } from '../lib/api';
import { useAuthStore } from '../stores/useAuthStore';
import { useSettingsStore } from '../stores/useSettingsStore';
import { useSocketStore } from '../stores/useSocketStore';

export function ProfilePage() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const logout = useAuthStore((s) => s.logout);
  const disconnectSocket = useSocketStore((s) => s.disconnect);
  const navigate = useNavigate();

  const soundEnabled = useSettingsStore((s) => s.soundEnabled);
  const vibrationEnabled = useSettingsStore((s) => s.vibrationEnabled);
  const playTimeReminderMin = useSettingsStore((s) => s.playTimeReminderMin);
  const toggleSound = useSettingsStore((s) => s.toggleSound);
  const toggleVibration = useSettingsStore((s) => s.toggleVibration);
  const setPlayTimeReminderMin = useSettingsStore((s) => s.setPlayTimeReminderMin);

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [avatarId, setAvatarId] = useState(user?.avatarId ?? 1);
  const [history, setHistory] = useState<MatchHistoryDto[]>([]);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api
      .getMatchHistory(15)
      .then((res) => setHistory(res.matches))
      .catch(() => {});
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(null);
    setError(null);
    try {
      const res = await api.updateProfile({ displayName: displayName.trim(), avatarId });
      setUser(res.user);
      setSavedNotice('Profile saved!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    disconnectSocket();
    await logout();
    navigate(ROUTES.LOGIN, { replace: true });
  };

  const winRate =
    user && user.gamesPlayed > 0
      ? Math.round((user.gamesWon / user.gamesPlayed) * 100)
      : 0;

  return (
    <AppShell>
      <div className="space-y-4 p-4">
        <h1 className="text-xl font-extrabold text-[#F8FAFC]">Profile & Settings</h1>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-3 text-center">
            <div className="tabular-nums text-xl font-extrabold text-[#F8FAFC]">{user?.gamesPlayed ?? 0}</div>
            <div className="text-[10px] font-bold uppercase text-[#A7A0BD]">Played</div>
          </div>
          <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-3 text-center">
            <div className="tabular-nums text-xl font-extrabold text-emerald-400">{user?.gamesWon ?? 0}</div>
            <div className="text-[10px] font-bold uppercase text-[#A7A0BD]">Won</div>
          </div>
          <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-3 text-center">
            <div className="tabular-nums text-xl font-extrabold text-[#E879F9]">{winRate}%</div>
            <div className="text-[10px] font-bold uppercase text-[#A7A0BD]">Win Rate</div>
          </div>
        </div>

        {/* Edit Profile */}
        <form onSubmit={handleSave} className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <div className="mb-3 flex items-center gap-3">
            <Avatar avatarId={avatarId} size={46} />
            <div className="min-w-0 flex-1">
              <label htmlFor="profile-name" className="text-[11px] font-bold uppercase text-[#C4B5FD]">
                Display Name
              </label>
              <input
                id="profile-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                minLength={2}
                maxLength={24}
                className="touch-target mt-1 w-full rounded-xl border border-[#2A1D4A] bg-[#090612] px-3 text-sm font-bold text-[#F8FAFC] outline-none focus:border-[#8B5CF6]"
              />
            </div>
          </div>

          <div className="mb-3 grid grid-cols-4 gap-2">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setAvatarId(id)}
                aria-label={`Select avatar ${id}`}
                className={`touch-target flex items-center justify-center rounded-xl border p-2 ${
                  avatarId === id
                    ? 'border-[#EC4899] bg-[#EC4899]/15'
                    : 'border-[#2A1D4A] bg-[#090612]'
                }`}
              >
                <Avatar avatarId={id} size={34} />
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="touch-target w-full rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] py-2.5 text-sm font-extrabold text-white"
          >
            {saving ? 'Saving...' : 'Save Profile'}
          </button>
          {savedNotice && <p className="mt-2 text-center text-xs text-emerald-400">{savedNotice}</p>}
          {error && <p className="mt-2 text-center text-xs text-rose-300">{error}</p>}
        </form>

        {/* Preferences & Compliance Safeguards */}
        <div className="space-y-3 rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <h2 className="text-xs font-extrabold uppercase tracking-wider text-[#C4B5FD]">
            Game Feel & Wellbeing
          </h2>
          <label className="flex items-center justify-between text-sm text-[#F8FAFC]">
            <span>Sound Effects (Web Audio)</span>
            <input type="checkbox" checked={soundEnabled} onChange={toggleSound} className="h-5 w-5 accent-[#8B5CF6]" />
          </label>
          <label className="flex items-center justify-between text-sm text-[#F8FAFC]">
            <span>Vibration / Haptics</span>
            <input type="checkbox" checked={vibrationEnabled} onChange={toggleVibration} className="h-5 w-5 accent-[#EC4899]" />
          </label>
          <div className="flex items-center justify-between gap-3 text-sm text-[#F8FAFC]">
            <span>Play-Time Reminder</span>
            <select
              value={playTimeReminderMin}
              onChange={(e) => setPlayTimeReminderMin(Number(e.target.value) as 0 | 30 | 60 | 120)}
              className="rounded-lg border border-[#2A1D4A] bg-[#090612] px-2.5 py-1.5 text-xs font-bold text-[#F8FAFC]"
            >
              <option value={0}>Off</option>
              <option value={30}>30 mins</option>
              <option value={60}>60 mins</option>
              <option value={120}>120 mins</option>
            </select>
          </div>
          <div className="space-y-2 border-t border-[#2A1D4A] pt-2.5 text-[11px] text-[#A7A0BD]">
            <div>
              Grievance & Support:{' '}
              <a href={`mailto:${COMPLIANCE_CONFIG.GRIEVANCE_SUPPORT_EMAIL}`} className="font-semibold text-[#C4B5FD] underline">
                {COMPLIANCE_CONFIG.GRIEVANCE_SUPPORT_EMAIL}
              </a>
            </div>
            <div className="flex gap-3 font-semibold text-[#C4B5FD]">
              <Link to={ROUTES.TERMS} className="hover:underline">Terms</Link>
              <Link to={ROUTES.PRIVACY} className="hover:underline">Privacy</Link>
              <Link to={ROUTES.FAIR_PLAY} className="hover:underline">Fair Play</Link>
            </div>
          </div>
        </div>

        {/* Recent Match History */}
        <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <h2 className="mb-3 text-xs font-extrabold uppercase tracking-wider text-[#C4B5FD]">
            Recent Matches
          </h2>
          {history.length === 0 ? (
            <div className="py-4 text-center text-xs text-[#A7A0BD]">No matches played yet.</div>
          ) : (
            <div className="space-y-2">
              {history.map((m) => (
                <div
                  key={m.matchId}
                  className="flex items-center justify-between rounded-xl border border-[#2A1D4A] bg-[#090612]/70 px-3 py-2"
                >
                  <div>
                    <div className="text-xs font-bold text-[#F8FAFC]">
                      {m.mode.replace('_', ' ')} • Rank #{m.finalRank ?? '-'}
                    </div>
                    <div className="tabular-nums text-[10px] text-[#A7A0BD]">
                      {new Date(m.startedAt).toLocaleString()} • Caps: {m.capturesMade}
                    </div>
                  </div>
                  <div className="tabular-nums text-xs font-extrabold text-emerald-400">
                    {m.payoutAmount > 0 ? `+${m.payoutAmount} C` : `${m.entryFee > 0 ? `-${m.entryFee}` : '0'} C`}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleLogout()}
          className="touch-target w-full rounded-xl border border-rose-500/40 bg-rose-950/30 py-3 text-sm font-bold text-rose-200"
        >
          Log Out
        </button>
      </div>
    </AppShell>
  );
}
