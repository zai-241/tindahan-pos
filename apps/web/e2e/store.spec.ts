import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { SignJWT } from 'jose';
import { E2E_SECRET } from '../playwright.config';
import { openSell, quickSale, signIn, smallTargets } from './helpers';

const SHOTS = '../../docs/phase-5-8/screenshots';

async function signInAs(page: Page, subject: string, email: string) {
  const token = await new SignJWT({ email }).setProtectedHeader({ alg: 'HS256' }).setSubject(subject).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(E2E_SECRET));
  await page.addInitScript((t) => window.localStorage.setItem('pos.token', t), token);
  await page.emulateMedia({ reducedMotion: 'reduce' });
}
const violations = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('stock: add milk, say what a drink uses, sell one, and the count goes down', async ({ page }, info) => {
  await signInAs(page, `e2e-stock-${info.project.name}`, `stock-${info.project.name}@example.test`);
  await page.goto('/manage/stock');
  await page.getByRole('button', { name: 'Add a stock item' }).click();
  const add = page.getByRole('dialog', { name: 'New stock item' });
  await add.getByLabel('Name').fill('Fresh milk');
  await add.getByLabel('Counted in').fill('ml');
  await add.getByLabel('On the shelf now (ml)').fill('1000');
  await add.getByLabel('Warn me at (ml)').fill('900');
  await add.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('1,000 ml')).toBeVisible();

  await page.getByLabel('Size or option').selectOption({ label: 'Classic Milk Tea M' });
  await page.getByLabel('Add something it uses').selectOption({ label: 'Fresh milk' });
  await page.getByLabel('Fresh milk (ml)').fill('200');
  await page.getByRole('button', { name: 'Save what it uses' }).click();
  await expect(page.getByText('Saved. New sales use this.')).toBeVisible();
  expect(await violations(page)).toEqual([]);

  await quickSale(page);
  await page.goto('/manage/stock');
  await expect(page.getByText('800 ml')).toBeVisible();
  await expect(page.getByText('Running low: Fresh milk')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-stock.png`, fullPage: true });
  await page.getByRole('button', { name: 'Update Fresh milk' }).click();
  const sheet = page.getByRole('dialog', { name: 'Fresh milk' });
  await expect(sheet.getByText(/^Sold #\d+$/)).toBeVisible();
  expect(await violations(page)).toEqual([]);
  expect(await smallTargets(page)).toEqual([]);
  await sheet.getByRole('radio', { name: 'Counted' }).click();
  await sheet.getByLabel('How many are on the shelf (ml)').fill('950');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('950 ml')).toBeVisible();
});

test('shift: start with cash, sell, take some out, and close short', async ({ page }, info) => {
  await signIn(page);
  await page.goto('/manage/shift');
  await page.getByLabel('Cash in the drawer now (₱)').fill('500');
  await page.getByRole('button', { name: 'Start shift' }).click();
  await expect(page.getByText('Started by E2E Manager')).toBeVisible();
  await quickSale(page); // ₱90.00
  await page.goto('/manage/shift');
  await page.getByLabel('Amount (₱)').fill('50');
  await page.getByLabel('What for').fill('Ice delivery');
  await page.getByRole('button', { name: 'Record' }).click();
  await expect(page.getByText('₱540.00')).toBeVisible();
  expect(await violations(page)).toEqual([]);
  expect(await smallTargets(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-shift.png`, fullPage: true });
  await page.getByLabel('Cash counted (₱)').fill('530');
  await page.getByRole('button', { name: 'Close shift' }).click();
  await expect(page.getByText('Shift closed. Short by ₱10.00')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start shift' })).toBeVisible();
});

test('reports: today’s numbers, longer ranges, and a spreadsheet', async ({ page }, info) => {
  await signIn(page);
  await quickSale(page);
  await page.goto('/manage/reports');
  await expect(page.getByTestId('net-sales')).toHaveText(/^₱[1-9]/);
  await page.getByLabel('Show').selectOption('week');
  await expect(page.getByText('How it adds up')).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-reports.png`, fullPage: true });
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download orders (CSV)' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^orders-\d{4}-\d\d-\d\d-to-\d{4}-\d\d-\d\d\.csv$/);
  for (const path of ['reports', 'shift', 'stock']) {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`/manage/${path}`);
    await page.waitForLoadState('networkidle');
    expect(await sideways(page), path).toBe(0);
  }
});

test('Starter: one-day reports work, stock asks to upgrade', async ({ page }) => {
  await signInAs(page, 'e2e-starter', 'starter@example.test');
  await page.goto('/manage/stock');
  await expect(page.getByText('Not part of your plan')).toBeVisible();
  await page.goto('/manage/reports');
  await expect(page.getByTestId('net-sales')).toBeVisible();
  await expect(page.getByLabel('Show').locator('option')).toHaveText(['Today', 'Yesterday', 'Another day']);
  await expect(page.getByRole('button', { name: /^Download/ })).toHaveCount(0);
});

test('admin: a shop canceled over 90 days ago can be deleted, only by typing its name', async ({ page }, info) => {
  const shop = `closed-${info.project.name}`;
  await signInAs(page, 'e2e-admin', 'admin@example.test');
  await page.goto('/platform');
  await page.getByRole('radio', { name: 'Shops' }).click();
  await page.getByRole('button', { name: `Open Closed ${info.project.name}` }).click();
  const sheet = page.getByRole('dialog');
  const button = sheet.getByRole('button', { name: /^Delete all data/ });
  await sheet.getByLabel(`Type ${shop} to confirm`).fill('closed');
  await expect(button).toBeDisabled();
  await sheet.getByLabel(`Type ${shop} to confirm`).fill(shop);
  await button.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText(`Closed ${info.project.name}`)).toHaveCount(0);
});

test('offline screens are accessible', async ({ page, context }, info) => {
  await signIn(page);
  await openSell(page);
  await context.setOffline(true);
  await expect(page.getByText('Offline: you can keep selling')).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-offline.png` });
});
