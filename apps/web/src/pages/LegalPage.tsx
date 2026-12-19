import { COMPLIANCE_CONFIG, ROUTES } from '@ludo/shared';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';

type LegalKind = 'terms' | 'privacy' | 'fair-play';

interface LegalPageProps {
  kind: LegalKind;
}

const CONTENT: Record<LegalKind, { title: string; sections: { heading: string; body: string }[] }> = {
  terms: {
    title: 'Terms of Service',
    sections: [
      {
        heading: '1. Free-to-Play Social Game (Track A)',
        body: 'Ludo Thunder is a free-to-play online social board game using virtual, non-cashable coins for entertainment only. Coins cannot be withdrawn, exchanged for real money, or transferred outside the platform.',
      },
      {
        heading: '2. Eligibility & Age Confirmation',
        body: `Players must confirm they are ${COMPLIANCE_CONFIG.MIN_AGE_CONFIRMATION}+ years old to create an account and agree to respectful, fair conduct. Accounts abusing exploits, floods, or multi-account collusion may be suspended.`,
      },
      {
        heading: '3. Play-Time Wellbeing & Support',
        body: `Optional play-time reminders are available inside Profile Settings. For account inquiries or grievances, contact ${COMPLIANCE_CONFIG.GRIEVANCE_SUPPORT_EMAIL}.`,
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    sections: [
      {
        heading: '1. Minimal Data Collected',
        body: 'When you sign in with Google, we store only your account identifier, email address (for auth & admin allowlist security), display name, avatar selection, virtual coin ledger, and match history.',
      },
      {
        heading: '2. Cookies & Session Security',
        body: 'Authentication uses an HttpOnly, SameSite session cookie plus a short-lived signed WebSocket token. We do not sell personal data or store payment card information.',
      },
      {
        heading: '3. Data Deletion & Grievances',
        body: `You may request account or data deletion at any time by writing to ${COMPLIANCE_CONFIG.GRIEVANCE_SUPPORT_EMAIL}.`,
      },
    ],
  },
  'fair-play': {
    title: 'Fair Play & Dice Fairness',
    sections: [
      {
        heading: '1. Server-Authoritative CSPRNG Dice',
        body: 'All dice rolls are generated strictly on the authoritative backend using Node.js crypto.randomInt(1, 7). Clients cannot influence, predict, or override dice outcomes or token coordinates.',
      },
      {
        heading: '2. Audit Logs & Anti-Cheat',
        body: 'Every roll, move, timeout, and capture is validated against our deterministic Ludo engine and stored in match audit logs. Single-session enforcement prevents duplicate-tab command spoofing, and WebSocket events are rate-limited.',
      },
      {
        heading: '3. Bot Fallback Transparency',
        body: 'In Quick Match queues, if no human opponent joins within 12 seconds, a server-side bot labeled BOT fills the open seat using the exact same rules and RNG as human players.',
      },
    ],
  },
};

export function LegalPage({ kind }: LegalPageProps) {
  const doc = CONTENT[kind];

  return (
    <div className="mx-auto min-h-dvh w-full max-w-[430px] px-4 py-6">
      <div className="mb-4 flex items-center justify-between">
        <Link
          to={ROUTES.LOGIN}
          className="touch-target inline-flex items-center rounded-xl border border-[#2A1D4A] bg-[#130D24] px-3 text-xs font-bold text-[#F8FAFC]"
        >
          ← Back
        </Link>
        <BrandLogo size="sm" />
      </div>

      <article className="rounded-2xl border border-[#2A1D4A] bg-[#130D24] p-5">
        <h1 className="text-xl font-extrabold text-[#F8FAFC]">{doc.title}</h1>
        <p className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-[#E879F9]">
          Ludo Thunder • Virtual Coins Only
        </p>

        <div className="mt-5 space-y-4">
          {doc.sections.map((section) => (
            <section key={section.heading}>
              <h2 className="text-sm font-bold text-[#C4B5FD]">{section.heading}</h2>
              <p className="mt-1 text-xs leading-relaxed text-[#A7A0BD]">{section.body}</p>
            </section>
          ))}
        </div>

        <nav className="mt-6 flex flex-wrap gap-3 border-t border-[#2A1D4A] pt-4 text-xs font-semibold text-[#C4B5FD]">
          <Link to={ROUTES.TERMS} className="hover:underline">Terms</Link>
          <Link to={ROUTES.PRIVACY} className="hover:underline">Privacy</Link>
          <Link to={ROUTES.FAIR_PLAY} className="hover:underline">Fair Play</Link>
        </nav>
      </article>
    </div>
  );
}
