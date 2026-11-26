import { expect, test } from '@playwright/test';
import { isMoneyMutation, stubApi, watchRequests } from './fixtures.js';

test.beforeEach(async ({ page }) => {
  await stubApi(page);
});

test('homepage is available', async ({ page }) => {
  const response = await page.goto('/');

  expect(response?.ok()).toBe(true);
  await expect(page.getByRole('link', { name: /AVIATOR/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The Floor' })).toBeVisible();
  await expect(page.getByText('Demo play only')).toBeVisible();
});

test('demo games are playable without touching money APIs', async ({ page }) => {
  const calls = watchRequests(page);
  await page.goto('/');

  const demoButtons = page.getByRole('button', { name: /Play Demo/i });
  await expect(demoButtons.first()).toBeVisible();
  expect(await demoButtons.count()).toBeGreaterThan(1);

  await demoButtons.first().click();
  await expect(page.getByText(/simulated credits only, no real money/i)).toBeVisible();

  await demoButtons.nth(1).click();
  await expect(page.getByText(/simulated credits only, no real money/i)).toBeVisible();

  // Demo play is client-side only: no payment, bet, withdrawal or ledger write.
  expect(calls.filter(isMoneyMutation)).toEqual([]);
});

test('Join the Club carries the demo disclaimer to sign-up', async ({ page }) => {
  await page.goto('/');

  await page.getByRole('button', { name: /join the club/i }).first().click();

  await expect(page).toHaveURL(/\/register$/);
  await expect(page.getByText(/no real-money commitment required/i)).toBeVisible();
});
