const AVATAR_STYLES = [
  { bg: '#2E1065', ring: '#8B5CF6', accent: '#EC4899', glyph: 'zap' },
  { bg: '#172554', ring: '#3B82F6', accent: '#60A5FA', glyph: 'crown' },
  { bg: '#4A044E', ring: '#EC4899', accent: '#F472B6', glyph: 'star' },
  { bg: '#052E16', ring: '#22C55E', accent: '#86EFAC', glyph: 'shield' },
  { bg: '#450A0A', ring: '#EF4444', accent: '#FCA5A5', glyph: 'flame' },
  { bg: '#422006', ring: '#EAB308', accent: '#FDE047', glyph: 'diamond' },
  { bg: '#1E1B4B', ring: '#A855F7', accent: '#38BDF8', glyph: 'bolt' },
  { bg: '#134E4A', ring: '#14B8A6', accent: '#5EEAD4', glyph: 'spark' },
] as const;

interface AvatarProps {
  avatarId: number;
  size?: number;
  isBot?: boolean;
  className?: string;
}

export function Avatar({ avatarId, size = 36, isBot = false, className = '' }: AvatarProps) {
  const safeIndex = Math.max(0, Math.min(7, (avatarId - 1) % 8));
  const style = AVATAR_STYLES[safeIndex]!;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      className={`shrink-0 rounded-full ${className}`}
      aria-hidden="true"
    >
      <circle cx="20" cy="20" r="18.5" fill={style.bg} stroke={style.ring} strokeWidth="2.5" />
      {isBot ? (
        <g>
          <rect x="11" y="13" width="18" height="14" rx="4" fill={style.accent} />
          <circle cx="16.5" cy="19.5" r="2" fill={style.bg} />
          <circle cx="23.5" cy="19.5" r="2" fill={style.bg} />
          <rect x="16" y="23.5" width="8" height="1.6" rx="0.8" fill={style.bg} />
          <line x1="20" y1="9" x2="20" y2="13" stroke={style.accent} strokeWidth="2" />
          <circle cx="20" cy="8.5" r="2" fill="#F8FAFC" />
        </g>
      ) : style.glyph === 'crown' ? (
        <path d="M10 26L12 15L17 20L20 12L23 20L28 15L30 26H10Z" fill={style.accent} />
      ) : style.glyph === 'star' ? (
        <path
          d="M20 9L23.2 16.2L31 16.9L25.1 22L26.9 29.6L20 25.5L13.1 29.6L14.9 22L9 16.9L16.8 16.2L20 9Z"
          fill={style.accent}
        />
      ) : style.glyph === 'shield' ? (
        <path d="M20 9L30 13V21C30 26 25.5 29.5 20 31.5C14.5 29.5 10 26 10 21V13L20 9Z" fill={style.accent} />
      ) : style.glyph === 'flame' ? (
        <path
          d="M20 9C24 14 28 17 28 22.5C28 27 24.5 30.5 20 30.5C15.5 30.5 12 27 12 22.5C12 18.5 15 15.5 16.5 14C16.5 16.5 18 17.5 18 17.5C19 14.5 19.5 11.5 20 9Z"
          fill={style.accent}
        />
      ) : style.glyph === 'diamond' ? (
        <path d="M20 9L30 20L20 31L10 20L20 9Z" fill={style.accent} />
      ) : style.glyph === 'spark' ? (
        <path
          d="M20 8L22.6 17.4L32 20L22.6 22.6L20 32L17.4 22.6L8 20L17.4 17.4L20 8Z"
          fill={style.accent}
        />
      ) : (
        <path d="M22 9L12 21.5H19L17 31L28 18.5H21L22 9Z" fill={style.accent} />
      )}
    </svg>
  );
}
