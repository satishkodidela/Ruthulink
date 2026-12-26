// RythuLink admin panel (web, single-page).
//
// Internal tool, English only — the farmer-facing apps are English + Telugu.
// Live by default: VITE_API_URL defaults to the production backend, login is
// phone+password (role admin, ADMIN_PHONES allowlist), and on login the panel
// loads live shops/products/villages (public endpoints, so the approval queue
// shows the real pending listings) plus drivers/orders/disputes/audit/fee
// rules when authenticated. Demo mode is an explicit fallback: public live
// data still loads read-only, admin-only sections show seeded demo data, and
// every action stays local — the banner always says which mode you are in.
// If the API is unreachable entirely, everything falls back to demo data.
// The platform never holds customer money: the shop is the seller and the
// delivery fee is paid directly to the driver.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { GoogleButton, GoogleLinkControl, googleLoginError } from './GoogleAdmin';
import { googleConfigured } from './google';
import { LicenceForm } from './LicenceForm';
import type { LicenceInput } from './licence';
import {
  demoDrivers,
  demoOrders,
  demoProducts,
  demoShops,
  demoVillages,
  normaliseProduct,
  type ApprovalStatus,
  type Driver,
  type Order,
  type OrderState,
  type Product,
  type Shop,
  type Village,
} from '@rythulink/api';
import {
  ADMIN_AUDIT_PAGE, ADMIN_ORDERS_PAGE, API_URL, adminPatch, adminPost, feeRuleBody, fetchOlderAdminAudit, mergeAdminAudit, fetchDeadOutboxEvents, fetchDeliveryStats, fetchDemandReport, fetchLiveData, fetchLiveTrips, fetchOlderAdminOrders, mergeAdminOrders, fetchOutboxStats, issueDeliveryCode, fileLink, getAdminToken, replayOutboxEvent,
  licenceState, minutesText,
  issuePasswordReset, issueResetError, loginAdmin, loginAdminWithGoogle, registerAdmin, resetAdminPassword, setAdminToken,
  disputeOutcomes, type DisputeOutcome,
  type AdminAuditEntry, type AdminDispute, type AdminResult, type IssuedResetCode, type ResetRole,
  type AdminOverview, type DeliveryStats, type DemandReport, type LiveTrip, type LiveTrips as LiveTripsData, type OutboxEventRow, type OutboxStats, type StuckReason,
} from './api';
import {
  DEFAULT_FEE_RULES,
  deliveryFeeWithRules,
  formatOutboxEventAge,
  formatPaise,
  handoverDistanceKm,
  isStaleOutboxEvent,
  isAuthorisationExpired,
  parseRupeesToPaise,
  productCreateBody,
  PRODUCT_CATEGORIES,
  validateFeeRules,
  validateMrpPaise,
  validateNewProduct,
  type FeeRules,
  type NewProductInput,
} from './lib';
import { VILLAGE_PAGE, filterVillages, pageVillages } from './villages';

type Tab = 'approvals' | 'products' | 'villages' | 'fees' | 'trips' | 'stats' | 'orders' | 'disputes' | 'passwords' | 'audit';

type Dispute = AdminDispute;
type AuditEntry = AdminAuditEntry;
type Source = 'live' | 'demo';
type AuthMode = 'live' | 'demo';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'approvals', label: 'Approvals' },
  { id: 'products', label: 'Products & MRP' },
  { id: 'villages', label: 'Villages' },
  { id: 'fees', label: 'Delivery fee rules' },
  { id: 'trips', label: 'Live trips' },
  { id: 'stats', label: 'Delivery numbers' },
  { id: 'orders', label: 'Orders' },
  { id: 'disputes', label: 'Disputes' },
  { id: 'passwords', label: 'Password reset' },
  { id: 'audit', label: 'Audit log' },
];

const ORDER_STATES: OrderState[] = [
  'requested', 'accepted', 'awaiting_driver', 'awaiting_payment', 'paid', 'ready',
  'collected', 'out_for_delivery', 'delivered', 'rejected', 'cancelled', 'expired', 'disputed',
  'returning', 'returned',
];
/** Trips a driver holds before pickup: admin can take them off the driver. */
const RELEASABLE: OrderState[] = ['awaiting_payment', 'paid', 'ready'];
const REPORT_TEXT: Record<string, string> = {
  damage: 'Driver reported damaged bags',
  farmer_unavailable: 'Driver could not reach the farmer',
  bag_mismatch: 'Driver says the bags do not match the order',
  breakdown: "Driver's vehicle broke down",
  wrong_items: 'Driver says the shop has the wrong items',
  shop_closed: 'Driver found the shop closed',
  road_blocked: 'Driver says the road is blocked',
  accident: 'Driver reported an accident',
  fee_dispute: 'Farmer disputes the delivery fee',
  emergency: 'EMERGENCY: driver pressed the emergency button',
};

/** What each complaint outcome does, in words the support person can say on
 *  the phone (#710). RUTHU never moves the money itself. */
const OUTCOME_LABEL: Record<DisputeOutcome, string> = {
  continue: 'Let the order go on',
  refund: 'Shop gives the money back',
  no_refund: 'Close, no money to give back',
};
const DISPUTE_REASON_TEXT: Record<string, string> = {
  payment_not_checked: 'Opened by the system: the farmer says they paid by UPI and the shop has not answered for a day.',
};
const REFUND_TEXT: Record<string, string> = {
  due: 'Shop has to give the money back',
  given: 'Shop says it gave the money back, farmer has not confirmed',
  received: 'Farmer got the money back',
  not_received: 'Farmer says the money has not come back',
};

const stateLabel = (s: OrderState) => s.replace(/_/g, ' ');

function stateBadgeClass(s: OrderState): string {
  if (s === 'delivered' || s === 'collected' || s === 'paid' || s === 'ready') return 'badge ok';
  if (s === 'rejected' || s === 'cancelled' || s === 'expired' || s === 'disputed'
    || s === 'returning' || s === 'returned') return 'badge bad';
  return 'badge warn';
}

// Demo disputes / audit entries (the backend serves real ones via
// GET /admin/disputes and GET /admin/audit-log).
const seedDisputes: Dispute[] = [
  {
    id: 'dp1', orderId: 'o2', farmerName: 'Demo Farmer 1', shopName: 'Demo Kisan Agro Centre',
    reason: 'Farmer says the DAP bag was torn at pickup (demo). Refund, if any, is by the shop directly.',
    status: 'open', raisedAt: 'today 8:05 AM', stateBefore: 'collected',
  },
  {
    id: 'dp2', orderId: 'o1', farmerName: 'Demo Farmer 1', shopName: 'Demo Sri Sai Fertilisers',
    reason: 'Delivery fee disagreement reported by driver (demo).',
    status: 'resolved', raisedAt: 'yesterday 6:40 PM', stateBefore: '',
  },
];

const seedAudit: AuditEntry[] = [
  { id: 'a1', time: 'today 9:02 AM', actor: 'admin (demo)', action: 'Approved shop Demo Annapurna Traders (s5)' },
  { id: 'a2', time: 'today 8:47 AM', actor: 'system', action: 'Shop s6 hidden from farmers: authorisation expired 2024-01-01' },
  { id: 'a3', time: 'yesterday 5:15 PM', actor: 'admin (demo)', action: 'Updated MRP of DAP 50kg (p2) to ₹1,350' },
  { id: 'a4', time: 'yesterday 4:58 PM', actor: 'admin (demo)', action: 'Resolved dispute dp2 on order o1' },
];

const asStatus = (status: string | undefined, approved: boolean): ApprovalStatus =>
  status === 'approved' || status === 'suspended' || status === 'pending'
    ? status
    : approved ? 'approved' : 'pending';

const nowLabel = () =>
  new Date().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function App() {
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [adminLabel, setAdminLabel] = useState('');
  const [tab, setTab] = useState<Tab>('approvals');
  const [status, setStatus] = useState('');
  const [loadingLive, setLoadingLive] = useState(false);
  const [loadFailures, setLoadFailures] = useState<string[]>([]);
  const [sources, setSources] = useState<Record<string, Source>>({});

  const [shops, setShops] = useState<Shop[]>(demoShops);
  const [drivers, setDrivers] = useState<Driver[]>(demoDrivers);
  const [shopStatus, setShopStatus] = useState<Record<string, ApprovalStatus>>(() =>
    Object.fromEntries(demoShops.map((x) => [x.id, x.approved ? 'approved' : 'pending'])),
  );
  const [driverStatus, setDriverStatus] = useState<Record<string, ApprovalStatus>>(() =>
    Object.fromEntries(demoDrivers.map((x) => [x.id, x.approved ? 'approved' : 'pending'])),
  );
  const [products, setProducts] = useState<Product[]>(demoProducts);
  const [villages, setVillages] = useState<Village[]>(demoVillages);
  const [feeRules, setFeeRules] = useState<FeeRules>(DEFAULT_FEE_RULES);
  const [feeRuleId, setFeeRuleId] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>(demoOrders);
  const [disputes, setDisputes] = useState<Dispute[]>(seedDisputes);
  const [audit, setAudit] = useState<AuditEntry[]>(seedAudit);
  // Server-loaded audit count drives paging offset (#394); locally prepended
  // entries from this session's actions must not skew it.
  const [auditServerCount, setAuditServerCount] = useState(0);
  const [auditExhausted, setAuditExhausted] = useState(false);
  const [loadingOlderAudit, setLoadingOlderAudit] = useState(false);
  const [olderAuditError, setOlderAuditError] = useState('');
  // Server-side stat counts (#359); null in demo/offline, where the cards
  // count the loaded rows and stay labelled demo.
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const live = authMode === 'live';

  /** Load live collections; anything that fails stays demo and is labelled. */
  const loadLive = async (withAdmin: boolean) => {
    setLoadingLive(true);
    const data = await fetchLiveData(withAdmin);
    const next: Record<string, Source> = {};
    if (data.shops) {
      setShops(data.shops);
      setShopStatus(Object.fromEntries(data.shops.map((x) => [x.id, asStatus(x.status, x.approved)])));
      next.shops = 'live';
    }
    if (data.products) { setProducts(data.products); next.products = 'live'; }
    if (data.villages) { setVillages(data.villages); next.villages = 'live'; }
    if (data.drivers) {
      setDrivers(data.drivers);
      setDriverStatus(Object.fromEntries(data.drivers.map((x) => [x.id, asStatus(x.status, x.approved)])));
      next.drivers = 'live';
    }
    if (data.orders) { setOrders(data.orders); next.orders = 'live'; }
    if (data.disputes) { setDisputes(data.disputes); next.disputes = 'live'; }
    if (data.audit) {
      setAudit(data.audit); next.audit = 'live';
      setAuditServerCount(data.audit.length);
      setAuditExhausted(data.audit.length < ADMIN_AUDIT_PAGE);
      setOlderAuditError('');
    }
    if (data.overview) { setOverview(data.overview); next.overview = 'live'; }
    if (data.feeRule) { setFeeRules(data.feeRule.rules); setFeeRuleId(data.feeRule.id); next.fees = 'live'; }
    setSources(next);
    setLoadFailures(data.failures);
    setLoadingLive(false);
  };

  // Restore a live session from sessionStorage (same tab) without re-login.
  useEffect(() => {
    if (getAdminToken()) {
      setAuthMode('live');
      setAdminLabel('admin (restored session)');
      void loadLive(true);
    }
  }, []);

  const addAudit = (actionLabel: string) =>
    setAudit((prev) => [
      { id: `a-${Date.now()}`, time: nowLabel(), actor: live ? adminLabel || 'admin' : 'admin (demo)', action: actionLabel },
      ...prev,
    ]);

  const loadOlderAudit = async () => {
    setLoadingOlderAudit(true); setOlderAuditError('');
    const res = await fetchOlderAdminAudit(auditServerCount);
    setLoadingOlderAudit(false);
    if (!res.ok || !res.data) {
      setOlderAuditError(res.error ?? 'Could not load older entries. The list above is unchanged.');
      return;
    }
    setAuditServerCount((n) => n + (res.data?.length ?? 0));
    if (res.data.length < ADMIN_AUDIT_PAGE) setAuditExhausted(true);
    setAudit((prev) => mergeAdminAudit(prev, res.data ?? []));
  };

  /**
   * Run an admin action honestly:
   * - live mode + live data: call the API first, apply locally only on
   *   success, surface the server error otherwise (no fake "saved locally").
   * - demo mode / demo data: apply locally only, never send demo ids to the
   *   live API, and say so.
   */
  const act = async (
    actionLabel: string,
    source: Source | undefined,
    apiCall: () => Promise<AdminResult<unknown>>,
    applyLocal: (data?: unknown) => void,
  ) => {
    if (live && source === 'live') {
      setStatus(`${actionLabel} — saving to server…`);
      const res = await apiCall();
      if (res.ok) {
        applyLocal(res.data);
        addAudit(actionLabel);
        setStatus(`${actionLabel} — saved to server.`);
      } else {
        setStatus(`${actionLabel} — NOT saved: ${res.error ?? `HTTP ${res.status}`}`);
      }
      return;
    }
    applyLocal();
    addAudit(actionLabel);
    setStatus(`${actionLabel} — saved locally only (demo mode; not sent to the server).`);
  };

  if (!authMode) {
    return (
      <Login
        onLiveLogin={(label) => {
          setAdminLabel(label);
          setAuthMode('live');
          void loadLive(true);
        }}
        onDemoLogin={() => {
          setAdminToken(null);
          setAdminLabel('admin (demo)');
          setAuthMode('demo');
          void loadLive(false);
        }}
      />
    );
  }

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <div>
            <h1>RythuLink Admin</h1>
            <p>Approvals, products, villages, fees, orders, disputes</p>
          </div>
          <div className="spacer" />
          {live ? <GoogleLinkControl /> : null}
          <button
            type="button"
            className="secondary"
            onClick={() => { setAdminToken(null); setAuthMode(null); }}
          >
            Log out
          </button>
        </div>
      </header>

      <div className="banner" role="note">
        <div className="banner-inner">
          {loadingLive
            ? `Loading live data from ${API_URL} … (free-tier server may take up to a minute to wake)`
            : live
              ? `Live mode: logged in as ${adminLabel}. Data from ${API_URL}; actions are saved to the server.`
              : `Demo mode (not logged in to the server): shops/products/villages below are the live public listings when reachable, read-only; drivers/orders/disputes/audit are seeded demo data. Actions stay on this device only — log in with the admin phone + password to make real changes.`}
          {!loadingLive && loadFailures.length > 0 && (
            <> Some live data could not be loaded ({loadFailures.join(' · ')}) — demo data is shown for those sections.</>
          )}
        </div>
      </div>

      <main className="shell">
        <section className="overview" aria-label="Overview">
          <div className="stat-card">
            <div className="stat-value">{overview?.shopsPending ?? shops.filter((x) => shopStatus[x.id] === 'pending').length}</div>
            <div className="stat-label">Shops pending approval{sources.shops === 'live' ? ' (live)' : ' (demo)'}</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">{overview?.shopsApproved ?? shops.filter((x) => shopStatus[x.id] === 'approved').length}</div>
            <div className="stat-label">Approved shops</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">{overview?.driversApproved ?? drivers.filter((x) => driverStatus[x.id] === 'approved').length}</div>
            <div className="stat-label">Approved drivers{sources.drivers === 'live' ? ' (live)' : ' (demo)'}</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">{overview?.orders ?? orders.length}</div>
            <div className="stat-label">Orders{sources.orders === 'live' ? ' (live)' : ' (demo)'}</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">{overview?.disputesOpen ?? disputes.filter((x) => x.status === 'open').length}</div>
            <div className="stat-label">Open disputes{sources.disputes === 'live' ? ' (live)' : ' (demo)'}</div>
          </div>
        </section>

        <nav className="tabs" role="tablist" aria-label="Admin sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className="tab"
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {t.id === 'disputes' && (overview?.disputesOpen ?? disputes.filter((d) => d.status === 'open').length) > 0
                ? ` (${overview?.disputesOpen ?? disputes.filter((d) => d.status === 'open').length} open)`
                : ''}
            </button>
          ))}
        </nav>

        <p className="status-line" role="status" aria-live="polite">
          {status}
        </p>

        {tab === 'approvals' && (
          <Approvals
            shops={shops}
            drivers={drivers}
            villages={villages}
            shopStatus={shopStatus}
            driverStatus={driverStatus}
            shopsLive={sources.shops === 'live'}
            canActLive={live}
            onShop={(shop, next) => {
              void act(
                `${next === 'approved' ? 'Approved' : 'Suspended'} shop ${shop.name}`,
                sources.shops,
                () => adminPost(`/admin/shops/${shop.id}/${next === 'approved' ? 'approve' : 'suspend'}`),
                () => {
                  const was = shopStatus[shop.id];
                  setShopStatus((prev) => ({ ...prev, [shop.id]: next }));
                  setOverview((prev) => prev && was !== next ? {
                    ...prev,
                    shopsPending: prev.shopsPending + (next === 'pending' ? 1 : 0) - (was === 'pending' ? 1 : 0),
                    shopsApproved: prev.shopsApproved + (next === 'approved' ? 1 : 0) - (was === 'approved' ? 1 : 0),
                  } : prev);
                },
              );
            }}
            onDriver={(driver, next) => {
              void act(
                `${next === 'approved' ? 'Approved' : 'Suspended'} driver ${driver.name}`,
                sources.drivers,
                () => adminPost(`/admin/drivers/${driver.id}/${next === 'approved' ? 'approve' : 'suspend'}`),
                () => {
                  const was = driverStatus[driver.id];
                  setDriverStatus((prev) => ({ ...prev, [driver.id]: next }));
                  setOverview((prev) => prev && was !== next ? {
                    ...prev,
                    driversApproved: prev.driversApproved + (next === 'approved' ? 1 : 0) - (was === 'approved' ? 1 : 0),
                  } : prev);
                },
              );
            }}
            onShopLicence={(shop, input) => {
              void act(
                `Recorded renewed licence for ${shop.name}, valid until ${input.expiry}`,
                sources.shops,
                () => adminPost(`/admin/shops/${shop.id}/licence`, input),
                () => setShops((prev) => prev.map((s) => (s.id === shop.id
                  ? { ...s, authorisationNo: input.number, authorisationExpiry: input.expiry } : s))),
              );
            }}
            onDriverLicence={(driver, input) => {
              void act(
                `Recorded renewed licence for driver ${driver.name}, valid until ${input.expiry}`,
                sources.drivers,
                () => adminPost(`/admin/drivers/${driver.id}/licence`, input),
                () => setDrivers((prev) => prev.map((d) => (d.id === driver.id
                  ? { ...d, licenceNumber: input.number, licenceExpiry: input.expiry } : d))),
              );
            }}
          />
        )}

        {tab === 'products' && (
          <Products
            products={products}
            onAdd={(input) => {
              void act(
                `Added product ${input.name}`,
                sources.products,
                () => adminPost('/admin/products', productCreateBody(input)),
                (data) => {
                  const created = normaliseProduct(data);
                  setProducts((prev) => [...prev, created ?? {
                    id: `p-${Date.now()}`, name: input.name, nameTe: input.nameTe,
                    brand: input.brand, manufacturer: input.manufacturer, grade: input.grade,
                    category: input.category, unit: input.unit, weightKg: input.weightKg,
                    mrpPaise: input.mrpPaise, subsidised: input.subsidised,
                    availabilityOnly: input.availabilityOnly, description: '',
                  }]);
                },
              );
            }}
            onSaveMrp={(product, mrpPaise) => {
              void act(
                `Updated MRP of ${product.name} to ${formatPaise(mrpPaise)}`,
                sources.products,
                // PATCH /admin/products/{id} takes the full ProductIn body;
                // sending only mrp_paise 422s (name required) and omitted
                // fields would reset to defaults.
                () => adminPatch(`/admin/products/${product.id}`, {
                  name: product.name, name_te: product.nameTe,
                  brand: product.brand ?? '', manufacturer: product.manufacturer ?? '',
                  grade: product.grade ?? '', category: product.category,
                  unit: product.unit, weight_kg: product.weightKg, mrp_paise: mrpPaise,
                  subsidised: product.subsidised, availability_only: product.availabilityOnly,
                  description: product.description,
                }),
                () => setProducts((prev) => prev.map((x) => (x.id === product.id ? { ...x, mrpPaise } : x))),
              );
            }}
          />
        )}

        {tab === 'villages' && (
          <Villages
            villages={villages}
            onAdd={(village) => {
              void act(
                `Added village ${village.name}`,
                sources.villages,
                () => adminPost('/admin/villages', {
                  name: village.name, name_te: village.nameTe, mandal: village.mandal,
                  lat: village.lat, lng: village.lng,
                }),
                () => setVillages((prev) => [...prev, village]),
              );
            }}
          />
        )}

        {tab === 'fees' && (
          <FeeRulesSection
            rules={feeRules}
            onSave={(rules) => {
              void act(
                `Updated delivery fee rules: base ${formatPaise(rules.baseFeePaise)}, ` +
                  `${formatPaise(rules.perKmPaise)}/km, rounded to ${formatPaise(rules.roundingPaise)}`,
                sources.fees,
                // No PUT exists: PATCH the active rule, else POST a new one.
                // Fields are base_paise / per_km_paise / round_to_paise.
                () => (feeRuleId
                  ? adminPatch(`/admin/fee-rules/${feeRuleId}`, feeRuleBody(rules))
                  : adminPost('/admin/fee-rules', feeRuleBody(rules))),
                () => setFeeRules(rules),
              );
            }}
          />
        )}

        {tab === 'stats' && (
          <>
            <DeliveryNumbers live={live} />
            <DemandPanel live={live} />
            <OutboxPanel live={live} />
          </>
        )}

        {tab === 'trips' && (
          <LiveTrips
            live={live}
            onReleaseDriver={(order, done) => {
              void act(
                `Took order ${order.id} off its driver`,
                'live',
                () => adminPost(`/admin/orders/${order.id}/release-driver`, { reason: 'stuck trip, reassigned by admin' }),
                () => done(),
              );
            }}
          />
        )}

        {tab === 'orders' && (
          <Orders
            orders={orders}
            live={live && sources.orders === 'live'}
            onOrdersLoaded={(page) => setOrders((prev) => mergeAdminOrders(prev, page))}
            onReleaseDriver={(order) => {
              void act(
                `Took order ${order.id} off its driver`,
                sources.orders,
                () => adminPost(`/admin/orders/${order.id}/release-driver`, { reason: 'reassigned by admin' }),
                () => setOrders((prev) => prev.map((o) => (o.id === order.id
                  ? { ...o, state: 'awaiting_driver', driverName: undefined } : o))),
              );
            }}
          />
        )}

        {tab === 'disputes' && (
          <Disputes
            disputes={disputes}
            onResolve={(dispute, outcome) => {
              void act(
                `Resolved dispute on order ${dispute.orderId}: ${OUTCOME_LABEL[outcome]}`,
                sources.disputes,
                () => adminPost(`/admin/disputes/${dispute.id}/resolve`, { resolution: OUTCOME_LABEL[outcome], outcome }),
                () => {
                  setDisputes((prev) =>
                    prev.map((d) => (d.id === dispute.id ? { ...d, status: 'resolved' } : d)));
                  if (dispute.status === 'open') {
                    setOverview((prev) => prev
                      ? { ...prev, disputesOpen: Math.max(0, prev.disputesOpen - 1) } : prev);
                  }
                },
              );
            }}
          />
        )}

        {tab === 'passwords' && (
          <PasswordReset
            live={live}
            onIssued={(issued) => addAudit(`Issued a password reset code for ${issued.user.role} ${issued.user.phone ?? issued.user.id}`)}
          />
        )}

        {tab === 'audit' && (
          <section aria-labelledby="audit-heading">
            <h2 id="audit-heading">Audit log</h2>
            <p className="meta">
              {sources.audit === 'live'
                ? 'Live audit log from the server; actions you take now are added at the top.'
                : 'Demo audit entries. Log in live to see the real audit log.'}
            </p>
            <ul className="audit">
              {audit.map((entry) => (
                <li key={entry.id}>
                  <time>{entry.time}</time>
                  <strong>{entry.actor}:</strong> {entry.action}
                </li>
              ))}
            </ul>
            {olderAuditError && <p className="empty" role="alert">{olderAuditError}</p>}
            {live && sources.audit === 'live' && !auditExhausted && auditServerCount >= ADMIN_AUDIT_PAGE && (
              <button type="button" className="secondary" disabled={loadingOlderAudit} onClick={() => void loadOlderAudit()}>
                {loadingOlderAudit ? 'Loading older entries…' : 'Show older entries'}
              </button>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

/* ------------------------------- Login ------------------------------- */

function Login(props: { onLiveLogin: (label: string) => void; onDemoLogin: () => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const registering = mode === 'register';
  const resetting = mode === 'reset';

  const submitReset = async () => {
    const cleanPhone = phone.replace(/\s/g, '');
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) { setError('Enter the 10-digit admin mobile number.'); return; }
    if (!/^\d{8}$/.test(code.replace(/\s/g, ''))) { setError('Enter the 8-digit reset code.'); return; }
    if (password.length < 6) { setError('Choose a new password of at least 6 characters.'); return; }
    setBusy(true); setError('');
    const res = await resetAdminPassword(cleanPhone, code, password);
    setBusy(false);
    if (res.ok && res.data) {
      props.onLiveLogin(res.data.name ? `${res.data.name} (${cleanPhone})` : cleanPhone);
      return;
    }
    if (res.status === 400) setError('The code is wrong, expired or already used. Ask for a new code.');
    else if (res.status === 429) setError('Too many attempts. Wait 15 minutes and try again.');
    else if (res.status === 0) setError('Could not reach the server. It may still be waking up — try again in a minute.');
    else setError(res.error ?? 'Could not reset the password.');
  };

  const submitGoogle = async (idToken: string) => {
    setBusy(true); setError(''); setUnreachable(false);
    const res = await loginAdminWithGoogle(idToken);
    setBusy(false);
    if (res.ok && res.data) {
      props.onLiveLogin(res.data.name ? `${res.data.name} (Google)` : 'admin (Google)');
      return;
    }
    setError(googleLoginError(res.status, res.error));
  };

  const submit = async () => {
    if (resetting) { await submitReset(); return; }
    const cleanPhone = phone.replace(/\s/g, '');
    if (registering && !name.trim()) {
      setError('Enter your name.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      setError('Enter the 10-digit admin mobile number.');
      return;
    }
    if (password.length < 6) {
      setError(registering
        ? 'Choose a password of at least 6 characters.'
        : 'Enter the admin password (at least 6 characters).');
      return;
    }
    setBusy(true);
    setError('');
    setUnreachable(false);
    const res = registering
      ? await registerAdmin(name, cleanPhone, password)
      : await loginAdmin(cleanPhone, password);
    setBusy(false);
    if (res.ok && res.data) {
      props.onLiveLogin(res.data.name ? `${res.data.name} (${cleanPhone})` : cleanPhone);
      return;
    }
    if (res.status === 0) {
      // Server unreachable: offer demo explicitly, never silently.
      setUnreachable(true);
      setError('Could not reach the server. It may still be waking up — try again in a minute, or continue in demo mode below.');
    } else if (res.status === 403) {
      setError('This mobile number is not on the admin list (ADMIN_PHONES on the server).');
    } else if (res.status === 409) {
      setError('This mobile number already has an admin account. Switch to Log in below.');
    } else if (res.status === 401) {
      setError('Wrong mobile number or password. First time here? Use “Create admin account” below — registering in the farmer app does not create an admin account.');
    } else {
      setError(res.error ?? (registering ? 'Could not create the admin account.' : 'Login failed.'));
    }
  };

  return (
    <main className="login-wrap">
      <div className="login-card">
        <h1>RythuLink Admin</h1>
        <p className="meta">
          {resetting
            ? 'Set a new password with the 8-digit code from another admin or from the admin recovery command. The code works once and expires after 30 minutes.'
            : registering
              ? 'Internal panel. Create the admin account with the mobile number listed in ADMIN_PHONES on the server.'
              : 'Internal panel. Log in with the admin mobile number and password.'}
          {' '}Farmer-facing apps are in English and Telugu.
        </p>

        {registering && (
          <>
            <label htmlFor="admin-name">Your name</label>
            <input
              id="admin-name"
              type="text"
              autoComplete="name"
              placeholder="Your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </>
        )}

        <label htmlFor="admin-phone">Admin mobile number</label>
        <input
          id="admin-phone"
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="10-digit mobile number"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />

        {resetting && (
          <>
            <label htmlFor="admin-reset-code">Reset code</label>
            <input
              id="admin-reset-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="8-digit code"
              maxLength={12}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </>
        )}

        <label htmlFor="admin-password">{resetting ? 'New password' : 'Password'}</label>
        <input
          id="admin-password"
          type="password"
          autoComplete={registering || resetting ? 'new-password' : 'current-password'}
          placeholder={registering || resetting ? 'Choose a password (6+ characters)' : 'Admin password'}
          value={password}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'login-error' : undefined}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
          }}
        />
        {error && (
          <p className="error" id="login-error" role="alert">
            {error}
          </p>
        )}

        <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
          {busy
            ? `${registering ? 'Creating account' : resetting ? 'Saving new password' : 'Logging in'}… (server may take up to a minute to wake)`
            : registering ? 'Create admin account' : resetting ? 'Set new password and log in' : 'Log in'}
        </button>

        {mode === 'login' && googleConfigured() && (
          <div className="row google-row">
            <GoogleButton onToken={(t) => void submitGoogle(t)}
              onError={() => setError('Google sign-in was cancelled or failed.')} />
            <p className="meta">Google works after you log in once with mobile and password and choose “Link Google” at the top.</p>
          </div>
        )}

        <div className="row">
          <button
            type="button"
            className="secondary"
            onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}
          >
            {mode === 'login' ? 'First time? Create admin account' : 'Back to log in'}
          </button>
        </div>
        {mode === 'login' && (
          <div className="row">
            <button type="button" className="secondary" onClick={() => { setMode('reset'); setError(''); }}>
              Forgot password? Use a reset code
            </button>
          </div>
        )}

        <div className="row">
          <button type="button" className="secondary" onClick={props.onDemoLogin}>
            Continue in demo mode
          </button>
        </div>
        <p className="demo-note">
          Demo mode needs no password: it shows the live public shop directory
          read-only plus seeded demo data, and actions stay on this device.
          {unreachable ? ' The old demo code 123456 is not a live credential.' : ''}
        </p>
      </div>
    </main>
  );
}

/* --------------------------- Password reset --------------------------- */

const RESET_ROLES: Array<{ id: ResetRole; label: string }> = [
  { id: 'farmer', label: 'Farmer' },
  { id: 'shop', label: 'Shop owner' },
  { id: 'driver', label: 'Driver' },
  { id: 'admin', label: 'Admin' },
];

function PasswordReset(props: { live: boolean; onIssued: (issued: IssuedResetCode) => void }) {
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<ResetRole>('farmer');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Held in memory only, never in storage; cleared on the next request.
  const [issued, setIssued] = useState<IssuedResetCode | null>(null);
  const [copied, setCopied] = useState(false);

  const issue = async () => {
    const cleanPhone = phone.replace(/\s/g, '');
    setIssued(null); setCopied(false);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) { setError('Enter the 10-digit mobile number of the account.'); return; }
    if (!confirmed) { setError('Confirm that you have checked this is the account owner.'); return; }
    setBusy(true); setError('');
    const res = await issuePasswordReset(cleanPhone, role);
    setBusy(false);
    if (res.ok && res.data) {
      setIssued(res.data); setConfirmed(false);
      props.onIssued(res.data);
    } else {
      setError(issueResetError(res.status, res.error));
    }
  };

  const copy = async () => {
    if (!issued) return;
    try { await navigator.clipboard.writeText(issued.code); setCopied(true); } catch { setCopied(false); }
  };

  return (
    <section aria-labelledby="passwords-heading">
      <h2 id="passwords-heading">Password reset</h2>
      <p className="meta">
        For someone who forgot their password. First check it is really them: call back the
        registered mobile number, never a number they give you. Then issue a one-time code and read
        it to them. They enter it in the app with a new password. The code works once, for 30 minutes,
        and signs them out everywhere else.
      </p>
      {!props.live ? (
        <p className="error" role="alert">Log in with a live admin account to issue reset codes. Demo mode can't.</p>
      ) : (
        <div className="card">
          <label htmlFor="reset-phone">Mobile number of the account</label>
          <input id="reset-phone" type="tel" inputMode="numeric" placeholder="10-digit mobile number"
            value={phone} onChange={(e) => setPhone(e.target.value)} />
          <label htmlFor="reset-role">Account type</label>
          <select id="reset-role" value={role} onChange={(e) => setRole(e.target.value as ResetRole)}>
            {RESET_ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
          <label className="check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            {' '}I called back the registered number and spoke to the account owner.
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="row">
            <button type="button" className="primary" disabled={busy} onClick={() => void issue()}>
              {busy ? 'Issuing code…' : 'Issue reset code'}
            </button>
          </div>
          {issued && (
            <div className="card" role="status" style={{ marginTop: 16 }}>
              <p className="meta">
                Code for {issued.user.name || 'this account'} ({issued.user.role}, {issued.user.phone ?? 'no phone'}):
              </p>
              <p style={{ fontSize: 32, fontWeight: 800, letterSpacing: 4, margin: '6px 0' }}>{issued.code}</p>
              <p className="meta">
                Valid until {new Date(issued.expiresAt).toLocaleTimeString()}. It is shown only now and is
                not saved anywhere. Issuing another code cancels this one.
              </p>
              <div className="row">
                <button type="button" className="secondary" onClick={() => void copy()}>
                  {copied ? 'Copied' : 'Copy code'}
                </button>
                <button type="button" className="secondary" onClick={() => setIssued(null)}>Hide code</button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ----------------------------- Approvals ----------------------------- */

function statusBadge(status: ApprovalStatus) {
  if (status === 'approved') return <span className="badge ok">✓ Approved</span>;
  if (status === 'suspended') return <span className="badge bad">✕ Suspended</span>;
  return <span className="badge warn">… Pending approval</span>;
}

const SHOP_PAGE = 48;

function Approvals(props: {
  shops: Shop[];
  drivers: Driver[];
  villages: Village[];
  shopStatus: Record<string, ApprovalStatus>;
  driverStatus: Record<string, ApprovalStatus>;
  shopsLive: boolean;
  canActLive: boolean;
  onShop: (shop: Shop, next: ApprovalStatus) => void;
  onDriver: (driver: Driver, next: ApprovalStatus) => void;
  onShopLicence: (shop: Shop, input: LicenceInput) => void;
  onDriverLicence: (driver: Driver, input: LicenceInput) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | ApprovalStatus>('pending');
  const [shown, setShown] = useState(SHOP_PAGE);

  const counts = useMemo(() => {
    const c: Record<ApprovalStatus, number> = { pending: 0, approved: 0, suspended: 0 };
    for (const shop of props.shops) c[props.shopStatus[shop.id] ?? 'pending'] += 1;
    return c;
  }, [props.shops, props.shopStatus]);

  const visibleShops = useMemo(() => {
    const q = query.trim().toLowerCase();
    return props.shops.filter((shop) => {
      if (filter !== 'all' && (props.shopStatus[shop.id] ?? 'pending') !== filter) return false;
      if (!q) return true;
      return [shop.name, shop.mandal ?? '', shop.villageName, shop.address ?? '', shop.phone]
        .join(' ').toLowerCase().includes(q);
    });
  }, [props.shops, props.shopStatus, query, filter]);

  return (
    <section aria-labelledby="approvals-heading">
      <h2 id="approvals-heading">Approvals</h2>
      <p className="meta">
        Only approved shops with a valid, unexpired authorisation are shown to farmers
        for ordering. {props.shopsLive
          ? 'Shop list is the live directory: unclaimed listings stay pending until the owner claims the shop and its licence is verified.'
          : 'Shop list is demo data (live directory could not be loaded).'}
        {!props.canActLive && ' Approve/Suspend here only changes this device — log in live to save to the server.'}
      </p>

      <h3>
        Shops ({props.shops.length}) — {counts.pending} pending · {counts.approved} approved ·{' '}
        {counts.suspended} suspended
      </h3>
      <div className="inline-form" style={{ marginBottom: 16 }}>
        <div className="field">
          <label htmlFor="shop-search">Search shops (name, mandal, village, phone)</label>
          <input
            id="shop-search"
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setShown(SHOP_PAGE); }}
            placeholder="e.g. Kodad"
          />
        </div>
        <div className="field" style={{ maxWidth: 260 }}>
          <label htmlFor="shop-status-filter">Status</label>
          <select
            id="shop-status-filter"
            value={filter}
            onChange={(e) => { setFilter(e.target.value as 'all' | ApprovalStatus); setShown(SHOP_PAGE); }}
          >
            <option value="pending">Pending approval ({counts.pending})</option>
            <option value="approved">Approved ({counts.approved})</option>
            <option value="suspended">Suspended ({counts.suspended})</option>
            <option value="all">All ({props.shops.length})</option>
          </select>
        </div>
      </div>

      {visibleShops.length === 0 ? (
        <p className="empty">No shops match this search/filter.</p>
      ) : (
        <>
          <p className="meta">Showing {Math.min(shown, visibleShops.length)} of {visibleShops.length} matching shops.</p>
          <div className="grid">
            {visibleShops.slice(0, shown).map((shop) => {
              const missingLicence = !shop.authorisationExpiry;
              const expired = !missingLicence && isAuthorisationExpired(shop.authorisationExpiry ?? '');
              const status = props.shopStatus[shop.id] ?? 'pending';
              return (
                <article key={shop.id} className={expired ? 'card expired' : 'card'}>
                  <h3>{shop.name}</h3>
                  <p className="meta">
                    {[shop.address, shop.mandal ? `${shop.mandal} mandal` : shop.villageName]
                      .filter(Boolean).join(' · ') || 'Location not recorded'}
                    {shop.openingHours ? ` · ${shop.openingHours}` : ''}
                  </p>
                  <p className="meta">
                    Authorisation no.: {shop.authorisationNo || 'not on file'}
                  </p>
                  <p className="meta">
                    Authorisation expiry:{' '}
                    <strong>{shop.authorisationExpiry || 'not on file'}</strong>
                  </p>
                  <p className="meta">
                    Phone {shop.phone || 'not on file'}
                    {shop.upiId ? ` · UPI ${shop.upiId}` : ''}
                    {shop.locationPrecision ? ` · location: ${shop.locationPrecision}` : ''}
                  </p>
                  <div>
                    {statusBadge(status)}
                    {shop.claimed === false && <span className="badge warn">Unclaimed listing</span>}
                    {expired && <span className="badge bad">⚠ Authorisation expired — hidden from farmers</span>}
                    {missingLicence && <span className="badge bad">⚠ No licence on file — cannot approve yet</span>}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="primary"
                      disabled={status === 'approved' || expired || missingLicence}
                      aria-label={`Approve shop ${shop.name}`}
                      onClick={() => props.onShop(shop, 'approved')}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="danger"
                      disabled={status === 'suspended'}
                      aria-label={`Suspend shop ${shop.name}`}
                      onClick={() => props.onShop(shop, 'suspended')}
                    >
                      Suspend
                    </button>
                  </div>
                  {expired && (
                    <p className="hint">
                      The shop cannot take orders until its renewed licence is recorded below.
                    </p>
                  )}
                  {shop.claimed && (
                    <LicenceForm
                      key={shop.authorisationExpiry ?? ''}
                      id={shop.id} name={shop.name} number={shop.authorisationNo}
                      onSave={(input) => props.onShopLicence(shop, input)}
                    />
                  )}
                  {missingLicence && (
                    <p className="hint">
                      Cannot approve until the owner claims this listing and the licence
                      number/expiry are verified and recorded.
                    </p>
                  )}
                </article>
              );
            })}
          </div>
          {shown < visibleShops.length && (
            <div className="row">
              <button type="button" className="secondary" onClick={() => setShown((n) => n + SHOP_PAGE)}>
                Show more shops ({visibleShops.length - shown} remaining)
              </button>
            </div>
          )}
        </>
      )}

      <h3 style={{ marginTop: 28 }}>Drivers ({props.drivers.length})</h3>
      {props.drivers.length === 0 ? (
        <p className="empty">No drivers registered yet.</p>
      ) : (
        <div className="grid">
          {props.drivers.map((driver) => {
            const status = props.driverStatus[driver.id] ?? 'pending';
            return (
              <article key={driver.id} className="card">
                <h3>{driver.name || 'Unnamed driver'}</h3>
                <p className="meta">
                  {driver.vehicleType || 'Vehicle not recorded'} · carries up to {driver.capacityKg} kg
                </p>
                <p className="meta">Phone {driver.phone || 'not on file'}</p>
                <DriverVerification driver={driver} villages={props.villages} />
                <div>
                  {statusBadge(status)}
                  <span className={driver.isOnline ? 'badge ok' : 'badge'}>
                    {driver.isOnline ? '● Online' : '○ Offline'}
                  </span>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="primary"
                    disabled={status === 'approved'}
                    aria-label={`Approve driver ${driver.name}`}
                    onClick={() => props.onDriver(driver, 'approved')}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={status === 'suspended'}
                    aria-label={`Suspend driver ${driver.name}`}
                    onClick={() => props.onDriver(driver, 'suspended')}
                  >
                    Suspend
                  </button>
                </div>
                <LicenceForm
                  key={driver.licenceExpiry ?? ''}
                  id={driver.id} name={driver.name || 'this driver'} number={driver.licenceNumber ?? ''}
                  minLength={6}
                  onSave={(input) => props.onDriverLicence(driver, input)}
                />
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function DriverVerification({ driver, villages }: { driver: Driver; villages: Village[] }) {
  const state = licenceState(driver.licenceExpiry);
  const photo = fileLink(driver.licencePhotoUrl);
  const village = villages.find((v) => v.id === driver.villageId);
  const expiryBadge =
    state === 'expired' ? <span className="badge bad">Licence expired</span>
      : state === 'soon' ? <span className="badge warn">Licence expires within 30 days</span>
        : state === 'missing' ? <span className="badge warn">No licence expiry on file</span>
          : null;
  return (
    <div className="verify">
      <p className="meta">Vehicle number {driver.vehicleNumber || 'not on file'}</p>
      <p className="meta">
        Licence {driver.licenceNumber || 'number not on file'}
        {driver.licenceExpiry ? ` · valid until ${driver.licenceExpiry}` : ''}
      </p>
      <p className="meta">
        {driver.rating !== undefined && driver.ratingCount
          ? `Farmers rate ${driver.rating.toFixed(1)} ★ from ${driver.ratingCount} rating${driver.ratingCount === 1 ? '' : 's'}`
          : 'No farmer ratings yet'}
      </p>
      <p className="meta">Home village {village ? village.name : driver.villageId || 'not on file'}</p>
      {expiryBadge ? <div>{expiryBadge}</div> : null}
      <p className="meta">
        {photo ? (
          <a href={photo} target="_blank" rel="noopener noreferrer">Open licence photo (downloads)</a>
        ) : (
          'No licence photo on file'
        )}
      </p>
    </div>
  );
}

/* ------------------------------ Products ------------------------------ */

function Products(props: {
  products: Product[];
  onSaveMrp: (p: Product, mrpPaise: number) => void;
  onAdd: (input: NewProductInput) => void;
}) {
  return (
    <section aria-labelledby="products-heading">
      <h2 id="products-heading">Products &amp; MRP ({props.products.length})</h2>
      <p className="meta">
        Shops can never price above MRP. Subsidised products are pickup-only; urea is
        availability-only (book via the Telangana Fertilizer Booking App or MeeSeva).
        Shop owners pick from this catalogue and set their own price and stock —
        add a product here when a shop sells something not listed.
      </p>
      <AddProductForm onAdd={props.onAdd} />
      <div className="grid">
        {props.products.map((product) => (
          <ProductCard key={product.id} product={product} onSaveMrp={props.onSaveMrp} />
        ))}
      </div>
    </section>
  );
}

function AddProductForm(props: { onAdd: (input: NewProductInput) => void }) {
  const [name, setName] = useState('');
  const [nameTe, setNameTe] = useState('');
  const [brand, setBrand] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [grade, setGrade] = useState('');
  const [category, setCategory] = useState<string>('straight');
  const [unit, setUnit] = useState('bag');
  const [weight, setWeight] = useState('50');
  const [mrp, setMrp] = useState('');
  const [subsidised, setSubsidised] = useState(false);
  const [availabilityOnly, setAvailabilityOnly] = useState(false);
  const [error, setError] = useState('');

  const add = () => {
    const mrpPaise = mrp.trim() ? parseRupeesToPaise(mrp) : null;
    if (mrp.trim() && mrpPaise === null) {
      setError('Enter the MRP in rupees, e.g. 1350 or 1350.50 — or leave blank if not confirmed.');
      return;
    }
    const input: NewProductInput = {
      name: name.trim(), nameTe: nameTe.trim(), brand: brand.trim(),
      manufacturer: manufacturer.trim(), grade: grade.trim(),
      category, unit: unit.trim(),
      weightKg: Number(weight), mrpPaise, subsidised, availabilityOnly,
    };
    const problem = validateNewProduct(input);
    if (problem) { setError(problem); return; }
    setError('');
    props.onAdd(input);
    setName(''); setNameTe(''); setBrand(''); setManufacturer(''); setGrade(''); setMrp('');
    setSubsidised(false); setAvailabilityOnly(false);
  };

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <h3>Add product</h3>
      <label htmlFor="product-name">Product name (English)</label>
      <input id="product-name" type="text" value={name} placeholder="e.g. Zinc Sulphate 33% 10kg"
        onChange={(e) => setName(e.target.value)} />
      <label htmlFor="product-name-te">Product name (Telugu, optional)</label>
      <input id="product-name-te" type="text" value={nameTe}
        onChange={(e) => setNameTe(e.target.value)} />
      <div className="inline-form" style={{ marginTop: 14 }}>
        <div className="field">
          <label htmlFor="product-brand">Brand (as on bag, optional)</label>
          <input id="product-brand" type="text" value={brand} placeholder="e.g. Gromor"
            onChange={(e) => setBrand(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="product-manufacturer">Manufacturer (optional)</label>
          <input id="product-manufacturer" type="text" value={manufacturer}
            placeholder="e.g. Coromandel International"
            onChange={(e) => setManufacturer(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="product-grade">Grade (optional)</label>
          <input id="product-grade" type="text" value={grade} placeholder="e.g. 20:20:0:13"
            onChange={(e) => setGrade(e.target.value)} />
        </div>
      </div>
      <div className="inline-form" style={{ marginTop: 14 }}>
        <div className="field">
          <label htmlFor="product-category">Category</label>
          <select id="product-category" value={category}
            onChange={(e) => setCategory(e.target.value)}>
            {PRODUCT_CATEGORIES.map((c) => (
              <option key={c} value={c}>{c.replace('_', ' ')}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="product-unit">Unit</label>
          <input id="product-unit" type="text" value={unit} placeholder="bag"
            onChange={(e) => setUnit(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="product-weight">Weight per unit (kg)</label>
          <input id="product-weight" type="text" inputMode="decimal" value={weight}
            onChange={(e) => setWeight(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="product-mrp">MRP (₹, optional)</label>
          <input id="product-mrp" type="text" inputMode="decimal" value={mrp}
            placeholder="Leave blank if not confirmed"
            onChange={(e) => setMrp(e.target.value)} />
        </div>
      </div>
      <div className="row" style={{ marginTop: 14, gap: 24 }}>
        <label htmlFor="product-subsidised">
          <input id="product-subsidised" type="checkbox" checked={subsidised}
            onChange={(e) => setSubsidised(e.target.checked)} /> Subsidised (pickup only)
        </label>
        <label htmlFor="product-availability">
          <input id="product-availability" type="checkbox" checked={availabilityOnly}
            onChange={(e) => setAvailabilityOnly(e.target.checked)} /> Availability only (no ordering)
        </label>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="primary" onClick={add}>Add product</button>
      </div>
    </div>
  );
}

function ProductCard(props: { product: Product; onSaveMrp: (p: Product, mrpPaise: number) => void }) {
  const { product } = props;
  const [draft, setDraft] = useState(product.mrpPaise === null ? '' : String(product.mrpPaise / 100));
  const [error, setError] = useState('');
  const inputId = `mrp-${product.id}`;
  const errorId = `mrp-error-${product.id}`;

  const save = () => {
    const paise = parseRupeesToPaise(draft);
    if (paise === null) {
      setError('Enter the MRP in rupees, e.g. 1350 or 1350.50.');
      return;
    }
    const problem = validateMrpPaise(paise);
    if (problem) {
      setError(problem);
      return;
    }
    setError('');
    props.onSaveMrp(product, paise);
  };

  return (
    <article className="card">
      <h3>{product.name}</h3>
      <p className="meta">
        {[product.brand, product.manufacturer, product.grade].filter(Boolean).join(' · ')}
        {product.brand ? ' · ' : ''}{product.category} · {product.weightKg} kg per {product.unit} · current MRP{' '}
        <strong>{product.mrpPaise === null ? 'not set' : formatPaise(product.mrpPaise)}</strong>
      </p>
      <div>
        {product.availabilityOnly && <span className="badge warn">Urea — availability only, no ordering</span>}
        {product.subsidised && !product.availabilityOnly && (
          <span className="badge warn">Subsidised — pickup only, verify at shop</span>
        )}
        {!product.subsidised && <span className="badge ok">Delivery allowed</span>}
      </div>
      <div className="inline-form" style={{ marginTop: 12 }}>
        <div className="field">
          <label htmlFor={inputId}>MRP (₹)</label>
          <input
            id={inputId}
            type="text"
            inputMode="decimal"
            value={draft}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
            }}
          />
        </div>
        <button type="button" className="primary" aria-label={`Save MRP for ${product.name}`} onClick={save}>
          Save MRP
        </button>
      </div>
      {error && (
        <p className="error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/* ------------------------------ Villages ------------------------------ */

function Villages(props: { villages: Village[]; onAdd: (v: Village) => void }) {
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(VILLAGE_PAGE);
  const [name, setName] = useState('');
  const [nameTe, setNameTe] = useState('');
  const [mandal, setMandal] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [error, setError] = useState('');

  const add = () => {
    const latNum = Number(lat);
    const lngNum = Number(lng);
    if (!name.trim()) return setError('Village name is required.');
    if (!mandal.trim()) return setError('Mandal is required.');
    if (!lat.trim() || !Number.isFinite(latNum) || latNum < -90 || latNum > 90)
      return setError('Latitude must be a number between -90 and 90.');
    if (!lng.trim() || !Number.isFinite(lngNum) || lngNum < -180 || lngNum > 180)
      return setError('Longitude must be a number between -180 and 180.');
    setError('');
    props.onAdd({
      id: `v-${Date.now()}`,
      name: name.trim(),
      nameTe: nameTe.trim() || name.trim(),
      mandal: mandal.trim(),
      lat: latNum,
      lng: lngNum,
    });
    setName(''); setNameTe(''); setMandal(''); setLat(''); setLng('');
  };

  const page = pageVillages(filterVillages(props.villages, query), shown);

  return (
    <section aria-labelledby="villages-heading">
      <h2 id="villages-heading">Villages ({props.villages.length})</h2>
      <div className="inline-form" style={{ marginBottom: 16 }}>
        <div className="field">
          <label htmlFor="village-search">Search villages (name or mandal)</label>
          <input id="village-search" type="search" value={query}
            onChange={(e) => { setQuery(e.target.value); setShown(VILLAGE_PAGE); }}
            placeholder="e.g. Penpahad" />
        </div>
      </div>
      {page.total === 0 ? (
        <p className="empty">No villages match this search.</p>
      ) : (
        <>
          <p className="meta">Showing {page.shownCount} of {page.total} matching villages.</p>
          <div className="grid">
            {page.visible.map((village) => (
              <article key={village.id} className="card">
                <h3>{village.name}</h3>
                <p className="meta">{village.nameTe}</p>
                <p className="meta">
                  {village.mandal} · {village.lat.toFixed(4)}, {village.lng.toFixed(4)}
                </p>
              </article>
            ))}
          </div>
          {page.hasMore && (
            <div className="row">
              <button type="button" className="secondary"
                onClick={() => setShown((n) => n + VILLAGE_PAGE)}>
                Show more villages ({page.remaining} remaining)
              </button>
            </div>
          )}
        </>
      )}

      <div className="card" style={{ marginTop: 20 }}>
        <h3>Add a village</h3>
        <label htmlFor="village-name">Village name (English)</label>
        <input id="village-name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="village-name-te">Village name (Telugu, optional)</label>
        <input id="village-name-te" type="text" value={nameTe} onChange={(e) => setNameTe(e.target.value)} />
        <label htmlFor="village-mandal">Mandal</label>
        <input id="village-mandal" type="text" value={mandal} onChange={(e) => setMandal(e.target.value)} />
        <div className="inline-form" style={{ marginTop: 14 }}>
          <div className="field">
            <label htmlFor="village-lat">Latitude</label>
            <input id="village-lat" type="text" inputMode="decimal" placeholder="17.10" value={lat} onChange={(e) => setLat(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="village-lng">Longitude</label>
            <input id="village-lng" type="text" inputMode="decimal" placeholder="78.40" value={lng} onChange={(e) => setLng(e.target.value)} />
          </div>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button type="button" className="primary" onClick={add}>
            Add village
          </button>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------- Fee rules ---------------------------- */

function FeeRulesSection(props: { rules: FeeRules; onSave: (r: FeeRules) => void }) {
  const [base, setBase] = useState(String(props.rules.baseFeePaise / 100));
  const [perKm, setPerKm] = useState(String(props.rules.perKmPaise / 100));
  const [rounding, setRounding] = useState(String(props.rules.roundingPaise / 100));
  const [lightBase, setLightBase] = useState(
    props.rules.lightBaseFeePaise === null ? '' : String(props.rules.lightBaseFeePaise / 100));
  const [lightMaxKg, setLightMaxKg] = useState(String(props.rules.lightMaxKg));
  const [exampleKm, setExampleKm] = useState('5');
  const [error, setError] = useState('');

  const draft: FeeRules | null = useMemo(() => {
    const b = parseRupeesToPaise(base);
    const p = parseRupeesToPaise(perKm);
    const r = parseRupeesToPaise(rounding);
    const lb = lightBase.trim() === '' ? null : parseRupeesToPaise(lightBase);
    const lkg = Number(lightMaxKg);
    if (b === null || p === null || r === null) return null;
    if (lightBase.trim() !== '' && lb === null) return null;
    if (!Number.isFinite(lkg) || lkg <= 0) return null;
    return { baseFeePaise: b, perKmPaise: p, roundingPaise: r, lightBaseFeePaise: lb, lightMaxKg: lkg };
  }, [base, perKm, rounding, lightBase, lightMaxKg]);

  const draftProblem = draft ? validateFeeRules(draft) : 'Enter all three amounts in rupees.';
  const km = Number(exampleKm);
  const exampleFee =
    draft && !draftProblem && Number.isFinite(km) && km >= 0
      ? deliveryFeeWithRules(km, draft)
      : null;

  const save = () => {
    if (!draft || draftProblem) {
      setError(draftProblem ?? 'Check the amounts.');
      return;
    }
    setError('');
    props.onSave(draft);
  };

  return (
    <section aria-labelledby="fees-heading">
      <h2 id="fees-heading">Delivery fee rules</h2>
      <p className="meta">
        Fee = base + per-km × distance, rounded as set below. It is shown to the farmer before
        ordering and paid directly to the driver at handover — the platform never holds it.
        Current saved rule: base {formatPaise(props.rules.baseFeePaise)} +{' '}
        {formatPaise(props.rules.perKmPaise)}/km, rounded to {formatPaise(props.rules.roundingPaise)}.
      </p>

      <div className="card">
        <div className="inline-form">
          <div className="field">
            <label htmlFor="fee-base">Base fee (₹)</label>
            <input id="fee-base" type="text" inputMode="decimal" value={base} onChange={(e) => setBase(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="fee-per-km">Per-km fee (₹)</label>
            <input id="fee-per-km" type="text" inputMode="decimal" value={perKm} onChange={(e) => setPerKm(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="fee-rounding">Round fee to nearest (₹)</label>
            <input id="fee-rounding" type="text" inputMode="decimal" value={rounding} onChange={(e) => setRounding(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="fee-light-base">Light-order base fee (₹, blank = none)</label>
            <input id="fee-light-base" type="text" inputMode="decimal" value={lightBase} onChange={(e) => setLightBase(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="fee-light-max-kg">Light order up to (kg)</label>
            <input id="fee-light-max-kg" type="text" inputMode="decimal" value={lightMaxKg} onChange={(e) => setLightMaxKg(e.target.value)} />
          </div>
        </div>
        <p className="hint">
          Light orders (e.g. two-wheeler trips for a few kg of seed) use the light base fee
          instead of the standard base when one is set — only the base changes, the per-km
          fee stays the same. Leave it blank for no discount.
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="row">
          <button type="button" className="primary" onClick={save}>
            Save fee rules
          </button>
        </div>

        <label htmlFor="fee-example-km">Example quote — distance (km)</label>
        <input
          id="fee-example-km"
          type="text"
          inputMode="decimal"
          value={exampleKm}
          onChange={(e) => setExampleKm(e.target.value)}
          style={{ maxWidth: 220 }}
        />
        {exampleFee !== null ? (
          <p className="quote" role="status">
            Example: {km} km delivery fee = {formatPaise(exampleFee)}
            {draft && draft.lightBaseFeePaise !== null && (
              <>
                {' '}· light order (up to {draft.lightMaxKg} kg) ={' '}
                {formatPaise(deliveryFeeWithRules(km, draft, draft.lightMaxKg))}
              </>
            )}
          </p>
        ) : (
          <p className="hint">Enter valid rules and a distance to see an example quote.</p>
        )}
        {draft && !draftProblem && (
          <p className="hint">
            More examples with these rules:{' '}
            {[0, 2, 5, 10].map((d) => `${d} km → ${formatPaise(deliveryFeeWithRules(d, draft))}`).join(' · ')}
          </p>
        )}
      </div>
    </section>
  );
}

/* ------------------------------- Orders ------------------------------- */

/** Admin wording for a driver's hard-to-reach flag (#48). */
const ADDRESS_FLAG_TEXT: Record<string, string> = {
  narrow_road: 'road too narrow for the vehicle',
  hard_to_find: 'hard to find',
  no_vehicle_access: 'vehicle could not reach, bags carried',
  other: 'other',
};

/** Handover proof (#42): delivery time, optional photo and GPS point. */
function HandoverProof({ order }: { order: Order }) {
  const photo = fileLink(order.handoverPhotoUrl);
  const km = handoverDistanceKm(order);
  const point = order.handoverLat !== undefined && order.handoverLng !== undefined
    ? `https://www.google.com/maps/search/?api=1&query=${order.handoverLat},${order.handoverLng}` : '';
  return (
    <p className="meta">
      Delivered {order.deliveredAt!.replace('T', ' ').slice(0, 16)}
      {km !== null ? ` · handed over ${km} km from the drop point` : ' · no handover location'}
      {point ? <> · <a href={point} target="_blank" rel="noopener noreferrer">Open handover point</a></> : null}
      {photo ? <> · <a href={photo} target="_blank" rel="noopener noreferrer">Open handover photo</a></> : ' · no handover photo'}
    </p>
  );
}

/** Support fallback when the farmer's phone is off (#42): one-time code for the driver. */
function DeliveryCodeBox({ orderId }: { orderId: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState('');
  if (!open) {
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Farmer's phone off? Give the driver a one-time code
      </button>
    );
  }
  if (result) {
    return (
      <div className="hint" role="status">
        Read this code to the driver: <strong style={{ fontSize: '1.3em', letterSpacing: 2 }}>{result.code}</strong>
        {' '}(works once, until {result.expiresAt.replace('T', ' ').slice(0, 16)} UTC).
      </div>
    );
  }
  const submit = () => {
    if (busy || reason.trim().length < 3) return;
    setBusy(true); setError('');
    void issueDeliveryCode(orderId, reason).then((res) => {
      setBusy(false);
      if (res.ok && res.data) setResult(res.data);
      else setError(res.error ?? `Could not issue a code (HTTP ${res.status})`);
    });
  };
  return (
    <div className="field">
      <p className="hint">
        First confirm the handover with the farmer another way (a family member's phone, a call from the
        shop). The code works once, for 30 minutes, and the reason is kept in the audit log.
      </p>
      <label htmlFor={`code-reason-${orderId}`}>How did you confirm with the farmer?</label>
      <input id={`code-reason-${orderId}`} value={reason} maxLength={300}
        onChange={(e) => setReason(e.target.value)} />
      <div className="row">
        <button type="button" className="primary" disabled={busy || reason.trim().length < 3} onClick={submit}>
          {busy ? 'Issuing…' : 'Issue code'}
        </button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {error ? <p className="hint" role="alert">{error}</p> : null}
    </div>
  );
}

const STUCK_TEXT: Record<StuckReason, string> = {
  no_driver: 'No driver took it before the deadline',
  not_paid: 'Farmer did not pay before the deadline',
  not_picked_up: 'Driver assigned but not loaded at the shop',
  delivery_slow: 'On the road longer than expected',
  return_slow: 'Returning to the shop longer than expected',
};

/** Delivery numbers for operations (#56), from real order and audit records. */
function DeliveryNumbers({ live }: { live: boolean }) {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<DeliveryStats | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!live) return;
    setError('');
    void fetchDeliveryStats(days).then((res) => {
      if (res.ok && res.data) setData(res.data);
      else setError(res.error ?? `Could not load delivery numbers (HTTP ${res.status})`);
    });
  }, [live, days]);
  if (!live) {
    return (
      <section aria-labelledby="stats-heading">
        <h2 id="stats-heading">Delivery numbers</h2>
        <p className="empty">Log in with the admin phone and password to see delivery numbers.</p>
      </section>
    );
  }
  const show = (v: number | null, unit: string) => (v === null ? 'no data yet' : `${v} ${unit}`);
  return (
    <section aria-labelledby="stats-heading">
      <h2 id="stats-heading">Delivery numbers</h2>
      <div className="row" style={{ marginBottom: 12 }}>
        {[7, 30, 90].map((d) => (
          <button key={d} type="button" className={d === days ? '' : 'secondary'} onClick={() => setDays(d)}>
            Last {d} days
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <p className="meta">
            {data.orders} delivery orders · {data.delivered} delivered · {data.failedDeliveries} failed
            {data.failedRate !== null ? ` (${Math.round(data.failedRate * 100)}% of finished trips)` : ''}
            {' · '}{data.released} handed back by drivers · {data.cancelledBeforeDriver} cancelled before a driver took them
          </p>
          <p className="meta">
            Time for a driver to accept: {show(data.medianMinutesToAccept, 'min')} · wait at the shop: {show(data.medianMinutesWaitAtShop, 'min')}
            {' · '}on the road: {show(data.medianMinutesOnRoad, 'min')} (medians)
          </p>
          <p className="meta">
            Per delivered trip: {show(data.avgKmPerTrip, 'km')} straight-line · fee {data.avgFeePaise === null ? 'no data yet' : formatPaise(data.avgFeePaise)}
          </p>
          <p className="hint">On-time rate isn't shown: orders don't carry a promised delivery time yet.</p>
          {data.drivers.length === 0 ? <p className="empty">No driver trips in this period.</p> : (
            <table>
              <thead>
                <tr><th>Driver</th><th>Accepted</th><th>Delivered</th><th>Failed</th><th>Handed back</th><th>Rating</th></tr>
              </thead>
              <tbody>
                {data.drivers.map((d) => (
                  <tr key={d.driverId}>
                    <td>{d.name || d.driverId}</td><td>{d.accepted}</td><td>{d.delivered}</td><td>{d.returned}</td>
                    <td>{d.released}</td>
                    <td>{d.rating !== null && d.ratingCount ? `${d.rating.toFixed(1)} ★ (${d.ratingCount})` : 'none yet'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

/** Event outbox health (#81): real counts, dead letters, replay. */
function OutboxPanel({ live }: { live: boolean }) {
  const [stats, setStats] = useState<OutboxStats | null>(null);
  const [dead, setDead] = useState<OutboxEventRow[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const load = () => {
    void fetchOutboxStats(7).then((res) => {
      if (res.ok && res.data) setStats(res.data);
      else setError(res.error ?? `Could not load event outbox (HTTP ${res.status})`);
    });
    void fetchDeadOutboxEvents().then((res) => {
      if (res.ok && res.data) setDead(res.data);
    });
  };
  useEffect(() => { if (live) { setError(''); load(); } }, [live]);
  if (!live) {
    return (
      <section aria-labelledby="outbox-heading">
        <h2 id="outbox-heading">Event outbox</h2>
        <p className="empty">Log in with the admin phone and password to see the event outbox.</p>
      </section>
    );
  }
  const replay = (row: OutboxEventRow) => {
    // Stale events (#163): replaying can send an out-of-date notification
    // for an order that has since moved on — confirm before requeuing.
    if (isStaleOutboxEvent(row.createdAt)
      && !window.confirm(
        `Event #${row.id} (${row.eventType}) is ${formatOutboxEventAge(row.createdAt)} old. `
        + 'Replaying it may send an out-of-date notification. Replay anyway?')) {
      return;
    }
    setBusyId(row.id); setError(''); setNotice('');
    void replayOutboxEvent(row.id).then((res) => {
      setBusyId(null);
      if (res.ok) {
        setNotice(`Event #${row.id} (${row.eventType}) requeued — the relay will retry it.`);
        load();
      } else {
        setError(res.error ?? `Could not replay event #${row.id} (HTTP ${res.status})`);
      }
    });
  };
  return (
    <section aria-labelledby="outbox-heading">
      <h2 id="outbox-heading">Event outbox</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="meta" role="status">{notice}</p>}
      {stats && (
        <>
          <p className="meta">
            {stats.byStatus.pending} pending · {stats.byStatus.processing} processing ·{' '}
            {stats.byStatus.done} done · {stats.byStatus.dead} dead-lettered
            {stats.oldestPendingAt ? ` · oldest waiting since ${new Date(stats.oldestPendingAt).toLocaleString()}` : ''}
          </p>
          <p className="hint">
            Order events in the last {stats.days} days (done events are kept {stats.retentionDays} days, then pruned):
          </p>
          {stats.funnel.length === 0 ? <p className="empty">No events in this period yet.</p> : (
            <table>
              <thead><tr><th>Event</th><th>Count</th></tr></thead>
              <tbody>
                {stats.funnel.map((f) => (
                  <tr key={f.eventType}><td>{f.eventType}</td><td>{f.count}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <h3>Dead-lettered events</h3>
      {dead.length === 0 ? <p className="empty">None — every event has been delivered or is still retrying.</p> : (
        <table>
          <thead>
            <tr><th>#</th><th>Event</th><th>For</th><th>Age</th><th>Attempts</th><th>Last error</th><th /></tr>
          </thead>
          <tbody>
            {dead.map((row) => (
              <tr key={row.id}>
                <td>{row.id}</td><td>{row.eventType}</td>
                <td>{row.aggregateType} {row.aggregateId}</td>
                <td title={row.createdAt ? new Date(row.createdAt).toLocaleString() : undefined}>
                  {formatOutboxEventAge(row.createdAt)}
                  {isStaleOutboxEvent(row.createdAt) ? ' (stale)' : ''}
                </td>
                <td>{row.attempts}</td><td>{row.lastError ?? ''}</td>
                <td>
                  <button type="button" disabled={busyId === row.id} onClick={() => replay(row)}>
                    {busyId === row.id ? 'Requeuing…' : 'Replay'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** Peak-season demand (#54): real orders by week/village/mandal, no forecast. */
function DemandPanel({ live }: { live: boolean }) {
  const [weeks, setWeeks] = useState(12);
  const [data, setData] = useState<DemandReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!live) return;
    setError('');
    void fetchDemandReport(weeks).then((res) => {
      if (res.ok && res.data) setData(res.data);
      else setError(res.error ?? `Could not load demand report (HTTP ${res.status})`);
    });
  }, [live, weeks]);
  if (!live) return null;
  return (
    <section aria-labelledby="demand-heading">
      <h2 id="demand-heading">Demand by week and village</h2>
      <div className="row" style={{ marginBottom: 12 }}>
        {[4, 12, 26].map((w) => (
          <button key={w} type="button" className={w === weeks ? '' : 'secondary'} onClick={() => setWeeks(w)}>
            Last {w} weeks
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {data && (
        <>
          <p className="meta">
            {data.orders} orders ({data.delivery} delivery · {data.pickup} pickup) · drivers: {data.driversOnline} online now of {data.driversApproved} approved
          </p>
          <p className="hint">Real orders only, weeks start Monday (IST). No forecast — use the build-up to plan driver supply before kharif/rabi.</p>
          {data.orders === 0 ? <p className="empty">No orders in this period yet.</p> : (
            <>
              <table>
                <thead>
                  <tr><th>Week of</th><th>Orders</th><th>Completed</th><th>Cancelled</th><th>Returned</th><th>Disputed</th><th>In progress</th><th>Completed value</th></tr>
                </thead>
                <tbody>
                  {data.weeks.map((w) => (
                    <tr key={w.weekStart}>
                      <td>{w.weekStart}</td><td>{w.orders}</td><td>{w.completed}</td>
                      <td>{w.cancelled}</td><td>{w.returned}</td><td>{w.disputed}</td><td>{w.inProgress}</td>
                      <td>{formatPaise(w.completedItemTotalPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>Top villages</h3>
              <table>
                <thead><tr><th>Village</th><th>Mandal</th><th>Orders</th><th>Completed</th></tr></thead>
                <tbody>
                  {data.villages.map((v) => (
                    <tr key={`${v.mandal}-${v.village}`}>
                      <td>{v.village}</td><td>{v.mandal || '—'}</td><td>{v.orders}</td><td>{v.completed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </section>
  );
}

function LiveTrips({ live, onReleaseDriver }: {
  live: boolean;
  onReleaseDriver: (order: LiveTrip, done: () => void) => void;
}) {
  const [data, setData] = useState<LiveTripsData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    if (!live) return;
    setLoading(true); setError('');
    void fetchLiveTrips().then((res) => {
      setLoading(false);
      if (res.ok && res.data) setData(res.data);
      else setError(res.error ?? `Could not load live trips (HTTP ${res.status})`);
    });
  }, [live]);
  useEffect(() => { load(); }, [load]);

  if (!live) {
    return (
      <section aria-labelledby="trips-heading">
        <h2 id="trips-heading">Live trips</h2>
        <p className="empty">Log in with the admin phone and password to see live trips.</p>
      </section>
    );
  }
  const stuck = data ? data.trips.filter((t) => t.stuck).length : 0;
  return (
    <section aria-labelledby="trips-heading">
      <h2 id="trips-heading">Live trips{data ? ` (${data.trips.length}, ${stuck} stuck)` : ''}</h2>
      <div className="row" style={{ marginBottom: 12 }}>
        <button type="button" className="secondary" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {data ? (
        <p className="hint">
          Stuck means: no driver or no payment by the deadline, not loaded {data.pickupMinutes} min after
          the driver was set, or on the road or returning for more than {data.deliveryMinutes} min.
        </p>
      ) : null}
      {error ? <p className="hint" role="alert">{error}</p> : null}
      {data && data.trips.length === 0 ? <p className="empty">No delivery trips are running right now.</p> : null}
      {data && data.trips.length > 0 ? (
        <div className="grid">
          {data.trips.map((trip) => (
            <article key={trip.id} className={trip.stuck ? 'card stuck' : 'card'}>
              <h3>
                Order {trip.id} <span className={stateBadgeClass(trip.state)}>{stateLabel(trip.state)}</span>
              </h3>
              <div>
                {trip.stuck && trip.stuckReason ? <span className="badge bad">{STUCK_TEXT[trip.stuckReason]}</span> : null}
                {trip.hasReport ? <span className="badge warn">Driver report</span> : null}
              </div>
              <p className="meta">In this state for {minutesText(trip.minutesInState)}</p>
              <p className="meta">{trip.shopName} → {trip.villageName}</p>
              <p className="meta">
                Farmer {trip.farmerName} ({trip.farmerPhone || 'no phone'})
                {trip.driverName ? ` · Driver ${trip.driverName}${trip.driverPhone ? ` (${trip.driverPhone})` : ''}` : ' · No driver yet'}
              </p>
              {trip.reportKind ? (
                <p className="hint">
                  {REPORT_TEXT[trip.reportKind] ?? trip.reportKind}
                  {trip.reportNote ? `: ${trip.reportNote}` : ''}
                </p>
              ) : null}
              {trip.driverName && RELEASABLE.includes(trip.state) ? (
                <button type="button" className="secondary" onClick={() => onReleaseDriver(trip, load)}>
                  Take off driver so another can accept
                </button>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Orders({ orders, onReleaseDriver, live, onOrdersLoaded }: {
  orders: Order[]; onReleaseDriver: (o: Order) => void; live: boolean;
  onOrdersLoaded: (page: Order[]) => void;
}) {
  const [filter, setFilter] = useState<'all' | OrderState>('all');
  const [exhausted, setExhausted] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState('');
  // A full first page suggests older orders may exist; after that, only a
  // short page proves the end (dedupe can make the loaded count non-round).
  const mayHaveOlder = live && !exhausted && orders.length >= ADMIN_ORDERS_PAGE;
  const loadOlder = async () => {
    setLoadingOlder(true); setOlderError('');
    const res = await fetchOlderAdminOrders(orders.length);
    setLoadingOlder(false);
    if (!res.ok || !res.data) {
      setOlderError(res.error ?? 'Could not load older orders. The list above is unchanged.');
      return;
    }
    if (res.data.length < ADMIN_ORDERS_PAGE) setExhausted(true);
    onOrdersLoaded(res.data);
  };
  const visible = filter === 'all' ? orders : orders.filter((o) => o.state === filter);

  return (
    <section aria-labelledby="orders-heading">
      <h2 id="orders-heading">Orders ({visible.length} of {orders.length})</h2>
      <div className="inline-form" style={{ marginBottom: 16 }}>
        <div className="field" style={{ maxWidth: 340 }}>
          <label htmlFor="order-state-filter">Filter by state</label>
          <select
            id="order-state-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value as 'all' | OrderState)}
          >
            <option value="all">All states</option>
            {ORDER_STATES.map((s) => (
              <option key={s} value={s}>
                {stateLabel(s)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="empty">No orders in this state right now.</p>
      ) : (
        <div className="grid">
          {visible.map((order) => (
            <article key={order.id} className="card">
              <h3>
                Order {order.id} <span className={stateBadgeClass(order.state)}>{stateLabel(order.state)}</span>
              </h3>
              <p className="meta">
                {order.farmerName} ({order.farmerPhone}) · {order.villageName}
              </p>
              <p className="meta">
                {order.shopName} · {order.fulfilment === 'delivery' ? 'Delivery' : 'Pickup'} · {order.createdAt.replace('T', ' ').slice(0, 16)}
              </p>
              <p className="meta">
                {order.items.map((i) => `${i.productName} × ${i.qty}`).join(', ')}
              </p>
              <p className="meta">
                Items <strong>{formatPaise(order.itemTotalPaise)}</strong>
                {order.fulfilment === 'delivery' && (
                  <> · delivery fee to driver <strong>{formatPaise(order.deliveryFeePaise)}</strong></>
                )}
                {order.paymentMethod && <> · paid by {order.paymentMethod.toUpperCase()}</>}
              </p>
              {order.state === 'awaiting_driver' && (
                <p className="hint">Driver must accept before the farmer is asked to pay.</p>
              )}
              {order.refundStatus && (
                <p className="hint">
                  {REFUND_TEXT[order.refundStatus]}: {formatPaise(order.refundPaise ?? order.itemTotalPaise)}
                </p>
              )}
              {order.reportKind && (
                <p className="hint">
                  {REPORT_TEXT[order.reportKind] ?? order.reportKind}
                  {order.reportNote ? `: ${order.reportNote}` : ''}
                </p>
              )}
              {order.priorAddressFlag && (
                <p className="hint">
                  Earlier driver note on this address: {ADDRESS_FLAG_TEXT[order.priorAddressFlag.kind] ?? order.priorAddressFlag.kind}
                  {order.priorAddressFlag.note ? `: ${order.priorAddressFlag.note}` : ''}
                </p>
              )}
              {order.addressFlag && (
                <p className="hint">
                  Driver flagged this address: {ADDRESS_FLAG_TEXT[order.addressFlag] ?? order.addressFlag}
                  {order.addressFlagNote ? `: ${order.addressFlagNote}` : ''}
                </p>
              )}
              {order.state === 'delivered' && order.deliveredAt && (
                <HandoverProof order={order} />
              )}
              {order.fulfilment === 'delivery' && order.driverName && RELEASABLE.includes(order.state) && (
                <button type="button" className="secondary" onClick={() => onReleaseDriver(order)}>
                  Take off driver {order.driverName} (find another)
                </button>
              )}
              {order.fulfilment === 'delivery' && order.state === 'out_for_delivery' && live && (
                <DeliveryCodeBox orderId={order.id} />
              )}
            </article>
          ))}
        </div>
      )}
      {olderError && <p className="empty" role="alert">{olderError}</p>}
      {mayHaveOlder && (
        <button type="button" className="secondary" disabled={loadingOlder} onClick={() => void loadOlder()}>
          {loadingOlder ? 'Loading older orders…' : 'Show older orders'}
        </button>
      )}
    </section>
  );
}

/* ------------------------------ Disputes ------------------------------ */

function Disputes(props: { disputes: Dispute[]; onResolve: (d: Dispute, outcome: DisputeOutcome) => void }) {
  return (
    <section aria-labelledby="disputes-heading">
      <h2 id="disputes-heading">Disputes ({props.disputes.length})</h2>
      <p className="meta">
        Speak to both sides first. Refunds are made by the shop directly; choosing one here only records what the
        shop has to give back, and both sides see it.
      </p>
      {props.disputes.length === 0 ? (
        <p className="empty">No disputes. Good news.</p>
      ) : (
        <div className="grid">
          {props.disputes.map((dispute) => (
            <article key={dispute.id} className="card">
              <h3>
                Dispute {dispute.id} — order {dispute.orderId}{' '}
                <span className={dispute.status === 'open' ? 'badge bad' : 'badge ok'}>
                  {dispute.status === 'open' ? '● Open' : '✓ Resolved'}
                </span>
              </h3>
              <p className="meta">
                {[dispute.farmerName, dispute.shopName].filter(Boolean).join(' · ')}
                {dispute.raisedAt ? ` · raised ${dispute.raisedAt.replace('T', ' ').slice(0, 16)}` : ''}
              </p>
              <p>{DISPUTE_REASON_TEXT[dispute.reason] ?? dispute.reason}</p>
              {dispute.stateBefore ? (
                <p className="meta">Order was: {stateLabel(dispute.stateBefore as OrderState)}</p>
              ) : null}
              <div className="row">
                {dispute.status === 'resolved' ? (
                  <button type="button" className="primary" disabled>Resolved</button>
                ) : disputeOutcomes(dispute.stateBefore).map((outcome, i) => (
                  <button
                    key={outcome}
                    type="button"
                    className={i === 0 ? 'primary' : 'secondary'}
                    aria-label={`${OUTCOME_LABEL[outcome]}: dispute ${dispute.id} on order ${dispute.orderId}`}
                    onClick={() => props.onResolve(dispute, outcome)}
                  >
                    {OUTCOME_LABEL[outcome]}
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
