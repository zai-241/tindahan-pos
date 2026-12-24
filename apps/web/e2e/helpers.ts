import { expect, type Page } from '@playwright/test';
import { SignJWT } from 'jose';
import { E2E_PIN, E2E_SECRET } from '../playwright.config';

export const SHOTS2 = '../../docs/phase-2/screenshots';

/** Sign in as the seeded e2e owner (test token for the throwaway e2e API only). */
export async function signIn(page: Page, scheme: 'light' | 'dark' = 'light') {
  const token = await new SignJWT({ email: 'e2e@example.test' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('e2e-owner')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(E2E_SECRET));
  await page.addInitScript((t) => window.localStorage.setItem('pos.token', t), token);
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
}

export async function openSell(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /^Classic Milk Tea/ }).waitFor();
}

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 1024;

/** Tap Charge, from the side panel (tablet) or the cart sheet (phone). */
export async function charge(page: Page) {
  if (isPhone(page)) {
    await page.getByRole('button', { name: /^View order/ }).click();
    await page.getByRole('dialog', { name: 'Current order' }).getByRole('button', { name: /^Charge/ }).click();
  } else {
    await page.getByRole('complementary', { name: 'Current order' }).getByRole('button', { name: /^Charge/ }).click();
  }
  await page.getByRole('heading', { name: 'Checkout' }).waitFor();
}

export async function enterPin(page: Page, pin = E2E_PIN) {
  const dialog = page.getByRole('dialog', { name: 'Manager approval' });
  const pad = dialog.getByRole('group', { name: 'PIN keypad' });
  for (const d of pin) await pad.getByRole('button', { name: d, exact: true }).click();
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(dialog).toHaveCount(0);
}

/** One Classic Milk Tea M paid exact in cash. Returns the order number and id. */
export async function quickSale(page: Page): Promise<{ number: string; id: string }> {
  await openSell(page);
  await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
  await page.getByRole('dialog', { name: 'Classic Milk Tea' }).getByRole('button', { name: /^Add to order/ }).click();
  await charge(page);
  await page.getByRole('group', { name: 'Cash tendered' }).getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
  const done = page.getByText(/Sale complete · Order #(\d+)/);
  await done.waitFor();
  const number = /#(\d+)/.exec((await done.textContent()) ?? '')![1]!;
  const id = /\/orders\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  return { number, id };
}

/** Every element that is actually blurring what's behind it. */
export async function blurredLayers(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('*')]
      .map((el) => {
        const cs = getComputedStyle(el);
        const f = cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none';
        return { cls: el.className.toString().slice(0, 60), filter: f };
      })
      .filter((x) => x.filter !== 'none' && x.filter !== ''),
  );
}

/** Money figures (.tabular) whose first painted background is a glass surface. */
export async function moneyOnGlass(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('.tabular')) {
      if (!el.textContent?.includes('₱')) continue;
      let node: HTMLElement | null = el;
      while (node) {
        const bg = getComputedStyle(node).backgroundColor;
        if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
          if (node.classList.contains('glass')) bad.push(el.textContent ?? '');
          break;
        }
        node = node.parentElement;
      }
    }
    return bad;
  });
}

/** Visible interactive elements smaller than 48×48 (visually hidden skip links excluded). */
export async function smallTargets(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, [role="switch"], [role="radio"], a, input, textarea')]
      .filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed')
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName, w: Math.round(r.width), h: Math.round(r.height) };
      })
      .filter((r) => r.w > 1 && r.h > 1 && (r.w < 48 || r.h < 48)),
  );
}
