import { expect, test } from '@playwright/test';
import { signIn, stubApi } from './fixtures.js';

test('notification bell opens the panel and the drawer opens the full page', async ({ page }) => {
  await stubApi(page);
  await signIn(page);
  await page.goto('/crash');

  await page.getByRole('button', { name: 'Notifications' }).click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('No notifications')).toBeVisible();
  await panel.getByRole('button', { name: 'Close panel' }).click();

  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('complementary', { name: 'Main menu' })).toBeVisible();
  await page.getByRole('link', { name: 'Notifications' }).click();

  await expect(page).toHaveURL(/\/notifications$/);
  // The panel itself also renders a heading; scope to the page's first one.
  await expect(page.getByRole('heading', { name: 'Notifications' }).first()).toBeVisible();
});
