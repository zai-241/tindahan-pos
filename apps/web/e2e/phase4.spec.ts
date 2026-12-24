import fs from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { SignJWT } from 'jose';
import { E2E_EMAIL_CODE, E2E_SECRET } from '../playwright.config';
import { blurredLayers, isPhone, moneyOnGlass, smallTargets } from './helpers';

/**
 * Phase 4: plans, the trial, paying (through the built-in fake provider's test page, no real
 * money), the lapse policy (acceptance #10) and the super-admin console.
 */
const API = 'http://localhost:8788';
const SHOTS4 = '../../docs/phase-4/screenshots';
const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const OWNER_PIN = '2580'; // test value

fs.mkdirSync(SHOTS4, { recursive: true });

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(AA).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const unique = (label: string) => `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function emailToken(request: APIRequestContext, email: string): Promise<string> {
  expect((await request.post(`${API}/dev-auth/code`, { data: { email } })).ok()).toBe(true);
  const res = await request.post(`${API}/dev-auth/verify`, { data: { email, code: E2E_EMAIL_CODE } });
  expect(res.ok()).toBe(true);
  return (await res.json()).token;
}

/** A fresh business on a 14-day trial of the given plan. */
async function newBusiness(request: APIRequestContext, label: string, planId = 'growth') {
  const token = await emailToken(request, `${unique(label)}@example.test`);
  const res = await request.post(`${API}/account/businesses`, {
    headers: { authorization: `Bearer ${token}` },
    data: { businessName: `Test ${label}`, businessType: 'milk_tea', ownerName: 'Rosa', ownerPin: OWNER_PIN, tax: { vatRegistered: false, pricesIncludeVat: true }, sampleMenu: true, planId },
  });
  expect(res.status()).toBe(201);
  return token;
}

async function useToken(page: Page, token: string, scheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.goto('/design');
  await page.evaluate((t) => window.localStorage.setItem('pos.token', t), token);
}

const tokenFor = (subject: string) =>
  new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(subject).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(E2E_SECRET));

/** On the fake provider's test page: pay, and come back to the Plan page. */
async function payOnTestPage(page: Page, button = 'Pay with GCash') {
  await expect(page).toHaveURL(/localhost:8788\/fake-pay\//);
  await expect(page.getByText('TEST MODE · no real money')).toBeVisible();
  await page.getByRole('button', { name: button }).click();
  await expect(page).toHaveURL(/\/manage\/billing/);
  await expect(page.getByText('Payment received')).toBeVisible({ timeout: 20_000 });
}

test.describe('Phase 4 flows', () => {
  test('trial owner sees the plan, switches free during the trial, pays on the hosted page; the payment is recorded once', async ({ page, request }) => {
    test.setTimeout(90_000);
    const token = await newBusiness(request, 'pay');
    await useToken(page, token);
    await page.goto('/manage/billing');
    await expect(page.getByRole('heading', { name: 'Growth', exact: true })).toBeVisible();
    await expect(page.getByText(/Free trial until .* \(14 days left\)/)).toBeVisible();

    // Free switch during the trial.
    await page.getByRole('radio', { name: /^Starter/ }).click();
    await page.getByRole('button', { name: 'Switch to Starter (free during the trial)' }).click();
    await expect(page.getByText('You’re now on Starter')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Starter', exact: true })).toBeVisible();

    // Yearly price is 10 months.
    await page.getByRole('radio', { name: 'Yearly' }).click();
    await expect(page.getByRole('button', { name: 'Pay ₱4,990.00 with GCash, Maya or card' })).toBeVisible();
    await page.getByRole('radio', { name: 'Monthly' }).click();
    // Paying during the trial keeps the trial: paid time starts when it ends.
    await expect(page.getByText(/Your trial continues\. Paid time runs/)).toBeVisible();
    await page.getByRole('button', { name: 'Pay ₱499.00 with GCash, Maya or card' }).click();
    await payOnTestPage(page);
    const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Payments' }) });
    await expect(history.getByText(/^Paid ·/)).toHaveCount(1);

    // Canceling on the test page charges nothing.
    await page.getByRole('button', { name: 'Pay ₱499.00 with GCash, Maya or card' }).click();
    await expect(page).toHaveURL(/fake-pay/);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByText('Payment canceled')).toBeVisible();
    await expect(history.getByText(/^Paid ·/)).toHaveCount(1);
  });

  test('#10: past the grace period selling is disabled, orders still open, and paying reopens selling', async ({ page }, info) => {
    test.setTimeout(90_000);
    // Its own lapsed shop per device project, since this test pays and reopens it.
    await useToken(page, await tokenFor(`e2e-lapsed-pay-${info.project.name}`));
    await page.goto('/');
    const banner = page.getByRole('alert').filter({ hasText: 'Selling is paused: the plan has lapsed' });
    await expect(banner).toBeVisible();
    // Build an order: the Charge button stays off.
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).click();
    await page.getByRole('dialog', { name: 'Classic Milk Tea' }).getByRole('button', { name: /^Add to order/ }).click();
    if (isPhone(page)) {
      await page.getByRole('button', { name: /^View order/ }).click();
      await expect(page.getByRole('dialog', { name: 'Current order' }).getByRole('button', { name: /^Charge/ })).toBeDisabled();
      await page.keyboard.press('Escape');
    } else {
      await expect(page.getByRole('complementary', { name: 'Current order' }).getByRole('button', { name: /^Charge/ })).toBeDisabled();
    }
    // The API refuses a sale too (not only the button).
    const apiToken = await page.evaluate(() => window.localStorage.getItem('pos.token'));
    const sale = await page.request.post(`${API}/api/orders`, { headers: { authorization: `Bearer ${apiToken}` }, data: {} });
    expect(sale.status()).toBe(403);
    // Reading still works: orders and settings load.
    const orders = await page.request.get(`${API}/api/orders`, { headers: { authorization: `Bearer ${apiToken}` } });
    expect(orders.ok()).toBe(true);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Orders' }).click();
    await expect(page.getByRole('heading', { name: 'Today’s orders' })).toBeVisible();

    // Pay now → hosted test page → back, and selling is open again.
    await banner.getByRole('button', { name: 'Pay now' }).click();
    await expect(page.getByText(/Read-only since/)).toBeVisible();
    await page.getByRole('button', { name: 'Pay ₱499.00 with GCash, Maya or card' }).click();
    await payOnTestPage(page);
    await expect(page.getByText(/Paid through .* \(\d+ days left\)/)).toBeVisible();
    await expect(page.getByText('Selling is paused')).toHaveCount(0);
  });

  test('super-admin console: numbers, businesses, a health check and the plans; other accounts are refused', async ({ page, request }) => {
    test.setTimeout(60_000);
    await useToken(page, await tokenFor('e2e-admin'));
    await page.goto('/platform');
    await expect(page.getByText('Platform console')).toBeVisible();
    await expect(page.getByText('MRR')).toBeVisible();
    await expect(page.getByText('Trial conversions')).toBeVisible();

    await page.getByRole('radio', { name: 'Shops' }).click();
    await page.getByLabel('Find a business').fill('lapsed');
    await page.getByRole('button', { name: /^Open / }).first().click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Check' }).click();
    await expect(sheet.getByText(/Reachable in \d+ ms · schema v\d+ of \d+/)).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('radio', { name: 'Plans' }).click();
    await expect(page.getByText(/₱499\.00\/month · ₱4,990\.00\/year/)).toBeVisible();
    await page.getByRole('button', { name: 'Edit Starter' }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Starter' }).getByLabel('Monthly price (₱)')).toHaveValue('499');

    // An ordinary owner is refused.
    const owner = await newBusiness(request, 'notadmin');
    await page.evaluate((t) => window.localStorage.setItem('pos.token', t), owner);
    await page.goto('/platform');
    await expect(page.getByText('This account can’t open the console')).toBeVisible();
  });

  test('console: filter businesses by status, see every shop\'s payments, and the Admin link shows only for admins', async ({ page, request }) => {
    test.setTimeout(60_000);
    await useToken(page, await tokenFor('e2e-admin-owner'));
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('link', { name: 'Admin' }).click();
    await expect(page.getByText('Platform console')).toBeVisible();

    await page.getByRole('radio', { name: 'Shops' }).click();
    await page.getByLabel('Status').selectOption('read_only');
    await expect(page.getByRole('button', { name: 'Open Lapsed Tea' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Admin Shop' })).toHaveCount(0);
    await page.getByLabel('Status').selectOption('trialing');
    await expect(page.getByRole('button', { name: 'Open Admin Shop' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Lapsed Tea' })).toHaveCount(0);

    await page.getByRole('radio', { name: 'Payments' }).click();
    await page.getByLabel('Payment status').selectOption('failed');
    await expect(page.getByText('1 payment', { exact: true })).toBeVisible();
    await expect(page.getByText('Admin Shop')).toBeVisible();
    await expect(page.getByText(/Maya could not collect this payment/)).toBeVisible();

    await page.getByRole('link', { name: 'My shop' }).click();
    await expect(nav.getByRole('link', { name: 'Sell' })).toBeVisible();

    await page.evaluate((t) => window.localStorage.setItem('pos.token', t), await newBusiness(request, 'nolink'));
    await page.goto('/');
    await expect(nav.getByRole('link', { name: 'Manage' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Admin' })).toHaveCount(0);
  });

  test('the Plan page shows the over-limit notice after a downgrade-sized plan', async ({ page, request }) => {
    // Starter allows 3 staff; this owner adds 3 more while on a Growth trial, then switches to Starter.
    const token = await newBusiness(request, 'over');
    for (const [name, pin] of [['Ana', '7391'], ['Ben', '8264'], ['Cy', '9157']] as const) {
      const id = crypto.randomUUID();
      const r = await request.put(`${API}/api/members/${id}`, { headers: { authorization: `Bearer ${token}` }, data: { name, role: 'cashier', pin } });
      expect(r.ok(), await r.text()).toBe(true);
    }
    const sw = await request.post(`${API}/api/billing/change-plan`, { headers: { authorization: `Bearer ${token}` }, data: { planId: 'starter' } });
    expect(sw.ok()).toBe(true);
    await useToken(page, token);
    await page.goto('/manage/billing');
    await expect(page.getByText('Over the Starter plan')).toBeVisible();
    await expect(page.getByText(/4 staff members \(plan allows 3\)/)).toBeVisible();
    // Adding one more is refused with an upgrade prompt.
    await page.goto('/manage/staff');
    await page.getByRole('button', { name: 'Add staff' }).click();
    const ed = page.getByRole('dialog', { name: 'Add staff' });
    await ed.getByLabel('Name').fill('Dee');
    await ed.getByLabel('PIN (4 to 6 digits)').fill('6048');
    await ed.getByLabel('Type the PIN again').fill('6048');
    await ed.getByRole('button', { name: 'Add to staff' }).click();
    await expect(ed.getByText('Your Starter plan allows 3 staff members. Upgrade to add another.')).toBeVisible();
    await expect(ed.getByRole('button', { name: 'See plan' })).toBeVisible();
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: screenshots and WCAG 2.1 AA on every Phase 4 screen`, async ({ page, request }, info) => {
    test.setTimeout(120_000);
    const shot = (name: string, fullPage = false) => page.screenshot({ path: `${SHOTS4}/${info.project.name}-${scheme}-${name}.png`, fullPage });
    const check = async (name: string, fullPage = false) => {
      expect(await axe(page), name).toEqual([]);
      expect(await moneyOnGlass(page), `${name} money on glass`).toEqual([]);
      await shot(name, fullPage);
    };

    const token = await newBusiness(request, 'shots');
    await useToken(page, token, scheme);
    await page.goto('/manage/billing');
    await page.getByText(/Free trial until/).waitFor();
    await check('billing-trial', true);
    await page.getByRole('radio', { name: /^Pro/ }).click();
    await page.getByText(/Your trial continues/).waitFor();
    await page.getByRole('button', { name: /^Pay ₱1,999\.00/ }).click();
    await page.getByText('TEST MODE · no real money').waitFor();
    await shot('fake-pay-page');
    await page.getByRole('button', { name: 'Pay with GCash' }).click();
    await page.getByText('Payment received').waitFor({ timeout: 20_000 });
    await check('billing-paid', true);
    await page.getByRole('button', { name: 'Cancel plan' }).click();
    await page.getByRole('dialog', { name: 'Cancel your plan?' }).waitFor();
    await check('billing-cancel-confirm');
    await page.keyboard.press('Escape');

    // Read-only (lapsed) shop, acceptance #10.
    await page.evaluate(() => window.localStorage.clear());
    await useToken(page, await tokenFor('e2e-lapsed'), scheme);
    await page.goto('/');
    await page.getByText('Selling is paused: the plan has lapsed').waitFor();
    await page.getByRole('button', { name: /^Classic Milk Tea/ }).waitFor();
    await check('lapsed-sell');
    await page.goto('/manage/billing');
    await page.getByText(/Read-only since/).waitFor();
    await check('lapsed-billing', true);

    // Super-admin console.
    await useToken(page, await tokenFor('e2e-admin'), scheme);
    await page.goto('/platform');
    await page.getByText('Trial conversions').waitFor();
    await check('platform-overview', true);
    await page.getByRole('radio', { name: 'Shops' }).click();
    await page.getByRole('button', { name: /^Open / }).first().waitFor();
    await check('platform-businesses', true);
    await page.getByRole('button', { name: /^Open / }).first().click();
    await page.getByRole('dialog').waitFor();
    await check('platform-business-sheet');
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: 'Payments' }).click();
    await page.getByText('Maya could not collect this payment').waitFor();
    await check('platform-payments', true);
    await page.getByRole('radio', { name: 'Plans' }).click();
    await page.getByRole('button', { name: 'Edit Growth' }).click();
    await page.getByRole('dialog', { name: 'Edit Growth' }).waitFor();
    await check('platform-plan-editor');
  });
}

test.describe('design rules on the Phase 4 screens', () => {
  test('touch targets ≥ 48×48, no sideways scroll at 320 px (200% zoom), glass only on chrome', async ({ page, request }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const both = async (name: string) => {
      expect(await smallTargets(page), `${name} targets`).toEqual([]);
      expect(await moneyOnGlass(page), `${name} money on glass`).toEqual([]);
      await page.setViewportSize({ width: 320, height: 640 });
      expect(await overflow(), `${name} at 320px`).toBeLessThanOrEqual(0);
      await page.setViewportSize(isPhone(page) ? { width: 375, height: 812 } : { width: 1280, height: 800 });
    };

    const token = await newBusiness(request, 'design4');
    await useToken(page, token);
    await page.goto('/manage/billing');
    await page.getByText(/Free trial until/).waitFor();
    await both('billing');
    const layers = await blurredLayers(page);
    expect(layers.length, JSON.stringify(layers)).toBeLessThanOrEqual(3);

    await useToken(page, await tokenFor('e2e-lapsed'));
    await page.goto('/');
    await page.getByText('Selling is paused').waitFor();
    await both('lapsed sell with banner');

    await useToken(page, await tokenFor('e2e-admin'));
    await page.goto('/platform');
    await page.getByText('Trial conversions').waitFor();
    await both('platform overview');
    await page.getByRole('radio', { name: 'Shops' }).click();
    await page.getByRole('button', { name: /^Open / }).first().waitFor();
    await both('platform businesses');
    await page.getByRole('radio', { name: 'Payments' }).click();
    await page.getByText('Maya could not collect this payment').waitFor();
    await both('platform payments');

    await useToken(page, await tokenFor('e2e-admin-owner'));
    await page.goto('/orders');
    await page.getByRole('link', { name: 'Admin' }).waitFor();
    await both('shop header with the Admin link');
  });

  test('reduced transparency: no glass left on the Plan page, the lapsed banner or the console', async ({ page, request }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    await useToken(page, await newBusiness(request, 'rt'));
    await page.goto('/manage/billing');
    await page.getByText(/Free trial until/).waitFor();
    expect(await blurredLayers(page), 'billing').toEqual([]);
    await useToken(page, await tokenFor('e2e-lapsed'));
    await page.goto('/');
    await page.getByText('Selling is paused').waitFor();
    expect(await blurredLayers(page), 'lapsed sell').toEqual([]);
    await useToken(page, await tokenFor('e2e-admin'));
    await page.goto('/platform');
    await page.getByText('Trial conversions').waitFor();
    expect(await blurredLayers(page), 'platform').toEqual([]);
  });
});
