// Pure helpers for the admin panel. Kept side-effect free so they are unit
// tested directly (src/lib.test.ts). Money is integer paise everywhere,
// matching docs/API_CONTRACT.md.

export interface FeeRules {
  /** Flat fee charged for every delivery, in paise. */
  baseFeePaise: number;
  /** Extra fee per kilometre, in paise. */
  perKmPaise: number;
  /** Final fee is rounded to the nearest multiple of this, in paise. */
  roundingPaise: number;
  /** Light orders (#53): base fee for orders up to lightMaxKg, in paise.
   *  Null = no light discount (standard base for every order). */
  lightBaseFeePaise: number | null;
  lightMaxKg: number;
}

/** Matches the shared rule in @rythulink/api: base ₹100 + ₹20/km, rounded to ₹10. */
export const DEFAULT_FEE_RULES: FeeRules = {
  baseFeePaise: 100 * 100,
  perKmPaise: 20 * 100,
  roundingPaise: 10 * 100,
  lightBaseFeePaise: null,
  lightMaxKg: 40,
};

/**
 * Delivery fee for a distance under the given rules, in paise.
 * The fee is shown to the farmer before ordering and paid directly to the
 * driver at handover; the platform never holds it.
 */
export function deliveryFeeWithRules(distanceKm: number, rules: FeeRules, weightKg?: number): number {
  const distance = Number.isFinite(distanceKm) ? Math.max(0, distanceKm) : 0;
  const light = rules.lightBaseFeePaise !== null && weightKg !== undefined
    && weightKg > 0 && weightKg <= rules.lightMaxKg;
  const raw = (light ? rules.lightBaseFeePaise! : rules.baseFeePaise) + rules.perKmPaise * distance;
  const step = rules.roundingPaise > 0 ? rules.roundingPaise : 1;
  return Math.round(raw / step) * step;
}

/** Returns an error message, or null when the rules are usable. */
export function validateFeeRules(rules: FeeRules): string | null {
  const fields: Array<[string, number]> = [
    ['Base fee', rules.baseFeePaise],
    ['Per-km fee', rules.perKmPaise],
    ['Rounding', rules.roundingPaise],
  ];
  for (const [label, value] of fields) {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return `${label} must be a whole number of paise.`;
    }
  }
  if (rules.baseFeePaise < 0) return 'Base fee cannot be negative.';
  if (rules.perKmPaise < 0) return 'Per-km fee cannot be negative.';
  if (rules.roundingPaise <= 0) return 'Rounding must be more than zero.';
  if (rules.lightBaseFeePaise !== null
    && (!Number.isInteger(rules.lightBaseFeePaise) || rules.lightBaseFeePaise < 0)) {
    return 'Light-order base fee cannot be negative.';
  }
  if (!Number.isFinite(rules.lightMaxKg) || rules.lightMaxKg <= 0) {
    return 'Light-order weight limit must be more than zero kg.';
  }
  return null;
}

/**
 * Parses a rupee amount typed by an admin ("1350", "1,350", "₹1350.50")
 * into integer paise. Returns null for anything unparseable or negative.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.trim().replace(/^₹/, '').replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const paise = Math.round(Number(cleaned) * 100);
  return Number.isFinite(paise) && paise >= 0 ? paise : null;
}

/** MRP sanity check: positive, and below a generous ₹1,00,000 ceiling. */
export function validateMrpPaise(paise: number): string | null {
  if (!Number.isInteger(paise) || paise <= 0) return 'MRP must be more than ₹0.';
  if (paise > 100_000 * 100) return 'MRP looks too high (over ₹1,00,000). Check the amount.';
  return null;
}

/** True when a shop authorisation expiry date (YYYY-MM-DD) is in the past. */
export function isAuthorisationExpired(expiry: string, today: Date = new Date()): boolean {
  const end = new Date(`${expiry}T23:59:59`);
  if (Number.isNaN(end.getTime())) return true; // unparseable expiry: treat as not valid
  return end < today;
}

/** Formats integer paise as rupees, e.g. 135000 -> "₹1,350", 135050 -> "₹1,350.50". */
export function formatPaise(paise: number): string {
  const rupees = paise / 100;
  const text = Number.isInteger(rupees)
    ? rupees.toLocaleString('en-IN')
    : rupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `₹${text}`;
}

/** Catalogue categories used by the seeded products / farmer app tiles. */
export const PRODUCT_CATEGORIES = [
  'straight', 'complex', 'water_soluble', 'micronutrient', 'organic', 'biofertiliser',
] as const;

export interface NewProductInput {
  name: string;
  nameTe: string;
  brand: string;
  manufacturer: string;
  grade: string;
  category: string;
  unit: string;
  weightKg: number;
  /** Null = MRP to be confirmed; shops then price at/below printed bag MRP. */
  mrpPaise: number | null;
  subsidised: boolean;
  availabilityOnly: boolean;
}

/** Returns an error message, or null when the new product is usable. */
export function validateNewProduct(input: NewProductInput): string | null {
  if (input.name.trim().length < 2) return 'Product name is required.';
  if (!(PRODUCT_CATEGORIES as readonly string[]).includes(input.category)) {
    return 'Pick a category.';
  }
  if (!input.unit.trim()) return 'Unit is required (e.g. bag, pack, bottle).';
  if (!Number.isFinite(input.weightKg) || input.weightKg <= 0 || input.weightKg > 10_000) {
    return 'Weight per unit must be more than 0 kg.';
  }
  if (input.mrpPaise !== null) {
    const problem = validateMrpPaise(input.mrpPaise);
    if (problem) return problem;
  }
  return null;
}

/** Body for POST /admin/products (backend ProductIn, snake_case). */
export function productCreateBody(input: NewProductInput): Record<string, unknown> {
  return {
    name: input.name.trim(),
    name_te: input.nameTe.trim(),
    brand: input.brand.trim(),
    manufacturer: input.manufacturer.trim(),
    grade: input.grade.trim(),
    category: input.category,
    unit: input.unit.trim(),
    weight_kg: input.weightKg,
    mrp_paise: input.mrpPaise,
    subsidised: input.subsidised,
    availability_only: input.availabilityOnly,
    description: '',
  };
}

/** Handover proof (#42): how far the driver's handover point was from the
 *  order's drop point, in km to one decimal, or null when either is missing. */
export function handoverDistanceKm(o: {
  handoverLat?: number; handoverLng?: number; dropLat?: number; dropLng?: number;
}): number | null {
  const { handoverLat: a, handoverLng: b, dropLat: c, dropLng: d } = o;
  if (![a, b, c, d].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad((c as number) - (a as number));
  const dLng = rad((d as number) - (b as number));
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(a as number)) * Math.cos(rad(c as number)) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371 * 2 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

/** Dead-letter replay (#163, from #148): replaying an old event can send a
 *  stale/out-of-order notification, so events older than this need an
 *  explicit confirmation in the admin panel before replay. */
export const STALE_OUTBOX_EVENT_MS = 24 * 60 * 60 * 1000;

/** Age of an outbox event in ms, or null when created_at is unparseable.
 *  A future timestamp (clock skew) clamps to 0 rather than going negative. */
export function outboxEventAgeMs(createdAt: string, now: Date = new Date()): number | null {
  const created = new Date(createdAt).getTime();
  if (Number.isNaN(created)) return null;
  return Math.max(0, now.getTime() - created);
}

/** True when replaying should warn first: older than 24h, or age unknown
 *  (unparseable created_at — warn rather than silently replay). */
export function isStaleOutboxEvent(createdAt: string, now: Date = new Date()): boolean {
  const age = outboxEventAgeMs(createdAt, now);
  return age === null || age > STALE_OUTBOX_EVENT_MS;
}

/** Human age for the dead-letter table: "just now", "45m", "3h 20m", "2d 4h".
 *  "unknown" when created_at is unparseable — never a made-up age. */
export function formatOutboxEventAge(createdAt: string, now: Date = new Date()): string {
  const age = outboxEventAgeMs(createdAt, now);
  if (age === null) return 'unknown';
  const minutes = Math.floor(age / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** Image-check badge for a photo (#656): status + score + flags for the
 *  admin next to the photo link. Advisory — manual approve is unchanged.
 *  Score is the server's 0–100 quality score. */
export function verificationBadge(
  verification: {
    status: 'pass' | 'warn' | 'manual_review';
    score: number | null;
    flags: string[];
    duplicate: boolean;
  } | null | undefined,
  label: string,
): { className: string; text: string } | null {
  if (!verification) return null;
  const statusText = verification.status === 'pass' ? '✓ photo check passed'
    : verification.status === 'warn' ? '⚠ photo check: may be blurry/dark'
      : '⚠ photo check: manual review needed';
  const parts = [`${label}: ${statusText}`];
  if (verification.score !== null && Number.isFinite(verification.score)) {
    parts.push(`score ${Math.round(verification.score)}/100`);
  }
  if (verification.duplicate) parts.push('duplicate of an earlier upload');
  const flags = verification.flags.filter(Boolean);
  if (flags.length) parts.push(flags.join(', '));
  return {
    className: verification.status === 'pass' ? 'badge ok' : 'badge warn',
    text: parts.join(' · '),
  };
}
