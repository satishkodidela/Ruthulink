import { readFileSync } from 'fs';
import { join } from 'path';

// Issue #343 (epic #249): the toast is a passive confirmation. It must never
// swallow taps meant for content underneath it, and it must leave with an
// exit animation instead of popping out in a single frame.
const src = readFileSync(join(__dirname, 'index.tsx'), 'utf8');
const toastHost = src.slice(src.indexOf('export function ToastHost'), src.indexOf('export function SuccessOverlay'));

describe('toast passthrough + exit (#343)', () => {
  it('toast container does not intercept touches', () => {
    expect(toastHost).toContain('pointerEvents="none"');
  });

  it('toast has a reduced-motion-guarded exit animation', () => {
    const exiting = toastHost.match(/exiting=\{([^}]*)\}/);
    expect(exiting).not.toBeNull();
    expect(exiting![1]).toContain('reduced');
  });

  it('keeps the polite live region for screen readers', () => {
    expect(toastHost).toContain('accessibilityLiveRegion="polite"');
  });
});
