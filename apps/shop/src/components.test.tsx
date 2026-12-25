import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { DriverTrackingCard, ThemeProvider } from '@rythulink/ui';
import { demoOrders } from '@rythulink/api';
import { OrderCard } from './components';
import { useShop } from './store';

describe('shop OrderCard', () => {
  it('renders farmer, items and translated state with providers', async () => {
    const order = demoOrders.find((o) => o.state === 'requested')!;
    await render(
      <ThemeProvider accent="shop">
        <OrderCard order={order} />
      </ThemeProvider>,
    );
    expect(screen.getByText(order.farmerName)).toBeTruthy();
    expect(screen.getByText('Waiting for shop')).toBeTruthy();
    expect(screen.getByText(/Vermicompost/)).toBeTruthy();
  });

  it('omits unknown weight instead of showing 0 kg (#510)', async () => {
    const base = demoOrders.find((o) => o.state === 'requested')!;
    const unknown = {
      ...base,
      items: base.items.map((i) => ({ ...i, weightKg: 0 })),
    };
    await render(
      <ThemeProvider accent="shop">
        <OrderCard order={unknown} />
      </ThemeProvider>,
    );
    expect(screen.queryByText(/0 kg/)).toBeNull();
    expect(screen.getByText(/bags/)).toBeTruthy();
  });

  it('pressable card is one labelled button for screen readers (#583)', async () => {
    const order = demoOrders.find((o) => o.state === 'requested')!;
    await render(
      <ThemeProvider accent="shop">
        <OrderCard order={order} onPress={() => undefined} />
      </ThemeProvider>,
    );
    const button = screen.getByRole('button', { name: /Demo Farmer 2/ });
    expect(button.props.accessibilityLabel).toContain('Demo Kothapalli');
    expect(button.props.accessibilityLabel).toContain('Vermicompost 25kg × 4');
    expect(button.props.accessibilityLabel).toContain('Waiting for shop');
    expect(button.props.accessibilityLabel).toContain('Next: accept or reject this order');
  });

  it('shows stock shortfall on a requested order before Accept (#773)', async () => {
    const order = demoOrders.find((o) => o.state === 'requested')!;
    await render(
      <ThemeProvider accent="shop">
        <OrderCard order={order} onPress={() => undefined} />
      </ThemeProvider>,
    );
    expect(screen.getByText('Only 2 in your stock — ordered 4')).toBeTruthy();
    const button = screen.getByRole('button', { name: /Demo Farmer 2/ });
    expect(button.props.accessibilityLabel).toContain('Only 2 in your stock — ordered 4');
  });

  it('does not show stock lines after Accept, when stock is reserved (#773)', async () => {
    const base = demoOrders.find((o) => o.state === 'requested')!;
    await render(
      <ThemeProvider accent="shop">
        <OrderCard order={{ ...base, state: 'awaiting_payment' }} />
      </ThemeProvider>,
    );
    expect(screen.queryByText(/in your stock/)).toBeNull();
  });

  it('labels unknown stock instead of inventing a number (#773)', async () => {
    const base = demoOrders.find((o) => o.state === 'requested')!;
    const unknown = {
      ...base,
      items: base.items.map((i) => ({ ...i, stockQty: null, stockOutOfStock: null })),
    };
    await render(
      <ThemeProvider accent="shop">
        <OrderCard order={unknown} />
      </ThemeProvider>,
    );
    expect(screen.getByText('Your stock for this is not listed')).toBeTruthy();
  });

  it('store accept transition updates local state', () => {
    // Live mode starts empty (orders are fetched); seed explicitly here.
    useShop.getState().setOrders(demoOrders);
    const requested = useShop.getState().orders.find((o) => o.state === 'requested')!;
    useShop.getState().updateOrder(requested.id, { state: 'awaiting_driver' });
    const updated = useShop.getState().orders.find((o) => o.id === requested.id)!;
    expect(updated.state).toBe('awaiting_driver');
  });
});

describe('DriverTrackingCard (#39)', () => {
  it('says how far the driver is from the shop and when they arrive', async () => {
    const onOpenMap = jest.fn();
    await render(
      <ThemeProvider accent="shop">
        <DriverTrackingCard viewer="shop" onOpenMap={onOpenMap}
          tracking={{ heading: 'shop', ageMin: 2, stale: false, km: 3.24, etaMin: 8 }} />
      </ThemeProvider>,
    );
    expect(screen.getByText('About 3.2 km from the shop, around 8 min away.')).toBeTruthy();
    expect(screen.getByText('Updated 2 min ago')).toBeTruthy();
  });

  it('warns when the last point is old instead of guessing an arrival time', async () => {
    await render(
      <ThemeProvider accent="shop">
        <DriverTrackingCard viewer="shop" onOpenMap={() => undefined}
          tracking={{ heading: 'farmer', ageMin: 14, stale: true, km: 5, etaMin: null }} />
      </ThemeProvider>,
    );
    expect(screen.getByText('The driver’s last location is 14 min old, so it may have changed.')).toBeTruthy();
  });
});
