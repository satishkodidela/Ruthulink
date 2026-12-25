import {
  capacityWithinCap, errorKey, TWO_WHEELER, TWO_WHEELER_MAX_KG,
  VEHICLE_CAPACITY_CAPS_KG, VEHICLE_TYPES,
} from './lib';

// These strings are the backend wire format (`vehicle_type`); the server
// keys its two-wheeler capacity cap on 'Two-wheeler' exactly. Pin them so
// a rename here cannot silently break registration or the cap (#165).
describe('vehicle types', () => {
  it('keeps the exact wire values sent to the backend', () => {
    expect([...VEHICLE_TYPES]).toEqual([
      'Tractor trolley', 'Mini truck', 'Auto rickshaw', 'Pickup van', 'Two-wheeler',
    ]);
  });

  it('two-wheeler constant is one of the offered types, capped at 40 kg', () => {
    expect(VEHICLE_TYPES).toContain(TWO_WHEELER);
    expect(TWO_WHEELER).toBe('Two-wheeler');
    expect(TWO_WHEELER_MAX_KG).toBe(40);
  });

  // #775: every type has a generous sanity cap (mirrored server-side),
  // so a typo cannot declare implausible capacity.
  it('caps every vehicle type at its sanity bound', () => {
    expect(VEHICLE_CAPACITY_CAPS_KG).toEqual({
      'Tractor trolley': 10000, 'Mini truck': 5000, 'Auto rickshaw': 1000,
      'Pickup van': 2500, 'Two-wheeler': 40,
    });
    for (const type of VEHICLE_TYPES) {
      expect(capacityWithinCap(type, VEHICLE_CAPACITY_CAPS_KG[type])).toBe(true);
      expect(capacityWithinCap(type, VEHICLE_CAPACITY_CAPS_KG[type] + 1)).toBe(false);
      expect(capacityWithinCap(type, 0)).toBe(false);
    }
    expect(capacityWithinCap(null, 500)).toBe(false);
    expect(capacityWithinCap('Auto rickshaw', Number.NaN)).toBe(false);
  });

  it('maps the server over-cap error to its own message, not too-small', () => {
    expect(errorKey(422, 'Auto rickshaw capacity cannot exceed 1000kg'))
      .toBe('errVehicleCapacityTooHigh');
    expect(errorKey(422, 'Vehicle capacity 300kg cannot carry 500kg'))
      .toBe('errVehicleTooSmall');
  });
});
