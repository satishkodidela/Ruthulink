import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession } from '@rythulink/api';
import Trip from '../app/trip/[id]';
import { UpiCard } from './UpiCard';
import { useDelivery } from './store';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));
jest.mock('./location', () => ({
  useShareTripLocation: () => ({ active: false, sharing: false, asking: false, enable: jest.fn() }),
  handoverPoint: async () => null,
}));

// The real screen, the real client, and a server row as the API sends it.
const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', shop_phone: '9876500010', driver_name: 'Ravi',
  farmer_name: 'Lakshmi', farmer_phone: '9876500020', village_name: 'Kothapalli', address: 'By the temple',
  fulfilment: 'delivery', state: 'awaiting_payment', pay_plan: 'fee_first', payment_declared: false,
  item_total_paise: 90000, delivery_fee_paise: 18000, fee_received: false,
  items: [{ product_id: 'p', product_name: 'Neem cake', qty: 2, price_paise: 45000, weight_kg: 25 }],
  pickup_code: '1234', delivery_otp: '', created_at: '2026-12-25T10:00:00Z',
  payment_deadline: new Date(Date.now() + 40 * 60_000).toISOString(), ...over,
});

const realFetch = globalThis.fetch;
let sent: { url: string; body: unknown }[];
let client: QueryClient;
const wrap = (node: React.ReactNode) => (
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
    <QueryClientProvider client={client}><ThemeProvider accent="delivery">{node}</ThemeProvider></QueryClientProvider>
  </SafeAreaProvider>
);
const serve = (over: Record<string, unknown>) => {
  sent = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(row(over)), { status: 200 });
  }) as unknown as typeof fetch;
};
const open = async (over: Record<string, unknown>) => {
  serve(over);
  await render(wrap(<Trip />));
  await waitFor(() => expect(screen.getAllByText(/Sri Sai/).length).toBeGreaterThan(0));
};
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  useDelivery.getState().reset(); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' });
});
afterEach(() => { client.clear(); globalThis.fetch = realFetch; });

describe('fee first: the driver\'s trip', () => {
  it('says not to start until the fee comes, and has no way on to the shop', async () => {
    await open({});
    expect(screen.getByText(/Do not start yet/)).toBeTruthy();
    expect(screen.getByLabelText('Waiting for your fee')).toBeTruthy();
    expect(screen.queryByLabelText(/has come/)).toBeNull();
  });

  it('asks the driver to check the UPI app, and sends either answer', async () => {
    await open({ payment_declared: true });
    expect(screen.getByText(/₹180 is sent. Check your UPI app/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('₹180 has come'));
    await waitFor(() => expect(sent.map((s) => s.url.split('/').at(-1))).toEqual(['confirm-fee']));
    await waitFor(() => expect(screen.getByLabelText('It has not come')).toBeEnabled());
    await fireEvent.press(screen.getByLabelText('It has not come'));
    await waitFor(() => expect(sent.map((s) => s.url.split('/').at(-1))).toEqual(['confirm-fee', 'fee-not-received']));
  });

  it('keeps the bags: no code box until the shop has the money', async () => {
    await open({ state: 'out_for_delivery', fee_received: true, payment_declared: true });
    expect(screen.getByText(/Do not leave the bags yet/)).toBeTruthy();
    expect(screen.getByText(/Sri Sai is checking/)).toBeTruthy();
    expect(screen.queryByLabelText(/code/i)).toBeNull();
    expect(screen.getByLabelText('Waiting for the bag money')).toBeDisabled();
  });

  it('opens the code box once the shop has the money, and never asks about the fee again', async () => {
    await open({ state: 'out_for_delivery', fee_received: true, bags_paid_at: '2026-12-25T11:00:00Z' });
    expect(screen.getByText(/The shop has the money/)).toBeTruthy();
    expect(screen.queryByText('Delivery fee received')).toBeNull();
    expect(screen.queryByLabelText('Waiting for the bag money')).toBeNull();
  });

  it('says the fee is kept when the bags go back', async () => {
    await open({ state: 'returning', fee_received: true, refuse_reason: 'damaged' });
    expect(screen.getByText('You keep your ₹180 fee for this trip.')).toBeTruthy();
  });

  it('hands the trip back only after the fee is sent back', async () => {
    await open({ state: 'paid', fee_received: true });
    await fireEvent.press(screen.getByLabelText('Hand back trip'));
    await fireEvent.press(screen.getByLabelText('Vehicle broke down'));
    await fireEvent.press(screen.getByLabelText('Hand back trip'));
    expect(sent).toHaveLength(0);
    await fireEvent.press(screen.getByRole('switch'));
    await fireEvent.press(screen.getByLabelText('Hand back trip'));
    await waitFor(() => expect(sent[0]?.body).toMatchObject({ fee_returned: true }));
  });

  it('an order on the old plan looks as before', async () => {
    await open({ pay_plan: null, state: 'out_for_delivery' });
    expect(screen.queryByText(/Do not leave the bags yet/)).toBeNull();
    expect(screen.getByText('Delivery fee received')).toBeTruthy();
  });
});

describe('the UPI ID farmers pay the fee to', () => {
  it('refuses a wrong shape, shows the ID again, and saves on the second tap', async () => {
    serve({}); await render(wrap(<UpiCard />));
    await fireEvent.changeText(screen.getByTestId('upi-id'), 'ravi okbank');
    await fireEvent.press(screen.getByLabelText('Next'));
    expect(screen.getByText('Enter your UPI ID, like name@bank.')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('upi-id'), 'ravi@okbank');
    await fireEvent.press(screen.getByLabelText('Next'));
    expect(screen.getByText(/send your money to ravi@okbank/)).toBeTruthy();
    expect(sent).toHaveLength(0);
    await fireEvent.press(screen.getByLabelText('Yes, save it'));
    await waitFor(() => expect(sent[0]?.body).toEqual({ upi_id: 'ravi@okbank' }));
    await waitFor(() => expect(screen.getByLabelText('Change UPI ID')).toBeTruthy());
  });
});
