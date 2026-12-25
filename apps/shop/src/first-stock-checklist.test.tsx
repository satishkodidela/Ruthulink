import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { FirstStockChecklist, shouldShowFirstStockChecklist } from './first-stock-checklist';

/**
 * #759 (slice of #728, virtual-shop hypothesis): an approved shop with no
 * product listed at quantity > 0 looks live on Home but farmers cannot
 * order anything. Home must show a first-stock checklist then — and only
 * then: unknown stock (still loading, fetch failed, or no fetch settled)
 * is not zero stock, so nothing new shows in those states.
 */
describe('shouldShowFirstStockChecklist (#759)', () => {
  const live = { demo: false, isSuccess: true, isError: false };

  it('shows when the live fetch settled and nothing is listed', () => {
    expect(shouldShowFirstStockChecklist({ ...live, stock: [] })).toBe(true);
  });

  it('shows when every listed product is at quantity zero', () => {
    expect(shouldShowFirstStockChecklist({
      ...live, stock: [{ qty: 0 }, { qty: 0 }],
    })).toBe(true);
  });

  it('hides as soon as one product has quantity above zero', () => {
    expect(shouldShowFirstStockChecklist({
      ...live, stock: [{ qty: 0 }, { qty: 1 }],
    })).toBe(false);
    expect(shouldShowFirstStockChecklist({
      ...live, stock: [{ qty: 40 }],
    })).toBe(false);
  });

  it('shows nothing new while the first fetch is still loading', () => {
    expect(shouldShowFirstStockChecklist({
      demo: false, isSuccess: false, isError: false, stock: [],
    })).toBe(false);
  });

  it('shows nothing new when the fetch failed (unknown is not zero)', () => {
    expect(shouldShowFirstStockChecklist({
      demo: false, isSuccess: false, isError: true, stock: [],
    })).toBe(false);
    // Even a previously settled zero must not keep nagging once the
    // latest refresh failed — the real stock is unknown again.
    expect(shouldShowFirstStockChecklist({
      demo: false, isSuccess: false, isError: true, stock: [{ qty: 0 }],
    })).toBe(false);
  });

  it('demo uses the seeded stock without any fetch', () => {
    expect(shouldShowFirstStockChecklist({
      demo: true, isSuccess: false, isError: false, stock: [],
    })).toBe(true);
    expect(shouldShowFirstStockChecklist({
      demo: true, isSuccess: false, isError: false, stock: [{ qty: 5 }],
    })).toBe(false);
  });
});

describe('FirstStockChecklist card (#759)', () => {
  afterEach(async () => { await act(async () => { useLangStore.setState({ lang: 'en' }); }); });

  it('walks through price + quantity, then staying open, in English', async () => {
    useLangStore.setState({ lang: 'en' });
    const onAddStock = jest.fn();
    await render(
      <ThemeProvider accent="shop">
        <FirstStockChecklist onAddStock={onAddStock} />
      </ThemeProvider>,
    );
    expect(screen.getByText('Add your first stock')).toBeTruthy();
    expect(screen.getByText(/only products you list with a price and quantity/)).toBeTruthy();
    expect(screen.getByText(/Add price and quantity for the products you sell/)).toBeTruthy();
    expect(screen.getByText(/Keep your shop open so farmers can order/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Add stock and prices'));
    expect(onAddStock).toHaveBeenCalledTimes(1);
  });

  it('shows the same checklist in Telugu', async () => {
    useLangStore.setState({ lang: 'te' });
    const onAddStock = jest.fn();
    await render(
      <ThemeProvider accent="shop">
        <FirstStockChecklist onAddStock={onAddStock} />
      </ThemeProvider>,
    );
    expect(screen.getByText('మీ మొదటి నిల్వను జోడించండి')).toBeTruthy();
    expect(screen.getByText(/మీరు అమ్మే ఉత్పత్తులకు ధర, పరిమాణం పెట్టండి/)).toBeTruthy();
    expect(screen.getByText(/దుకాణం తెరిచి ఉంచండి/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('నిల్వ, ధరలు పెట్టండి'));
    expect(onAddStock).toHaveBeenCalledTimes(1);
  });
});
