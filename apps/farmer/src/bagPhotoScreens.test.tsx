import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { en, te, useLangStore } from '@rythulink/i18n';
import { bagPhotoIsOld } from '@rythulink/api';
import ProductPage from '../app/product/[id]';
import { BagPhotoOffer } from './BagPhoto';
import { reorderOffer } from './homeRanking';
import { chooseOffer } from './productOffers';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'p1' }),
  useFocusEffect: () => undefined,
}));

const DAY = 86_400_000;
const bag = (over = {}) => ({
  id: 'b1', shopId: 's1', productId: 'p1', company: 'Coromandel', batchNo: 'B-1042', printedPricePaise: 180000,
  takenAt: new Date(Date.now() - DAY).toISOString(),
  thumbUrl: '/api/v1/bag-photos/b1/thumb', frontUrl: '/api/v1/bag-photos/b1/front', labelUrl: '/api/v1/bag-photos/b1/label', ...over,
});
const offer = (id: string, bagPhoto: unknown) => ({
  distanceKm: 3, shop: { id, name: `Shop ${id}`, approved: true, isOpen: true, phone: '', authorisationNo: '' },
  stock: { shopId: id, productId: 'p1', qty: 20, pricePaise: 176000, outOfStock: false, updatedAt: new Date().toISOString(), bagPhoto },
});

describe('farmer sees the bag (#807)', () => {
  const realFetch = globalThis.fetch;
  let client: QueryClient;
  let product: Record<string, unknown>;
  const wrap = (node: React.ReactElement) => render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
      <QueryClientProvider client={client}><ThemeProvider accent="farmer">{node}</ThemeProvider></QueryClientProvider>
    </SafeAreaProvider>,
  );
  const open = async (offers: unknown[]) => {
    globalThis.fetch = jest.fn(async (url: string) =>
      new Response(JSON.stringify(url.includes('/shops') ? offers : product))) as unknown as typeof fetch;
    await wrap(<ProductPage />);
    await waitFor(() => expect(screen.getAllByText(/^Shop s/).length).toBeGreaterThan(0));
  };
  const shown = () => screen.container.queryAll((n) => n.type === 'Image' && Boolean(n.props.source?.uri))
    .map((n) => String(n.props.source.uri).split('/').pop());

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    product = { id: 'p1', name: 'NPK 28-28-0', name_te: 'ఎన్‌పీకే 28-28-0', category: 'npk', unit: 'bag', weight_kg: 50, mrp_paise: null, manufacturer: '', grade: '28:28:0', brand: '' };
    useLangStore.setState({ lang: 'en' });
  });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('shows company, batch, price and date beside each price, and says when there is no photo', async () => {
    await open([offer('s1', bag()), offer('s2', null)]);
    expect(screen.getByText('Company: Coromandel')).toBeTruthy();
    expect(screen.getByText('Batch no.: B-1042')).toBeTruthy();
    expect(screen.getByText('Price printed on the bag: ₹1,800')).toBeTruthy();
    expect(screen.getByText(/^Photo by the shop, \d+ \w+$/)).toBeTruthy();
    expect(screen.queryByText(/more than 14 days old/)).toBeNull();
    expect(screen.getByText('No bag photo yet. Call the shop and ask which company it is.')).toBeTruthy();
    // The card's one spoken label carries the same facts.
    expect(screen.getByLabelText(/Shop s1.*Company: Coromandel, Batch no\.: B-1042, Price printed on the bag: ₹1,800/)).toBeTruthy();
  });

  it('loads small photos in the list, and the large ones only after a tap', async () => {
    await open([offer('s1', bag())]);
    expect(shown()).toEqual(['thumb']);
    await fireEvent.press(screen.getByLabelText('Show me this bag'));
    expect(shown()).toEqual(expect.arrayContaining(['front', 'label']));
    expect(screen.getByText(/can't prove what is inside/)).toBeTruthy();
    await fireEvent.press(screen.getAllByLabelText('Back').pop()!);
    expect(shown()).toEqual(['thumb']);
  });

  it('a photo that did not load can be tried again', async () => {
    await open([offer('s1', bag())]);
    await fireEvent.press(screen.getByLabelText('Show me this bag'));
    await fireEvent(screen.getAllByLabelText(/^Photo by the shop, .*Coromandel$/).pop()!, 'error');
    await fireEvent.press(screen.getByLabelText("The photo didn't load. Tap to try again."));
    expect(shown()).toContain('front');
  });

  it('warns about an old photo, and says plainly that a bag has no batch number', async () => {
    await open([offer('s1', bag({ batchNo: null, takenAt: new Date(Date.now() - 15 * DAY).toISOString() }))]);
    expect(screen.getByText('This bag has no batch number')).toBeTruthy();
    expect(screen.getByText(/more than 14 days old/)).toBeTruthy();
    expect(bagPhotoIsOld(new Date(1000).toISOString(), 1000 + 14 * DAY)).toBe(false);
    expect(bagPhotoIsOld(new Date(1000).toISOString(), 1001 + 14 * DAY)).toBe(true);
    expect(bagPhotoIsOld('')).toBe(true);
  });

  it('does not tell a farmer to ask the company of a branded product', async () => {
    product = { ...product, manufacturer: 'Coromandel' };
    await open([offer('s1', null)]);
    expect(screen.getByText('No bag photo yet.')).toBeTruthy();
  });

  it('with the company rule on, says why it cannot be ordered and does not choose that shop (#814)', async () => {
    const blocked = offer('s1', null);
    await open([{ ...blocked, stock: { ...blocked.stock, companyUnknown: true } }]);
    expect(screen.getByText("The shop hasn't said which company this is, so you can't order it here yet.")).toBeTruthy();
    expect(screen.queryByText(/No bag photo yet/)).toBeNull();
    expect(screen.queryByText(/out of stock, or have not listed a price/)).toBeNull();
    expect(screen.getByLabelText(/Add to cart/).props.accessibilityState?.disabled
      ?? screen.getByLabelText(/Add to cart/).props['aria-disabled']).toBe(true);
    expect(screen.getByLabelText(/Shop s1.*can't order it here yet/)).toBeTruthy();
    const ok = offer('s2', bag());
    expect(chooseOffer([{ ...blocked, stock: { ...blocked.stock, companyUnknown: true } }, ok], 's1')).toBe(ok);
    expect(reorderOffer([{ ...blocked, stock: { ...blocked.stock, companyUnknown: true } }, ok], 's1')).toBe(ok);
  });

  it('reads in Telugu, and packs are not called bags', async () => {
    useLangStore.setState({ lang: 'te' });
    await wrap(<BagPhotoOffer photo={{ ...bag(), labelUrl: null }} unit="pack" askCompany />);
    expect(screen.getByText('కంపెనీ: Coromandel')).toBeTruthy();
    expect(screen.getByText('ప్యాకెట్‌పై ముద్రించిన ధర: ₹1,800')).toBeTruthy();
    expect(screen.getByLabelText('ఈ ప్యాకెట్ చూపించండి')).toBeTruthy();
    expect(screen.queryByText(/బస్తా/)).toBeNull();
  });
});

describe('farmer bag words (#807)', () => {
  it('never promises that a bag is genuine', () => {
    const words = (d: Record<string, string>) => Object.entries(d).filter(([k]) => k.startsWith('bag')).map(([, v]) => v).join(' ');
    expect(words(en)).not.toMatch(/genuine|original|verified|guarantee/i);
    expect(words(te)).not.toMatch(/అసలు|అసలైన|ధృవీకరించ|హామీ|గ్యారంటీ/);
  });
});
