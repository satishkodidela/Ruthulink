import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession } from '@rythulink/api';
import { useShop } from './store';
import OrderScreen from '../app/order/[id]';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));

const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', farmer_name: 'Ravi', farmer_phone: '9876500020',
  fulfilment: 'pickup', state: 'paid', payment_declared: true, item_total_paise: 90000,
  items: [{ product_id: 'p', product_name: 'Neem cake', qty: 1, price_paise: 90000, weight_kg: 25 }],
  created_at: '2026-12-23T10:00:00Z',
  refund_status: null, refund_paise: 0, cancelled_by: null, cancel_reason: null, payment_refused: false, ...over,
});

describe('shop order screen: cancel and give money back (#710)', () => {
  const realFetch = globalThis.fetch;
  let sent: { url: string; body: unknown }[];
  let client: QueryClient;
  const open = async (over: Record<string, unknown>) => {
    sent = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(row(over)), { status: 200 });
    }) as unknown as typeof fetch;
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <QueryClientProvider client={client}>
          <ThemeProvider accent="shop"><OrderScreen /></ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.getAllByText(/Neem cake/).length).toBeGreaterThan(0));
  };
  // The last test's order must not show while this one loads.
  beforeEach(() => { useShop.getState().setOrders([]); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' }); });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('cancelling a paid order warns that the money goes back, then sends the reason code', async () => {
    await open({});
    await fireEvent.press(screen.getByLabelText('Cancel this order'));
    expect(sent).toHaveLength(0);
    expect(screen.getByText(/you give it back to the farmer yourself/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Cancel this order')); // no reason yet
    expect(sent).toHaveLength(0);
    await fireEvent.press(screen.getByText('Bags are damaged'));
    expect(screen.getByText(/will not go back on sale/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Cancel this order'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining('/shop-cancel'), body: { reason: 'damaged' } }]));
  });

  it('asks whether a declared payment came before cancelling', async () => {
    await open({ state: 'awaiting_payment', payment_method: 'upi' });
    await fireEvent.press(screen.getByLabelText('Cancel this order'));
    await fireEvent.press(screen.getByText('Shop closed'));
    await fireEvent.press(screen.getByLabelText('Cancel this order'));
    expect(sent).toHaveLength(0);
    await fireEvent.press(screen.getByText('No, it did not come'));
    await fireEvent.press(screen.getByLabelText('Cancel this order'));
    await waitFor(() => expect(sent[0]?.body).toEqual({ reason: 'shop_closed', payment_received: false }));
  });

  it('"the money has not come" takes two taps', async () => {
    await open({ state: 'awaiting_payment', payment_method: 'upi' });
    await fireEvent.press(screen.getByLabelText('The money has not come'));
    expect(sent).toHaveLength(0);
    await fireEvent.press(screen.getByLabelText('The money has not come'));
    await waitFor(() => expect(sent[0]?.url).toContain('/payment-not-received'));
  });

  it('records how the money was given back', async () => {
    await open({ state: 'cancelled', cancelled_by: 'shop', cancel_reason: 'damaged', refund_status: 'due', refund_paise: 90000 });
    expect(screen.getByText('Give ₹900 back to the farmer')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('I gave it back in cash'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining('/refund-given'), body: { method: 'cash' } }]));
  });

  it('cannot cancel once the bags left the shop', async () => {
    await open({ state: 'collected' });
    expect(screen.queryByLabelText('Cancel this order')).toBeNull();
  });

  const bagItem = (over: Record<string, unknown> = {}) => ({
    product_id: 'p', product_name: 'Neem cake', qty: 1, price_paise: 90000, weight_kg: 25,
    bagPhoto: { id: 'b1', company: 'Godavari', batchNo: 'B-1042', printedPricePaise: 95000, takenAt: '2026-11-01T10:00:00Z', unit: 'bag',
      thumbUrl: '/api/v1/bag-photos/b1/thumb?token=1.a', frontUrl: '/api/v1/bag-photos/b1/front?token=1.a', labelUrl: null, ...over },
  });

  it('says which bag the farmer saw, so the same batch is given (#810)', async () => {
    await open({ state: 'ready', items: [bagItem()] });
    expect(screen.getByText('The bag the farmer was shown')).toBeTruthy();
    expect(screen.getByText('Company: Godavari')).toBeTruthy();
    expect(screen.getByText('Batch no.: B-1042')).toBeTruthy();
    expect(screen.getByText(/Give the same company and batch/)).toBeTruthy();
  });

  it('has no instruction once the bag is gone, and no card without a photo (#810)', async () => {
    await open({ state: 'collected', items: [bagItem({ batchNo: null, unit: 'pack' })] });
    expect(screen.getByText('This pack has no batch number')).toBeTruthy();
    expect(screen.queryByText(/Give the same company and batch/)).toBeNull();
    await screen.unmount(); client.clear();
    await open({ state: 'ready' });
    expect(screen.queryByText(/the farmer was shown/)).toBeNull();
  });
});
