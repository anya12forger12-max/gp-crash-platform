import { expect, test } from '@playwright/test';
import { DEMO_TOKENS, DEMO_USER, err, ok, signIn, stubApi } from './fixtures.js';

test('backend 500 is surfaced without creating a session', async ({ page }) => {
  await stubApi(page);
  await page.route('**/v1/auth/login', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify(err('INTERNAL_ERROR', 'Backend unavailable')),
    })
  );

  await page.goto('/login');
  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill('e2e-only-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('alert')).toContainText('Backend unavailable');
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('gp.auth'))).toBeNull();
});

test('a failed backend request can be retried by the user', async ({ page }) => {
  await stubApi(page);

  let attempts = 0;
  await page.route('**/v1/auth/login', (route) => {
    attempts += 1;
    if (attempts === 1) {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify(err('INTERNAL_ERROR', 'Backend unavailable')),
      });
    }
    // Same action, healthy backend: the stub answers with a valid session.
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ok({ user: DEMO_USER, tokens: DEMO_TOKENS })),
    });
  });

  await page.goto('/login');
  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel('Password', { exact: true }).fill('e2e-only-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('alert')).toContainText('Backend unavailable');
  await expect(page).toHaveURL(/\/login$/);

  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/$/);
  expect(attempts).toBe(2);
});

test('offline banner appears and clears with connectivity events', async ({ page }) => {
  await stubApi(page);
  await signIn(page);
  await page.goto('/crash');
  // Wait for the shell to mount its connectivity listeners before dispatching.
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible();

  const banner = page.getByRole('status').filter({ hasText: /You're offline/ });
  await expect(banner).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(banner).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(banner).toHaveCount(0);
});
