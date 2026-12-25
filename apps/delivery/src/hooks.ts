// Live data hooks: trip offers + assigned trips + driver profile from the
// API into the store. Demo mode is a no-op (seeded store).
import { useRef, useState, useEffect } from 'react';
import { useRouter } from 'expo-router';
import { useT } from '@rythulink/i18n';
import { useQuery } from '@tanstack/react-query';
import {
  DEMO_MODE, fetchDriverEarnings, fetchDriverOffers, fetchMyDriver, fetchOrders, useSession,
  type Order,
} from '@rythulink/api';
import { useDelivery } from './store';
import { MY_DRIVER, syncActionDetailed } from './lib';
import { countNewOffers, registerPushIfAllowed, ringNewTrips } from './alerts';

export function useLiveTrips(poll = false) {
  const loggedIn = useSession((s) => s.loggedIn);
  const setOrders = useDelivery((s) => s.setOrders);
  const query = useQuery({
    queryKey: ['driver-trips'],
    enabled: loggedIn && !DEMO_MODE,
    // myOrdersCount is the newest-page size of the driver's own orders
    // alone (offers merged into `orders` are not part of that page), so
    // History can page older trips by offset without skipping any (#388).
    queryFn: async (): Promise<{ orders: Order[]; myOrdersCount: number }> => {
      // Offers 403 until the driver is approved; assigned trips still load.
      const [offers, mine] = await Promise.all([
        fetchDriverOffers().catch(() => [] as Order[]),
        fetchOrders(),
      ]);
      const byId = new Map<string, Order>();
      for (const o of [...mine, ...offers]) byId.set(o.id, o);
      return { orders: [...byId.values()], myOrdersCount: mine.length };
    },
    refetchInterval: poll ? 20_000 : false,
  });
  useEffect(() => {
    if (!query.data) return;
    setOrders(query.data.orders);
    const fresh = countNewOffers(query.data.orders);
    if (fresh > 0 && useDelivery.getState().isOnline) void ringNewTrips(fresh);
  }, [query.data, setOrders]);
  return query;
}

// Send the push token at most once per app launch (see registerPushIfAllowed).
let launchPushSent = false;
/** Server-side earnings for the last 7 IST days (live mode only). */
export function useDriverEarnings() {
  const loggedIn = useSession((s) => s.loggedIn);
  return useQuery({
    queryKey: ['driver-earnings'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: () => fetchDriverEarnings(7),
    staleTime: 60_000,
  });
}

export function useLiveDriverProfile() {
  const loggedIn = useSession((s) => s.loggedIn);
  const setOnline = useDelivery((s) => s.setOnline);
  const setDriverName = useDelivery((s) => s.setDriverName);
  const setCapacityKg = useDelivery((s) => s.setCapacityKg);
  const query = useQuery({
    queryKey: ['driver-profile'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: fetchMyDriver,
  });
  useEffect(() => {
    if (query.data) {
      setOnline(query.data.isOnline);
      if (query.data.name) setDriverName(query.data.name);
      setCapacityKg(query.data.capacityKg);
      if (!launchPushSent && query.data.approved && query.data.isOnline) {
        launchPushSent = true;
        void registerPushIfAllowed();
      }
    }
  }, [query.data, setOnline, setDriverName, setCapacityKg]);
  return query;
}

/**
 * Accept a trip offer from a list: optimistic accept, then the server's
 * verdict. A refusal reverts and says why (taken, too heavy, offline...)
 * instead of one generic error.
 */
export function useAcceptTrip(refetch: () => unknown) {
  const { t } = useT();
  const router = useRouter();
  const updateOrder = useDelivery((s) => s.updateOrder);
  const driverName = useDelivery((s) => s.driverName);
  const sessionName = useSession((s) => s.name);
  const [acceptError, setAcceptError] = useState('');
  const acceptingRef = useRef<string | null>(null);
  // #679: mirror of the in-flight accept for rendering — a batch sends one
  // server call per order, and while that runs the Accept buttons must show
  // busy/disabled instead of silently dropping taps (acceptingRef guard).
  const [acceptingIds, setAcceptingIds] = useState<string[]>([]);
  const accept = (order: Order) => {
    if (acceptingRef.current) return;
    if (order.capacityFits === false) { setAcceptError(t('errVehicleTooSmall')); return; }
    acceptingRef.current = order.id;
    setAcceptingIds([order.id]);
    setAcceptError('');
    // Driver accepts before the farmer is asked to pay.
    const name = driverName || sessionName || (DEMO_MODE ? MY_DRIVER.name : '');
    updateOrder(order.id, { state: 'awaiting_payment', driverName: name });
    void syncActionDetailed(`/orders/${order.id}/driver-accept`, 'POST').then((outcome) => {
      acceptingRef.current = null;
      setAcceptingIds([]);
      if (outcome.result === 'error') {
        updateOrder(order.id, { state: 'awaiting_driver', driverName: undefined });
        setAcceptError(t(outcome.errorKey ?? 'errorGeneric'));
        void refetch();
      }
    });
    router.push(`/trip/${order.id}`);
  };
  /** #41: accept several offers from one shop, one server call each, so the
   *  server still checks capacity and races per order. Not queued offline:
   *  a batch accepted later from a stale list is worse than none. Stops at
   *  the first refusal and says how many went through. */
  const acceptBatch = async (orders: Order[]) => {
    if (acceptingRef.current || orders.length === 0) return;
    acceptingRef.current = orders[0]!.id;
    setAcceptingIds(orders.map((o) => o.id));
    setAcceptError('');
    const name = driverName || sessionName || (DEMO_MODE ? MY_DRIVER.name : '');
    let done = 0;
    for (const order of orders) {
      updateOrder(order.id, { state: 'awaiting_payment', driverName: name });
      const outcome = await syncActionDetailed(`/orders/${order.id}/driver-accept`, 'POST', undefined, { queue: false });
      if (outcome.result === 'error') {
        updateOrder(order.id, { state: 'awaiting_driver', driverName: undefined });
        setAcceptError(done > 0
          ? t('batchPartial', { done, count: orders.length })
          : t(outcome.errorKey ?? 'errorGeneric'));
        break;
      }
      done += 1;
    }
    acceptingRef.current = null;
    setAcceptingIds([]);
    void refetch();
  };
  /** Auto-assign (#49): pass on a trip held only for this driver. Not
   *  queued offline: a pass replayed later would act on an offer that has
   *  already moved on. */
  const pass = async (order: Order) => {
    if (acceptingRef.current) return;
    acceptingRef.current = order.id;
    setAcceptingIds([order.id]);
    setAcceptError('');
    const outcome = await syncActionDetailed(`/orders/${order.id}/driver-pass`, 'POST', undefined, { queue: false });
    if (outcome.result === 'error') setAcceptError(t(outcome.errorKey ?? 'errorGeneric'));
    acceptingRef.current = null;
    setAcceptingIds([]);
    void refetch();
  };
  return { accept, acceptBatch, pass, acceptError, acceptingIds, acceptBusy: acceptingIds.length > 0 };
}
