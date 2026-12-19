import { ROUTES } from '@ludo/shared';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuthStore } from '../stores/useAuthStore';
import { PlayTimeReminderBanner } from './PlayTimeReminderBanner';

interface AppShellProps {
  children: ReactNode;
  hideNav?: boolean;
}

export function AppShell({ children, hideNav = false }: AppShellProps) {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'ADMIN';

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `touch-target flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors ${
      isActive ? 'text-[#EC4899]' : 'text-[#A7A0BD] hover:text-[#F8FAFC]'
    }`;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[430px] flex-col bg-[#090612]/90 shadow-[0_0_80px_rgba(139,92,246,0.16)]">
      <PlayTimeReminderBanner />
      <main className={`flex-1 ${hideNav ? '' : 'pb-16'}`}>{children}</main>

      {!hideNav && (
        <nav
          aria-label="Primary navigation"
          className="fixed bottom-0 left-1/2 z-30 flex h-16 w-full max-w-[430px] -translate-x-1/2 items-center border-t border-[#2A1D4A] bg-[#0D081C]/95 backdrop-blur-md"
        >
          <NavLink to={ROUTES.HOME} end className={navClass}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1v-9.5Z" />
            </svg>
            <span>Home</span>
          </NavLink>
          <NavLink to={ROUTES.WALLET} className={navClass}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="2" y="5" width="20" height="14" rx="3" />
              <circle cx="16.5" cy="12" r="1.5" fill="currentColor" />
            </svg>
            <span>Wallet</span>
          </NavLink>
          <NavLink to={ROUTES.PROFILE} className={navClass}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5" />
            </svg>
            <span>Profile</span>
          </NavLink>
          {isAdmin && (
            <NavLink to={ROUTES.ADMIN} className={navClass}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 2L4 6v6c0 5 3.4 9.5 8 10 4.6-.5 8-5 8-10V6l-8-4Z" />
              </svg>
              <span>Admin</span>
            </NavLink>
          )}
        </nav>
      )}
    </div>
  );
}
