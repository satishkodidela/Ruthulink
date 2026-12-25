import { readFileSync } from 'fs';
import { join } from 'path';

// Issue #372: a no-match search/filter empty state must offer a way back
// (Clear search resetting search + category), not a dead end. Route
// components carry router/session deps, so guard the wiring in source
// like screenCopy.test.ts does.
const products = readFileSync(join(__dirname, '..', 'app', 'products.tsx'), 'utf8');
const shops = readFileSync(join(__dirname, '..', 'app', 'shops.tsx'), 'utf8');

describe('farmer empty-state recovery (#372)', () => {
  it('products no-match offers Clear search resetting query and category', () => {
    expect(products).toContain("actionLabel: t('clearSearch')");
    expect(products).toContain("setQuery(''); setCat('all');");
    // No dead action when nothing is filtered (truly empty catalogue).
    expect(products).toContain("query !== '' || cat !== 'all'");
  });

  it('shops no-match offers Clear search resetting query and limit', () => {
    expect(shops).toContain("actionLabel={t('clearSearch')}");
    expect(shops).toContain("setQuery(''); setLimit(60);");
    // Which empty state shows is decided by the pure helper (#767).
    expect(shops).toContain("emptyKind === 'search'");
  });

  it('shops can-order empty states offer one tap back to all shops (#767)', () => {
    expect(shops).toContain("emptyKind === 'canOrderNone'");
    expect(shops).toContain("actionLabel={t('viewAllShops')}");
    expect(shops).toContain('onAction={backToAllShops}');
    expect(shops).toContain("setOrderFilter('all'); setQuery(''); setLimit(60);");
  });
});
