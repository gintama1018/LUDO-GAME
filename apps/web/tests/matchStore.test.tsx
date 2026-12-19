import { createInitialMatch } from '@ludo/engine';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionReplacedModal } from '../src/components/SessionReplacedModal';
import { useAuthStore } from '../src/stores/useAuthStore';
import { useMatchStore } from '../src/stores/useMatchStore';
import { useSocketStore, type GameClientSocket } from '../src/stores/useSocketStore';

function createMockSocket() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const emitWithAck = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true }));

  const socket = {
    connected: true,
    on: (ev: string, fn: (...args: unknown[]) => void) => {
      if (!handlers.has(ev)) handlers.set(ev, new Set());
      handlers.get(ev)!.add(fn);
    },
    off: (ev: string, fn: (...args: unknown[]) => void) => {
      handlers.get(ev)?.delete(fn);
    },
    emitWithAck,
    trigger: (ev: string, ...args: unknown[]) => {
      for (const fn of handlers.get(ev) ?? []) fn(...args);
    },
  };
  return { socket: socket as unknown as GameClientSocket, trigger: socket.trigger, emitWithAck };
}

describe('useMatchStore reconnect, snapshot sync, and session:replaced', () => {
  beforeEach(() => {
    useMatchStore.getState().reset();
    useSocketStore.setState({
      socket: null,
      connected: false,
      reconnecting: false,
      replacedReason: null,
      kickedReason: null,
    });
    useAuthStore.setState({ socketToken: 'sock-tok-123' });
  });

  it('toggles reconnect banner on disconnect, syncs snapshot on reconnect, and ignores stale versions', async () => {
    const mock = createMockSocket();
    const initial = createInitialMatch({
      matchId: 'm-sync-1',
      mode: 'QUICK_2P',
      nowMs: 1_700_000_010_000,
      players: [
        { userId: 'u1', isBot: false, displayName: 'Sonu', avatarId: 1 },
        { userId: 'u2', isBot: false, displayName: 'Ananya', avatarId: 2 },
      ],
    });
    const syncedSnapshot = { ...initial, stateVersion: 4 };
    mock.emitWithAck.mockResolvedValueOnce({ ok: true, state: syncedSnapshot });

    const unbind = useMatchStore.getState().bindSocketEvents(mock.socket, 'm-sync-1');
    mock.trigger('match:state_snapshot', { state: { ...initial, stateVersion: 2 } });
    expect(useMatchStore.getState().matchState?.stateVersion).toBe(2);

    // Out-of-order stale dice roll must be ignored cleanly.
    mock.trigger('match:dice_rolled', {
      matchId: 'm-sync-1',
      stateVersion: 1,
      seat: 0,
      dice: 6,
      legalTokenIndices: [0],
      tripleSixCancelled: false,
      turnPassed: false,
      nextActiveSeat: 0,
      turnExpiresAtMs: 1_700_000_025_000,
      serverNowMs: 1_700_000_010_000,
    });
    expect(useMatchStore.getState().matchState?.stateVersion).toBe(2);

    // Disconnect displays banner; reconnect calls match:sync and hydrates version 4!
    mock.trigger('disconnect');
    expect(useMatchStore.getState().reconnectingBanner).toBe(true);

    mock.trigger('connect');
    await vi.waitFor(() => {
      expect(mock.emitWithAck).toHaveBeenCalledWith('match:sync', { matchId: 'm-sync-1' });
      expect(useMatchStore.getState().matchState?.stateVersion).toBe(4);
      expect(useMatchStore.getState().reconnectingBanner).toBe(false);
    });

    unbind();
  });

  it('renders SessionReplacedModal with Reconnect here action when replacedReason is set', () => {
    useSocketStore.setState({
      replacedReason: 'Connected from another tab or device',
      kickedReason: null,
    });

    render(<SessionReplacedModal />);
    expect(screen.getByText(/Active in another tab or device/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reconnect here/i })).toBeInTheDocument();
  });
});
