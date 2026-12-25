import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession } from '@rythulink/api';
import { useLiveDriverProfile } from './hooks';
import { OnlineCard } from './OnlineCard';
import { rememberOnline } from './online';
import { useDelivery } from './store';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock('./alerts', () => ({
  enableTripAlerts: jest.fn(async () => undefined), registerPushIfAllowed: jest.fn(async () => undefined),
  countNewOffers: () => 0, ringNewTrips: jest.fn(),
}));

// Virtual-user finding: a driver went online on Home, opened Profile, and
// was shown (and counted) as offline again.
function ProfileTab() { useLiveDriverProfile(); return <Text>profile open</Text>; }

describe('the online switch and the saved driver profile', () => {
  const realFetch = globalThis.fetch;
  let client: QueryClient;
  let server: { is_online: boolean };
  let refuse: boolean;
  const page = (profile: boolean) => (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={client}>
        <ThemeProvider accent="delivery"><OnlineCard />{profile ? <ProfileTab /> : null}</ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
  beforeEach(() => {
    server = { is_online: false }; refuse = false;
    globalThis.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        if (refuse) return new Response('{"detail":"no"}', { status: 422 });
        server.is_online = JSON.parse(String(init.body)).is_online;
      }
      return new Response(JSON.stringify({ id: 'd', name: 'Ravi', approved: true, capacity_kg: 500, ...server }), { status: 200 });
    }) as unknown as typeof fetch;
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    client.setQueryData(['driver-profile'], { isOnline: false, name: 'Ravi', approved: true, capacityKg: 500 });
    useLangStore.setState({ lang: 'en' });
    useSession.setState({ loggedIn: true });
    useDelivery.setState({ isOnline: false });
  });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });
  const cached = () => (client.getQueryData(['driver-profile']) as { isOnline: boolean }).isOnline;

  it('stays online when Profile opens', async () => {
    const view = await render(page(false));
    await fireEvent.press(screen.getByRole('switch'));
    await waitFor(() => expect(server.is_online).toBe(true));
    await view.rerender(page(true));
    expect(screen.getByText('profile open')).toBeTruthy();
    await act(async () => { await new Promise((r) => { setTimeout(r, 20); }); });
    expect(useDelivery.getState().isOnline).toBe(true);
    expect(cached()).toBe(true);
  });

  it('goes back in both places when the server refuses', async () => {
    refuse = true;
    await render(page(false));
    await fireEvent.press(screen.getByRole('switch'));
    await waitFor(() => expect(useDelivery.getState().isOnline).toBe(false));
    expect(cached()).toBe(false);
  });

  it('a profile read that began before the tap cannot undo it', async () => {
    await render(page(false));
    let answer: (v: object) => void = () => undefined;
    void client.fetchQuery({
      queryKey: ['driver-profile'], staleTime: 0,
      queryFn: () => new Promise<object>((r) => { answer = r; }),
    }).catch(() => undefined);
    await act(async () => { rememberOnline(client, true); answer({ isOnline: false }); await new Promise((r) => { setTimeout(r, 10); }); });
    expect(cached()).toBe(true);
  });
});
