import { useState } from 'react';
import { webEnv } from '../lib/env';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  logoSrc?: string;
}

/**
 * Ludo Thunder neon shield emblem.
 * Automatically renders the configured high-res transparent PNG (via `logoSrc` or
 * `VITE_BRAND_LOGO_URL=/brand/ludo-thunder-logo.png`), falling back cleanly to the
 * built-in inline SVG emblem if unset or unavailable.
 */
export function BrandLogo({ size = 'md', logoSrc }: BrandLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const width = size === 'lg' ? 184 : size === 'sm' ? 96 : 136;
  const resolvedSrc = logoSrc ?? (webEnv.brandLogoUrl || undefined);

  if (resolvedSrc && !imgFailed) {
    return (
      <img
        src={resolvedSrc}
        alt="Ludo Thunder"
        style={{ width }}
        onError={() => setImgFailed(true)}
        className="mx-auto h-auto select-none drop-shadow-[0_0_24px_rgba(139,92,246,0.55)]"
      />
    );
  }

  return (
    <div className="inline-flex flex-col items-center select-none" aria-label="Ludo Thunder">
      <svg
        width={width}
        height={Math.round(width * 0.92)}
        viewBox="0 0 180 165"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="drop-shadow-[0_0_20px_rgba(139,92,246,0.45)]"
      >
        <defs>
          <linearGradient id="lt-shield-border" x1="20" y1="28" x2="160" y2="152" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3B82F6" />
            <stop offset="48%" stopColor="#8B5CF6" />
            <stop offset="100%" stopColor="#EC4899" />
          </linearGradient>
          <linearGradient id="lt-shield-fill" x1="90" y1="30" x2="90" y2="155" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1E103D" />
            <stop offset="100%" stopColor="#090612" />
          </linearGradient>
          <linearGradient id="lt-crown" x1="56" y1="8" x2="124" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#E879F9" />
            <stop offset="50%" stopColor="#EC4899" />
            <stop offset="100%" stopColor="#8B5CF6" />
          </linearGradient>
          <linearGradient id="lt-text-thunder" x1="30" y1="84" x2="150" y2="108" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F0ABFC" />
            <stop offset="50%" stopColor="#EC4899" />
            <stop offset="100%" stopColor="#A855F7" />
          </linearGradient>
        </defs>

        {/* Crown */}
        <path
          d="M54 34L60 14L77 27L90 10L103 27L120 14L126 34H54Z"
          stroke="url(#lt-crown)"
          strokeWidth="3.5"
          strokeLinejoin="round"
          fill="#1B0E36"
        />

        {/* Shield Body */}
        <path
          d="M90 32L148 52V106C148 128 121 146 90 156C59 146 32 128 32 106V52L90 32Z"
          fill="url(#lt-shield-fill)"
          stroke="url(#lt-shield-border)"
          strokeWidth="4.5"
          strokeLinejoin="round"
        />

        {/* Lightning bolt accent */}
        <path
          d="M95 58L82 86H93L84 114L106 80H94L101 58H95Z"
          fill="#8B5CF6"
          fillOpacity="0.28"
        />

        {/* LUDO */}
        <text
          x="90"
          y="83"
          textAnchor="middle"
          fontSize="30"
          fontWeight="800"
          letterSpacing="2"
          fill="#F8FAFC"
          style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
        >
          LUDO
        </text>

        {/* THUNDER */}
        <text
          x="90"
          y="108"
          textAnchor="middle"
          fontSize="21"
          fontWeight="800"
          letterSpacing="2.5"
          fill="url(#lt-text-thunder)"
          style={{ fontFamily: 'Plus Jakarta Sans, Inter, sans-serif' }}
        >
          THUNDER
        </text>

        {/* Mini Die */}
        <g transform="translate(76, 118)">
          <rect x="0" y="0" width="28" height="26" rx="6" fill="#F8FAFC" stroke="#8B5CF6" strokeWidth="2" />
          <circle cx="8" cy="7" r="2.2" fill="#130D24" />
          <circle cx="20" cy="7" r="2.2" fill="#130D24" />
          <circle cx="14" cy="13" r="2.2" fill="#EC4899" />
          <circle cx="8" cy="19" r="2.2" fill="#130D24" />
          <circle cx="20" cy="19" r="2.2" fill="#130D24" />
        </g>

        {/* Corner mini pawns */}
        <g transform="translate(49, 121)">
          <circle cx="7" cy="5" r="4.5" fill="#EF4444" stroke="#991B1B" strokeWidth="1.2" />
          <path d="M2 18L7 8L12 18H2Z" fill="#EF4444" stroke="#991B1B" strokeWidth="1.2" />
        </g>
        <g transform="translate(117, 121)">
          <circle cx="7" cy="5" r="4.5" fill="#EAB308" stroke="#854D0E" strokeWidth="1.2" />
          <path d="M2 18L7 8L12 18H2Z" fill="#EAB308" stroke="#854D0E" strokeWidth="1.2" />
        </g>
      </svg>
    </div>
  );
}
