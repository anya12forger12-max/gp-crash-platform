import { expect, test } from '@playwright/test';
import { DEMO_PASSWORD, DEMO_TOKENS, DEMO_USER, err, ok, stubApi } from './fixtures.js';

test.beforeEach(async ({ page }) => {
  await stubApi(page);
});

test('login happy path establishes a session', async ({ page }) => {
  await page.goto('/login');

  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await page.waitForURL(/\/$/);
  await expect(page.getByRole('link', { name: /AVIATOR/i })).toBeVisible();

  const stored = await page.evaluate(() => localStorage.getItem('gp.auth'));
  expect(stored).toContain(DEMO_TOKENS.accessToken);
});

test('invalid credentials show an error and do not create a session', async ({ page }) => {
  await page.route('**/v1/auth/login', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify(err('INVALID_CREDENTIALS', 'Invalid login or password')),
    })
  );

  await page.goto('/login');
  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill('definitely-wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('alert')).toContainText('Invalid login or password');
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('gp.auth'))).toBeNull();
});

test('a protected route redirects an anonymous visitor to login', async ({ page }) => {
  await page.goto('/wallet');

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('signing in returns to the originally requested route', async ({ page }) => {
  await page.goto('/wallet');
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL(/\/wallet$/);
  await expect(page.getByText('Available')).toBeVisible();
});

test('a restored session can open the protected app shell', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/$/);

  // The OTA version check is stubbed so the splash never blocks navigation.
  await page.route('**/v1/app/version', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ok({ updateAvailable: false, version: '0.1.0' })),
    })
  );
  await page.goto('/crash');

  await expect(page.getByRole('link', { name: 'Wallet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible();
});
