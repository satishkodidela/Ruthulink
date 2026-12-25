import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from '@rythulink/ui';
import { useLangStore } from '@rythulink/i18n';
import { useSession } from '@rythulink/api';
import BagPhotoScreen from '../app/bag/[id]';
import Stock from '../app/stock';

const mockPush = jest.fn();
let mockId = 'plain';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: mockId }),
}));
const mockPerm = jest.fn();
const mockCamera = jest.fn();
const mockGallery = jest.fn();
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: () => mockPerm(), launchCameraAsync: () => mockCamera(),
  requestMediaLibraryPermissionsAsync: () => mockGallery(), launchImageLibraryAsync: () => mockGallery(),
}));

const product = (id: string, over = {}) => ({
  id, name: `NPK ${id}`, name_te: '', category: 'npk', unit: 'bag', weight_kg: 50, mrp_paise: null,
  subsidised: true, availability_only: false, description: '', brand: '', manufacturer: '', grade: '28:28:0', ...over,
});
const PRODUCTS = [product('plain'), product('gromor', { manufacturer: 'Coromandel', brand: 'Gromor' }),
  product('unlisted'), product('hidden-one')];
const STOCK = ['plain', 'gromor', 'hidden-one'].map((id) => ({ shop_id: 's', product_id: id, qty: 5, price_paise: 176000 }));
const photoRow = (over = {}) => ({
  id: 'b1', shopId: 's', productId: 'plain', company: 'Coromandel', batchNo: 'B-1', printedPricePaise: 180000,
  takenAt: '2026-12-22T10:00:00Z', thumbUrl: '/api/v1/bag-photos/b1/thumb', frontUrl: '/api/v1/bag-photos/b1/front',
  labelUrl: null, state: 'live', hideReason: null, unclear: false, ...over,
});

describe('shop bag photo screens (#803)', () => {
  const realFetch = globalThis.fetch;
  let calls: { method: string; url: string; body?: Record<string, unknown> }[];
  let failPut: boolean;
  let saveReply: () => Response;
  let mine: unknown[];
  let stock: unknown[];
  let client: QueryClient;
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

  const open = async (node: React.ReactElement) => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await show(node);
  };
  const show = async (node: React.ReactElement) => {
    await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 360, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <QueryClientProvider client={client}><ThemeProvider accent="shop">{node}</ThemeProvider></QueryClientProvider>
      </SafeAreaProvider>,
    );
  };
  const saves = () => calls.filter((c) => c.url.endsWith('/bag-photo'));
  const uploads = () => calls.filter((c) => c.method === 'POST' && c.url.endsWith('/uploads'));
  const fill = async (over: { company?: string; batch?: string; printed?: string } = {}) => {
    await waitFor(() => expect(screen.getByLabelText('Photo of the front of the bag')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Photo of the front of the bag'));
    await waitFor(() => expect(screen.getByLabelText('Take it again')).toBeTruthy());
    if (over.company !== '') await fireEvent.press(screen.getByText(over.company ?? 'Coromandel'));
    await fireEvent.changeText(screen.getByLabelText('Batch number on the bag'), over.batch ?? 'B-1042');
    await fireEvent.changeText(screen.getByLabelText('Price printed on the bag (₹)'), over.printed ?? '1800');
  };

  beforeEach(() => {
    calls = []; failPut = false; mine = []; stock = STOCK; mockId = 'plain'; mockPush.mockClear();
    saveReply = () => json(photoRow(), 201);
    let n = 0;
    mockPerm.mockReset().mockResolvedValue({ status: 'granted' });
    mockCamera.mockReset().mockImplementation(async () => ({ canceled: false, assets: [{ uri: `file:///bag${n += 1}.jpg`, mimeType: 'image/jpeg' }] }));
    mockGallery.mockReset();
    useSession.setState({ loggedIn: true });
    useLangStore.setState({ lang: 'en' });
    let up = 0;
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, ...(method === 'POST' ? { body: JSON.parse(String(init?.body)) } : {}) });
      if (url.startsWith('file:')) return new Response('photo');
      if (url.includes('/shops/me/stock') && method === 'GET') return json(stock);
      if (url.includes('/shops/me/bag-photos')) return json(mine);
      if (url.includes('/products')) return json(PRODUCTS);
      if (method === 'PUT') { if (failPut) throw new TypeError('Network request failed'); return json({}); }
      if (url.endsWith('/uploads')) { up += 1; return json({ id: `u${up}`, upload_url: `/api/v1/uploads/u${up}/content?token=t`, file_url: `/api/v1/files/u${up}?token=t` }); }
      if (url.endsWith('/bag-photo')) return saveReply();
      return json({}, 404);
    }) as unknown as typeof fetch;
  });
  afterEach(async () => { await screen.unmount(); client.clear(); globalThis.fetch = realFetch; });

  it('sends the photo and exactly what was typed, once, however often it is tapped', async () => {
    await open(<BagPhotoScreen />);
    await fill();
    expect(screen.getByText('Can you read the company and price in the photo?')).toBeTruthy();
    const yes = screen.getByLabelText('Yes, show farmers');
    // Both taps land before React draws the busy button.
    const tap = { persist: () => undefined, stopPropagation: () => undefined, nativeEvent: {} };
    await act(async () => { yes.props.onClick(tap); yes.props.onClick(tap); });
    await waitFor(() => expect(screen.getByText('Farmers can see this bag now.')).toBeTruthy());
    expect(saves().map((s) => s.body)).toEqual([
      { upload_id: 'u1', company: 'Coromandel', batch_no: 'B-1042', printed_price_paise: 180000 }]);
    expect(saves()[0]!.url).toContain('/shops/me/stock/plain/bag-photo');
  });

  it('no batch number is an answer, and a close photo and typed company are sent too', async () => {
    await open(<BagPhotoScreen />);
    await fill({ company: 'Another company' });
    await fireEvent.changeText(screen.getByLabelText('Company name'), '  Kisan Agro ');
    await fireEvent.press(screen.getByLabelText('This bag has no batch number'));
    await fireEvent.press(screen.getByLabelText('Close photo of the batch and price'));
    await waitFor(() => expect(screen.getAllByLabelText('Take it again')).toHaveLength(2));
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(saves()[0]?.body).toEqual({
      upload_id: 'u1', label_upload_id: 'u2', company: 'Kisan Agro', no_batch: true, printed_price_paise: 180000 }));
  });

  it('a refused camera says so and never opens the gallery', async () => {
    mockPerm.mockResolvedValue({ status: 'denied' });
    await open(<BagPhotoScreen />);
    await waitFor(() => expect(screen.getByLabelText('Photo of the front of the bag')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Photo of the front of the bag'));
    await waitFor(() => expect(screen.getByText(/Gallery photos can't be used here/)).toBeTruthy());
    expect(mockCamera).not.toHaveBeenCalled();
    expect(mockGallery).not.toHaveBeenCalled();
  });

  it('keeps everything after a failed upload, and sends again only what is missing', async () => {
    failPut = true;
    await open(<BagPhotoScreen />);
    await fill();
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(screen.getByText('Photo upload failed. Try again.')).toBeTruthy());
    expect(saves()).toHaveLength(0);
    expect(screen.getByLabelText('Batch number on the bag').props.value).toBe('B-1042');
    failPut = false;
    saveReply = () => json({ detail: 'Could not save the photo right now.' }, 503);
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(saves()).toHaveLength(1));
    const before = uploads().length;
    saveReply = () => json(photoRow(), 201);
    await waitFor(() => expect(screen.getByLabelText('Yes, show farmers')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(screen.getByText('Farmers can see this bag now.')).toBeTruthy());
    expect(uploads()).toHaveLength(before); // the photo was not uploaded a second time
    expect(saves()[1]!.body!.upload_id).toBe(saves()[0]!.body!.upload_id);
  });

  it('does not send with a gap, or with a price above the printed one', async () => {
    await open(<BagPhotoScreen />);
    await fill({ company: '', batch: '', printed: '1700' }); // the shop sells at 1,760
    expect(screen.getByText('Your price is above the price printed on the bag (₹1,700).')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    expect(screen.getByText('Choose the company printed on it.')).toBeTruthy();
    expect(screen.getByText('Enter the batch number, or tick that there is none.')).toBeTruthy();
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('a photo the server refuses must be taken again', async () => {
    saveReply = () => json({ detail: 'Take a new photo of the bag' }, 422);
    await open(<BagPhotoScreen />);
    await fill();
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(screen.getByText(/This photo can't be used/)).toBeTruthy());
    expect(screen.queryByLabelText('Take it again')).toBeNull();
    expect(screen.getByLabelText('Batch number on the bag').props.value).toBe('B-1042');
  });

  it('an unclear photo is saved with a hint, and a held one is not called visible', async () => {
    saveReply = () => json(photoRow({ unclear: true }), 201);
    await open(<BagPhotoScreen />);
    await fill();
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(screen.getByText('Farmers can see this bag now.')).toBeTruthy());
    expect(screen.getByText(/looks unclear/)).toBeTruthy();
    saveReply = () => json(photoRow({ state: 'held' }), 201);
    await fireEvent.press(screen.getByLabelText('Take it again'));
    await waitFor(() => expect(screen.getByLabelText('Yes, show farmers')).toBeTruthy());
    await waitFor(() => expect(screen.getByLabelText('Take it again')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Yes, show farmers'));
    await waitFor(() => expect(screen.getByText(/checking this photo/)).toBeTruthy());
    expect(screen.queryByText('Farmers can see this bag now.')).toBeNull();
  });

  it('a branded product shows its company instead of asking', async () => {
    mockId = 'gromor';
    await open(<BagPhotoScreen />);
    await waitFor(() => expect(screen.getByText('Company: Coromandel')).toBeTruthy());
    expect(screen.queryByText("Which company's bag is this?")).toBeNull();
  });

  it('a product not in stock is sent back to Stock', async () => {
    mockId = 'unlisted';
    await open(<BagPhotoScreen />);
    await waitFor(() => expect(screen.getByText('Save this product in your stock first.')).toBeTruthy());
  });

  it('a product saved in Stock seconds ago is not turned away by the cached copy', async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
    client.setQueryData(['shop-stock'], { products: [{ id: 'plain', name: 'NPK plain', unit: 'bag' }], myStock: [] });
    await show(<BagPhotoScreen />);
    expect(screen.queryByText('Save this product in your stock first.')).toBeNull();
    await waitFor(() => expect(screen.getByLabelText('Photo of the front of the bag')).toBeTruthy());
  });

  it('works in Telugu', async () => {
    useLangStore.setState({ lang: 'te' });
    await open(<BagPhotoScreen />);
    await waitFor(() => expect(screen.getByLabelText('బస్తా ముందు వైపు ఫోటో')).toBeTruthy());
    expect(screen.getByText('ఇది ఏ కంపెనీ బస్తా?')).toBeTruthy();
  });

  it('asks "same batch?" after stock goes up, and until a new photo is there (#814)', async () => {
    mine = [photoRow({ takenAt: new Date().toISOString() })];
    await open(<Stock />);
    await waitFor(() => expect(screen.getByText('NPK plain')).toBeTruthy());
    await fireEvent.press(screen.getByText('NPK plain'));
    await waitFor(() => expect(screen.getByText(/^Farmers see your photo from/)).toBeTruthy());
    const save = async (label: RegExp) => {
      await fireEvent.press(screen.getAllByLabelText(label)[0]!);
      await fireEvent.press(screen.getByLabelText(/^Save/));
      await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());
    };
    await save(/^NPK plain.*(Decrease|Remove|fewer|less|minus)/i);
    expect(screen.queryByText('You added stock. Is it the same batch?')).toBeNull();
    await save(/^NPK plain.*(Increase|Add|more|plus)/i);
    expect(screen.getByText('You added stock. Is it the same batch?')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('New batch, take a photo'));
    expect(mockPush).toHaveBeenCalledWith('/bag/plain');
    expect(screen.getByText('You added stock. Is it the same batch?')).toBeTruthy(); // no photo taken yet
    await fireEvent.press(screen.getByLabelText('Same batch'));
    expect(screen.queryByText('You added stock. Is it the same batch?')).toBeNull();
  });

  it('with the company rule on, Stock says why farmers cannot order (#814)', async () => {
    stock = STOCK.map((r) => ({ ...r, companyUnknown: r.product_id === 'plain' }));
    await open(<Stock />);
    await waitFor(() => expect(screen.getByText('NPK plain')).toBeTruthy());
    await fireEvent.press(screen.getByText('NPK plain'));
    expect(screen.getByText("Farmers can't order this until you show which company it is.")).toBeTruthy();
    await fireEvent.press(screen.getByText('NPK plain'));
    await fireEvent.press(screen.getByText('NPK gromor'));
    expect(screen.queryByText(/until you show which company/)).toBeNull();
  });

  it('Stock says what farmers see, why a photo is hidden, and offers the rest', async () => {
    mine = [photoRow({ takenAt: new Date().toISOString() }), photoRow({ id: 'b2', productId: 'hidden-one', state: 'hidden', hideReason: 'unreadable' })];
    await open(<Stock />);
    await waitFor(() => expect(screen.getByText('NPK plain')).toBeTruthy());
    const toggle = async (name: string) => fireEvent.press(screen.getByText(name));
    await toggle('NPK plain');
    await waitFor(() => expect(screen.getByText(/^Farmers see your photo from \d+ \w+\.$/)).toBeTruthy());
    await toggle('NPK plain');
    await toggle('NPK hidden-one');
    await waitFor(() => expect(screen.getByText("Farmers can't see this photo: Can't read it. Take a new one.")).toBeTruthy());
    await toggle('NPK hidden-one');
    await toggle('NPK gromor');
    await fireEvent.press(screen.getByLabelText('Show farmers this bag'));
    expect(mockPush).toHaveBeenCalledWith('/bag/gromor');
    await toggle('NPK gromor');
    await toggle('NPK unlisted');
    expect(screen.queryByLabelText('Show farmers this bag')).toBeNull();
  });
});
