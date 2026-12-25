import type { OrderItem } from '@rythulink/api';
import { hasStockShortfall, lineStockStates } from './order-stock';

const item = (patch: Partial<OrderItem>): OrderItem => ({
  productId: 'p8', productName: 'Vermicompost 25kg', qty: 4,
  pricePaise: 64000, weightKg: 25, ...patch,
});

describe('lineStockStates (#773)', () => {
  it('ok when stock covers the ordered qty', () => {
    expect(lineStockStates({ items: [item({ stockQty: 4, stockOutOfStock: false })] }))
      .toEqual([{ kind: 'ok', have: 4, need: 4 }]);
  });

  it('short when stock is below ordered qty', () => {
    const order = { items: [item({ stockQty: 2, stockOutOfStock: false })] };
    expect(lineStockStates(order)).toEqual([{ kind: 'short', have: 2, need: 4 }]);
    expect(hasStockShortfall(order)).toBe(true);
  });

  it('marked out of stock wins even with qty on hand', () => {
    expect(lineStockStates({ items: [item({ stockQty: 9, stockOutOfStock: true })] })[0]?.kind)
      .toBe('markedOut');
  });

  it('unknown when stock is null or absent — never invented', () => {
    expect(lineStockStates({ items: [item({ stockQty: null, stockOutOfStock: null })] }))
      .toEqual([{ kind: 'unknown', have: null, need: 4 }]);
    expect(lineStockStates({ items: [item({})] })[0]?.kind).toBe('unknown');
    expect(hasStockShortfall({ items: [item({})] })).toBe(false);
  });

  it('sums duplicate lines of one product before comparing', () => {
    const order = {
      items: [
        item({ qty: 3, stockQty: 5, stockOutOfStock: false }),
        item({ qty: 3, stockQty: 5, stockOutOfStock: false }),
      ],
    };
    expect(lineStockStates(order).map((s) => s.kind)).toEqual(['short', 'short']);
    expect(lineStockStates(order)[0]?.need).toBe(6);
  });
});
