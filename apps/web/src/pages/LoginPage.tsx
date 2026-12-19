import { COMPLIANCE_CONFIG, ROUTES } from '@ludo/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { webEnv } from '../lib/env';
import { useAuthStore } from '../stores/useAuthStore';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (cfg: { client_id: string; callback: (res: { credential: string }) => void }) => void;
          renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void;
        };
      };
    };
  }
}

function getSafeNextPath(searchParams: URLSearchParams, state: unknown): string {
  const fromQuery = searchParams.get('next');
  const fromState = (state as { from?: string } | null)?.from;
  const candidate = fromQuery ?? fromState ?? ROUTES.HOME;
  if (candidate.startsWith('/') && !candidate.startsWith('//') && candidate !== ROUTES.LOGIN) {
    return candidate;
  }
  return ROUTES.HOME;
}

export function LoginPage() {
  const user = useAuthStore((s) => s.user);
  const loading = useAuthStore((s) => s.loading);
  const loginWithGoogle = useAuthStore((s) => s.loginWithGoogle);
  const loginWithDev = useAuthStore((s) => s.loginWithDev);

  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const nextPath = getSafeNextPath(searchParams, location.state);

  const [consentChecked, setConsentChecked] = useState(false);
  const [username, setUsername] = useState('sonu');
  const [role, setRole] = useState<'PLAYER' | 'ADMIN'>('PLAYER');
  const [error, setError] = useState<string | null>(null);
  const googleBtnRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (user) {
      navigate(nextPath, { replace: true });
    }
  }, [user, nextPath, navigate]);

  useEffect(() => {
    if (!webEnv.googleClientId || !consentChecked || !googleBtnRef.current) return;
    if (webEnv.googleClientId.includes('your-google-oauth-client-id')) return;

    const mountGsi = () => {
      const gsi = window.google?.accounts?.id;
      if (!gsi || !googleBtnRef.current) return;
      gsi.initialize({
        client_id: webEnv.googleClientId,
        callback: (res) => {
          setError(null);
          void loginWithGoogle(res.credential)
            .then(() => navigate(nextPath, { replace: true }))
            .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Google login failed'));
        },
      });
      googleBtnRef.current.innerHTML = '';
      gsi.renderButton(googleBtnRef.current, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        width: 300,
      });
    };

    if (window.google?.accounts?.id) {
      mountGsi();
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = mountGsi;
    document.head.appendChild(script);
  }, [consentChecked, loginWithGoogle, navigate, nextPath]);

  const handleDevSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!consentChecked) {
      setError('Please confirm age 18+ and accept the Terms & Privacy Policy.');
      return;
    }
    try {
      await loginWithDev(username.trim(), role);
      navigate(nextPath, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dev login failed');
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[430px] flex-col justify-between px-5 py-8">
      <div className="flex flex-col items-center text-center">
        <BrandLogo size="lg" />
        <p className="mt-3 text-sm font-medium text-[#C4B5FD]">
          Real-Time Online Social Ludo
        </p>
        <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[#8B5CF6]/40 bg-[#130D24] px-3 py-1 text-[11px] font-semibold text-[#E879F9]">
          Free-to-Play Social Game — Virtual Coins Only
        </span>
      </div>

      <div className="thunder-glow mt-6 rounded-2xl border border-[#2A1D4A] bg-[#130D24]/95 p-5">
        {/* Track A Compliance Gate */}
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#2A1D4A] bg-[#0D081C] p-3 text-left">
          <input
            type="checkbox"
            checked={consentChecked}
            onChange={(e) => {
              setConsentChecked(e.target.checked);
              if (e.target.checked) setError(null);
            }}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[#EC4899]"
          />
          <span className="text-xs leading-relaxed text-[#A7A0BD]">
            I confirm I am <strong className="text-[#F8FAFC]">{COMPLIANCE_CONFIG.MIN_AGE_CONFIRMATION}+</strong> years old
            and accept the Terms of Service, Privacy Policy & Fair Play rules. Virtual coins have no cash value.
          </span>
        </label>

        {/* Google Sign-In */}
        <div className="mt-4 flex flex-col items-center gap-2">
          {webEnv.googleClientId &&
          !webEnv.googleClientId.includes('your-google-oauth-client-id') &&
          consentChecked ? (
            <div ref={googleBtnRef} className="min-h-[44px]" />
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                if (!consentChecked) {
                  setError('Please confirm age 18+ and accept the Terms & Privacy Policy.');
                  return;
                }
                setError('Google OAuth Client ID not configured in this local environment.');
              }}
              className="touch-target flex w-full items-center justify-center gap-2.5 rounded-xl border border-[#2A1D4A] bg-[#F8FAFC] px-4 py-3 text-sm font-bold text-[#090612] transition hover:bg-[#E9D5FF]"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M22.5 12.2c0-.7-.1-1.5-.2-2.2H12v4.3h5.9c-.3 1.4-1 2.6-2.2 3.4v2.8h3.6c2.1-1.9 3.2-4.8 3.2-8.3Z" />
                <path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.6l-3.6-2.8c-1 .7-2.2 1.1-3.7 1.1-2.8 0-5.2-1.9-6.1-4.5H2.2v2.9C4 20.6 7.7 23 12 23Z" />
                <path fill="#FBBC05" d="M5.9 14.2c-.2-.7-.4-1.4-.4-2.2s.1-1.5.4-2.2V6.9H2.2C1.4 8.4 1 10.2 1 12s.4 3.6 1.2 5.1l3.7-2.9Z" />
                <path fill="#EA4335" d="M12 5.3c1.6 0 3.1.6 4.2 1.7l3.2-3.2C17.5 2 15 1 12 1 7.7 1 4 3.4 2.2 6.9l3.7 2.9C6.8 7.2 9.2 5.3 12 5.3Z" />
              </svg>
              Continue with Google
            </button>
          )}
        </div>

        {/* Dev Quick-Login Form — strictly rendered only when VITE_ENABLE_DEV_AUTH === 'true' */}
        {webEnv.enableDevAuth && (
          <form onSubmit={handleDevSubmit} className="mt-5 border-t border-[#2A1D4A] pt-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#8B5CF6]">
                Local Dev Quick-Login
              </span>
              <span className="rounded bg-[#8B5CF6]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#C4B5FD]">
                DEV ONLY
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="username"
                aria-label="Dev username"
                minLength={2}
                maxLength={24}
                required
                className="touch-target min-w-0 flex-1 rounded-xl border border-[#2A1D4A] bg-[#090612] px-3 text-sm text-[#F8FAFC] outline-none focus:border-[#8B5CF6]"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value === 'ADMIN' ? 'ADMIN' : 'PLAYER')}
                aria-label="Dev role"
                className="touch-target rounded-xl border border-[#2A1D4A] bg-[#090612] px-2.5 text-xs font-bold text-[#F8FAFC] outline-none focus:border-[#8B5CF6]"
              >
                <option value="PLAYER">PLAYER</option>
                <option value="ADMIN">ADMIN</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="touch-target mt-3 w-full rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#EC4899] px-4 py-3 text-sm font-extrabold text-white shadow-lg transition hover:brightness-110 disabled:opacity-60"
            >
              {loading ? 'Signing in...' : 'Enter Arena (Dev Login)'}
            </button>
          </form>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}
      </div>

      <div className="mt-6 space-y-2 text-center text-[11px] text-[#A7A0BD]">
        <div className="flex items-center justify-center gap-3 font-semibold text-[#C4B5FD]">
          <Link to={ROUTES.TERMS} className="hover:underline">Terms</Link>
          <span>•</span>
          <Link to={ROUTES.PRIVACY} className="hover:underline">Privacy</Link>
          <span>•</span>
          <Link to={ROUTES.FAIR_PLAY} className="hover:underline">Fair Play</Link>
        </div>
        <p>Support: {COMPLIANCE_CONFIG.GRIEVANCE_SUPPORT_EMAIL}</p>
      </div>
    </div>
  );
}
