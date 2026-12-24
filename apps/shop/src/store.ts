import { create } from 'zustand';
import {
  DEMO_MODE, demoOrders, demoStock,
  type Order, type OrderState, type Shop, type ShopStock,
} from '@rythulink/api';
import { MY_SHOP } from './lib';

// Demo seed: this shop's orders from demoOrders, plus derived demo orders
// (same products/farmers, other states) so every shop action — accept,
// confirm payment, mark ready, enter code, history — is reachable in demo.
const base = demoOrders.filter((o) => o.shopId === MY_SHOP.id);
const pickupSeed = demoOrders.find((o) => o.id === 'o2') ?? demoOrders[0]!;
const deliverySeed = demoOrders.find((o) => o.id === 'o1') ?? demoOrders[0]!;
const derived: Order[] = [
  {
    ...pickupSeed, id: 'o4', shopId: MY_SHOP.id, shopName: MY_SHOP.name,
    farmerName: 'Demo Farmer 3', farmerPhone: '9000000022',
    state: 'awaiting_payment', paymentMethod: 'upi', paymentDeclared: true, createdAt: 'today 8:50 AM',
  },
  {
    ...deliverySeed, id: 'o5', farmerName: 'Demo Farmer 4', farmerPhone: '9000000023',
    villageId: 'v3', villageName: 'Demo Lingapur', state: 'paid', paymentDeclared: true, paymentConfirmed: true,
    paymentMethod: 'upi', createdAt: 'today 8:20 AM',
  },
  {
    ...pickupSeed, id: 'o6', shopId: MY_SHOP.id, shopName: MY_SHOP.name,
    farmerName: 'Demo Farmer 5', farmerPhone: '9000000024',
    state: 'ready', paymentDeclared: true, paymentConfirmed: true, createdAt: 'today 7:45 AM',
  },
  {
    ...deliverySeed, id: 'o7', farmerName: 'Demo Farmer 6', farmerPhone: '9000000025',
    state: 'delivered', paymentMethod: 'upi', createdAt: 'yesterday 5:10 PM',
  },
  {
    ...pickupSeed, id: 'o8', shopId: MY_SHOP.id, shopName: MY_SHOP.name,
    farmerName: 'Demo Farmer 7', farmerPhone: '9000000026',
    state: 'collected', createdAt: 'yesterday 3:30 PM',
  },
  {
    // Failed delivery: driver bringing the bags back, shop confirms (#426).
    ...deliverySeed, id: 'o9', shopId: MY_SHOP.id, shopName: MY_SHOP.name,
    farmerName: 'Demo Farmer 8', farmerPhone: '9000000027',
    state: 'returning', paymentMethod: 'upi', createdAt: 'today 7:10 AM',
  },
  {
    ...deliverySeed, id: 'o10', shopId: MY_SHOP.id, shopName: MY_SHOP.name,
    farmerName: 'Demo Farmer 9', farmerPhone: '9000000028',
    state: 'returned', paymentMethod: 'upi', createdAt: 'yesterday 1:15 PM',
  },
];

interface ShopState {
  isOpen: boolean;
  shopName: string;
  /** Full shop profile from GET /shops/me (live) or the demo shop. */
  profile: Shop | null;
  /** New-order sound/vibration alerts (persisted, see persist.ts). */
  alertsOn: boolean;
  /** The one-time "turn on the sound" prompt on Home was dismissed (#258).
   *  Starts true so nothing flashes before persist.ts loads the real value. */
  alertPromptDismissed: boolean;
  orders: Order[];
  stock: ShopStock[];
  setOpen: (open: boolean) => void;
  setShopName: (name: string) => void;
  setProfile: (profile: Shop) => void;
  setAlertsOn: (on: boolean) => void;
  setAlertPromptDismissed: (dismissed: boolean) => void;
  updateOrder: (id: string, patch: Partial<Order>) => void;
  setOrders: (orders: Order[]) => void;
  setStock: (stock: ShopStock[]) => void;
  /** Logout: drop everything belonging to the previous account. */
  reset: () => void;
}

const initial = () => ({
  isOpen: DEMO_MODE ? MY_SHOP.isOpen : false,
  shopName: DEMO_MODE ? MY_SHOP.name : '',
  profile: DEMO_MODE ? MY_SHOP : null,
  // Live mode: orders/stock are fetched from the API, never demo-seeded.
  orders: DEMO_MODE ? [...base, ...derived] : [],
  stock: DEMO_MODE ? demoStock.filter((s) => s.shopId === MY_SHOP.id) : [],
});

export const useShop = create<ShopState>((set) => ({
  ...initial(),
  alertsOn: false,
  alertPromptDismissed: true,
  setOpen: (isOpen) => set((s) => ({ isOpen, profile: s.profile ? { ...s.profile, isOpen } : s.profile })),
  setShopName: (shopName) => set({ shopName }),
  setProfile: (profile) => set({ profile, isOpen: profile.isOpen, shopName: profile.name || '' }),
  setAlertsOn: (alertsOn) => set({ alertsOn }),
  setAlertPromptDismissed: (alertPromptDismissed) => set({ alertPromptDismissed }),
  setOrders: (orders) => set({ orders }),
  updateOrder: (id, patch) => set((s) => ({
    orders: s.orders.map((o) => (o.id === id ? { ...o, ...patch } : o)),
  })),
  setStock: (stock) => set({ stock }),
  // alertsOn and alertPromptDismissed are device preferences, so they survive logout.
  reset: () => set(initial()),
}));

// Every OrderState belongs to exactly one list (store.test.ts guards this):
// a state in neither vanishes from Orders, Home counts and History.
// 'returning' is active — the driver is bringing the bags back and the shop
// must confirm them; 'returned' is past once confirmed.
export const ACTIVE_STATES: readonly OrderState[] = [
  'requested', 'accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready',
  'out_for_delivery', 'returning',
];
export const PAST_STATES: readonly OrderState[] = [
  'collected', 'delivered', 'rejected', 'cancelled', 'expired', 'disputed', 'returned',
];
