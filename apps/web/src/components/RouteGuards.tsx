import { ROUTES, routeTo } from '@ludo/shared';
import type { ReactNode } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useAuthStore } from '../stores/useAuthStore';

export function RequireAuth({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);
  const location = useLocation();

  if (!initialized) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#090612] text-sm text-[#A7A0BD]">
        Loading Ludo Thunder...
      </div>
    );
  }

  if (!user) {
    const target = `${location.pathname}${location.search}`;
    return (
      <Navigate
        to={`${ROUTES.LOGIN}?next=${encodeURIComponent(target)}`}
        state={{ from: target }}
        replace
      />
    );
  }

  return <>{children}</>;
}

export function RequireAdmin({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);
  const location = useLocation();

  if (!initialized) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#090612] text-sm text-[#A7A0BD]">
        Loading Ludo Thunder...
      </div>
    );
  }

  if (!user) {
    const target = `${location.pathname}${location.search}`;
    return (
      <Navigate
        to={`${ROUTES.LOGIN}?next=${encodeURIComponent(target)}`}
        state={{ from: target }}
        replace
      />
    );
  }

  if (user.role !== 'ADMIN') {
    return <Navigate to={ROUTES.HOME} replace />;
  }

  return <>{children}</>;
}

export function JoinCodeRedirect() {
  const { code = '' } = useParams<{ code: string }>();
  return <Navigate to={routeTo.room(code)} replace />;
}
