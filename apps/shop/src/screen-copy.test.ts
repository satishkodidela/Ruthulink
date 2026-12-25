import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

// #595: shop-owner screens carried farmer promo copy ("Prices never above
// MRP. You pay the shop directly.") as the header subtitle, and Waiting
// repeated its state title in the header and the Banner below it.
const waiting = readFileSync(join(__dirname, '..', 'app', 'waiting.tsx'), 'utf8');
const common = readFileSync(join(__dirname, 'common-screens.tsx'), 'utf8');
// #784: the #595 fix missed the login and register Banners, which kept
// showing promoSub to the shop owner. Read every shop screen so the
// farmer copy cannot creep back in one file at a time.
const appDir = join(__dirname, '..', 'app');
const screens = readdirSync(appDir, { recursive: true })
  .filter((f): f is string => typeof f === 'string' && f.endsWith('.tsx'))
  .map((f) => ({ file: f, src: readFileSync(join(appDir, f), 'utf8') }));
const index = screens.find((s) => s.file === 'index.tsx')!.src;
const register = screens.find((s) => s.file === 'register.tsx')!.src;

describe('shop screen copy (#595)', () => {
  it('Waiting header is the shop app + shop subtitle, state title once in the Banner', () => {
    expect(waiting).not.toContain("t('promoSub')");
    expect(waiting).toContain("title={t('appShop')} subtitle={t('shopHomeSub')}");
    expect(waiting.match(/t\('waitingApproval'\)/g)).toHaveLength(1);
    expect(waiting.match(/t\('shopSuspended'\)/g)).toHaveLength(1);
    expect(waiting).toContain("title={suspended ? t('shopSuspended') : t('waitingApproval')}");
  });

  it('Privacy/Terms/Support headers use the shop subtitle, not farmer promo copy', () => {
    expect(common).not.toContain("t('promoSub')");
    expect(common.match(/subtitle=\{t\('shopHomeSub'\)\}/g)).toHaveLength(2);
  });

  it('no shop screen renders the farmer promo copy (#784)', () => {
    for (const { file, src } of screens) {
      expect(`${file}: ${src.includes("t('promoSub')")}`).toBe(`${file}: false`);
    }
  });

  it('login banner carries the shop-owner pitch, register keeps one pitch (#784)', () => {
    expect(index).toContain("subtitle={t('shopFreeJoin')}");
    expect(register).toContain('<FreeJoinNotice />');
    expect(register).not.toContain('<Banner');
  });
});
