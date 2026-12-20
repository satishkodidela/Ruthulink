import { readFileSync } from 'fs';
import { join } from 'path';

// Epic #249 / Design v4 #290: animation is transform/opacity only
// (AGENTS.md). ProgressStepper and StockBar used to animate layout props
// (fill height / width %), forcing layout every frame on order-tracking
// and stock screens. Both fills must scale via transform instead.
const src = readFileSync(join(__dirname, 'index.tsx'), 'utf8');

function component(name: string): string {
  const start = src.indexOf(`export function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = src.indexOf('\nexport ', start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

describe('transform-only bars (packages/ui)', () => {
  it('ProgressStepper animates scaleY from the top, never height', () => {
    const body = component('ProgressStepper');
    expect(body).not.toMatch(/useAnimatedStyle\(\(\) => \(\{ height:/);
    expect(body).toContain('scaleY');
    expect(body).toContain("transformOrigin: 'top'");
  });

  it('StockBar animates scaleX from the left, never width', () => {
    const body = component('StockBar');
    expect(body).not.toMatch(/useAnimatedStyle\(\(\) => \(\{ width:/);
    expect(body).toContain('scaleX');
    expect(body).toContain("transformOrigin: 'left'");
  });
});
