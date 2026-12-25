import React from 'react';
import { Linking } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession } from '@rythulink/api';
import { useFarmer } from './store';
import OrderScreen from '../app/order/[id]';
import Checkout from '../app/checkout';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));

const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', shop_phone: '9876500010', shop_upi_id: 'sai@okbank',
  driver_id: 'd', driver_name: 'Ravi', driver_upi_id: '', pay_plan: 'fee_first',
  fulfilment: 'delivery', state: 'awaiting_payment', payment_declared: false,
  item_total_paise: 90000, delivery_fee_paise: 18000, fee_received: false,
  items: [{ product_id: 'p', product_name: 'Neem cake', qty: 2, price_paise: 45000, weight_kg: 25 }],
  pickup_code: '1234', delivery_otp: '', created_at: '2026-12-25T10:00:00Z',
  payment_deadline: new Date(Date.now() + 40 * 60_000).toISOString(), ...over,
});

const realFetch = globalThis.fetch;
let sent: { url: string; body: Record<string, unknown> | undefined }[];
let client: QueryClient;
let opened: string[];
const show = async (node: React.ReactNode, answer: unknown) => {
  sent = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={client}><ThemeProvider accent="farmer">{node}</ThemeProvider></QueryClientProvider>
    </SafeAreaProvider>,
  );
};
const open = async (over: Record<string, unknown>) => {
  await show(<OrderScreen />, row(over));
  await waitFor(() => expect(screen.getAllByText(/Neem cake/).length).toBeGreaterThan(0));
};
const steps = () => sent.map((s) => s.url.split('/').at(-1));
const door = { state: 'out_for_delivery', fee_received: true };

beforeEach(() => {
  opened = [];
  jest.spyOn(Linking, 'openURL').mockImplementation(async (url: string) => { opened.push(url); });
  useFarmer.getState().setOrders([]); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' });
});
afterEach(() => { client.clear(); globalThis.fetch = realFetch; jest.restoreAllMocks(); });

describe('fee first: paying the driver', () => {
  it('pays the driver the fee, not the bag price, and not the shop', async () => {
    await open({ driver_upi_id: 'ravi@okbank' });
    expect(screen.getByText('Pay the driver ₹180 now')).toBeTruthy();
    expect(screen.queryByText('Pay the shop now')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Pay Ravi ₹180'));
    expect(opened[0]).toContain('pa=ravi%40okbank');
    expect(opened[0]).toContain('am=180.00');
    await waitFor(() => expect(screen.getByLabelText('I have paid · ₹180')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('I have paid · ₹180'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining('/pay'), body: { method: 'upi' } }]));
  });

  it('says what happens next once the driver has it', async () => {
    await open({ state: 'paid', fee_received: true });
    expect(screen.getByText(/Keep ₹900 ready/)).toBeTruthy();
    expect(screen.queryByText('Paid')).toBeNull();
  });

  it('lets the farmer call the driver about the fee', async () => {
    await open({ payment_declared: true, driver_phone: '9876500020' });
    expect(screen.getByText(/Waiting for Ravi to check/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Call driver'));
    await waitFor(() => expect(opened).toEqual(['tel:9876500020']));
  });

  it('offers no payment after the time is up', async () => {
    await open({ driver_upi_id: 'ravi@okbank', payment_deadline: new Date(Date.now() - 60_000).toISOString() });
    expect(screen.queryByLabelText('Pay Ravi ₹180')).toBeNull();
  });

  it('lets the farmer report a fee that never came back', async () => {
    await open({ state: 'awaiting_driver', driver_name: null, fee_back_at: '2026-12-25T10:30:00Z' });
    expect(screen.getByText(/says your fee was sent back/)).toBeTruthy();
    expect(screen.queryByText(/You have not paid anything/)).toBeNull();
    expect(screen.getByLabelText('Send report')).toBeTruthy();
  });
});

describe('fee first: at the door', () => {
  it('asks to check the bags before it shows how to pay the shop', async () => {
    await open(door);
    expect(screen.getByText(/check the bags first/)).toBeTruthy();
    expect(screen.queryByLabelText('Pay Sri Sai ₹900')).toBeNull();
    await fireEvent.press(screen.getByLabelText('The bags are good'));
    await fireEvent.press(screen.getByLabelText('Pay Sri Sai ₹900'));
    expect(opened[0]).toContain('pa=sai%40okbank');
    expect(opened[0]).toContain('am=900.00');
    await waitFor(() => expect(screen.getByLabelText('I have paid · ₹900')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('I have paid · ₹900'));
    await waitFor(() => expect(steps()).toEqual(['pay']));
  });

  it('says who bears the fee before the bags go back', async () => {
    await open(door);
    await fireEvent.press(screen.getByLabelText('I do not want to take them'));
    await fireEvent.press(screen.getByLabelText('Send the bags back')); // no reason yet
    expect(sent).toHaveLength(0);
    await fireEvent.press(screen.getByText('I do not want them any more'));
    expect(screen.getByText(/You do not get it back/)).toBeTruthy();
    await fireEvent.press(screen.getByText('A bag is torn, wet or damaged'));
    expect(screen.getByText(/Sri Sai then has to give you that ₹180 back/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Send the bags back'));
    await waitFor(() => expect(sent).toEqual([{ url: expect.stringContaining('/refuse'), body: { reason: 'damaged' } }]));
  });

  it('still says who gives the fee back while the bags go back', async () => {
    await open({ state: 'returning', fee_received: true, refuse_reason: 'expired' });
    expect(screen.getByText(/Sri Sai then has to give you that ₹180 back/)).toBeTruthy();
  });

  it('says nothing about the fee when nobody was home', async () => {
    await open({ state: 'returning', fee_received: true });
    expect(screen.queryByText(/give you that ₹180 back/)).toBeNull();
  });

  it('shows no code while the shop is checking', async () => {
    await open({ ...door, payment_declared: true });
    expect(screen.getByText(/Sri Sai is checking/)).toBeTruthy();
    expect(screen.queryByText('Delivery code')).toBeNull();
  });

  it('shows the code once the shop has the money', async () => {
    await open({ ...door, payment_declared: true, bags_paid_at: '2026-12-25T11:00:00Z', delivery_otp: '4321' });
    expect(screen.getAllByText('Delivery code')).toHaveLength(1);
    expect(screen.getByText(/The shop has your money/)).toBeTruthy();
  });

  it('reads in Telugu', async () => {
    useLangStore.setState({ lang: 'te' });
    await open(door);
    expect(screen.getByLabelText('బస్తాలు బాగున్నాయి')).toBeTruthy();
    expect(screen.queryByText(/check the bags/)).toBeNull();
  });
});

describe('fee first: at checkout', () => {
  const fill = (fulfilment: 'delivery' | 'pickup') => {
    useSession.setState({ loggedIn: true, phone: '9000000020', villageId: 'v-chivvemla-x', villageName: 'Kothapalli' });
    useFarmer.setState({
      cart: [{ productId: 'p', productName: 'Neem cake', qty: 2, pricePaise: 45000, weightKg: 25 }] as never,
      cartShopId: 's', cartShopName: 'Sri Sai', fulfilment, address: 'By the temple', orderAttempt: null,
    });
  };

  it('tells the farmer both payments and both rules before ordering, and asks for the plan', async () => {
    fill('delivery');
    await show(<Checkout />, { ...row({ state: 'requested' }), fee_paise: 18000 });
    await waitFor(() => expect(screen.getByText(/pay the driver the ₹180 delivery fee/)).toBeTruthy());
    expect(screen.getByText(/pay the shop ₹900/)).toBeTruthy();
    expect(screen.getByText(/the driver keeps the fee/)).toBeTruthy();
    expect(screen.getByText(/The shop then gives you the fee back/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/Send order/));
    await waitFor(() => expect(sent.find((s) => s.url.endsWith('/orders'))?.body).toMatchObject({ fulfilment: 'delivery', pay_plan: 'fee_first' }));
  });

  it('leaves pickup as it was', async () => {
    fill('pickup');
    await show(<Checkout />, row({ state: 'requested', fulfilment: 'pickup' }));
    expect(screen.queryByText(/How you pay for a delivery/)).toBeNull();
    await fireEvent.press(screen.getByLabelText(/Send order/));
    await waitFor(() => expect(sent.some((s) => s.url.endsWith('/orders'))).toBe(true));
    expect(sent.find((s) => s.url.endsWith('/orders'))?.body).not.toHaveProperty('pay_plan');
  });
});
