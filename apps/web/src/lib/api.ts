import type { PrivateRoomSnapshot } from '@ludo/shared';
import { webEnv } from './env';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  public constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface PublicUser {
  id: string;
  displayName: string;
  avatarId: number;
  role: 'PLAYER' | 'ADMIN';
  status: 'ACTIVE' | 'BANNED';
  gamesPlayed: number;
  gamesWon: number;
}

export interface AuthResponse {
  user: PublicUser;
  wallet: { balance: number };
  socketToken: string;
  activeMatchId?: string | null;
}

export interface LedgerEntryDto {
  id: string;
  txGroupId: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: number;
  balanceAfter: number;
  entryType: string;
  referenceId: string | null;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface MatchHistoryDto {
  matchId: string;
  mode: 'QUICK_2P' | 'QUICK_4P' | 'PRIVATE';
  roomCode: string | null;
  entryFee: number;
  prizePool: number;
  status: string;
  winnerUserId: string | null;
  totalTurns: number;
  startedAt: string;
  endedAt: string | null;
  seatIndex: number;
  color: 'RED' | 'GREEN' | 'YELLOW' | 'BLUE';
  finalRank: number | null;
  payoutAmount: number;
  forfeited: boolean;
  capturesMade: number;
}

export interface AdminOverviewDto {
  onlineSockets: number;
  activeMatches: number;
  queuedPlayers: number;
  totalUsersToday: number;
}

export interface AdminMatchAuditDto {
  match: {
    id: string;
    mode: string;
    roomCode: string | null;
    entryFee: number;
    prizePool: number;
    status: string;
    winnerUserId: string | null;
    totalTurns: number;
    startedAt: string;
    endedAt: string | null;
  };
  players: {
    seatIndex: number;
    userId: string | null;
    isBot: boolean;
    displayName: string;
    color: string;
    finalRank: number | null;
    payoutAmount: number;
    forfeited: boolean;
    capturesMade: number;
  }[];
  events: unknown[];
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${webEnv.apiBaseUrl}${path}`;
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    message?: string;
  };

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error ?? data.code ?? 'INTERNAL_ERROR',
      data.message ?? `Request failed (${res.status})`,
    );
  }
  return data as T;
}

export const api = {
  getMe: () => apiRequest<AuthResponse>('/api/v1/auth/me'),

  loginWithGoogle: (payload: { idToken: string; ageConfirmed: true; termsAccepted: true }) =>
    apiRequest<AuthResponse>('/api/v1/auth/google', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginWithDev: (payload: { username: string; role: 'PLAYER' | 'ADMIN' }) =>
    apiRequest<AuthResponse>('/api/v1/auth/dev', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () => apiRequest<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),

  updateProfile: (payload: { displayName?: string; avatarId?: number }) =>
    apiRequest<{ user: PublicUser }>('/api/v1/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getLedger: (cursor?: string, limit = 20) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    return apiRequest<{ balance: number; entries: LedgerEntryDto[]; nextCursor: string | null }>(
      `/api/v1/wallet/ledger?${qs.toString()}`,
    );
  },

  claimDailyBonus: () =>
    apiRequest<{ claimed: boolean; alreadyClaimed: boolean; utcDate: string; balance: number }>(
      '/api/v1/wallet/daily-bonus',
      { method: 'POST' },
    ),

  getMatchHistory: (limit = 20) =>
    apiRequest<{ matches: MatchHistoryDto[] }>(`/api/v1/matches/history?limit=${limit}`),

  createRoom: (payload: { maxPlayers: 2 | 4; entryFee: number }) =>
    apiRequest<{
      roomCode: string;
      shareUrl: string;
      expiresAtMs: number;
      room: PrivateRoomSnapshot;
    }>('/api/v1/rooms/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRoom: (code: string) =>
    apiRequest<{ room: PrivateRoomSnapshot }>(`/api/v1/rooms/${encodeURIComponent(code)}`),

  getAdminOverview: () => apiRequest<AdminOverviewDto>('/api/v1/admin/overview'),

  searchAdminUsers: (q: string) =>
    apiRequest<{ users: PublicUser[] }>(`/api/v1/admin/users?q=${encodeURIComponent(q)}`),

  banAdminUser: (userId: string, payload: { banned: boolean; reason: string }) =>
    apiRequest<{ user: PublicUser }>(`/api/v1/admin/users/${userId}/ban`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  inspectAdminMatch: (matchId: string) =>
    apiRequest<AdminMatchAuditDto>(`/api/v1/admin/matches/${encodeURIComponent(matchId)}`),
};
