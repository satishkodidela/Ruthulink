import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession, type OrderState } from '@rythulink/api';
import { billChange, billSource } from './ShopBillCard';
import { useShop } from './store';
import OrderScreen from '../app/order/[id]';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const LINK = '/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=1.a';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));
const mockPick = jest.fn();
const mockUpload = jest.fn();
jest.mock('./lib', () => ({
  ...jest.requireActual('./lib'), pickPhoto: () => mockPick(), uploadPhoto: (p: unknown) => mockUpload(p),
}));

const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', farmer_name: 'Lakshmi', village_name: 'Kothapalli',
  fulfilment: 'pickup', state: 'collected', payment_declared: true, item_total_paise: 90000,
  items: [{ product_id: 'p', product_name: 'Neem cake', qty: 1, price_paise: 90000, weight_kg: 25 }],
  created_at: '2026-07-02T10:00:00Z', bill_photo_url: null, ...over,
});

describe('when a shop can add or change the bill', () => {
  const change = (state: OrderState, billPhotoUrl?: string) => billChange({ state, billPhotoUrl });
  it('follows the server: replace until the bags leave, then only add a missing one', () => {
    expect(change('ready')).toBe('add');
    expect(change('ready', LINK)).toBe('retake');
    for (const state of ['out_for_delivery', 'collected', 'delivered', 'disputed'] as const) {
      expect(change(state)).toBe('add');
      expect(change(state, LINK)).toBeNull();
    }
    for (const state of ['requested', 'awaiting_payment', 'paid', 'cancelled', 'returned'] as const) {
      expect(change(state)).toBeNull();
    }
  });
  it('opens our own links and local photos, nothing else', () => {
    expect(billSource(LINK)).toMatch(/^https?:\/\/.*token=1\.a$/);
    expect(billSource('file:///bill.jpg')).toBe('file:///bill.jpg');
    expect(billSource('bill.jpg')).toBeNull();
    expect(billSource(undefined)).toBeNull();
  });
});

describe('the bill on the shop\'s order screen', () => {
  const realFetch = globalThis.fetch;
  let client: QueryClient;
  let sent: { url: string; body: unknown }[];
  let current: Record<string, unknown>;
  let refuse: number;
  const open = async (over: Record<string, unknown>) => {
    sent = []; refuse = 0; current = row(over);
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)); sent.push({ url, body });
        if (refuse) return new Response(JSON.stringify({ detail: 'This order already has its bill' }), { status: refuse });
        current = { ...current, ...body };
      }
      return new Response(JSON.stringify(current), { status: 200 });
    }) as unknown as typeof fetch;
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <QueryClientProvider client={client}>
          <ThemeProvider accent="shop"><OrderScreen /></ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.getAllByText(/900/).length).toBeGreaterThan(0));
  };
  beforeEach(() => {
    mockPick.mockReset().mockResolvedValue({ kind: 'picked', photo: { uri: 'file:///b.jpg', name: 'b.jpg', mimeType: 'image/jpeg' } });
    mockUpload.mockReset().mockResolvedValue(LINK);
    useShop.setState({ orders: [] }); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' });
  });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('adds a missing bill after handover, after a look at the photo', async () => {
    await open({});
    expect(screen.getByText(/The farmer cannot see a bill/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Upload bill photo'));
    await waitFor(() => expect(screen.getByText(/you cannot change it later/)).toBeTruthy());
    expect(mockUpload).not.toHaveBeenCalled(); // nothing leaves the phone before the look
    await fireEvent.press(screen.getByLabelText('Send to the farmer'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining(`/orders/${ID}/bill`), body: { bill_photo_url: LINK } }]));
    await waitFor(() => expect(screen.getByText(/The farmer can open this bill/)).toBeTruthy());
    expect(screen.queryByLabelText('Upload bill photo')).toBeNull();
    expect(screen.queryByLabelText('Retake bill photo')).toBeNull();
  });

  it('the shop can see its own bill on a finished order', async () => {
    await open({ bill_photo_url: LINK });
    expect(screen.queryByLabelText('Bill photo')).toBeNull(); // downloaded only when asked for
    await fireEvent.press(screen.getByLabelText('View bill'));
    expect(screen.getByLabelText('Bill photo').props.source.uri).toContain(LINK);
    await fireEvent(screen.getByLabelText('Bill photo'), 'error');
    expect(screen.getByText(/The photo did not open/)).toBeTruthy();
  });

  it('before the bags leave, a wrong photo can be taken again', async () => {
    await open({ state: 'ready', bill_photo_url: LINK });
    await fireEvent.press(screen.getByLabelText('Retake bill photo'));
    await waitFor(() => expect(screen.getByText(/The farmer will see this photo/)).toBeTruthy());
  });

  it('a failed upload or a refusal is said, and the photo is kept', async () => {
    await open({});
    mockUpload.mockResolvedValueOnce(null);
    await fireEvent.press(screen.getByLabelText('Upload bill photo'));
    await waitFor(() => expect(screen.getByLabelText('Send to the farmer')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Send to the farmer'));
    await waitFor(() => expect(screen.getByText('Upload failed. Please try again.')).toBeTruthy());
    refuse = 409;
    await fireEvent.press(screen.getByLabelText('Send to the farmer'));
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('Upload failed. Please try again.')).toBeNull());
    expect(screen.getByLabelText('Send to the farmer')).toBeTruthy();
    refuse = 0;
    await fireEvent.press(screen.getByLabelText('Send to the farmer'));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(mockUpload).toHaveBeenCalledTimes(2); // the photo already up is not sent again
  });

  it('says nothing about a bill on an order that was never sold', async () => {
    await open({ state: 'cancelled' });
    expect(screen.queryByText('Bill photo')).toBeNull();
  });
});
