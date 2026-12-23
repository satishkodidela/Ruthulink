import { readFileSync } from 'fs';
import { join } from 'path';
import { openDriverMap } from './driverMap';

// #655: the driver-tracking card's map tap on the farmer order screen
// swallowed openURL failures (.catch(() => undefined)), so a tap with
// no maps/browser handler did nothing at all. A failed open must
// surface the existing EN/TE errorGeneric notice instead.
describe('openDriverMap (#655)', () => {
  it('opens the driver map URL and reports success', async () => {
    const open = jest.fn(async () => undefined);
    const url = 'https://www.google.com/maps/search/?api=1&query=17.1,79.6';
    await expect(openDriverMap(url, open)).resolves.toBe(true);
    expect(open).toHaveBeenCalledWith(url);
  });

  it('reports failure instead of swallowing a rejected open', async () => {
    const open = jest.fn(async () => { throw new Error('no handler'); });
    await expect(openDriverMap('https://example.invalid/map', open)).resolves.toBe(false);
  });
});

describe('farmer order driver-map wiring (#655)', () => {
  const order = readFileSync(join(__dirname, '..', 'app', 'order', '[id].tsx'), 'utf8');

  it('order screen does not silently swallow openURL failures', () => {
    expect(order).not.toContain('catch(() => undefined)');
    expect(order).toContain('openDriverMap');
    expect(order).toContain("t('errorGeneric')");
    expect(order).toContain('<Notice tone="warn"');
  });
});
