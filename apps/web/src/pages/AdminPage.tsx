import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { api, type AdminMatchAuditDto, type AdminOverviewDto, type PublicUser } from '../lib/api';

export function AdminPage() {
  const [overview, setOverview] = useState<AdminOverviewDto | null>(null);
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [banReason, setBanReason] = useState('Moderation action');
  const [matchIdInput, setMatchIdInput] = useState('');
  const [audit, setAudit] = useState<AdminMatchAuditDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getAdminOverview();
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin telemetry');
    }
  }, []);

  const searchUsers = useCallback(async (q: string) => {
    try {
      const res = await api.searchAdminUsers(q);
      setUsers(res.users);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'User search failed');
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    void searchUsers('');
  }, [loadOverview, searchUsers]);

  const handleToggleBan = async (target: PublicUser) => {
    const nextBan = target.status !== 'BANNED';
    setNotice(null);
    setError(null);
    try {
      const res = await api.banAdminUser(target.id, {
        banned: nextBan,
        reason: banReason.trim() || 'Admin action',
      });
      setUsers((prev) => prev.map((u) => (u.id === target.id ? res.user : u)));
      setNotice(`${res.user.displayName} is now ${res.user.status}.`);
      void loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ban update failed');
    }
  };

  const handleInspectMatch = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setAudit(null);
    try {
      const res = await api.inspectAdminMatch(matchIdInput.trim());
      setAudit(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Match lookup failed');
    }
  };

  return (
    <AppShell>
      <div className="space-y-4 p-4">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-extrabold text-[#F8FAFC]">Admin Console</h1>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="touch-target rounded-lg border border-[#2A1D4A] bg-[#130D24] px-3 text-xs font-bold text-[#C4B5FD]"
          >
            Refresh
          </button>
        </div>

        {/* Live Telemetry */}
        <div className="grid grid-cols-2 gap-2.5">
          {[
            { label: 'Online Sockets', value: overview?.onlineSockets ?? '-' },
            { label: 'Active Matches', value: overview?.activeMatches ?? '-' },
            { label: 'Queued Players', value: overview?.queuedPlayers ?? '-' },
            { label: 'New Users Today', value: overview?.totalUsersToday ?? '-' },
          ].map((stat) => (
            <div key={stat.label} className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#A7A0BD]">
                {stat.label}
              </div>
              <div className="tabular-nums mt-1 text-2xl font-extrabold text-[#F8FAFC]">
                {stat.value}
              </div>
            </div>
          ))}
        </div>

        {notice && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-200">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* User Search & Ban */}
        <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <h2 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-[#C4B5FD]">
            User Moderation
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void searchUsers(query);
            }}
            className="flex gap-2"
          >
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, UUID..."
              className="touch-target min-w-0 flex-1 rounded-xl border border-[#2A1D4A] bg-[#090612] px-3 text-xs text-[#F8FAFC]"
            />
            <button
              type="submit"
              className="touch-target rounded-xl bg-[#8B5CF6] px-3.5 text-xs font-bold text-white"
            >
              Search
            </button>
          </form>

          <input
            value={banReason}
            onChange={(e) => setBanReason(e.target.value)}
            placeholder="Audit reason for ban/unban"
            className="mt-2 w-full rounded-lg border border-[#2A1D4A] bg-[#090612] px-3 py-2 text-xs text-[#A7A0BD]"
          />

          <div className="mt-3 space-y-2">
            {users.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#2A1D4A] bg-[#090612]/70 px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-bold text-[#F8FAFC]">
                    {u.displayName}{' '}
                    <span className="text-[10px] font-semibold text-[#A7A0BD]">({u.role})</span>
                  </div>
                  <div className="truncate text-[10px] text-[#A7A0BD]">
                    {u.id.slice(0, 8)} • {u.status}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleBan(u)}
                  className={`touch-target shrink-0 rounded-lg px-3 py-1.5 text-[11px] font-bold ${
                    u.status === 'BANNED'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-rose-600 text-white'
                  }`}
                >
                  {u.status === 'BANNED' ? 'Unban' : 'Ban'}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Match Audit Viewer */}
        <div className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-4">
          <h2 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-[#C4B5FD]">
            Match Audit Inspector
          </h2>
          <form onSubmit={handleInspectMatch} className="flex gap-2">
            <input
              value={matchIdInput}
              onChange={(e) => setMatchIdInput(e.target.value)}
              placeholder="Paste match UUID..."
              className="touch-target min-w-0 flex-1 rounded-xl border border-[#2A1D4A] bg-[#090612] px-3 text-xs text-[#F8FAFC]"
            />
            <button
              type="submit"
              className="touch-target rounded-xl border border-[#8B5CF6]/60 bg-[#1B1333] px-3.5 text-xs font-bold text-[#F8FAFC]"
            >
              Inspect
            </button>
          </form>

          {audit && (
            <div className="mt-3 space-y-2 text-xs">
              <div className="rounded-xl border border-[#2A1D4A] bg-[#090612] p-2.5 text-[#C4B5FD]">
                {audit.match.mode} • {audit.match.status} • Pool {audit.match.prizePool} C • Turns{' '}
                {audit.match.totalTurns}
              </div>
              <pre className="max-h-56 overflow-auto rounded-xl border border-[#2A1D4A] bg-[#090612] p-2.5 text-[10px] text-[#E2E8F0]">
                {JSON.stringify(audit.events, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
