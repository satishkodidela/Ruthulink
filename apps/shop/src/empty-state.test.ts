import { readFileSync } from 'fs';
import { join } from 'path';

// Issue #372: shop stock no-match search/filter empty state must offer a
// way back (Clear search resetting search + filter), not a dead end.
const stock = readFileSync(join(__dirname, '..', 'app', 'stock.tsx'), 'utf8');
const orders = readFileSync(join(__dirname, '..', 'app', 'orders.tsx'), 'utf8');
const history = readFileSync(join(__dirname, '..', 'app', 'history.tsx'), 'utf8');

describe('shop empty-state recovery (#372)', () => {
  it('stock no-match offers Clear search resetting search and filter', () => {
    expect(stock).toContain("actionLabel: t('clearSearch')");
    expect(stock).toContain("setSearch(''); setFilter('all');");
    // No dead action when nothing is filtered.
    expect(stock).toContain("search !== '' || filter !== 'all'");
  });

  // Issue #779: "No orders yet" (Orders filter=all, History with no
  // orders ever) must carry the stock-reminder hint and an Update stock
  // action, so a first-time owner is not left at a dead end.
  it('orders all-empty offers stock hint + Update stock action', () => {
    expect(orders).toContain("filter === 'all' ? {");
    expect(orders).toContain("hint: t('stockReminder')");
    expect(orders).toContain("actionLabel: t('updateStock')");
    expect(orders).toContain("onAction: () => router.push('/stock')");
    // Filtered empty state keeps its show-all fallback.
    expect(orders).toContain('fallback !== null');
  });

  it('history no-orders-ever offers stock hint + Update stock action', () => {
    expect(history).toContain("hint={t('stockReminder')}");
    expect(history).toContain("actionLabel={t('updateStock')}");
    expect(history).toContain("onAction={() => router.push('/stock')}");
    // Active-but-no-past branch (#571) still points to Orders.
    expect(history).toContain("actionLabel={t('orders')}");
  });
});
