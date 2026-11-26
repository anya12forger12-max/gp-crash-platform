import { expect, test } from '@playwright/test';
import { signIn, stubApi } from './fixtures.js';

test.beforeEach(async ({ page }) => {
  await stubApi(page);
});

test('game lobby lists the demo game floor', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'The Floor' })).toBeVisible();
  await expect(page.getByText('Demo play only')).toBeVisible();
  await expect(page.getByText('Live from the floor', { exact: true })).toBeVisible();

  const cards = page.getByRole('button', { name: /Play Demo/i });
  expect(await cards.count()).toBeGreaterThanOrEqual(3);
  for (const card of await cards.all()) {
    await expect(card).toBeVisible();
  }
});

test('a signed-in player can reach the game shell and return to the lobby', async ({ page }) => {
  await signIn(page);
  await page.goto('/crash');

  await expect(page.getByRole('link', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Crash' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Notifications' })).toBeVisible();

  await page.getByRole('link', { name: 'Home' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'The Floor' })).toBeVisible();
});
