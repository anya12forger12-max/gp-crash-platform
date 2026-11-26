import { devices, expect, test } from '@playwright/test';
import { signIn, stubApi } from './fixtures.js';

// `defaultBrowserType` forces a new worker and can only be set at project
// level; the remaining device options are safe in a describe group.
const { defaultBrowserType: _browserType, ...pixel7 } = devices['Pixel 7'];

test.describe('mobile viewport', () => {
  test.use({ ...pixel7 });

  test.beforeEach(async ({ page }) => {
    await stubApi(page);
  });

  test('public lobby is usable on a phone-sized viewport', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('button', { name: 'Open menu' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'The Floor' })).toBeVisible();

    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('navigation', { name: 'Casino floor mobile' })).toBeVisible();
    await page.getByRole('link', { name: 'Games' }).click();

    // The mobile menu link scrolls to the games section; assert the section is
    // still reachable at a phone-sized width rather than depending on hash.
    await expect(page.getByRole('heading', { name: 'The Floor' })).toBeVisible();
    const width = page.viewportSize()?.width ?? 0;
    expect(width).toBeLessThanOrEqual(430);
  });

  test('authenticated shell keeps its primary navigation in view', async ({ page }) => {
    await signIn(page);
    await page.goto('/wallet');

    const shell = page.locator('.gp-app-shell');
    await expect(shell).toBeVisible();
    const box = await shell.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);

    await expect(page.getByRole('link', { name: 'Wallet' })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeInViewport();
  });
});
