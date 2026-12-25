import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  AppHeader, Badge, Body, Card, Chip, EmptyState, ErrorState, Notice, PrimaryButton, Row,
  Screen, SearchBar, SecondaryButton, SkeletonCard, Stepper, TextField, Title, ToggleRow, Caption,
  ProductArt, ProductBag, StockBar, tokens, AnimatedPressable, Icon,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import {
  DEMO_MODE, demoProducts, priceWithinMrp,
  rupees, type Product, type ShopStock,
} from '@rythulink/api';
import { syncActionDetailed } from '../src/lib';
import { syncErrorKey } from '../src/orders';
import { batchQuestions, openBatchQuestions, type BatchQuestion } from '../src/bag-photo';
import { BagPhotoRow } from '../src/bag-photo-row';
import { useMyBagPhotos, useShopStock } from '../src/hooks';
import { useShop } from '../src/store';
import { cleanPriceInput, paiseFromPriceText, priceTextFromPaise } from '../src/price';
import { markSaved, matchesStockFilter, qtyPatch, stockSummaryKind, type StockDraft, type StockFilter } from '../src/stock-filter';
import { stockLoadState } from '../src/stock-load-state';
import { stockProductMatchesQuery } from '../src/stock-search';
import { STOCK_PAGE_SIZE, stockPage } from '../src/stock-paging';
import { inStockLabelKey, isPackUnit, mrpOnUnitLabelKey, priceLabelKey } from '../src/unit-label';
import { stockStepperLabels } from '../src/stock-stepper-a11y';
import { isPriceAtMrp } from '../src/at-mrp';

interface DraftRow {
  product: Product;
  qty: number;
  priceText: string;
  outOfStock: boolean;
  /** Whether the shop already lists this product (has a stock row). */
  listed: boolean;
  /** Urea: availability-only, no qty/price editors, never saved (#430). */
  availabilityOnly: boolean;
  /** Snapshot at load, so Save only PUTs rows the shop actually changed. */
  initial: { qty: number; priceText: string; outOfStock: boolean };
}

const FILTERS: { key: StockFilter; label: 'filterAll' | 'filterInStock' | 'filterLowStock' | 'filterOutOfStock' | 'filterNotListed' }[] = [
  { key: 'all', label: 'filterAll' },
  { key: 'inStock', label: 'filterInStock' },
  { key: 'lowStock', label: 'filterLowStock' },
  { key: 'outOfStock', label: 'filterOutOfStock' },
  { key: 'notListed', label: 'filterNotListed' },
];

const isDirty = (r: DraftRow) => !r.availabilityOnly && (r.qty !== r.initial.qty
  || r.priceText !== r.initial.priceText
  || r.outOfStock !== r.initial.outOfStock);

const buildRows = (products: Product[], stock: ShopStock[]): DraftRow[] =>
  products.map((product) => {
    const entry = stock.find((s) => s.productId === product.id);
    const priceText = priceTextFromPaise(entry ? entry.pricePaise : product.mrpPaise);
    const row = {
      product,
      qty: entry?.qty ?? 0,
      priceText,
      outOfStock: entry?.outOfStock ?? false,
      listed: Boolean(entry),
      availabilityOnly: product.availabilityOnly,
    };
    return { ...row, initial: { qty: row.qty, priceText, outOfStock: row.outOfStock } };
  })
    // Products the shop already sells first, then the rest of the catalogue.
    .sort((a, b) => Number(b.listed) - Number(a.listed)
      || Number(Boolean(b.product.brand)) - Number(Boolean(a.product.brand))
      || a.product.name.localeCompare(b.product.name));

export default function Stock() {
  const { t, lang } = useT();
  const stock = useShop((s) => s.stock);
  const setStock = useShop((s) => s.setStock);
  const [message, setMessage] = useState('');
  const [messageError, setMessageError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [rows, setRows] = useState<DraftRow[]>(() =>
    DEMO_MODE ? buildRows(demoProducts, stock) : []);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(STOCK_PAGE_SIZE);
  const [filter, setFilter] = useState<StockFilter>('all');
  // Rows are compact (name, quantity, price) until the owner taps one to
  // edit, so 50+ products fit in a short scroll instead of a very long one.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const toggleRow = (id: string) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Live: real catalogue (generic + branded, mostly null MRP) + this shop's stock.
  const query = useShopStock();
  const router = useRouter();
  const bagPhotos = useMyBagPhotos();
  const [asked, setAsked] = useState<BatchQuestion[]>([]);
  const sameBatch = openBatchQuestions(asked, bagPhotos.data ?? []);
  useEffect(() => {
    if (!query.data) return;
    // A background refetch or pull-to-refresh must not wipe edits the shop
    // has not saved yet: keep dirty drafts on top of fresh server values.
    setRows((prev) => {
      const drafts = new Map(prev.filter(isDirty).map((r) => [r.product.id, r]));
      return buildRows(query.data.products, query.data.myStock).map((fresh) => {
        const draft = drafts.get(fresh.product.id);
        return draft
          ? { ...fresh, qty: draft.qty, priceText: draft.priceText, outOfStock: draft.outOfStock }
          : fresh;
      });
    });
    setStock(query.data.myStock);
  }, [query.data, setStock]);

  const stockState = stockLoadState({
    demo: DEMO_MODE, isLoading: query.isLoading,
    isError: query.isError, rowCount: rows.length,
  });
  const pricePaise = (row: DraftRow) => paiseFromPriceText(row.priceText);
  const changed = useMemo(() => rows.filter(isDirty), [rows]);
  // Only changed rows need a valid price; untouched zero rows must not
  // block saving (previously every demo row was PUT with a price).
  const firstInvalid = changed.find((row) => !priceWithinMrp(pricePaise(row), row.product));

  const visible = useMemo(() => rows.filter((r) =>
    stockProductMatchesQuery(r.product, search) && matchesStockFilter(r, filter)),
  [rows, search, filter]);

  // Page the 92-card list (#492); dirty/expanded rows always stay rendered
  // so unsaved work and Save's invalid-price row are never below the cut.
  const { shown, remaining } = stockPage(
    visible, limit, (r) => isDirty(r) || expanded.has(r.product.id));

  const patch = (productId: string, change: Partial<DraftRow>) => {
    setMessage('');
    setRows((prev) => prev.map((r) => (r.product.id === productId ? { ...r, ...change } : r)));
  };

  const productName = (p: Product) => (lang === 'te' ? (p.nameTe || p.name) : p.name);

  const save = async () => {
    if (savingRef.current || changed.length === 0) return;
    if (firstInvalid) {
      setMessage(t('fixPriceFor', { name: productName(firstInvalid.product) }));
      setExpanded((prev) => new Set(prev).add(firstInvalid.product.id));
      setMessageError(true);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    // Capture the drafts being sent now: the owner can keep editing while
    // the PUTs are in flight, and only these tap-time values may be marked
    // saved on success (#547).
    const sent = new Map<string, StockDraft>(changed.map((row) => [row.product.id, {
      qty: row.qty, priceText: row.priceText, outOfStock: row.outOfStock,
    }]));
    const entries: ShopStock[] = changed.map((row) => {
      const draft = sent.get(row.product.id)!;
      return {
        shopId: stock[0]?.shopId ?? '',
        productId: row.product.id,
        qty: draft.qty,
        pricePaise: paiseFromPriceText(draft.priceText),
        outOfStock: draft.outOfStock || draft.qty === 0,
        updatedAt: new Date().toISOString(),
      };
    });
    const outcomes = await Promise.all(entries.map((entry) => syncActionDetailed(
      `/shops/me/stock/${entry.productId}`,
      'PUT',
      { qty: entry.qty, price_paise: entry.pricePaise, out_of_stock: entry.outOfStock },
    )));
    savingRef.current = false;
    setSaving(false);
    // Keep what saved; only failed rows stay as unsaved drafts to retry.
    const savedIds = new Set(entries.filter((_, i) => outcomes[i]!.result !== 'error').map((e) => e.productId));
    const saved = entries.filter((e) => savedIds.has(e.productId));
    const before = new Map(changed.map((r) => [r.product.id, r.initial.qty]));
    const added = batchQuestions(saved.map((e) => (
      { productId: e.productId, before: before.get(e.productId) ?? 0, after: e.qty })), bagPhotos.data ?? []);
    setAsked((prev) => [...prev.filter((q) => !savedIds.has(q.productId)), ...added]);
    setStock([...stock.filter((s) => !savedIds.has(s.productId)), ...saved]);
    setRows((prev) => prev.map((r) => (savedIds.has(r.product.id)
      ? markSaved(r, sent.get(r.product.id)!)
      : r)));
    const failed = outcomes.filter((o) => o.result === 'error');
    if (failed.length > 0) {
      const first = failed[0]!;
      setMessage(`${t('stockSaveFailed', { count: failed.length })} ${t(syncErrorKey(first.status, first.message))}`);
      setMessageError(true);
      return;
    }
    setMessage(outcomes.some((o) => o.result === 'queued') ? t('queuedAction') : t('saved'));
    setMessageError(false);
  };

  return (
    <Screen
      refreshing={refreshing || query.isRefetching}
      onRefresh={!DEMO_MODE ? () => {
        setRefreshing(true);
        query.refetch().finally(() => setRefreshing(false));
      } : undefined}
      bottom={(
        <PrimaryButton
          label={saving ? t('loading') : changed.length ? t('saveChanges', { count: changed.length }) : t('noChanges')}
          icon="content-save-outline" disabled={saving || changed.length === 0} onPress={save} />
      )}>
      <AppHeader title={t('stock')} subtitle={t('stockReminder')} />
      {message ? (
        <Notice tone={messageError ? 'warn' : 'ok'}
          icon={messageError ? 'alert-circle-outline' : 'check-circle-outline'}>
          {message}
        </Notice>
      ) : null}
      {sameBatch.map(({ productId, photoId }) => {
        const row = rows.find((r) => r.product.id === productId);
        return row ? (
          <Card key={photoId}>
            <Title>{productName(row.product)}</Title>
            <Body>{t('bagSameBatchAsk')}</Body>
            <SecondaryButton label={t('bagSameBatch')} icon="check"
              onPress={() => setAsked((prev) => prev.filter((q) => q.photoId !== photoId))} />
            <SecondaryButton label={t('bagNewBatch')} icon="camera-outline"
              onPress={() => router.push(`/bag/${productId}`)} />
          </Card>
        ) : null;
      })}
      {stockState === 'loading' ? (
        <><Notice tone="info" icon="cloud-outline">{t('serverWaking')}</Notice>
        <SkeletonCard /><SkeletonCard /></>
      ) : null}
      {stockState === 'error' ? (
        <ErrorState message={t('networkError')} onRetry={() => { void query.refetch(); }} />
      ) : null}
      {stockState === 'stale' ? (
        <>
          <Notice tone="warn" icon="alert-circle-outline">{t('stockStaleNotice')}</Notice>
          <SecondaryButton label={query.isRefetching ? t('loading') : t('retry')} icon="refresh"
            disabled={query.isRefetching}
            onPress={() => { void query.refetch(); }} />
        </>
      ) : null}
      {rows.length > 0 ? (
        <>
          <SearchBar value={search} onChangeText={(v) => { setSearch(v); setLimit(STOCK_PAGE_SIZE); }} placeholder={t('searchProducts')} label={t('searchProducts')} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
            {FILTERS.map((f) => (
              <Chip key={f.key} selected={filter === f.key} onPress={() => { setFilter(f.key); setLimit(STOCK_PAGE_SIZE); }}
                label={`${t(f.label)} (${rows.filter((r) => matchesStockFilter(r, f.key)).length})`} />
            ))}
          </ScrollView>
        </>
      ) : null}
      {rows.length > 0 && visible.length === 0 ? (
        <EmptyState title={t('noProductsMatch')} kind="basket"
          {...(search !== '' || filter !== 'all' ? {
            actionLabel: t('clearSearch'), actionIcon: 'close-circle-outline' as const,
            onAction: () => { setSearch(''); setFilter('all'); setLimit(STOCK_PAGE_SIZE); },
          } : {})} />
      ) : null}
      {shown.map((row, index) => {
        const aboveMrp = !row.availabilityOnly && row.priceText !== '' && !priceWithinMrp(pricePaise(row), row.product);
        const missingPrice = row.priceText === '' && isDirty(row);
        const pastel = tokens.pastels[index % tokens.pastels.length]!;
        const open = expanded.has(row.product.id) || aboveMrp || missingPrice;
        // #540: an unlisted draft (qty typed, not saved) reads Not listed
        // with its draft bags/price — never "bags in stock" before Save.
        // #430: urea is availability-only, never stock.
        const kind = stockSummaryKind(row);
        const summary = row.availabilityOnly
          ? t('availabilityShort')
          : kind === 'notListed' && !isDirty(row)
          ? t('filterNotListed')
          : [kind === 'notListed'
              ? [t('filterNotListed'),
                  row.qty > 0 ? t(isPackUnit(row.product.unit) ? 'packs' : 'bags', { count: row.qty }) : '']
                .filter(Boolean).join(' · ')
              : kind === 'inStock' ? t(inStockLabelKey(row.product.unit), { count: row.qty }) : t('outOfStock'),
            row.priceText ? `₹${row.priceText}` : ''].filter(Boolean).join(' · ');
        // #691: name the product in the stepper's screen-reader labels —
        // several rows can be open at once.
        const stepperLabels = stockStepperLabels(productName(row.product), row.qty, t);
        return (
          <Card key={row.product.id} index={Math.min(index, 5)}
            style={isDirty(row) ? { borderColor: tokens.amber, borderWidth: 2 } : undefined}>
            <AnimatedPressable onPress={() => toggleRow(row.product.id)} scaleTo={0.99}
              expanded={open}
              accessibilityLabel={`${productName(row.product)}: ${summary}`}>
              <Row>
                <View style={{
                  width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: pastel.bg,
                }}>
                  {row.product.brand || row.product.grade
                    ? <ProductBag brand={row.product.brand} grade={row.product.grade}
                        weightKg={row.product.weightKg} size={48} />
                    : <ProductArt category={row.product.category} seed={index} size={48} />}
                </View>
                <View style={{ flex: 1, minWidth: 140 }}>
                  <Title>{productName(row.product)}</Title>
                  {row.product.manufacturer
                    ? <Caption>{row.product.manufacturer}</Caption> : null}
                  <Caption>{summary}</Caption>
                </View>
                {isDirty(row) ? <Badge label={t('unsaved')} tone="warn" icon="pencil-outline" /> : null}
                <Icon name={open ? 'chevron-up' : 'chevron-down'} size={26} color={tokens.muted} />
              </Row>
            </AnimatedPressable>
            {open ? (
              <>
                {row.product.mrpPaise !== null ? (
                  <Badge label={t('mrp', { price: rupees(row.product.mrpPaise) })} tone="amber" icon="tag-outline" />
                ) : (
                  <Badge label={t(mrpOnUnitLabelKey(row.product.unit))} tone="amber" icon="tag-outline" />
                )}
                {row.availabilityOnly ? <Body muted>{t('ureaAvailabilityOnly')}</Body> : null}
                {row.product.subsidised && !row.product.availabilityOnly
                  ? <Body muted>{t('subsidisedPickupOnly')}</Body> : null}
                {!row.availabilityOnly ? (
                  <>
                <StockBar qty={row.outOfStock ? 0 : row.qty} label={t('stockLevel')} />
                <Row>
                  {/* Typing 150 is much faster than tapping + 150 times. */}
                  <View style={{ flex: 1, minWidth: 120 }}>
                    <TextField
                      label={t('quantity')} icon="package-variant-closed"
                      value={String(row.qty)}
                      onChangeText={(text) => {
                        const qty = Math.min(999, Number(text.replace(/\D/g, '')) || 0);
                        patch(row.product.id, qtyPatch(row, qty));
                      }}
                      keyboardType="numeric" maxLength={3}
                    />
                  </View>
                  <Stepper value={row.qty} min={0} max={999}
                    onChange={(qty) => patch(row.product.id, qtyPatch(row, qty))} compact
                    decreaseLabel={stepperLabels.decreaseLabel}
                    increaseLabel={stepperLabels.increaseLabel}
                    valueLabel={stepperLabels.valueLabel} />
                </Row>
                <TextField
                  label={t(priceLabelKey(row.product.unit))} icon="currency-inr"
                  value={row.priceText}
                  onChangeText={(priceText) => patch(row.product.id, {
                    priceText: cleanPriceInput(priceText),
                  })}
                  keyboardType="numeric"
                  error={aboveMrp && row.product.mrpPaise !== null
                    ? t('priceAboveMrp', { mrp: rupees(row.product.mrpPaise) })
                    : aboveMrp || missingPrice ? t('enterPrice') : undefined}
                />
                {/* #761: the prefill IS the MRP — say so, non-blocking;
                    saving at MRP stays allowed, notice hides below it. */}
                {isPriceAtMrp({
                  priceText: row.priceText,
                  mrpPaise: row.product.mrpPaise,
                  availabilityOnly: row.availabilityOnly,
                }) ? (
                  <Notice tone="info" icon="tag-outline">{t('priceAtMrpNotice')}</Notice>
                ) : null}
                <ToggleRow
                  label={t('markOutOfStock')}
                  value={row.outOfStock}
                  onChange={(outOfStock) => patch(row.product.id, { outOfStock })}
                />
                <BagPhotoRow product={row.product} listed={row.listed}
                  photo={bagPhotos.data?.find((b) => b.productId === row.product.id)}
                  companyUnknown={query.data?.myStock.find((s) => s.productId === row.product.id)?.companyUnknown}
                  onOpen={() => router.push(`/bag/${row.product.id}`)} />
                  </>
                ) : null}
              </>
            ) : null}
          </Card>
        );
      })}
      {remaining > 0 ? (
        <SecondaryButton
          label={`${t('showMore')} · ${t('productsCount', { count: remaining })}`}
          icon="chevron-down"
          onPress={() => setLimit((n) => n + STOCK_PAGE_SIZE)} />
      ) : null}
    </Screen>
  );
}
