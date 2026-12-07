import { expect, Page, test } from '@playwright/test';

const hosted = 'http://127.0.0.1:4311/';
const standalone = 'http://127.0.0.1:4312/macro-mark/';
const empty = { schemaVersion: 1, foods: [], history: [] };

async function addFood(page: Page, base: string, name: string): Promise<void> {
  await page.goto(`${base}#/foods/new`);
  await page.getByLabel('Food name').fill(name);
  await page.getByLabel('Fat (g)', { exact: true }).fill('7');
  await page.getByLabel('Carbs (g)', { exact: true }).fill('60');
  await page.getByLabel('Protein (g)', { exact: true }).fill('13');
  await page.getByRole('button', { name: 'Save food', exact: true }).click();
  await expect(page.locator('article').filter({ hasText: name })).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  const current = await request.get(`${hosted}api/document`);
  const reset = await request.put(`${hosted}api/document`, {
    headers: { 'If-Match': current.headers()['etag'], 'X-MacroMark-Restore': 'true' },
    data: empty,
  });
  expect(reset.ok()).toBeTruthy();
});

test('two independent devices share food and grams, and recover offline edits after reload', async ({
  browser,
  request,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  const a = await first.newPage();
  const b = await second.newPage();
  try {
    await addFood(a, hosted, 'Shared oats');
    await expect(a.locator('.storage-strip')).toContainText('Saved to server');
    await a.goto(hosted);
    await a.getByRole('button', { name: 'Add row', exact: true }).click();
    await a.getByRole('button', { name: /Shared oats/ }).click();
    await a.getByLabel('Amount in grams for Shared oats').fill('80');
    await a.getByRole('heading', { name: 'What did you eat?' }).click();
    await expect(a.getByLabel('Today totals')).toContainText('284 kcal');
    await expect
      .poll(
        async () =>
          (await (await request.get(`${hosted}api/document`)).json()).today?.entries[0]
            ?.amountGrams,
      )
      .toBe(80);
    await b.goto(hosted);
    await expect(b.getByLabel('Amount in grams for Shared oats')).toHaveValue('80');
    // Wait for a controlled production service worker before taking the page offline.
    await b.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise<void>((resolve) =>
          navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
            once: true,
          }),
        );
    });
    // A controlled navigation waits for Angular's app-shell prefetch to finish.
    await b.reload();
    await expect(b.getByLabel('Amount in grams for Shared oats')).toHaveValue('80');
    await second.setOffline(true);
    await b.getByLabel('Amount in grams for Shared oats').fill('90');
    await b.getByRole('heading', { name: 'What did you eat?' }).click();
    await expect(b.locator('.storage-strip')).toContainText('waiting to upload');
    await b.reload();
    await expect(b.getByLabel('Amount in grams for Shared oats')).toHaveValue('90');
    await second.setOffline(false);
    await b.goto(`${hosted}#/data`);
    await expect(b.locator('.storage-strip')).toContainText('Saved to server');
    await expect
      .poll(
        async () =>
          (await (await request.get(`${hosted}api/document`)).json()).today.entries[0].amountGrams,
      )
      .toBe(90);
    await a.reload();
    await expect(a.getByLabel('Amount in grams for Shared oats')).toHaveValue('90');
  } finally {
    await first.close();
    await second.close();
  }
});

test('a stale device preserves its copy and asks before replacing shared data', async ({
  browser,
  request,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  try {
    await addFood(a, hosted, 'Original oats');
    await expect(a.locator('.storage-strip')).toContainText('Saved to server');
    await b.goto(`${hosted}#/foods/new`);
    await second.setOffline(true);
    await b.getByLabel('Food name').fill('Offline rice');
    await b.getByLabel('Fat (g)', { exact: true }).fill('1');
    await b.getByLabel('Carbs (g)', { exact: true }).fill('70');
    await b.getByLabel('Protein (g)', { exact: true }).fill('8');
    await b.getByRole('button', { name: 'Save food', exact: true }).click();
    await addFood(a, hosted, 'New server food');
    await expect
      .poll(async () => (await (await request.get(`${hosted}api/document`)).json()).foods.length)
      .toBe(2);
    await second.setOffline(false);
    await b.goto(`${hosted}#/data`);
    await expect(
      b.getByRole('heading', { name: 'Two copies have different changes' }),
    ).toBeVisible();
    expect(
      (await (await request.get(`${hosted}api/document`)).json()).foods.map(
        (food: { name: string }) => food.name,
      ),
    ).not.toContain('Offline rice');
    await b.getByRole('button', { name: 'Use server copy', exact: true }).click();
    await b.getByRole('button', { name: 'Confirm use server copy' }).click();
    await expect(b.locator('.storage-strip')).toContainText('Saved to server');
    await b.goto(`${hosted}#/foods`);
    await expect(b.locator('article').filter({ hasText: 'New server food' })).toBeVisible();
    await expect(b.locator('article').filter({ hasText: 'Offline rice' })).toHaveCount(0);
  } finally {
    await first.close();
    await second.close();
  }
});

test('standalone subpath deployment makes no API requests and restores an exported backup', async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const a = await first.newPage();
  const b = await second.newPage();
  const apiRequests: string[] = [];
  a.on('request', (request) => {
    if (request.url().includes('/api/')) apiRequests.push(request.url());
  });
  b.on('request', (request) => {
    if (request.url().includes('/api/')) apiRequests.push(request.url());
  });
  try {
    await a.goto(standalone);
    await a.getByRole('button', { name: 'Use this device', exact: true }).click();
    await addFood(a, standalone, 'Local oats');
    await a.goto(`${standalone}#/data`);
    const downloadPromise = a.waitForEvent('download');
    await a.getByRole('button', { name: 'Export JSON', exact: true }).click();
    const download = await downloadPromise;
    const path = await download.path();
    if (!path) throw new Error('Backup was not downloaded.');
    await b.goto(standalone);
    await b.getByRole('button', { name: 'Use this device', exact: true }).click();
    await b.goto(`${standalone}#/data`);
    await b.locator('#backup-file').setInputFiles(path);
    await expect(b.getByRole('region', { name: 'Confirm restore' })).toContainText('1 foods');
    await b.getByRole('button', { name: 'Confirm restore', exact: true }).click();
    await b.goto(`${standalone}#/foods`);
    await expect(b.locator('article').filter({ hasText: 'Local oats' })).toBeVisible();
    await b.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await b.reload();
    await expect(b.locator('article').filter({ hasText: 'Local oats' })).toBeVisible();
    await second.setOffline(true);
    await b.reload();
    await expect(b.locator('article').filter({ hasText: 'Local oats' })).toBeVisible();
    expect(apiRequests).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});
