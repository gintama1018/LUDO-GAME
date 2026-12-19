import { ROUTES } from '@ludo/shared';
import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { JoinCodeRedirect, RequireAdmin, RequireAuth } from './components/RouteGuards';
import { SessionReplacedModal } from './components/SessionReplacedModal';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { QueuePage } from './pages/QueuePage';
import { RoomPage } from './pages/RoomPage';
import { useAuthStore } from './stores/useAuthStore';

const MatchPage = lazy(() =>
  import('./pages/MatchPage').then((m) => ({ default: m.MatchPage })),
);
const ResultPage = lazy(() =>
  import('./pages/ResultPage').then((m) => ({ default: m.ResultPage })),
);
const WalletPage = lazy(() =>
  import('./pages/WalletPage').then((m) => ({ default: m.WalletPage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
const AdminPage = lazy(() =>
  import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })),
);
const LegalPage = lazy(() =>
  import('./pages/LegalPage').then((m) => ({ default: m.LegalPage })),
);

function RouteLoader() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[#090612] text-xs font-semibold text-[#C4B5FD]">
      <span className="h-8 w-8 animate-spin rounded-full border-2 border-[#2A1D4A] border-t-[#EC4899]" />
      <span>Loading Ludo Thunder...</span>
    </div>
  );
}

export function AppRoutes() {
  return (
    <>
      <SessionReplacedModal />
      <Suspense fallback={<RouteLoader />}>
        <Routes>
          <Route path={ROUTES.LOGIN} element={<LoginPage />} />
          <Route path={ROUTES.TERMS} element={<LegalPage kind="terms" />} />
          <Route path={ROUTES.PRIVACY} element={<LegalPage kind="privacy" />} />
          <Route path={ROUTES.FAIR_PLAY} element={<LegalPage kind="fair-play" />} />
          <Route path={ROUTES.JOIN_REDIRECT} element={<JoinCodeRedirect />} />

          <Route
            path={ROUTES.HOME}
            element={
              <RequireAuth>
                <HomePage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.QUEUE}
            element={
              <RequireAuth>
                <QueuePage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.ROOM}
            element={
              <RequireAuth>
                <RoomPage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.MATCH}
            element={
              <RequireAuth>
                <MatchPage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.MATCH_RESULT}
            element={
              <RequireAuth>
                <ResultPage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.WALLET}
            element={
              <RequireAuth>
                <WalletPage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.PROFILE}
            element={
              <RequireAuth>
                <ProfilePage />
              </RequireAuth>
            }
          />
          <Route
            path={ROUTES.ADMIN}
            element={
              <RequireAdmin>
                <AdminPage />
              </RequireAdmin>
            }
          />
          <Route path="*" element={<Navigate to={ROUTES.HOME} replace />} />
        </Routes>
      </Suspense>
    </>
  );
}

export function App() {
  const hydrate = useAuthStore((s) => s.hydrate);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
