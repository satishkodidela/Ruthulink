import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession, type Order } from '@rythulink/api';
import { useFarmer } from './store';
import { billStatus, billUrl, clearSharedBills, shareBill } from './bill';
import BillPage from '../app/bill/[id]';
import OrderScreen from '../app/order/[id]';
import Orders from '../app/orders';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
const LINK = '/api/v1/files/0b7c6e2e-1111-4a2b-9c3d-123456789abc?token=1.a';
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));

const mockDownload = jest.fn();
const mockDelete = jest.fn();
const mockShare = jest.fn();
const mockCanShare = jest.fn();
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'cache' },
  Directory: class { exists = true; uri: string; constructor(...p: string[]) { this.uri = p.join('/'); } create() {} delete() { mockDelete(this.uri); } },
  File: class {
    uri: string;
    constructor(folder: { uri: string }, name: string) { this.uri = `${folder.uri}/${name}`; }
    static downloadFileAsync(url: string, to: { uri: string }) { return mockDownload(url, to.uri).then(() => to); }
  },
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: () => mockCanShare(),
  shareAsync: (uri: string, options: unknown) => mockShare(uri, options),
}));

const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', shop_phone: '9876500010', fulfilment: 'pickup', state: 'collected',
  item_total_paise: 90000, items: [{ product_id: 'p', product_name: 'Neem cake', qty: 1, price_paise: 90000, weight_kg: 25 }],
  created_at: '2026-07-02T10:00:00Z', bill_photo_url: null, ...over,
});

beforeEach(() => {
  mockPush.mockReset(); mockDelete.mockReset();
  mockDownload.mockReset().mockResolvedValue(undefined);
  mockShare.mockReset().mockResolvedValue(undefined);
  mockCanShare.mockReset().mockResolvedValue(true);
});

describe('what the farmer is told about the bill', () => {
  const order = (state: Order['state'], billPhotoUrl?: string) => ({ state, billPhotoUrl });
  it('ready when there is one, missing only once the bags are with the farmer', () => {
    expect(billStatus(order('ready', LINK))).toBe('ready');
    expect(billStatus(order('delivered', LINK))).toBe('ready');
    expect(billStatus(order('collected'))).toBe('missing');
    expect(billStatus(order('disputed'))).toBe('missing');
    for (const state of ['requested', 'awaiting_payment', 'paid', 'ready', 'out_for_delivery', 'cancelled'] as const) {
      expect(billStatus(order(state))).toBeNull();
    }
  });
  it('a local file name is not a link', () => {
    expect(billUrl({ billPhotoUrl: 'photo.jpg' })).toBeNull();
    expect(billUrl({ billPhotoUrl: LINK })).toMatch(/^https?:\/\/.*token=1\.a$/);
  });
});

describe('sharing sends the photo, never the link', () => {
  it('downloads a copy and hands that file to the share sheet', async () => {
    expect(await shareBill('https://x/api/v1/files/1?token=t', ID, 'Share bill')).toBe(true);
    expect(mockDelete).toHaveBeenCalledWith('cache/shared-bills'); // the last copy goes first
    expect(mockShare).toHaveBeenCalledWith('cache/shared-bills/bill-0a1b2c3d.jpg',
      { mimeType: 'image/jpeg', dialogTitle: 'Share bill' });
    expect(JSON.stringify(mockShare.mock.calls)).not.toContain('token=');
  });
  it('says so when it cannot', async () => {
    mockDownload.mockRejectedValue(new Error('404'));
    expect(await shareBill('https://x/1', ID, 't')).toBe(false);
    expect(mockShare).not.toHaveBeenCalled();
    mockCanShare.mockResolvedValue(false);
    expect(await shareBill('https://x/1', ID, 't')).toBe(false);
  });
  it('logout can remove the copies', () => {
    clearSharedBills();
    expect(mockDelete).toHaveBeenCalledWith('cache/shared-bills');
  });
});

describe('the bill on the farmer screens', () => {
  const realFetch = globalThis.fetch;
  let client: QueryClient;
  const open = async (Page: React.ComponentType, over: Record<string, unknown>) => {
    globalThis.fetch = jest.fn(async (url: string) => new Response(
      JSON.stringify(/\/orders(\?|$)/.test(url) ? [row(over)] : row(over)), { status: 200 })) as unknown as typeof fetch;
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <QueryClientProvider client={client}>
          <ThemeProvider accent="farmer"><Page /></ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.getAllByText(/900/).length).toBeGreaterThan(0));
  };
  beforeEach(() => { useFarmer.getState().setOrders([]); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' }); });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('a past order opens its bill', async () => {
    await open(OrderScreen, { bill_photo_url: LINK });
    await fireEvent.press(screen.getByLabelText('View bill'));
    expect(mockPush).toHaveBeenCalledWith(`/bill/${ID}`);
  });

  it('a past order without a bill says so and offers a call, with no empty button', async () => {
    await open(OrderScreen, {});
    expect(screen.getByText(/The shop has not added a bill photo/)).toBeTruthy();
    expect(screen.getByLabelText('Call shop')).toBeTruthy();
    expect(screen.queryByLabelText('View bill')).toBeNull();
  });

  it('an order still being packed says nothing about a bill', async () => {
    await open(OrderScreen, { state: 'paid' });
    expect(screen.queryByText("Shop's bill")).toBeNull();
  });

  it('the orders list marks the ones with a bill', async () => {
    await open(Orders, { bill_photo_url: LINK });
    expect(screen.getByText('Bill photo')).toBeTruthy();
  });

  it('shows the photo, makes it bigger and shares it', async () => {
    await open(BillPage, { bill_photo_url: LINK });
    const photo = () => screen.getByLabelText('Bill photo: Sri Sai');
    expect(photo().props.source.uri).toContain(LINK);
    const small = photo().props.style.width;
    await fireEvent.press(screen.getByLabelText('Make it bigger'));
    expect(photo().props.style.width).toBeGreaterThan(small * 2);
    await fireEvent.press(screen.getByLabelText('Share bill'));
    await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1));
  });

  it('a photo that will not open says so, and Try again reads the order again', async () => {
    await open(BillPage, { bill_photo_url: LINK });
    await fireEvent(screen.getByLabelText('Bill photo: Sri Sai'), 'error');
    expect(screen.getByText(/The bill photo did not open/)).toBeTruthy();
    expect(screen.queryByLabelText('Share bill')).toBeNull();
    const calls = (globalThis.fetch as jest.Mock).mock.calls.length;
    await fireEvent.press(screen.getByLabelText('Try again'));
    await waitFor(() => expect(screen.getByLabelText('Bill photo: Sri Sai')).toBeTruthy());
    expect((globalThis.fetch as jest.Mock).mock.calls.length).toBeGreaterThan(calls);
  });

  it('sharing that fails is said, in Telugu too', async () => {
    mockDownload.mockRejectedValue(new Error('offline'));
    useLangStore.setState({ lang: 'te' });
    await open(BillPage, { bill_photo_url: LINK });
    await fireEvent.press(screen.getByLabelText('బిల్లు పంపండి'));
    await waitFor(() => expect(screen.getByText(/బిల్లు పంపలేదు/)).toBeTruthy());
  });
});
