import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../src/App';
import { useAuthStore } from '../src/stores/useAuthStore';
import { useSocketStore } from '../src/stores/useSocketStore';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe('Route guards and invite redirects', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          String(input).includes('/admin/overview')
            ? { onlineSockets: 1, activeMatches: 0, queuedPlayers: 0, totalUsersToday: 1 }
            : { users: [] },
      })),
    );
    useSocketStore.setState({
      socket: null,
      connected: false,
      reconnecting: false,
      replacedReason: null,
      kickedReason: null,
    });
  });

  it('redirects unauthenticated invite links through /join/:code -> /room/:code -> /login?next=...', () => {
    useAuthStore.setState({ user: null, initialized: true, socketToken: null });
    render(
      <MemoryRouter initialEntries={['/join/k7m9pq']}>
        <AppRoutes />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('loc')).toHaveTextContent('/login?next=%2Froom%2FK7M9PQ');
    expect(screen.getByText(/Free-to-Play Social Game/i)).toBeInTheDocument();
  });

  it('redirects non-admin PLAYER away from /admin back to /', () => {
    useAuthStore.setState({
      initialized: true,
      socketToken: 'tok',
      walletBalance: 500,
      user: {
        id: 'u-1',
        displayName: 'Sonu',
        avatarId: 1,
        role: 'PLAYER',
        status: 'ACTIVE',
        gamesPlayed: 0,
        gamesWon: 0,
      },
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AppRoutes />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('loc')).toHaveTextContent(/^\/$/);
    expect(screen.getByText(/2-Player Quick Match/i)).toBeInTheDocument();
  });

  it('allows ADMIN user onto /admin console', async () => {
    useAuthStore.setState({
      initialized: true,
      socketToken: 'tok',
      walletBalance: 500,
      user: {
        id: 'u-admin',
        displayName: 'Admin',
        avatarId: 2,
        role: 'ADMIN',
        status: 'ACTIVE',
        gamesPlayed: 0,
        gamesWon: 0,
      },
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AppRoutes />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('loc')).toHaveTextContent('/admin');
    expect(await screen.findByText(/Admin Console/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByText('1').length).toBeGreaterThanOrEqual(2);
    });
  });
});
