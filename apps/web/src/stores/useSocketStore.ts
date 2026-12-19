import { ERROR_CODES, type ClientToServerEvents, type ServerToClientEvents } from '@ludo/shared';
import { io, type Socket } from 'socket.io-client';
import { create } from 'zustand';
import { api } from '../lib/api';
import { webEnv } from '../lib/env';
import { useAuthStore } from './useAuthStore';

export type GameClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

interface SocketState {
  socket: GameClientSocket | null;
  connected: boolean;
  reconnecting: boolean;
  replacedReason: string | null;
  kickedReason: string | null;
  connect: (socketToken: string) => GameClientSocket;
  disconnect: () => void;
  reconnectHere: (socketToken: string) => GameClientSocket;
  clearNotices: () => void;
}

export const useSocketStore = create<SocketState>((set, get) => ({
  socket: null,
  connected: false,
  reconnecting: false,
  replacedReason: null,
  kickedReason: null,

  connect: (socketToken: string) => {
    const existing = get().socket;
    if (existing && (existing.connected || existing.active) && !get().replacedReason && !get().kickedReason) {
      return existing;
    }
    if (existing) {
      existing.removeAllListeners();
      existing.disconnect();
    }

    let refreshingToken = false;
    let refreshAttempted = false;

    const socket: GameClientSocket = io(webEnv.socketUrl || undefined, {
      auth: { token: socketToken },
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5_000,
      randomizationFactor: 0.4,
    });

    socket.on('connect', () => {
      refreshAttempted = false;
      set({ connected: true, reconnecting: false, replacedReason: null, kickedReason: null });
    });

    socket.on('connect_error', (err) => {
      if (err.message === ERROR_CODES.UNAUTHORIZED && !refreshingToken && !refreshAttempted) {
        // Auto-refresh expired 15m socketToken via session cookie before giving up.
        refreshingToken = true;
        refreshAttempted = true;
        void api
          .getMe()
          .then((res) => {
            useAuthStore.getState().setSocketToken(res.socketToken);
            useAuthStore.getState().setWalletBalance(res.wallet.balance);
            socket.auth = { token: res.socketToken };
            if (!get().replacedReason && !get().kickedReason) {
              socket.connect();
            }
          })
          .catch(() => {
            socket.io.opts.reconnection = false;
            socket.disconnect();
            void useAuthStore.getState().logout();
          })
          .finally(() => {
            refreshingToken = false;
          });
      } else if (err.message === ERROR_CODES.USER_BANNED) {
        socket.io.opts.reconnection = false;
        socket.disconnect();
        set({ connected: false, reconnecting: false, kickedReason: 'Account suspended' });
      }
    });

    socket.on('disconnect', (reason) => {
      const intentional = reason === 'io client disconnect';
      const replaced = get().replacedReason !== null;
      const kicked = get().kickedReason !== null;
      set({
        connected: false,
        reconnecting: !intentional && !replaced && !kicked,
      });
    });

    socket.io.on('reconnect_attempt', () => {
      if (!get().replacedReason && !get().kickedReason) {
        set({ reconnecting: true });
      }
    });

    socket.on('session:replaced', ({ reason }) => {
      // Disable auto-reconnect permanently until the user explicitly chooses "Reconnect here".
      socket.io.opts.reconnection = false;
      socket.disconnect();
      set({
        connected: false,
        reconnecting: false,
        replacedReason: reason,
      });
    });

    socket.on('session:kicked', ({ reason }) => {
      socket.io.opts.reconnection = false;
      socket.disconnect();
      set({
        connected: false,
        reconnecting: false,
        kickedReason: reason,
      });
    });

    set({ socket, replacedReason: null, kickedReason: null });
    return socket;
  },

  disconnect: () => {
    const existing = get().socket;
    if (existing) {
      existing.io.opts.reconnection = false;
      existing.removeAllListeners();
      existing.disconnect();
    }
    set({ socket: null, connected: false, reconnecting: false });
  },

  reconnectHere: (socketToken: string) => {
    set({ replacedReason: null, kickedReason: null });
    return get().connect(socketToken);
  },

  clearNotices: () => set({ replacedReason: null, kickedReason: null }),
}));
