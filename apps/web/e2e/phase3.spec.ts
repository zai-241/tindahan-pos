import fs from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { SignJWT } from 'jose';
import { E2E_EMAIL_CODE, E2E_SECRET, E2E_API } from '../playwright.config';
import { blurredLayers, charge, isPhone, moneyOnGlass, smallTargets } from './helpers';

const API = E2E_API;
const SHOTS3 = '../../docs/phase-3/screenshots';
const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
// Test values only.
const OWNER_PIN = '2580';
const CASHIER_PIN = '7391';

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(AA).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const unique = (label: string) => `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** Email sign-in against the throwaway e2e API (it accepts a fixed test code). */
async function emailToken(request: APIRequestContext, email: string): Promise<string> {
  expect((await request.post(`${API}/dev-auth/code`, { data: { email } })).ok()).toBe(true);
  const res = await request.post(`${API}/dev-auth/verify`, { data: { email, code: E2E_EMAIL_CODE } });
  expect(res.ok()).toBe(true);
  return (await res.json()).token;
}

/** A fresh business of its own, so these tests never change the shared sample shop. */
async function newBusiness(request: APIRequestContext, label: string) {
  const email = `${unique(label)}@example.test`;
  const token = await emailToken(request, email);
  const res = await request.post(`${API}/account/businesses`, {
    headers: { authorization: `Bearer ${token}` },
    data: { businessName: `Test ${label}`, businessType: 'milk_tea', ownerName: 'Rosa', ownerPin: OWNER_PIN, tax: { vatRegistered: false, pricesIncludeVat: true }, sampleMenu: true },
  });
  expect(res.status()).toBe(201);
  return { token, email };
}

/** Put an owner's email sign-in on this page (once, not on every load). */
async function useToken(page: Page, token: string, scheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto('/design');
  await page.evaluate((t) => window.localStorage.setItem('pos.token', t), token);
  await page.goto('/');
}

async function tokenFor(subject: string) {
  return new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(subject).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(E2E_SECRET));
}

async function typePin(page: Page, pin: string) {
  const pad = page.getByRole('group', { name: 'PIN keypad' });
  for (const d of pin) await pad.getByRole('button', { name: d, exact: true }).click();
}

async function setUpRegister(page: Page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Manage' }).click();
  await page.getByRole('navigation', { name: 'Manage sections' }).getByRole('link', { name: 'Registers' }).click();
  await page.getByRole('button', { name: 'Set up this device' }).click();
  await expect(page.getByRole('heading', { name: 'Who’s selling?' })).toBeVisible();
}

test.describe('Phase 3 flows', () => {
  test('signup wizard → business ready in under 30 s → register → staff PIN login → cashier sells #4 (acceptance #14 proxy)', async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const email = `${unique('wizard')}@example.test`;

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in with email' })).toBeVisible();
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByLabel('6-digit code').fill('000000');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('wrong or expired');
    await page.getByLabel('6-digit code').fill(E2E_EMAIL_CODE);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Step 1
    await expect(page.getByRole('heading', { name: 'Set up your business' })).toBeVisible();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('alert')).toContainText('Enter the business name');
    await page.getByLabel('Business name').fill(`Kape ni Rosa ${info.project.name}`);
    await page.getByRole('radio', { name: 'Café' }).click();
    await page.getByRole('button', { name: 'Next' }).click();
    // Step 2: an easy PIN is refused before anything is sent.
    await page.getByLabel('Your name').fill('Rosa');
    await page.getByLabel('Owner PIN (4 to 6 digits)').fill('1234');
    await page.getByLabel('Type the PIN again').fill('1234');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('alert')).toContainText('straight run');
    await page.getByLabel('Owner PIN (4 to 6 digits)').fill(OWNER_PIN);
    await page.getByLabel('Type the PIN again').fill(OWNER_PIN);
    await page.getByRole('button', { name: 'Next' }).click();
    // Step 3
    await page.getByRole('radio', { name: /^Yes, VAT-registered/ }).click();
    await expect(page.getByRole('radio', { name: /^Yes, prices include VAT/ })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Next' }).click();
    // Step 4
    await expect(page.getByRole('radio', { name: /^Start with a sample menu/ })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Next' }).click();
    // Step 5: the trial plan, Growth preselected.
    await expect(page.getByRole('heading', { name: 'Pick a plan to try' })).toBeFocused();
    await expect(page.getByRole('radio', { name: /^Growth/ })).toHaveAttribute('aria-checked', 'true');
    const started = Date.now();
    await page.getByRole('button', { name: 'Create my business' }).click();
    await expect(page.getByRole('heading', { name: 'Your business is ready' })).toBeVisible({ timeout: 30_000 });
    const provisionMs = Date.now() - started;
    expect(provisionMs).toBeLessThan(30_000);
    await page.getByRole('button', { name: 'Open my store' }).click();
    await expect(page.getByRole('button', { name: /^Classic Milk Tea/ })).toBeVisible();

    // Owner adds a cashier.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Manage' }).click();
    const sections = page.getByRole('navigation', { name: 'Manage sections' });
    await expect(sections.getByRole('link')).toHaveText(['Menu', 'Shift', 'Reports', 'Stock', 'Staff', 'Registers', 'Business', 'Plan']);
    await sections.getByRole('link', { name: 'Staff' }).click();
    await page.getByRole('button', { name: 'Add staff' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add staff' });
    await sheet.getByLabel('Name').fill('Ben');
    await sheet.getByLabel('PIN (4 to 6 digits)').fill(CASHIER_PIN);
    await sheet.getByLabel('Type the PIN again').fill(CASHIER_PIN);
    await sheet.getByRole('button', { name: 'Add to staff' }).click();
    await expect(page.getByText('Ben added.')).toBeVisible();

    // This browser becomes the shop's register.
    await setUpRegister(page);
    await expect(page.getByRole('button', { name: /Ben/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Rosa/ })).toBeVisible();

    // A wrong PIN is refused and the person stays on the PIN screen.
    await page.getByRole('button', { name: /Ben/ }).click();
    await typePin(page, '1357');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('Wrong PIN');
    await page.getByRole('button', { name: 'Not Ben' }).click();

    // Acceptance #14 proxy: from tapping your name to the receipt of test #4, scripted.
    const t0 = Date.now();
    let taps = 0;
    const tap = async (p: Promise<void>) => {
      await p;
      taps++;
    };
    await tap(page.getByRole('button', { name: /Ben/ }).click());
    for (const d of CASHIER_PIN) await tap(page.getByRole('group', { name: 'PIN keypad' }).getByRole('button', { name: d, exact: true }).click());
    await tap(page.getByRole('button', { name: 'Sign in' }).click());
    await tap(page.getByRole('button', { name: /^Classic Milk Tea/ }).click());
    const item = page.getByRole('dialog', { name: 'Classic Milk Tea' });
    await tap(item.getByRole('switch', { name: 'Pearls' }).click());
    await tap(item.getByRole('button', { name: 'More Classic Milk Tea' }).click());
    await tap(item.getByRole('button', { name: /Add 2 to order/ }).click());
    await charge(page);
    taps += isPhone(page) ? 2 : 1;
    await expect(page.getByTestId('checkout-total')).toHaveText('₱210.00');
    await tap(page.getByRole('group', { name: 'Cash tendered' }).getByRole('button', { name: '₱500', exact: true }).click());
    await tap(page.getByRole('button', { name: 'Complete sale' }).click());
    const receipt = page.getByRole('article', { name: /Receipt for order/ });
    await expect(receipt).toContainText('Change₱290.00');
    await expect(receipt).toContainText('Ben');
    await expect(receipt).toContainText('VAT'); // the wizard made this shop VAT-registered
    const scriptedMs = Date.now() - t0;
    fs.mkdirSync('../../docs/phase-3', { recursive: true });
    fs.writeFileSync(
      `../../docs/phase-3/cashier-timing-${info.project.name}.json`,
      JSON.stringify({ test: 'acceptance #14 proxy (scripted, not a person)', provisionMs, scriptedMs, taps, includes: 'tap name, 4-digit PIN, sign in, then test #4 to the receipt' }, null, 2),
    );

    // A cashier sees the menu (sold-out switches) and the shift, but not staff, registers or business.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Manage' }).click();
    await expect(page.getByRole('navigation', { name: 'Manage sections' }).getByRole('link')).toHaveText(['Menu', 'Shift']);
    await expect(page.getByRole('button', { name: 'Add item' })).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Sold out: Taro' })).toBeVisible();
    await page.goto('/manage/staff');
    await expect(page).toHaveURL(/\/manage$/);

    // Lock: back to the PIN screen.
    await page.getByRole('button', { name: /^Lock/ }).click();
    await expect(page.getByRole('heading', { name: 'Who’s selling?' })).toBeVisible();
  });

  test('#9: a Starter plan with its 1 register in use blocks another, with an upgrade prompt', async ({ page }) => {
    await useToken(page, await tokenFor('e2e-starter'));
    await page.goto('/manage/registers');
    const prompt = page.getByRole('status').filter({ hasText: 'Starter plan allows 1 register' });
    await expect(prompt).toContainText('Upgrade to add another');
    await expect(page.getByRole('button', { name: 'Set up this device' })).toHaveCount(0);
    await expect(page.getByText('Front counter')).toBeVisible();
    await page.getByRole('button', { name: 'See plan' }).click();
    await expect(page).toHaveURL(/\/manage\/billing$/);
    await expect(page.getByRole('heading', { name: 'Starter', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Growth/ })).toBeVisible();
  });

  test('catalog: add an item with two sizes, sell it at the new price, mark one sold out, archive it', async ({ page, request }) => {
    test.setTimeout(90_000);
    const { token } = await newBusiness(request, 'catalog');
    await useToken(page, token);
    await page.goto('/manage');
    await page.getByRole('button', { name: 'Add item' }).click();
    const ed = page.getByRole('dialog', { name: 'New item' });
    await ed.getByLabel('Item name').fill('Java Chip');
    await ed.getByLabel('Size 1 name').fill('M');
    await ed.getByLabel('Size 1 price (₱)').fill('abc');
    await ed.getByRole('button', { name: 'Save item' }).click();
    await expect(ed.getByText('Enter a price like 90 or 90.50').first()).toBeVisible();
    await ed.getByLabel('Size 1 price (₱)').fill('125.50');
    await ed.getByRole('button', { name: 'Add a size' }).click();
    await ed.getByLabel('Size 2 name').fill('L');
    await ed.getByLabel('Size 2 price (₱)').fill('145');
    await ed.getByRole('switch', { name: 'Add-ons' }).click();
    await ed.getByRole('button', { name: 'Save item' }).click();
    await expect(page.getByText('Java Chip saved.')).toBeVisible();
    await expect(page.getByText('M ₱125.50 · L ₱145.00')).toBeVisible();

    await page.getByRole('switch', { name: 'Sold out: Taro' }).click();
    await expect(page.getByText('Taro is marked sold out.')).toBeVisible();

    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Sell' }).click();
    await expect(page.getByRole('button', { name: /^Taro/ })).toBeDisabled();
    await page.getByRole('button', { name: /^Java Chip/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Java Chip' });
    await expect(sheet.getByRole('radio', { name: /^L · ₱145\.00/ })).toBeVisible();
    await expect(sheet.getByRole('button', { name: /^Add to order/ })).toContainText('₱125.50');
    await sheet.getByRole('button', { name: /^Add to order/ }).click();
    await charge(page);
    await expect(page.getByTestId('checkout-total')).toHaveText('₱125.50');

    // Archive it: confirmed, off the sell screen, restorable.
    await page.goto('/manage');
    await page.getByRole('button', { name: 'Edit Java Chip' }).click();
    await page.getByRole('dialog', { name: 'Edit Java Chip' }).getByRole('button', { name: 'Archive item' }).click();
    await page.getByRole('dialog', { name: 'Archive Java Chip?' }).getByRole('button', { name: 'Archive item' }).click();
    await expect(page.getByRole('button', { name: 'Restore Java Chip' })).toBeVisible();
  });

  test('removing a register from the business signs that device out at once', async ({ page, request }) => {
    const { token } = await newBusiness(request, 'revoke');
    await useToken(page, token);
    await setUpRegister(page);
    const list = await (await request.get(`${API}/api/devices`, { headers: { authorization: `Bearer ${token}` } })).json();
    const del = await request.delete(`${API}/api/devices/${list.devices[0].id}`, { headers: { authorization: `Bearer ${token}` } });
    expect(del.ok()).toBe(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Sign in with email' })).toBeVisible();
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: screenshots and WCAG 2.1 AA on every Phase 3 screen`, async ({ page, request }, info) => {
    test.setTimeout(120_000);
    const shot = (name: string, fullPage = false) => page.screenshot({ path: `${SHOTS3}/${info.project.name}-${scheme}-${name}.png`, fullPage });
    const check = async (name: string, fullPage = false) => {
      expect(await axe(page), name).toEqual([]);
      await shot(name, fullPage);
    };
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });

    // Sign-in and the wizard (nothing is created until the last step, so stop before it).
    await page.goto('/');
    await page.getByRole('heading', { name: 'Sign in with email' }).waitFor();
    await check('welcome');
    const email = `${unique('shots')}@example.test`;
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send code' }).click();
    await page.getByRole('heading', { name: 'Enter your code' }).waitFor();
    await check('code');
    await page.getByLabel('6-digit code').fill(E2E_EMAIL_CODE);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('Business name').fill('Kape ni Rosa');
    await page.getByRole('radio', { name: 'Café' }).click();
    await check('wizard-1-business');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('Your name').fill('Rosa');
    await check('wizard-2-you');
    await page.getByLabel('Owner PIN (4 to 6 digits)').fill(OWNER_PIN);
    await page.getByLabel('Type the PIN again').fill(OWNER_PIN);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('radio', { name: /^Yes, VAT-registered/ }).click();
    await check('wizard-3-tax', true);
    await page.getByRole('button', { name: 'Next' }).click();
    await check('wizard-4-menu', true);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('radio', { name: /^Growth/ }).waitFor();
    await check('wizard-5-plan', true);
    await page.getByRole('button', { name: 'Create my business' }).click();
    await page.getByRole('heading', { name: 'Your business is ready' }).waitFor({ timeout: 30_000 });
    await check('wizard-6-ready');
    await page.getByRole('button', { name: 'Open my store' }).click();
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).waitFor();

    // Manage screens.
    await page.goto('/manage');
    await page.getByRole('button', { name: 'Add item' }).waitFor();
    await check('manage-menu', true);
    await page.getByRole('button', { name: 'Edit Classic Milk Tea' }).click();
    await page.getByRole('dialog', { name: 'Edit Classic Milk Tea' }).waitFor();
    await check('item-editor');
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'Option groups' }).click();
    await check('manage-option-groups', true);
    await page.getByRole('button', { name: 'Edit Add-ons' }).click();
    await page.getByRole('dialog', { name: 'Edit Add-ons' }).waitFor();
    await check('option-group-editor');
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'Categories' }).click();
    await check('manage-categories');

    await page.goto('/manage/staff');
    await page.getByRole('button', { name: 'Add staff' }).click();
    await page.getByRole('dialog', { name: 'Add staff' }).waitFor();
    await check('staff-editor');
    await page.getByRole('dialog', { name: 'Add staff' }).getByLabel('Name').fill('Ben');
    await page.getByRole('dialog', { name: 'Add staff' }).getByLabel('PIN (4 to 6 digits)').fill(CASHIER_PIN);
    await page.getByRole('dialog', { name: 'Add staff' }).getByLabel('Type the PIN again').fill(CASHIER_PIN);
    await page.getByRole('dialog', { name: 'Add staff' }).getByRole('button', { name: 'Add to staff' }).click();
    await page.getByText('Ben added.').waitFor();
    await check('manage-staff');

    await page.goto('/manage/business');
    await page.getByRole('heading', { name: 'Tax' }).waitFor();
    await check('manage-business', true);

    await page.goto('/manage/registers');
    await page.getByRole('button', { name: 'Set up this device' }).waitFor();
    await check('manage-registers');
    await page.getByRole('button', { name: 'Set up this device' }).click();
    await page.getByRole('heading', { name: 'Who’s selling?' }).waitFor();
    await check('pin-login-who');
    await page.getByRole('button', { name: /Ben/ }).click();
    await check('pin-login-pin');
    await typePin(page, CASHIER_PIN);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).waitFor();
    await check('cashier-sell');
    await page.goto('/manage');
    await page.getByRole('switch', { name: 'Sold out: Taro' }).waitFor();
    await check('cashier-manage-menu');

    // The plan-limit prompt (acceptance #9), on the seeded Starter business.
    await page.evaluate(() => window.localStorage.clear());
    await useToken(page, await tokenFor('e2e-starter'), scheme);
    await page.goto('/manage/registers');
    await page.getByText(/Starter plan allows 1 register/).first().waitFor();
    await check('plan-limit');
  });
}

test.describe('design rules on the Phase 3 screens', () => {
  test('touch targets ≥ 48×48 and no sideways scroll at 320 px (200% zoom)', async ({ page, request }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const both = async (name: string) => {
      expect(await smallTargets(page), `${name} targets`).toEqual([]);
      await page.setViewportSize({ width: 320, height: 640 });
      expect(await overflow(), `${name} at 320px`).toBeLessThanOrEqual(0);
      await page.setViewportSize(isPhone(page) ? { width: 375, height: 812 } : { width: 1280, height: 800 });
    };
    const viewport = page.viewportSize()!;
    void viewport;

    await page.goto('/');
    await page.getByRole('heading', { name: 'Sign in with email' }).waitFor();
    await both('welcome');

    const { token } = await newBusiness(request, 'design');
    await useToken(page, token);
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).waitFor();
    await both('sell with Manage nav');
    await page.goto('/manage');
    await page.getByRole('button', { name: 'Add item' }).waitFor();
    await both('manage menu');
    await page.getByRole('button', { name: 'Edit Classic Milk Tea' }).click();
    await page.getByRole('dialog', { name: 'Edit Classic Milk Tea' }).waitFor();
    await both('item editor');
    expect(await moneyOnGlass(page), 'item editor').toEqual([]);
    const layers = await blurredLayers(page);
    expect(layers.length, JSON.stringify(layers)).toBeLessThanOrEqual(3);
    await page.keyboard.press('Escape');
    expect(await moneyOnGlass(page), 'manage menu').toEqual([]);
    await page.goto('/manage/staff');
    await page.getByRole('button', { name: 'Add staff' }).click();
    await page.getByRole('dialog', { name: 'Add staff' }).waitFor();
    await both('staff editor');
    await page.keyboard.press('Escape');
    await page.goto('/manage/business');
    await page.getByRole('heading', { name: 'Tax' }).waitFor();
    await both('business settings');
    await page.goto('/manage/registers');
    await page.getByRole('button', { name: 'Set up this device' }).click();
    await page.getByRole('heading', { name: 'Who’s selling?' }).waitFor();
    await both('PIN login');
    await page.getByRole('button', { name: /Rosa/ }).click();
    await both('PIN pad');
  });

  test('keyboard: the wizard moves focus to each step heading; radio cards work with arrow keys', async ({ page, request }) => {
    const email = `${unique('kbd')}@example.test`;
    await page.goto('/');
    await page.getByLabel('Email').fill(email);
    await page.keyboard.press('Enter');
    await page.getByLabel('6-digit code').fill(E2E_EMAIL_CODE);
    await page.keyboard.press('Enter');
    await page.getByLabel('Business name').fill('Keyboard Cafe');
    await page.getByRole('radio', { name: 'Milk tea & drinks' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'Café' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('radio', { name: 'Café' })).toBeFocused();
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByRole('heading', { name: 'About you' })).toBeFocused();
    void request;
  });

  test('the Phase 2 sample shop still opens for its owner through the new sign-in routing', async ({ page }) => {
    // Phase 2's seeded owner keeps working through the new routing (email sign-in, no register).
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await useToken(page, await tokenFor('e2e-owner'));
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).waitFor();
    await expect(page.getByText(/E2E Manager · Owner/)).toBeVisible();

  });
});
