import { expect, test, type Page } from '@playwright/test';
import { charge, enterPin, openSell, quickSale, signIn } from './helpers';

test.use({ serviceWorkers: 'allow' });

/** One Taro M (₱100.00) paid exact in cash, up to the "Sale complete" line. */
async function sellTaro(page: Page) {
  await page.getByRole('button', { name: /^Taro/ }).click();
  await page.getByRole('dialog', { name: 'Taro' }).getByRole('button', { name: /^Add to order/ }).click();
  await charge(page);
  await page.getByRole('group', { name: 'Cash tendered' }).getByRole('button', { name: 'Exact' }).click();
  await page.getByRole('button', { name: 'Complete sale' }).click();
}

test('offline: sells, survives closing the app, opens without internet, and sends the sales once', async ({ page, context }) => {
  await signIn(page);
  await openSell(page);
  await page.evaluate(() => navigator.serviceWorker.ready);

  await context.setOffline(true);
  await expect(page.getByText('Offline: you can keep selling')).toBeVisible();
  await sellTaro(page);
  await expect(page.getByText(/^Sale complete · Offline [0-9A-F]{5}$/)).toBeVisible();
  const id = /\/orders\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByRole('article')).toContainText(`OFFLINE ${id.slice(0, 5).toUpperCase()}`);

  // Closed and opened again with no internet at all
  await page.goto('/');
  await expect(page.getByRole('button', { name: /^Taro/ })).toBeVisible();
  await expect(page.getByText(/1 sale waiting/)).toBeVisible();
  await sellTaro(page);
  await page.goto('/orders');
  const waiting = page.locator('section').filter({ hasText: 'Made offline, not sent yet' });
  await expect(waiting.getByRole('listitem')).toHaveCount(2);

  // Leaving would close the shop, so it asks first
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('dialog', { name: 'Sign out?' })).toContainText('Nobody can sell here until the connection is back');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  await context.setOffline(false);
  await expect(waiting).toHaveCount(0, { timeout: 20_000 });
  const sent = page.locator(`a[href="/orders/${id}"]`);
  await expect(sent).toContainText(/#\d+/);
  await expect(sent).toContainText(`sold offline (${id.slice(0, 5).toUpperCase()})`);
  await page.goto(`/orders/${id}`);
  await expect(page.getByRole('heading', { name: /^Order #\d+$/ })).toBeVisible();
});

test('a connection that dies while saving falls back to an offline sale, and is still one order', async ({ page }) => {
  await signIn(page);
  await openSell(page);
  // The server saves it, but the answer never arrives
  await page.route('**/api/orders/*', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    await route.fetch();
    await route.abort();
  });
  await sellTaro(page);
  await expect(page.getByText(/^Sale complete · Offline/)).toBeVisible();
  const id = /\/orders\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.goto('/orders');
  await expect(page.getByText('Made offline, not sent yet')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator(`a[href="/orders/${id}"]`)).toHaveCount(1);
});

test('refund: part of an order goes back with a manager PIN', async ({ page }) => {
  await signIn(page);
  const { number } = await quickSale(page);
  await page.getByRole('button', { name: 'Refund…' }).click();
  const sheet = page.getByRole('dialog', { name: `Refund order #${number}` });
  await sheet.getByLabel('Amount (₱)').fill('500');
  await sheet.getByLabel('Reason').fill('Spilled');
  await expect(sheet.getByRole('button', { name: 'Ask manager to approve' })).toBeDisabled();
  await sheet.getByLabel('Amount (₱)').fill('40.50');
  await sheet.getByRole('button', { name: 'Ask manager to approve' }).click();
  await enterPin(page);
  await expect(page.getByText('Refunded ₱40.50 in cash')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Void order…' })).toHaveCount(0);
});
