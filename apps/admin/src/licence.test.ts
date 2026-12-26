import { describe, expect, it } from 'vitest';
import { licenceError } from './licence';

const today = new Date('2026-12-26T10:00:00');

describe('recording a renewed licence (#839)', () => {
  it('needs a number and a real date', () => {
    expect(licenceError({ number: ' ', expiry: '2028-03-31' }, 3, today)).toMatch(/number/);
    expect(licenceError({ number: 'TS09', expiry: '2028-03-31' }, 6, today)).toMatch(/number/);
    expect(licenceError({ number: 'FL/123', expiry: '' }, 3, today)).toMatch(/expiry/);
  });
  it('refuses a date that has passed; today still counts', () => {
    expect(licenceError({ number: 'FL/123', expiry: '2026-12-25' }, 3, today)).toMatch(/passed/);
    expect(licenceError({ number: 'FL/123', expiry: '2026-12-26' }, 3, today)).toBeNull();
  });
});
