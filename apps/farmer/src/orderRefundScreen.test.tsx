import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession } from '@rythulink/api';
import { useFarmer } from './store';
import OrderScreen from '../app/order/[id]';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));

// The real screen, the real client, and a server row as the API sends it.
const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', shop_phone: '9876500010', shop_upi_id: 'sai@okbank',
  fulfilment: 'pickup', state: 'paid', payment_declared: true, item_total_paise: 90000,
  items: [{ product_id: 'p', product_name: 'Neem cake', qty: 1, price_paise: 90000, weight_kg: 25 }],
  pickup_code: '1234', created_at: '2026-12-23T10:00:00Z',
  refund_status: null, refund_paise: 0, cancelled_by: null, cancel_reason: null, payment_refused: false, ...over,
});

describe('farmer order screen: stuck payments (#710)', () => {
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
          <ThemeProvider accent="farmer"><OrderScreen /></ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>,
    );
    await waitFor(() => expect(screen.getAllByText(/900/).length).toBeGreaterThan(0));
  };
  // The last test's order must not show while this one loads.
  beforeEach(() => { useFarmer.getState().setOrders([]); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' }); });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('says what the shop owes and lets the farmer confirm it', async () => {
    await open({ state: 'cancelled', cancelled_by: 'shop', cancel_reason: 'damaged', refund_status: 'given', refund_method: 'cash', refund_paise: 90000 });
    expect(screen.getByText(/The shop cancelled this order: Bags are damaged/)).toBeTruthy();
    expect(screen.getByText(/gave ₹900 back in cash/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('No, not yet'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining('/refund-received'), body: { received: false } }]));
  });

  it('a farmer who tapped "I have paid" by mistake can take it back, in two taps', async () => {
    await open({ state: 'awaiting_payment', payment_method: 'upi' });
    await fireEvent.press(screen.getByLabelText('I have not paid. Cancel the order'));
    expect(sent).toHaveLength(0);
    expect(screen.getByText(/If you sent the money, do not cancel here/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('No money was sent. Cancel it'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining('/cancel'), body: { not_paid: true } }]));
  });

  it('when the shop says no money came, the farmer can pay, call, cancel or report', async () => {
    await open({ state: 'awaiting_payment', payment_declared: false, payment_refused: true });
    expect(screen.getByText(/The shop says your money has not come/)).toBeTruthy();
    for (const label of [/UPI.*900/, 'Call shop', 'Cancel order', 'Send report']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it('a paid order says how to stop it, in Telugu too', async () => {
    useLangStore.setState({ lang: 'te' });
    await open({});
    expect(screen.getByText(/ఈ ఆర్డర్ ఆపాలనుకుంటున్నారా/)).toBeTruthy();
    expect(screen.queryByText(/Call the shop/)).toBeNull();
  });

  it('cash is never called sent: it says how much to pay at the shop', async () => {
    await open({ state: 'awaiting_payment', payment_method: 'cash', payment_deadline: new Date(Date.now() + 40 * 60_000).toISOString() });
    expect(screen.getByText('You chose cash. Pay ₹900 at Sri Sai and collect your order.')).toBeTruthy();
    expect(screen.queryByText(/Payment sent/)).toBeNull();
    expect(screen.queryByText(/Pay within/)).toBeNull();
    expect(screen.queryByText('Pay the shop now')).toBeNull();
  });

  it('choosing cash changes the card at once, before the order is read again', async () => {
    await open({ state: 'awaiting_payment', payment_declared: false });
    const before = globalThis.fetch;
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => (init?.method === 'POST'
      ? before(url, init) : new Promise<Response>(() => undefined))) as unknown as typeof fetch;
    await fireEvent.press(screen.getByLabelText('Pay cash at the shop'));
    await waitFor(() => expect(screen.getByText(/You chose cash/)).toBeTruthy());
    expect(sent).toEqual([{ url: expect.stringContaining('/pay'), body: { method: 'cash' } }]);
    expect(screen.queryByLabelText('Pay cash at the shop')).toBeNull();
    expect(screen.queryByText(/Payment sent/)).toBeNull();
  });

  it('a UPI payment still says it is waiting for the shop, and stops saying so once paid', async () => {
    await open({ state: 'awaiting_payment', payment_method: 'upi' });
    expect(screen.getByText(/Payment sent. Waiting for the shop/)).toBeTruthy();
    client.setQueryData(['order', ID], (o: object) => ({ ...o, state: 'paid' }));
    await waitFor(() => expect(screen.queryByText(/Payment sent/)).toBeNull());
  });
});
