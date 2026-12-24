import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  blurredLayers,
  charge,
  enterPin,
  isPhone,
  moneyOnGlass,
  openSell,
  quickSale,
  SHOTS2,
  signIn,
  smallTargets,
} from './helpers';

const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(AA).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

test.describe('acceptance tests on the real screens', () => {
  test('#4: 2 × Classic Milk Tea M + Pearls → ₱210.00; ₱500 cash → ₱290.00 change; receipt', async ({ page }) => {
    await signIn(page);
    await openSell(page);
    let taps = 0;
    const tap = async (p: Promise<void>) => {
      await p;
      taps++;
    };

    await tap(page.getByRole('button', { name: /^Classic Milk Tea/ }).click());
    const sheet = page.getByRole('dialog', { name: 'Classic Milk Tea' });
    await tap(sheet.getByRole('switch', { name: 'Pearls' }).click());
    await tap(sheet.getByRole('button', { name: 'More Classic Milk Tea' }).click());
    await expect(sheet.getByRole('button', { name: /Add 2 to order/ })).toContainText('₱210.00');
    await tap(sheet.getByRole('button', { name: /Add 2 to order/ }).click());
    await charge(page);
    taps += isPhone(page) ? 2 : 1;

    await expect(page.getByTestId('checkout-total')).toHaveText('₱210.00');
    await tap(page.getByRole('group', { name: 'Cash tendered' }).getByRole('button', { name: '₱500', exact: true }).click());
    await expect(page.getByText('₱290.00')).toBeVisible();
    await tap(page.getByRole('button', { name: 'Complete sale' }).click());

    await expect(page.getByText(/Sale complete · Order #\d+/)).toBeVisible();
    const receipt = page.getByRole('article', { name: /Receipt for order/ });
    await expect(receipt).toContainText('2 × Classic Milk Tea M');
    await expect(receipt).toContainText('100% sugar · Normal ice · Pearls');
    await expect(receipt).toContainText('TOTAL₱210.00');
    await expect(receipt).toContainText('Cash₱500.00');
    await expect(receipt).toContainText('Change₱290.00');
    await expect(receipt).toContainText('THIS IS NOT AN OFFICIAL RECEIPT');
    expect(taps).toBeLessThanOrEqual(isPhone(page) ? 8 : 7);

    // The cart is empty again for the next customer.
    await page.getByRole('button', { name: 'New order' }).click();
    await expect(page.getByRole('button', { name: /^View order/ })).toHaveCount(0);
  });

  test('#5: ₱350.00 with a manager-approved 10% promo → ₱315.00; ₱200 cash + ₱115 GCash with reference', async ({ page }) => {
    await signIn(page);
    await openSell(page);
    // Taro L × 2 + Classic Milk Tea L = ₱350.00
    await page.getByRole('button', { name: /^Taro/ }).click();
    let sheet = page.getByRole('dialog', { name: 'Taro' });
    await sheet.getByRole('radio', { name: /^L · / }).click();
    await sheet.getByRole('button', { name: 'More Taro' }).click();
    await sheet.getByRole('button', { name: /Add 2 to order/ }).click();
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    sheet = page.getByRole('dialog', { name: 'Classic Milk Tea' });
    await sheet.getByRole('radio', { name: /^L · / }).click();
    await sheet.getByRole('button', { name: /^Add to order/ }).click();
    await charge(page);
    await expect(page.getByTestId('checkout-total')).toHaveText('₱350.00');

    await page.getByRole('button', { name: 'Add discount' }).click();
    await page.getByRole('dialog', { name: 'Discount' }).getByRole('button', { name: 'Ask manager to approve' }).click();
    await enterPin(page);
    await expect(page.getByTestId('checkout-total')).toHaveText('₱315.00');
    await expect(page.getByText('Promo 10%')).toBeVisible();

    await page.getByRole('radio', { name: 'Split' }).click();
    const pad = page.getByRole('group', { name: 'Cash part' });
    for (const d of '200') await pad.getByRole('button', { name: d, exact: true }).click();
    await expect(page.getByText('₱115.00')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Complete sale' })).toBeDisabled(); // no GCash reference yet
    await page.getByRole('textbox', { name: /GCash reference number/ }).fill('1009 234 5678');
    await page.getByRole('button', { name: 'Complete sale' }).click();

    const receipt = page.getByRole('article', { name: /Receipt for order/ });
    await expect(receipt).toContainText('Less Promo 10%−₱35.00');
    await expect(receipt).toContainText('TOTAL₱315.00');
    await expect(receipt).toContainText('Cash₱200.00');
    await expect(receipt).toContainText('GCash₱115.00');
    await expect(receipt).toContainText('Ref 1009 234 5678');
  });

  test('#8: void needs a reason and a manager PIN; the order stays, marked voided', async ({ page }) => {
    await signIn(page);
    const { number, id } = await quickSale(page);
    await page.goto(`/orders/${id}`);
    await page.getByRole('button', { name: 'Void order…' }).click();
    const confirm = page.getByRole('dialog', { name: new RegExp(`Void order #${number}`) });
    await expect(confirm.getByRole('button', { name: 'Void order' })).toBeDisabled();
    await confirm.getByRole('textbox').fill('Customer changed mind');
    await confirm.getByRole('button', { name: 'Void order' }).click();
    await enterPin(page);
    await expect(page.getByRole('alert').filter({ hasText: 'Voided' })).toContainText('Customer changed mind');
    await expect(page.getByRole('article', { name: /Receipt/ })).toContainText('VOIDED');

    await page.goto('/orders');
    await expect(page.getByRole('link', { name: new RegExp(`#${number}\\b`) })).toContainText('Voided');
  });

  test('wrong manager PIN is refused', async ({ page }) => {
    await signIn(page);
    await openSell(page);
    await page.getByRole('button', { name: /^Taro/ }).click();
    await page.getByRole('dialog', { name: 'Taro' }).getByRole('button', { name: /^Add to order/ }).click();
    await charge(page);
    await page.getByRole('button', { name: 'Add discount' }).click();
    await page.getByRole('dialog', { name: 'Discount' }).getByRole('button', { name: 'Ask manager to approve' }).click();
    const dialog = page.getByRole('dialog', { name: 'Manager approval' });
    await dialog.getByLabel('Manager PIN').fill('1111');
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Wrong manager PIN');
    await expect(page.getByTestId('checkout-total')).toHaveText('₱100.00');
  });
});

test.describe('order queue', () => {
  test('a new sale appears under Preparing and moves to Ready, then Picked up', async ({ page }) => {
    await signIn(page);
    const { number } = await quickSale(page);
    await page.goto('/queue');
    const preparing = page.getByRole('region', { name: /^Preparing/ });
    await preparing.getByRole('button', { name: `Mark #${number} ready` }).click();
    const ready = page.getByRole('region', { name: /^Ready for pickup/ });
    await ready.getByRole('button', { name: `#${number} picked up` }).click();
    await expect(page.getByRole('region', { name: /^Picked up/ })).toContainText(`#${number}`);
  });
});

test.describe('states', () => {
  test('offline: banner shows and the sale cannot be completed; the order is kept', async ({ page, context }) => {
    await signIn(page);
    await openSell(page);
    await page.getByRole('button', { name: /^Taro/ }).click();
    await page.getByRole('dialog', { name: 'Taro' }).getByRole('button', { name: /^Add to order/ }).click();
    await charge(page);
    await page.getByRole('group', { name: 'Cash tendered' }).getByRole('button', { name: 'Exact' }).click();
    await context.setOffline(true);
    await expect(page.getByRole('status').filter({ hasText: 'Offline' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Complete sale' })).toBeDisabled();
    await context.setOffline(false);
    await page.reload();
    await expect(page.getByTestId('checkout-total')).toHaveText('₱100.00'); // still there after reload
  });

  test('read-only (lapsed plan): selling is off, with a banner', async ({ page }) => {
    await signIn(page);
    await page.route('**/api/me', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), status: 'read_only' } });
    });
    await openSell(page);
    await expect(page.getByText('Selling is paused: the plan has lapsed')).toBeVisible();
    await page.getByRole('button', { name: /^Taro/ }).click();
    await page.getByRole('dialog', { name: 'Taro' }).getByRole('button', { name: /^Add to order/ }).click();
    if (isPhone(page)) {
      await page.getByRole('button', { name: /^View order/ }).click();
      await expect(page.getByRole('dialog', { name: 'Current order' }).getByRole('button', { name: /^Charge/ })).toBeDisabled();
    } else {
      await expect(page.getByRole('complementary').getByRole('button', { name: /^Charge/ })).toBeDisabled();
    }
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: screenshots and WCAG 2.1 AA on every Phase 2 screen`, async ({ page }, info) => {
    test.setTimeout(90_000);
    await signIn(page, scheme);
    const shot = (name: string, fullPage = false) =>
      page.screenshot({ path: `${SHOTS2}/${info.project.name}-${scheme}-${name}.png`, fullPage });

    // A finished sale first, so the queue and orders have something in them.
    const { id } = await quickSale(page);
    expect(await axe(page), 'receipt').toEqual([]);
    await shot('receipt', true);

    await openSell(page);
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Classic Milk Tea' });
    await sheet.getByRole('switch', { name: 'Pearls' }).click();
    expect(await axe(page), 'item sheet').toEqual([]);
    await shot('item-sheet');
    await sheet.getByRole('button', { name: /^Add to order/ }).click();
    await expect(sheet).toHaveCount(0);
    expect(await axe(page), 'sell').toEqual([]);
    await shot('sell');
    if (isPhone(page)) {
      await page.getByRole('button', { name: /^View order/ }).click();
      expect(await axe(page), 'cart sheet').toEqual([]);
      await shot('cart-sheet');
      await page.keyboard.press('Escape');
    }

    await charge(page);
    await page.getByRole('group', { name: 'Cash tendered' }).getByRole('button', { name: '₱500', exact: true }).click();
    expect(await axe(page), 'checkout').toEqual([]);
    await shot('checkout', true);
    await page.getByRole('button', { name: 'Add discount' }).click();
    await page.getByRole('dialog', { name: 'Discount' }).getByRole('button', { name: 'Ask manager to approve' }).click();
    await page.getByRole('dialog', { name: 'Manager approval' }).waitFor();
    expect(await axe(page), 'pin sheet').toEqual([]);
    await shot('manager-pin');
    await page.keyboard.press('Escape');

    await page.goto('/queue');
    await page.getByRole('heading', { name: 'Order queue' }).waitFor();
    await page.getByRole('region', { name: /^Preparing/ }).getByRole('listitem').first().waitFor();
    expect(await axe(page), 'queue').toEqual([]);
    await shot('queue', true);

    await page.goto('/orders');
    await page.getByRole('heading', { name: 'Today’s orders' }).waitFor();
    await page.getByRole('link', { name: /#\d+/ }).first().waitFor();
    expect(await axe(page), 'orders').toEqual([]);
    await shot('orders');

    await page.goto(`/orders/${id}`);
    await page.getByRole('button', { name: 'Void order…' }).click();
    await page.getByRole('dialog', { name: /Void order/ }).getByRole('textbox').fill('Wrong flavor');
    expect(await axe(page), 'void confirm').toEqual([]);
    await shot('void-confirm');
  });
}

test.describe('design rules on the sell and checkout screens', () => {
  test('glass budget: ≤ 3 blurred layers, ≤ 20px, with the most chrome on screen', async ({ page }) => {
    await signIn(page);
    await openSell(page);
    await page.getByRole('button', { name: /^Taro/ }).click();
    await page.getByRole('dialog', { name: 'Taro' }).getByRole('button', { name: /^Add to order/ }).click();
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click(); // sheet over the floating cart
    await page.getByRole('dialog', { name: 'Classic Milk Tea' }).waitFor();
    const layers = await blurredLayers(page);
    expect(layers.length, JSON.stringify(layers)).toBeLessThanOrEqual(3);
    for (const l of layers) expect(Number(/blur\((\d+(?:\.\d+)?)px\)/.exec(l.filter)?.[1] ?? 0)).toBeLessThanOrEqual(20);
  });

  test('no price, total or change is drawn on glass', async ({ page }) => {
    await signIn(page);
    await openSell(page);
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    expect(await moneyOnGlass(page), 'item sheet').toEqual([]);
    await page.getByRole('dialog', { name: 'Classic Milk Tea' }).getByRole('button', { name: /^Add to order/ }).click();
    expect(await moneyOnGlass(page), 'sell').toEqual([]);
    if (isPhone(page)) {
      await page.getByRole('button', { name: /^View order/ }).click();
      expect(await moneyOnGlass(page), 'cart sheet').toEqual([]);
      await page.keyboard.press('Escape');
    }
    await charge(page);
    await page.getByRole('radio', { name: 'Split' }).click();
    expect(await moneyOnGlass(page), 'checkout').toEqual([]);
  });

  test('touch targets ≥ 48×48 on sell, item sheet, checkout, queue, orders', async ({ page }) => {
    await signIn(page);
    const { id } = await quickSale(page);
    expect(await smallTargets(page), 'receipt').toEqual([]);
    await openSell(page);
    expect(await smallTargets(page), 'sell').toEqual([]);
    for (const tile of await page.getByRole('button', { name: /^(Classic Milk Tea|Taro)/ }).all()) {
      expect((await tile.boundingBox())!.height).toBeGreaterThanOrEqual(88);
    }
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    expect(await smallTargets(page), 'item sheet').toEqual([]);
    await page.getByRole('dialog', { name: 'Classic Milk Tea' }).getByRole('button', { name: /^Add to order/ }).click();
    await charge(page);
    await page.getByRole('radio', { name: 'Split' }).click();
    expect(await smallTargets(page), 'checkout').toEqual([]);
    await page.goto('/queue');
    await page.getByRole('region', { name: /^Preparing/ }).getByRole('listitem').first().waitFor();
    expect(await smallTargets(page), 'queue').toEqual([]);
    await page.goto('/orders');
    await page.getByRole('link', { name: /#\d+/ }).first().waitFor();
    expect(await smallTargets(page), 'orders').toEqual([]);
    void id;
  });

  test('200% zoom (320px wide): sell, checkout and receipt never scroll sideways', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await signIn(page);
    const { id } = await quickSale(page);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow(), 'receipt').toBeLessThanOrEqual(0);
    await openSell(page);
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    expect(await overflow(), 'item sheet').toBeLessThanOrEqual(0);
    await page.getByRole('dialog', { name: 'Classic Milk Tea' }).getByRole('button', { name: /^Add to order/ }).click();
    expect(await overflow(), 'sell').toBeLessThanOrEqual(0);
    await charge(page);
    await page.getByRole('radio', { name: 'Split' }).click();
    expect(await overflow(), 'checkout').toBeLessThanOrEqual(0);
    await page.goto(`/orders/${id}`);
    await page.getByRole('article').waitFor();
    expect(await overflow(), 'order page').toBeLessThanOrEqual(0);
  });

  test('reduced transparency: sell screen chrome turns solid', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    await signIn(page);
    await openSell(page);
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    await page.getByRole('dialog', { name: 'Classic Milk Tea' }).waitFor();
    expect(await blurredLayers(page)).toEqual([]);
  });

  test('keyboard: Escape closes the item sheet and focus returns to the item', async ({ page }) => {
    await signIn(page);
    await openSell(page);
    const tile = page.getByRole('button', { name: /^Taro/ });
    await tile.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Taro' }).waitFor();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(tile).toBeFocused();
  });
});

/**
 * PROXY ONLY for acceptance #12 on the real sell screen: desktop Chromium, CPU throttled 4×,
 * opening and closing the item sheet over the menu with glass on. Blur is GPU work that
 * throttling does not slow, so this cannot replace a run on the target tablet.
 */
test('perf proxy: sell screen with glass, CPU throttled 4×', async ({ page }, info) => {
  test.skip(info.project.name !== 'tablet', 'tablet layout only');
  await signIn(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await openSell(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[] };
    w.__frames = [];
    let last = performance.now();
    const step = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  for (let i = 0; i < 4; i++) {
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Classic Milk Tea' });
    await sheet.getByRole('switch', { name: 'Pearls' }).click();
    await sheet.getByRole('button', { name: /^Add to order/ }).click();
    await expect(sheet).toHaveCount(0);
  }
  const frames = await page.evaluate(() => (window as unknown as { __frames: number[] }).__frames.slice(5));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const sorted = [...frames].sort((a, b) => a - b);
  const pct = (p: number) => +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!.toFixed(1);
  const result = { frames: sorted.length, medianMs: pct(0.5), p95Ms: pct(0.95), over33ms: sorted.filter((f) => f > 33.4).length, cpuThrottle: 4, note: 'proxy, not a device measurement' };
  const fs = await import('node:fs');
  fs.writeFileSync('../../docs/phase-2/perf-proxy.json', JSON.stringify(result, null, 2));
  console.log('perf proxy (sell)', result);
  expect(result.medianMs).toBeLessThanOrEqual(20);
});
