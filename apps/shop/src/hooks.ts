// Live data hooks: fetch shop orders/profile from the API into the store.
// Demo mode is a no-op (seeded store). Screens render loading/error from
// the returned query; pull-to-refresh calls refetch.
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  DEMO_MODE, fetchMyBagPhotos, fetchMyShop, fetchMyStock, fetchOrders, fetchProducts, fetchShopSales, useSession,
} from '@rythulink/api';
import { useShop } from './store';
import { countNewRequests, ringNewOrder } from './alerts';

/** Fetch + new-order detection live in queryFn so it runs once per fetch,
 *  however many screens observe the query (no double ringing). */
async function fetchOrdersAndAlert() {
  const list = await fetchOrders();
  const fresh = countNewRequests(list);
  if (fresh > 0 && useShop.getState().alertsOn) void ringNewOrder(fresh);
  return list;
}

export function useLiveShopOrders(poll = false, enabled = true) {
  const loggedIn = useSession((s) => s.loggedIn);
  const setOrders = useShop((s) => s.setOrders);
  const query = useQuery({
    queryKey: ['shop-orders'],
    enabled: loggedIn && !DEMO_MODE && enabled,
    queryFn: fetchOrdersAndAlert,
    refetchInterval: poll ? 20_000 : false,
  });
  useEffect(() => {
    if (query.data) setOrders(query.data);
  }, [query.data, setOrders]);
  return query;
}

export function useLiveShopProfile() {
  const loggedIn = useSession((s) => s.loggedIn);
  const setProfile = useShop((s) => s.setProfile);
  const query = useQuery({
    queryKey: ['shop-profile'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: fetchMyShop,
  });
  useEffect(() => {
    if (query.data) setProfile(query.data);
  }, [query.data, setProfile]);
  return query;
}

/** This shop's listed stock for Home's first-stock checklist (#759).
 *  The Stock screen fetches catalogue + stock under its own key and also
 *  writes the store, so a save there hides the checklist at once; Home
 *  only needs to know whether anything is listed with quantity > 0.
 *  Demo is a no-op (seeded store). */
export function useLiveShopStock() {
  const loggedIn = useSession((s) => s.loggedIn);
  const setStock = useShop((s) => s.setStock);
  const query = useQuery({
    queryKey: ['shop-my-stock'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: fetchMyStock,
  });
  useEffect(() => {
    if (query.data) setStock(query.data);
  }, [query.data, setStock]);
  return query;
}

/** Server 7-day sales for History (#351); demo/offline falls back to the
 *  orders listed on screen, labelled as such. */
export function useShopSales() {
  const loggedIn = useSession((s) => s.loggedIn);
  return useQuery({
    queryKey: ['shop-sales'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: () => fetchShopSales(7),
  });
}

/** The catalogue plus this shop's stock, shared by Stock and the bag photo.
 *  `fresh` asks the server again on opening: a product or price saved seconds
 *  ago in Stock is not in the cached copy yet. */
export function useShopStock({ fresh = false } = {}) {
  const loggedIn = useSession((s) => s.loggedIn);
  return useQuery({
    queryKey: ['shop-stock'],
    ...(fresh ? { staleTime: 0 } : {}),
    enabled: loggedIn && !DEMO_MODE,
    queryFn: async () => {
      const [products, myStock] = await Promise.all([fetchProducts(), fetchMyStock()]);
      return { products, myStock };
    },
  });
}

/** This shop's newest bag photo per product (#803), hidden ones included. */
export function useMyBagPhotos() {
  const loggedIn = useSession((s) => s.loggedIn);
  return useQuery({
    queryKey: ['bag-photos'],
    enabled: loggedIn && !DEMO_MODE,
    queryFn: fetchMyBagPhotos,
  });
}
