import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FEE_RULES,
  deliveryFeeWithRules,
  formatPaise,
  handoverDistanceKm,
  isAuthorisationExpired,
  parseRupeesToPaise,
  validateFeeRules,
  validateMrpPaise,
  verificationBadge,
} from './lib';

describe('deliveryFeeWithRules (defaults: base ₹100 + ₹20/km, rounded to ₹10)', () => {
  it('charges just the base fee at 0 km', () => {
    expect(deliveryFeeWithRules(0, DEFAULT_FEE_RULES)).toBe(100 * 100);
  });

  it('adds the per-km fee', () => {
    // 100 + 20 * 2.5 = ₹150 exactly.
    expect(deliveryFeeWithRules(2.5, DEFAULT_FEE_RULES)).toBe(150 * 100);
    expect(deliveryFeeWithRules(10, DEFAULT_FEE_RULES)).toBe(300 * 100);
  });

  it('rounds to the nearest ₹10', () => {
    // 100 + 20 * 3.4 = ₹168 -> ₹170.
    expect(deliveryFeeWithRules(3.4, DEFAULT_FEE_RULES)).toBe(170 * 100);
    // 100 + 20 * 1.2 = ₹124 -> ₹120.
    expect(deliveryFeeWithRules(1.2, DEFAULT_FEE_RULES)).toBe(120 * 100);
  });

  it('clamps negative and non-finite distances to 0 km', () => {
    expect(deliveryFeeWithRules(-5, DEFAULT_FEE_RULES)).toBe(100 * 100);
    expect(deliveryFeeWithRules(Number.NaN, DEFAULT_FEE_RULES)).toBe(100 * 100);
  });

  it('honours custom rules', () => {
    const rules = { baseFeePaise: 50 * 100, perKmPaise: 10 * 100, roundingPaise: 5 * 100, lightBaseFeePaise: null, lightMaxKg: 40 };
    // 50 + 10 * 3.3 = ₹83 -> nearest ₹5 is ₹85.
    expect(deliveryFeeWithRules(3.3, rules)).toBe(85 * 100);
    // Zero rounding step must not divide by zero.
    expect(deliveryFeeWithRules(1, { ...rules, roundingPaise: 0 })).toBe(60 * 100);
  });
});

describe('validateFeeRules', () => {
  it('accepts the defaults', () => {
    expect(validateFeeRules(DEFAULT_FEE_RULES)).toBeNull();
  });

  it('rejects negative fees and zero rounding', () => {
    expect(validateFeeRules({ ...DEFAULT_FEE_RULES, baseFeePaise: -1 })).toMatch(/Base fee/);
    expect(validateFeeRules({ ...DEFAULT_FEE_RULES, perKmPaise: -100 })).toMatch(/Per-km/);
    expect(validateFeeRules({ ...DEFAULT_FEE_RULES, roundingPaise: 0 })).toMatch(/Rounding/);
  });

  it('light-order base applies only at or under the weight limit', () => {
    const rules = { ...DEFAULT_FEE_RULES, lightBaseFeePaise: 40 * 100, lightMaxKg: 40 };
    expect(deliveryFeeWithRules(0, rules, 5)).toBe(40 * 100);
    expect(deliveryFeeWithRules(0, rules, 40)).toBe(40 * 100);
    expect(deliveryFeeWithRules(0, rules, 41)).toBe(100 * 100);
    expect(deliveryFeeWithRules(0, rules)).toBe(100 * 100);
    // Only the base changes for light orders; per-km is unchanged.
    expect(deliveryFeeWithRules(5, rules, 5)).toBe((40 + 20 * 5) * 100);
    expect(deliveryFeeWithRules(5, rules, 41)).toBe((100 + 20 * 5) * 100);
    expect(validateFeeRules({ ...rules, lightBaseFeePaise: -1 })).toMatch(/Light-order/);
    expect(validateFeeRules({ ...rules, lightMaxKg: 0 })).toMatch(/weight limit/);
  });

  it('rejects fractional paise', () => {
    expect(validateFeeRules({ ...DEFAULT_FEE_RULES, baseFeePaise: 100.5 })).toMatch(/whole number/);
  });
});

describe('parseRupeesToPaise', () => {
  it('parses plain, comma, rupee-sign and decimal amounts', () => {
    expect(parseRupeesToPaise('1350')).toBe(135000);
    expect(parseRupeesToPaise('1,350')).toBe(135000);
    expect(parseRupeesToPaise('₹266')).toBe(26600);
    expect(parseRupeesToPaise(' 1350.50 ')).toBe(135050);
  });

  it('rejects junk, negatives and empty input', () => {
    expect(parseRupeesToPaise('')).toBeNull();
    expect(parseRupeesToPaise('abc')).toBeNull();
    expect(parseRupeesToPaise('-50')).toBeNull();
    expect(parseRupeesToPaise('10.999')).toBeNull();
  });
});

describe('validateMrpPaise', () => {
  it('accepts a normal MRP and rejects zero / absurd values', () => {
    expect(validateMrpPaise(26600)).toBeNull();
    expect(validateMrpPaise(0)).toMatch(/more than/);
    expect(validateMrpPaise(200_000 * 100)).toMatch(/too high/);
  });
});

describe('isAuthorisationExpired', () => {
  const today = new Date('2026-12-16T10:00:00');
  it('flags the expired demo shop and passes a valid one', () => {
    expect(isAuthorisationExpired('2024-01-01', today)).toBe(true);
    expect(isAuthorisationExpired('2027-03-31', today)).toBe(false);
    expect(isAuthorisationExpired('2026-12-16', today)).toBe(false); // valid through expiry day
    expect(isAuthorisationExpired('not-a-date', today)).toBe(true);
  });
});

describe('formatPaise', () => {
  it('formats whole rupees and paise amounts', () => {
    expect(formatPaise(135000)).toBe('₹1,350');
    expect(formatPaise(135050)).toBe('₹1,350.50');
    expect(formatPaise(0)).toBe('₹0');
  });
});

describe('validateNewProduct / productCreateBody', () => {
  const base = {
    name: 'IFFCO Zinc Sulphate 33% 5kg', nameTe: '', brand: 'IFFCO',
    manufacturer: 'IFFCO', grade: 'Zn 33%', category: 'micronutrient',
    unit: 'bag', weightKg: 10, mrpPaise: null,
    subsidised: false, availabilityOnly: false,
  };
  it('accepts a product with MRP to be confirmed', async () => {
    const { validateNewProduct, productCreateBody } = await import('./lib');
    expect(validateNewProduct(base)).toBeNull();
    expect(productCreateBody(base)).toMatchObject({
      name: base.name, brand: 'IFFCO', manufacturer: 'IFFCO', grade: 'Zn 33%',
      category: 'micronutrient', weight_kg: 10, mrp_paise: null,
    });
  });
  it('rejects missing name, bad category, zero weight, bad MRP', async () => {
    const { validateNewProduct } = await import('./lib');
    expect(validateNewProduct({ ...base, name: ' ' })).toMatch(/name/);
    expect(validateNewProduct({ ...base, category: 'pesticide' })).toMatch(/category/);
    expect(validateNewProduct({ ...base, weightKg: 0 })).toMatch(/Weight/);
    expect(validateNewProduct({ ...base, mrpPaise: 0 })).toMatch(/MRP/);
    expect(validateNewProduct({ ...base, mrpPaise: 135000 })).toBeNull();
  });
});

describe('handoverDistanceKm (#42)', () => {
  it('measures from the handover point to the drop point', () => {
    expect(handoverDistanceKm({ handoverLat: 17.14, handoverLng: 78.44, dropLat: 17.14, dropLng: 78.44 })).toBe(0);
    expect(handoverDistanceKm({ handoverLat: 17.0, handoverLng: 79.0, dropLat: 17.1, dropLng: 79.0 })).toBe(11.1);
  });
  it('is null when a point is missing', () => {
    expect(handoverDistanceKm({ handoverLat: 17.1, handoverLng: 78.4 })).toBeNull();
    expect(handoverDistanceKm({ dropLat: 17.1, dropLng: 78.4 })).toBeNull();
  });
});

describe('outbox event age / stale replay warning (#163)', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  it('formats minutes, hours and days', async () => {
    const { formatOutboxEventAge } = await import('./lib');
    expect(formatOutboxEventAge('2026-12-20T11:59:30Z', now)).toBe('just now');
    expect(formatOutboxEventAge('2026-12-20T11:15:00Z', now)).toBe('45m');
    expect(formatOutboxEventAge('2026-12-20T08:40:00Z', now)).toBe('3h 20m');
    expect(formatOutboxEventAge('2026-12-20T09:00:00Z', now)).toBe('3h');
    expect(formatOutboxEventAge('2026-12-18T08:00:00Z', now)).toBe('2d 4h');
    expect(formatOutboxEventAge('2026-12-18T12:00:00Z', now)).toBe('2d');
  });
  it('flags only events older than 24h as stale', async () => {
    const { isStaleOutboxEvent } = await import('./lib');
    expect(isStaleOutboxEvent('2026-12-20T11:00:00Z', now)).toBe(false);
    expect(isStaleOutboxEvent('2026-12-19T12:00:00Z', now)).toBe(false); // exactly 24h
    expect(isStaleOutboxEvent('2026-12-19T11:59:00Z', now)).toBe(true);
  });
  it('treats unparseable created_at as unknown age but stale (warn first)', async () => {
    const { formatOutboxEventAge, isStaleOutboxEvent, outboxEventAgeMs } = await import('./lib');
    expect(outboxEventAgeMs('', now)).toBeNull();
    expect(formatOutboxEventAge('not-a-date', now)).toBe('unknown');
    expect(isStaleOutboxEvent('', now)).toBe(true);
  });
  it('clamps future timestamps (clock skew) to just now, not stale', async () => {
    const { formatOutboxEventAge, isStaleOutboxEvent } = await import('./lib');
    expect(formatOutboxEventAge('2026-12-20T12:05:00Z', now)).toBe('just now');
    expect(isStaleOutboxEvent('2026-12-20T12:05:00Z', now)).toBe(false);
  });
});

describe('verificationBadge (#656)', () => {
  it('is null when the photo was not checked', () => {
    expect(verificationBadge(null, 'Bill')).toBeNull();
    expect(verificationBadge(undefined, 'Bill')).toBeNull();
  });

  it('pass is ok with score and no flags', () => {
    expect(verificationBadge(
      { status: 'pass', score: 91, flags: [], duplicate: false }, 'Licence document',
    )).toEqual({ className: 'badge ok', text: 'Licence document: ✓ photo check passed · score 91/100' });
  });

  it('warn/manual_review show 0-100 score, flags and duplicate', () => {
    expect(verificationBadge(
      { status: 'warn', score: 42, flags: ['blurry', 'dark'], duplicate: false }, 'Bill',
    )).toEqual({
      className: 'badge warn',
      text: 'Bill: ⚠ photo check: may be blurry/dark · score 42/100 · blurry, dark',
    });
    expect(verificationBadge(
      { status: 'manual_review', score: null, flags: [], duplicate: true }, 'Handover',
    )?.text).toContain('manual review needed · duplicate of an earlier upload');
  });
});
