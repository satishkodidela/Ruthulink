import { readFileSync } from 'fs';
import { join } from 'path';

// Issue #339 (epic #249 / Design v4 #290): SkeletonCard pulsed while
// SkeletonProductGrid (farmer home + products loading) was fully static,
// so the main screen looked frozen during a cold-start wake. Both must
// share one opacity shimmer, and reduced motion must start no repeat.
const src = readFileSync(join(__dirname, 'index.tsx'), 'utf8');

function componentBody(name: string): string {
  const start = src.indexOf(`export function ${name}`);
  expect(start).toBeGreaterThan(-1);
  const rest = src.slice(start + 1);
  const next = rest.indexOf('\nexport function ');
  return next === -1 ? rest : rest.slice(0, next);
}

describe('skeleton shimmer (issue #339)', () => {
  it('one shared shimmer hook drives both skeletons', () => {
    expect(src).toContain('function useSkeletonShimmer');
    expect(componentBody('SkeletonCard')).toContain('useSkeletonShimmer()');
    expect(componentBody('SkeletonProductGrid')).toContain('useSkeletonShimmer()');
    // The grid actually animates: an Animated.View carries the shimmer.
    expect(componentBody('SkeletonProductGrid')).toContain('Animated.View');
  });

  it('shimmer is opacity-only and reduced-motion starts no repeat', () => {
    const start = src.indexOf('function useSkeletonShimmer');
    const hook = src.slice(start, src.indexOf('\n}', start));
    expect(hook).toContain('useReducedMotion');
    expect(hook).toMatch(/if \(reduced\) return;/);
    expect(hook).toContain('opacity');
    expect(hook).not.toMatch(/width|height|translate|scale/);
  });
});
