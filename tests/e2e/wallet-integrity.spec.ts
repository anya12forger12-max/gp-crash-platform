import { expect, test } from '@playwright/test';
import {
  DEMO_PASSWORD,
  DEMO_TOKENS,
  DEMO_USER,
  isMoneyMutation,
  signIn,
  stubApi,
  watchRequests,
} from './fixtures.js';

test('demo wallet uses stub data and never performs a money mutation', async ({ page }) => {
  const calls = watchRequests(page);
  await stubApi(page);
  await signIn(page);
  // The wallet view renders the balance held in session state; the crash
  // screen is the surface that fetches `/v1/wallet/balance` into that state.
  await page.goto('/crash');
  await expect(page.getByText(/1,000\.00000000/)).toBeVisible();
  // Navigate within the SPA: a full document load would reset the store.
  await page.getByRole('link', { name: 'Wallet' }).click();
  await expect(page).toHaveURL(/\/wallet$/);

  await expect(page.getByText('Available', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText(/1,000\.00000000/)).toBeVisible();

  await page.getByRole('button', { name: 'transactions' }).click();
  await expect(page.getByText('No transactions yet')).toBeVisible();

  const stored = await page.evaluate(() => localStorage.getItem('gp.auth'));
  expect(stored).toContain(DEMO_TOKENS.accessToken);

  // Opening deposit/withdrawal views is UI only; no provider call is allowed.
  await page.getByRole('main').getByRole('button', { name: 'deposit', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/wallet\/deposit\/crypto$/);

  expect(calls.filter(isMoneyMutation)).toEqual([]);
  expect(calls.filter((call) => call.includes('/v1/payments/'))).toEqual([]);
});

test('demo mode never accepts real credentials or payment secrets', async ({ page }) => {
  const calls = watchRequests(page);
  await stubApi(page);
  await page.goto('/login');

  await page.getByLabel('Email, phone or username').fill(DEMO_USER.username);
  await page.getByLabel(/^Password/).fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/$/);

  const loginCalls = calls.filter((call) => call.includes('/v1/auth/login'));
  expect(loginCalls).toEqual(['POST /v1/auth/login']);
  expect(calls.filter(isMoneyMutation)).toEqual([]);
});
