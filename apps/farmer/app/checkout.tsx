import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Screen, AppHeader, Card, Title, Body, SectionTitle, TextField, Notice, Icon,
  Row, Caption, SegmentedControl, BottomActionBar, Banner, SuccessOverlay, tokens,
  EmptyState, PrimaryButton, SecondaryButton,
} from '@rythulink/ui';
import { useT } from '@rythulink/i18n';
import {
  ApiError, deliveryFeePaise, demoProducts, demoShops, fetchDeliveryFeeQuote,
  rupees,
  useCatalogue, useSession, DEMO_MODE, type DeliverySlot, type Order,
} from '@rythulink/api';
import { nearbyRealShops, locationLabel } from '../src/location';
import { useFarmer, cartLineDisplayName, cartTotalPaise, cartWeightKg } from '../src/store';
import { dropPointFields, orderAddress, useDropPoint } from '../src/dropPoint';
import { contactPhoneToSend, driverCallNumber, needsContactPhone } from '../src/contactPhone';
import { checkoutActionDisabled } from '../src/checkoutAction';
import { attemptFor, placeOrder, type OrderBody } from '../src/placeOrder';
import { unitLabelKeys } from '../src/unitLabel';
import { villageIdToSend } from '../src/villageId';

const Dashed = () => (
  <View style={{ borderTopWidth: 1.5, borderStyle: 'dashed', borderColor: tokens.borderStrong, marginVertical: 4 }} />
);

export default function Checkout() {
  const { t, lang } = useT();
  const router = useRouter();
  const session = useSession();
  const catalogue = useCatalogue((s) => s.products);
  const { cart, cartShopId, cartShopName, fulfilment, setFulfilment, address, setAddress, landmark, setLandmark, deliverySlot: slot, setDeliverySlot: setSlot, addOrder, clearCart, setOrderAttempt } = useFarmer();
  const realShop = nearbyRealShops(session).find((s) => s.id === cartShopId);
  const demoShop = demoShops.find((s) => s.id === cartShopId);
  // Live orders must go to the cart's real shop id; falling back to a demo
  // shop id would 404 (or worse, order from the wrong shop).
  const shopId = cartShopId ?? '';
  const shopName = cartShopName || realShop?.name || demoShop?.name || '';
  const hasSubsidised = cart.some((l) => l.subsidised);
  // Subsidised items force pickup even if 'delivery' is still in state.
  const effectiveFulfilment = hasSubsidised ? 'pickup' : fulfilment;
  // Client estimate only (demo mode / quote not loaded yet). In live mode
  // the server quote below is the fee shown as final (#118): the charged
  // fee comes from the admin fee rule + shop->village distance, which the
  // hard-coded client rule cannot know.
  const estimatedFee = effectiveFulfilment === 'delivery'
    ? deliveryFeePaise(realShop ? realShop.distanceKm : demoShop?.distanceKm ?? 3) : 0;
  // Live village IDs are `v-<mandal>-<village>` slugs, not UUIDs (#420);
  // demo/empty ids are dropped. Quote and order send the same ID.
  const quoteVillageId = villageIdToSend(session.villageId);
  const quoteWeightKg = cartWeightKg(cart);
  const quoteKey = `${shopId}|${quoteVillageId ?? ''}|${quoteWeightKg}`;
  const [serverFee, setServerFee] = useState<{ key: string; feePaise: number } | null>(null);
  const [feeQuoteFailed, setFeeQuoteFailed] = useState(false);
  useEffect(() => {
    if (DEMO_MODE || effectiveFulfilment !== 'delivery' || !shopId) return;
    let live = true;
    setFeeQuoteFailed(false);
    fetchDeliveryFeeQuote(shopId, quoteVillageId, quoteWeightKg)
      .then((q) => { if (live) setServerFee({ key: quoteKey, feePaise: q.feePaise }); })
      .catch(() => { if (live) setFeeQuoteFailed(true); });
    return () => { live = false; };
    // quoteKey covers shop/village/weight; fulfilment gates the fetch.
  }, [quoteKey, effectiveFulfilment]);
  const quotedFee = serverFee && serverFee.key === quoteKey ? serverFee.feePaise : null;
  const fee = effectiveFulfilment !== 'delivery' ? 0 : quotedFee ?? estimatedFee;
  // Fee first, bags at the door, for every delivery. Demo has no driver to pay.
  const feeFirst = effectiveFulfilment === 'delivery' && !DEMO_MODE;
  const feeIsEstimate = !DEMO_MODE && effectiveFulfilment === 'delivery' && quotedFee === null;
  const villageName = session.villageName || session.mandal || 'Suryapet';
  const itemTotal = cartTotalPaise(cart);
  const [placedId, setPlacedId] = useState<string | null>(null);
  const [queuedOrder, setQueuedOrder] = useState(false);
  const [sendError, setSendError] = useState('');
  // Landmark + slot come from the store (#557): screen-local state was
  // lost on the guest login redirect / leaving checkout, silently
  // resetting the slot to ASAP and blanking the landmark.
  const drop = useDropPoint();
  const fullAddress = orderAddress(address, landmark);
  const [sending, setSending] = useState(false);
  // Google sign-in accounts have no phone: delivery asks for one (#269).
  const askContact = needsContactPhone(session, effectiveFulfilment);
  const [contactInput, setContactInput] = useState(session.contactPhone);
  const contactToSend = askContact ? contactPhoneToSend(contactInput) : null;
  const callNumber = driverCallNumber(session);
  const sendingRef = useRef(false);
  // Empty cart: show only the empty state, not a form for a non-existent
  // order (#384). Placed/queued overlays still show after the cart clears.
  const showEmptyCart = cart.length === 0 && placedId === null && !queuedOrder;

  const send = async () => {
    if (sendingRef.current || !cart.length || !shopId) return; // double-tap guard
    if (!session.loggedIn) { router.push('/login?next=/checkout' as never); return; }
    sendingRef.current = true;
    setSending(true);
    try {
      await sendInner();
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const sendInner = async () => {
    const order: Order = {
      id: `o-${Date.now()}`,
      farmerName: session.name || (DEMO_MODE ? 'Demo Farmer 1' : ''),
      farmerPhone: (askContact ? contactToSend : callNumber) || (DEMO_MODE ? '9000000020' : ''), shopId, shopName,
      villageId: quoteVillageId ?? '', villageName,
      fulfilment: effectiveFulfilment, state: 'requested',
      ...(effectiveFulfilment === 'delivery' ? { deliverySlot: slot } : {}),
      items: cart.map((l) => ({ productId: l.productId, productName: l.productName, qty: l.qty, pricePaise: l.pricePaise, weightKg: l.weightKg })),
      itemTotalPaise: itemTotal, deliveryFeePaise: fee,
      // Codes come from the server; only demo mode makes up its own (#74).
      pickupCode: DEMO_MODE ? String(1000 + Math.floor(Math.random() * 9000)) : '',
      deliveryOtp: DEMO_MODE ? String(1000 + Math.floor(Math.random() * 9000)) : '',
      address: fullAddress || undefined, createdAt: 'just now',
      ...(effectiveFulfilment === 'delivery' && drop.point ? { dropLat: drop.point.lat, dropLng: drop.point.lng } : {}),
    };
    let placed = order;
    if (!DEMO_MODE) {
      try {
        // Backend OrderCreate is snake_case: items must be
        // [{product_id, qty}] — sending the camelCase OrderItem shape 422s.
        // Same village ID as the fee quote (#420): live slug IDs
        // (v-<mandal>-<village>) are real; demo 'v1' is dropped by
        // villageIdToSend so the backend falls back instead of FK-failing.
        const body: OrderBody = {
          shop_id: shopId,
          fulfilment: effectiveFulfilment,
          village_id: quoteVillageId,
          address: fullAddress || undefined,
          ...(effectiveFulfilment === 'delivery' ? dropPointFields(drop.point) : {}),
          ...(effectiveFulfilment === 'delivery' ? { delivery_slot: slot, pay_plan: 'fee_first' as const } : {}),
          ...(askContact && contactToSend ? { contact_phone: contactToSend } : {}),
          items: cart.map((l) => ({ product_id: l.productId, qty: l.qty })),
        };
        // One key per attempt, saved with the cart before sending: a retry
        // after a lost reply returns the same order, never a second (#709).
        const attempt = attemptFor(useFarmer.getState().orderAttempt, body);
        setOrderAttempt(attempt);
        const serverOrder = await placeOrder(body, attempt);
        // Adopt the server order (real id, pickup code, shop UPI) when we got one.
        if (serverOrder) placed = { ...serverOrder, villageName: order.villageName };
        else {
          // No reply: the order waits in the send queue. The phone can't
          // tell whether the shop has it, so no local order and no "sent"
          // message (#74); the real order shows in My orders once it syncs.
          setSendError('');
          clearCart();
          setQueuedOrder(true);
          return;
        }
      } catch (e) {
        // Server rejected the order (e.g. shop not orderable yet): do not
        // pretend it was sent. Network failures queue instead of throwing.
        setSendError(!(e instanceof ApiError) ? t('networkError')
          : e.message.includes('which company') ? t('companyUnknownFarmer') : t('orderFailed'));
        return; // cart stays intact for retry
      }
    }
    setSendError('');
    if (askContact && contactToSend) session.set({ contactPhone: contactToSend });
    addOrder(placed); clearCart();
    setPlacedId(placed.id);
  };

  return (
    <Screen bottom={cart.length === 0 ? undefined : (
      <BottomActionBar totalLabel={t('totalToShop')} totalValue={`₹${rupees(itemTotal)}`}
        actionLabel={sending ? t('loading') : session.loggedIn ? t('sendOrder') : t('loginToOrder')}
        icon="send-outline"
        disabled={checkoutActionDisabled({
          sending, cartLength: cart.length, shopId, loggedIn: session.loggedIn,
          fulfilment: effectiveFulfilment, address, askContact, contactToSend,
        })}
        onAction={send} />
    )}>
      <AppHeader eyebrow={cartShopName ? t('cartFrom', { shop: cartShopName }) : undefined}
        title={t('summary')} subtitle={t('payShopDirect')} />
      {sendError ? <Notice tone="warn" icon="alert-circle-outline">{sendError}</Notice> : null}
      {showEmptyCart ? (
        <>
          <EmptyState title={t('cartEmpty')} hint={t('cartEmptyHint')} kind="basket" />
          {/* #794: label says All products, so land on /products like the
              Cart/Orders/shop-page empty states (#386) — not Home, which
              made the farmer hunt for "View all products" again. Replace,
              so Back does not return to this empty checkout. */}
          <PrimaryButton label={t('allProducts')} icon="apps" onPress={() => router.replace('/products')} />
        </>
      ) : cart.length === 0 ? null : (
        <>
      <SectionTitle>{t('fulfilmentTitle')}</SectionTitle>
      <SegmentedControl
        value={hasSubsidised ? 'pickup' : fulfilment}
        onChange={(key) => { if (key === 'pickup' || !hasSubsidised) setFulfilment(key as 'pickup' | 'delivery'); }}
        options={[
          { key: 'pickup', label: t('pickup'), icon: 'storefront-outline' },
          { key: 'delivery', label: t('delivery'), icon: 'truck-delivery-outline' },
        ]}
      />
      {hasSubsidised ? <Notice icon="storefront-outline">{t('subsidisedPickupOnly')}</Notice> : null}
      {effectiveFulfilment === 'delivery' ? (
        <>
          {feeFirst ? (
            <Card index={1}>
              <Title>{t('feeFirstHow')}</Title>
              <Body>{`1. ${t('feeFirstHow1', { fee: rupees(fee) })}`}</Body>
              <Body>{`2. ${t('feeFirstHow2', { amount: rupees(itemTotal) })}`}</Body>
              <Caption>{t('feeFirstRuleKeep')}</Caption>
              <Caption>{t('feeFirstRuleBad')}</Caption>
            </Card>
          ) : <Banner index={1} icon="truck-check-outline" title={t('driverBeforePay')} />}
          <SectionTitle>{t('deliverySlot')}</SectionTitle>
          <SegmentedControl
            value={slot}
            onChange={(key) => setSlot(key as DeliverySlot)}
            options={[
              { key: 'asap', label: t('slotAsap'), icon: 'flash-outline' },
              { key: 'morning', label: t('slotMorning'), icon: 'weather-sunny' },
              { key: 'evening', label: t('slotEvening'), icon: 'weather-sunset' },
            ]}
          />
          <Caption>{t('deliverySlotNote')}</Caption>
          <Card index={1}>
            <Row>
              <View style={{ width: 48, height: 48, borderRadius: 16, backgroundColor: tokens.okBg, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="map-marker" size={26} color={tokens.okInk} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Caption>{t('deliverTo')}</Caption>
                <Title>{locationLabel(t, session)}</Title>
                {!session.loggedIn ? <Caption>{t('loginReasonCheckout')}</Caption>
                  : !askContact && callNumber ? <Caption>{`${t('driverWillCall')}: ${callNumber}`}</Caption> : null}
              </View>
            </Row>
            {askContact ? (
              <>
                <TextField label={t('contactPhoneLabel')} icon="phone-outline" value={contactInput}
                  onChangeText={setContactInput} keyboardType="phone-pad" maxLength={16}
                  placeholder="98XXXXXXXX"
                  error={contactInput.trim() && !contactToSend ? t('invalidPhone') : undefined} />
                <Caption>{t('contactPhoneNote')}</Caption>
              </>
            ) : null}
            <TextField label={t('address')} icon="home-map-marker" value={address}
              onChangeText={setAddress} placeholder={t('addressPlaceholder')} />
            {!address.trim() ? <Notice tone="warn" icon="alert-circle-outline">{t('addressRequired')}</Notice> : null}
            <TextField label={t('landmark')} icon="flag-outline" value={landmark}
              onChangeText={setLandmark} placeholder={t('landmarkPlaceholder')} />
            {drop.point ? (
              <>
                <Notice tone="ok" icon="crosshairs-gps">{t('dropPointSet')}</Notice>
                <SecondaryButton label={t('dropPointClear')} icon="close" onPress={drop.clear} />
              </>
            ) : (
              <>
                <SecondaryButton label={drop.locating ? t('locating') : t('dropPointUseLocation')}
                  icon="crosshairs-gps" disabled={drop.locating} onPress={() => { void drop.locate(); }} />
                <Caption>{t('dropPointReason')}</Caption>
                {drop.error ? (
                  <Notice tone="warn" icon="alert-circle-outline">
                    {drop.error === 'denied' ? t('dropPointDenied') : t('dropPointFailed')}
                  </Notice>
                ) : null}
              </>
            )}
          </Card>
        </>
      ) : null}
      <Card index={2}>
        <Title>{t('billDetails')}</Title>
        {cart.map((l) => {
          // Live catalogue first (#325), demo data only in demo mode.
          const product = catalogue?.find((p) => p.id === l.productId)
            ?? (DEMO_MODE ? demoProducts.find((p) => p.id === l.productId) : undefined);
          return (
            <Row key={l.productId}>
              <View style={{ flex: 1 }}>
                <Body>{cartLineDisplayName(l, lang, product?.nameTe)} × {l.qty}</Body>
                <Caption>₹{rupees(l.pricePaise)} {t(unitLabelKeys(product?.unit).per)}</Caption>
              </View>
              <Body bold>₹{rupees(l.pricePaise * l.qty)}</Body>
            </Row>
          );
        })}
        <Dashed />
        <Row>
          <View style={{ flex: 1 }}><Body>{t('itemTotal')}</Body></View>
          <Body bold>₹{rupees(itemTotal)}</Body>
        </Row>
        {effectiveFulfilment === 'delivery' ? (
          <>
            <Row>
              <View style={{ flex: 1 }}>
                <Body>{t('deliveryFeeDriver')}</Body>
                <Caption>{feeIsEstimate
                  ? (feeQuoteFailed ? t('deliveryFeeEstimateNote') : t('deliveryFeeChecking'))
                  : t(feeFirst ? 'feeFirstFarmerNote' : 'deliveryFeeNote')}</Caption>
              </View>
              <Body bold>₹{rupees(fee)}</Body>
            </Row>
            <Dashed />
          </>
        ) : null}
        <Row>
          <View style={{ flex: 1 }}>
            <Title>{t('totalToShop')}</Title>
            <Caption>{shopName}</Caption>
          </View>
          <Title>₹{rupees(itemTotal)}</Title>
        </Row>
      </Card>
      <Notice tone="info" icon="shield-check-outline">{t('reservedNote')}</Notice>
        </>
      )}
      <SuccessOverlay
        visible={placedId !== null}
        title={t('orderPlacedTitle')}
        subtitle={t('orderPlacedSub')}
        actionLabel={t('trackMyOrder')}
        onAction={() => { if (placedId) router.replace(`/order/${placedId}`); }}
      />
      <SuccessOverlay
        visible={queuedOrder}
        title={t('orderQueuedTitle')}
        subtitle={t('orderQueuedSub')}
        actionLabel={t('orders')}
        onAction={() => router.replace('/orders' as never)}
      />
    </Screen>
  );
}
