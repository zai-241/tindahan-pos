import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const SHOTS = '../../docs/phase-1/screenshots';

async function open(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto('/design');
  await page.getByRole('heading', { name: 'States' }).waitFor();
}

async function openModifierSheet(page: Page) {
  await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
  await page.getByRole('dialog', { name: 'Classic Milk Tea' }).waitFor();
}

/** Every element that is actually blurring what's behind it. */
async function blurredLayers(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('*')]
      .map((el) => {
        const cs = getComputedStyle(el);
        const f = cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none';
        return { tag: el.tagName, cls: el.className.toString().slice(0, 60), filter: f, bg: cs.backgroundColor };
      })
      .filter((x) => x.filter !== 'none' && x.filter !== ''),
  );
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    test('screenshots: page and modifier sheet', async ({ page }, info) => {
      await open(page, scheme);
      await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-design-kit.png`, fullPage: true });
      await openModifierSheet(page);
      await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-modifier-sheet.png` });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Void order…' }).click();
      await page.getByRole('dialog', { name: /Void order/ }).waitFor();
      await page.screenshot({ path: `${SHOTS}/${info.project.name}-${scheme}-void-confirm.png` });
    });

    test('WCAG 2.1 AA: no axe violations, including text over glass', async ({ page }) => {
      await open(page, scheme);
      const page1 = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(page1.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);

      await openModifierSheet(page);
      const sheet = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(sheet.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });
  });
}

test('glass budget: ≤ 3 blurred layers, ≤ 20px each, even with a sheet open', async ({ page }) => {
  await open(page, 'light');
  await openModifierSheet(page);
  const layers = await blurredLayers(page);
  expect(layers.length, JSON.stringify(layers)).toBeLessThanOrEqual(3);
  for (const l of layers) {
    const px = Number(/blur\((\d+(?:\.\d+)?)px\)/.exec(l.filter)?.[1] ?? 0);
    expect(px).toBeLessThanOrEqual(20);
  }
});

test('no money is ever drawn directly on glass', async ({ page }) => {
  await open(page, 'light');
  await openModifierSheet(page);
  const offenders = await page.evaluate(() => {
    const bad: string[] = [];
    // Money uses .tabular; walk up to the first ancestor that paints a background.
    for (const el of document.querySelectorAll<HTMLElement>('.tabular')) {
      let node: HTMLElement | null = el;
      while (node) {
        const bg = getComputedStyle(node).backgroundColor;
        const transparent = bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
        if (!transparent) {
          if (node.classList.contains('glass')) bad.push(el.textContent ?? '');
          break;
        }
        node = node.parentElement;
      }
    }
    return bad;
  });
  expect(offenders).toEqual([]);
});

test('reduced transparency: every glass surface becomes solid', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  await open(page, 'light');
  await openModifierSheet(page);
  expect(await blurredLayers(page)).toEqual([]);
  const alphas = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.glass')].map((el) => getComputedStyle(el).backgroundColor),
  );
  expect(alphas.length).toBeGreaterThanOrEqual(3);
  for (const bg of alphas) expect(bg, bg).toMatch(/^rgb\(/); // rgb(), not rgba(): fully opaque
});

test('the in-app "Glass effects" switch also turns glass solid', async ({ page }) => {
  await open(page, 'dark');
  await page.getByRole('switch', { name: 'Glass effects' }).click();
  await expect.poll(() => blurredLayers(page)).toEqual([]);
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.dataset.glass)).toBe('off'); // remembered
});

test('touch targets are at least 48×48, item buttons at least 88px tall', async ({ page }) => {
  await open(page, 'light');
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, [role="switch"], [role="radio"], a, input')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName, w: r.width, h: r.height };
      })
      .filter((r) => r.w < 48 || r.h < 48),
  );
  expect(small).toEqual([]);
  const items = page.getByRole('button', { name: /^(Classic Milk Tea|Taro)/ });
  expect(await items.count()).toBeGreaterThanOrEqual(2);
  for (const box of await items.all()) expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(88);
});

test('200% zoom / 320px reflow: nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, 'light');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('test #4 on the checkout pieces: ₱210.00 total, ₱500 cash → ₱290.00 change', async ({ page }) => {
  await open(page, 'light');
  const pad = page.getByRole('group', { name: 'Cash tendered' });
  await pad.getByRole('button', { name: 'Delete last digit' }).click();
  await pad.getByRole('button', { name: 'Delete last digit' }).click();
  await pad.getByRole('button', { name: 'Delete last digit' }).click();
  await pad.getByRole('button', { name: '₱500', exact: true }).click();
  await expect(page.getByText('₱290.00')).toBeVisible();
  await pad.getByRole('button', { name: 'Exact' }).click();
  await expect(page.getByText('Change')).toBeVisible();
  await expect(page.getByText('₱0.00')).toBeVisible();
  await pad.getByRole('button', { name: '₱100', exact: true }).click();
  await expect(page.getByText('Short by')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Complete sale' })).toBeDisabled();
});

test('keyboard: segmented control arrows, sheet Escape returns focus', async ({ page }) => {
  await open(page, 'light');
  const takeOut = page.getByRole('radio', { name: 'Take-out' });
  await takeOut.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Delivery' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Delivery' })).toBeFocused();

  const trigger = page.getByRole('button', { name: /^Classic Milk Tea/ });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Classic Milk Tea' }).waitFor();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('void needs a typed reason before the red button works', async ({ page }) => {
  await open(page, 'light');
  await page.getByRole('button', { name: 'Void order…' }).click();
  const dialog = page.getByRole('dialog', { name: /Void order/ });
  await expect(dialog.getByRole('button', { name: 'Void order' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('Wrong flavor');
  await dialog.getByRole('button', { name: 'Void order' }).click();
  await expect(page.getByText('Voided (demo): “Wrong flavor”')).toBeVisible();
});

/**
 * PROXY ONLY for acceptance #12. Desktop Chromium with the CPU throttled 4× while scrolling
 * the page under two glass bars. Blur is mostly GPU work, which throttling does not slow, so
 * this cannot replace a run on the real low-end Android tablet. Results go to
 * docs/phase-1/perf-proxy.json.
 */
test('perf proxy: scrolling with glass on, CPU throttled 4×', async ({ page }, info) => {
  test.skip(!!process.env.GITHUB_ACTIONS, 'frame times need a graphics card, which GitHub runners do not have: run this on a real computer');
  test.skip(info.project.name !== 'tablet', 'tablet layout only');
  await open(page, 'light');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const result = await page.evaluate(async () => {
    const frames: number[] = [];
    let last = performance.now();
    const end = last + 3000;
    await new Promise<void>((resolve) => {
      const step = (t: number) => {
        frames.push(t - last);
        last = t;
        window.scrollBy(0, (Math.floor(t / 1000) % 2 ? -1 : 1) * 12);
        if (t < end) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
    const sorted = frames.slice(5).sort((a, b) => a - b);
    const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
    return {
      frames: sorted.length,
      medianMs: +pct(0.5).toFixed(1),
      p95Ms: +pct(0.95).toFixed(1),
      over33ms: sorted.filter((f) => f > 33.4).length,
      glassLayers: document.querySelectorAll('.glass').length,
    };
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const fs = await import('node:fs');
  fs.writeFileSync('../../docs/phase-1/perf-proxy.json', JSON.stringify({ ...result, cpuThrottle: 4, note: 'proxy, not a device measurement' }, null, 2));
  console.log('perf proxy', result);
  expect(result.medianMs).toBeLessThanOrEqual(20);
});
