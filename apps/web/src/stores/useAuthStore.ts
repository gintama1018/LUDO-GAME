import { create } from 'zustand';
import { api, type PublicUser } from '../lib/api';

interface AuthState {
  user: PublicUser | null;
  walletBalance: number;
  activeMatchId: string | null;
  socketToken: string | null;
  initialized: boolean;
  loading: boolean;
  hydrate: () => Promise<void>;
  loginWithGoogle: (idToken: string) => Promise<void>;
  loginWithDev: (username: string, role: 'PLAYER' | 'ADMIN') => Promise<void>;
  logout: () => Promise<void>;
  setWalletBalance: (balance: number) => void;
  setActiveMatchId: (matchId: string | null) => void;
  setSocketToken: (token: string | null) => void;
  setUser: (user: PublicUser) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  walletBalance: 0,
  activeMatchId: null,
  socketToken: null,
  initialized: false,
  loading: false,

  hydrate: async () => {
    try {
      const res = await api.getMe();
      set({
        user: res.user,
        walletBalance: res.wallet.balance,
        activeMatchId: res.activeMatchId ?? null,
        socketToken: res.socketToken,
        initialized: true,
      });
    } catch {
      set({
        user: null,
        walletBalance: 0,
        activeMatchId: null,
        socketToken: null,
        initialized: true,
      });
    }
  },

  loginWithGoogle: async (idToken: string) => {
    set({ loading: true });
    try {
      const res = await api.loginWithGoogle({
        idToken,
        ageConfirmed: true,
        termsAccepted: true,
      });
      set({
        user: res.user,
        walletBalance: res.wallet.balance,
        activeMatchId: res.activeMatchId ?? null,
        socketToken: res.socketToken,
        initialized: true,
        loading: false,
      });
    } catch (error) {
      set({ loading: false });
      throw error;
    }
  },

  loginWithDev: async (username: string, role: 'PLAYER' | 'ADMIN') => {
    set({ loading: true });
    try {
      const res = await api.loginWithDev({ username, role });
      set({
        user: res.user,
        walletBalance: res.wallet.balance,
        activeMatchId: res.activeMatchId ?? null,
        socketToken: res.socketToken,
        initialized: true,
        loading: false,
      });
    } catch (error) {
      set({ loading: false });
      throw error;
    }
  },

  logout: async () => {
    try {
      await api.logout();
    } finally {
      set({
        user: null,
        walletBalance: 0,
        activeMatchId: null,
        socketToken: null,
        initialized: true,
      });
    }
  },

  setWalletBalance: (walletBalance) => set({ walletBalance }),
  setActiveMatchId: (activeMatchId) => set({ activeMatchId }),
  setSocketToken: (socketToken) => set({ socketToken }),
  setUser: (user) => set({ user }),
}));
