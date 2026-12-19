import { useAuthStore } from '../stores/useAuthStore';
import { useSocketStore } from '../stores/useSocketStore';

export function SessionReplacedModal() {
  const replacedReason = useSocketStore((s) => s.replacedReason);
  const kickedReason = useSocketStore((s) => s.kickedReason);
  const reconnectHere = useSocketStore((s) => s.reconnectHere);
  const clearNotices = useSocketStore((s) => s.clearNotices);
  const socketToken = useAuthStore((s) => s.socketToken);
  const logout = useAuthStore((s) => s.logout);

  if (!replacedReason && !kickedReason) {
    return null;
  }

  const isReplaced = Boolean(replacedReason);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#090612]/85 p-5 backdrop-blur-sm"
    >
      <div className="thunder-glow w-full max-w-sm rounded-2xl border border-[#8B5CF6]/50 bg-[#130D24] p-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#EC4899]/15 text-[#EC4899]">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          </svg>
        </div>
        <h2 className="text-lg font-bold text-[#F8FAFC]">
          {isReplaced ? 'Active in another tab or device' : 'Disconnected by server'}
        </h2>
        <p className="mt-2 text-sm text-[#A7A0BD]">
          {replacedReason ?? kickedReason}
        </p>

        <div className="mt-5 flex flex-col gap-2.5">
          {isReplaced && socketToken && (
            <button
              type="button"
              onClick={() => reconnectHere(socketToken)}
              className="touch-target rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] px-4 py-3 text-sm font-bold text-white shadow-lg"
            >
              Reconnect here
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              clearNotices();
              if (!isReplaced) {
                void logout();
              }
            }}
            className="touch-target rounded-xl border border-[#2A1D4A] bg-[#1B1333] px-4 py-2.5 text-sm font-semibold text-[#F8FAFC]"
          >
            {isReplaced ? 'Dismiss' : 'Return to login'}
          </button>
        </div>
      </div>
    </div>
  );
}
