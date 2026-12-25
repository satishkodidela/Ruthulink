import type { Product } from '@rythulink/api';
import {
  filterShopStockRows, showShopStockSearch, SHOP_STOCK_SEARCH_MIN_ROWS,
} from './shopStockSearch';

const product = (over: Partial<Product>): Product => ({
  id: 'p', name: 'Product', nameTe: 'ఉత్పత్తి', category: 'fertiliser',
  unit: 'bag', weightKg: 50, mrpPaise: null, subsidised: false,
  availabilityOnly: false, description: '', ...over,
});

const rows = [
  { product: product({
    id: 'dap', name: 'Gromor Bharat DAP 50kg', nameTe: 'Gromor Bharat DAP 50 కిలోలు',
    brand: 'Gromor', manufacturer: 'Coromandel International', grade: '18:46:0',
  }), stock: { qty: 10 } },
  { product: product({
    id: 'zinc', name: 'Zinc Sulphate 10kg', nameTe: 'జింక్ సల్ఫేట్ 10 కిలోలు',
  }), stock: { qty: 0 } },
  { product: product({
    id: 'neem', name: 'Neem Cake 25kg', nameTe: 'వేప పిండి 25 కిలోలు',
    category: 'organic',
  }), stock: { qty: 5 } },
];

describe('farmer shop-page stock search (#777)', () => {
  it('shows the search bar only once the list is long', () => {
    expect(showShopStockSearch(0)).toBe(false);
    expect(showShopStockSearch(SHOP_STOCK_SEARCH_MIN_ROWS - 1)).toBe(false);
    expect(showShopStockSearch(SHOP_STOCK_SEARCH_MIN_ROWS)).toBe(true);
    expect(showShopStockSearch(40)).toBe(true);
  });

  it('empty/blank query returns every row, in the given order', () => {
    expect(filterShopStockRows(rows, '')).toEqual(rows);
    expect(filterShopStockRows(rows, '   ')).toEqual(rows);
  });

  it('matches brand/manufacturer/grade the way a farmer asks', () => {
    expect(filterShopStockRows(rows, 'gromor dap').map((r) => r.product.id))
      .toEqual(['dap']);
    expect(filterShopStockRows(rows, 'coromandel').map((r) => r.product.id))
      .toEqual(['dap']);
    expect(filterShopStockRows(rows, '18 46 0').map((r) => r.product.id))
      .toEqual(['dap']);
  });

  it('matches Telugu names and category words', () => {
    expect(filterShopStockRows(rows, 'జింక్').map((r) => r.product.id))
      .toEqual(['zinc']);
    expect(filterShopStockRows(rows, 'organic').map((r) => r.product.id))
      .toEqual(['neem']);
  });

  it('no match is an empty result, never the full list', () => {
    expect(filterShopStockRows(rows, 'urea')).toEqual([]);
    expect(filterShopStockRows(rows, 'gromor zinc')).toEqual([]);
  });

  it('keeps out-of-stock rows findable (honest stock, not hidden)', () => {
    expect(filterShopStockRows(rows, 'zinc')[0]?.stock.qty).toBe(0);
  });
});
