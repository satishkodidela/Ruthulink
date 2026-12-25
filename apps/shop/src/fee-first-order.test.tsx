import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { mapOrder, useSession } from '@rythulink/api';
import { filterOrders, isSale, needsShopAction, nextStepKey, sortByUrgency } from './orders';
import { useShop } from './store';
import OrderScreen from '../app/order/[id]';

const ID = '0a1b2c3d-1111-4222-8333-444455556666';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: '0a1b2c3d-1111-4222-8333-444455556666' }),
}));

const row = (over: Record<string, unknown>) => ({
  id: ID, shop_id: 's', shop_name: 'Sri Sai', farmer_name: 'Lakshmi', farmer_phone: '9876500020',
  driver_name: 'Ravi', driver_phone: '9876500030', village_name: 'Kothapalli', shop_upi_id: 'sai@okbank',
  fulfilment: 'delivery', state: 'paid', pay_plan: 'fee_first', payment_declared: false, fee_received: true,
  item_total_paise: 90000, delivery_fee_paise: 18000,
  items: [{ product_id: 'p', product_name: 'Neem cake', qty: 1, price_paise: 90000, weight_kg: 25 }],
  created_at: '2026-12-25T10:00:00Z', refund_status: null, refund_paise: 0, payment_refused: false, ...over,
});
const order = (over: Record<string, unknown>) => mapOrder(row(over));

describe('fee first: what the shop is asked to do', () => {
  it('waits while the fee is paid, then packs, then checks its UPI app at the door', () => {
    const steps = [
      { state: 'awaiting_payment', payment_declared: true }, {}, { state: 'ready' },
      { state: 'out_for_delivery' }, { state: 'out_for_delivery', payment_declared: true },
      { state: 'out_for_delivery', payment_declared: true, bags_paid_at: '2026-12-25T11:00:00Z' },
    ].map((o) => [nextStepKey(order(o)), needsShopAction(order(o))]);
    expect(steps).toEqual([
      ['stepWaitFee', false], ['stepPackDoor', true], ['stepHandoverDriver', true],
      ['stepWaitDoorMoney', false], ['stepCheckDoorMoney', true], ['stepWithDriver', false],
    ]);
  });

  it('puts a farmer waiting at the door before everything else', () => {
    const waiting = { ...order({ state: 'out_for_delivery', payment_declared: true }), id: 'door' };
    const fresh = { ...order({ state: 'requested', pay_plan: null }), id: 'new' };
    expect(sortByUrgency([fresh, waiting]).map((o) => o.id)).toEqual(['door', 'new']);
    expect(filterOrders([fresh, waiting], 'payment').map((o) => o.id)).toEqual(['door']);
  });

  it('does not count unpaid bags as sold', () => {
    expect(isSale(order({}))).toBe(false);
    expect(isSale(order({ state: 'out_for_delivery', bags_paid_at: '2026-12-25T11:00:00Z' }))).toBe(true);
    expect(isSale(order({ state: 'delivered' }))).toBe(true);
    expect(isSale(order({ pay_plan: null }))).toBe(true);
  });
});

describe('fee first: the shop\'s order screen', () => {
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
    await waitFor(() => expect(screen.getByText(/Neem cake/)).toBeTruthy());
  };
  beforeEach(() => { useShop.getState().setOrders([]); useSession.setState({ loggedIn: true }); useLangStore.setState({ lang: 'en' }); });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('never calls unpaid bags paid', async () => {
    await open({});
    expect(screen.getByText(/not paid yet. The farmer pays you ₹900 at the door/)).toBeTruthy();
    expect(screen.queryByText('Paid')).toBeNull();
    expect(screen.getAllByText('Delivery fee paid').length).toBeGreaterThan(0);
  });

  it('has nothing to confirm while the driver\'s fee is being paid', async () => {
    await open({ state: 'awaiting_payment', payment_declared: true, fee_received: false });
    expect(screen.queryByLabelText('Confirm payment received')).toBeNull();
    expect(screen.queryByLabelText('The money has not come')).toBeNull();
    expect(screen.getByLabelText('Waiting for the delivery fee')).toBeDisabled();
  });

  it('confirms the bag money at the door', async () => {
    await open({ state: 'out_for_delivery', payment_declared: true, payment_method: 'upi' });
    expect(screen.getByText(/they paid ₹900. Check your UPI app now/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Confirm payment received'));
    await waitFor(() => expect(sent.map((s) => s.url.split('/').at(-1))).toEqual(['confirm-payment']));
  });

  it('says the money has not come, in two taps', async () => {
    await open({ state: 'out_for_delivery', payment_declared: true, payment_method: 'upi' });
    await fireEvent.press(screen.getByLabelText('The money has not come'));
    expect(screen.getByText(/the bags stay with the driver/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('The money has not come'));
    await waitFor(() => expect(sent.map((s) => s.url.split('/').at(-1))).toEqual(['payment-not-received']));
  });

  it('tells the shop it owes the fee for a bad bag', async () => {
    await open({ state: 'returning', refuse_reason: 'damaged', refuse_note: 'torn at the seam' });
    expect(screen.getByText('torn at the seam')).toBeTruthy();
    expect(screen.getByText(/you give the farmer ₹180/)).toBeTruthy();
  });

  it('tells the shop it owes nothing for a change of mind', async () => {
    await open({ state: 'returning', refuse_reason: 'changed_mind' });
    expect(screen.getByText(/You owe nothing/)).toBeTruthy();
  });

  it('cancelling after the fee says the shop gives the fee back, not the bag price', async () => {
    await open({});
    await fireEvent.press(screen.getByLabelText('Cancel this order'));
    expect(screen.getByText(/The farmer has paid the driver ₹180/)).toBeTruthy();
    expect(screen.queryByText(/Did .*come/)).toBeNull();
  });
});
