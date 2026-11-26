import { expect, test } from '@playwright/test';
import { DEMO_USER, signIn, stubApi, watchRequests } from './fixtures.js';

test('user profile renders the signed-in player and supports editing', async ({ page }) => {
  await stubApi(page);
  const calls = watchRequests(page);
  await signIn(page);
  await page.goto('/profile');

  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible();
  await expect(page.getByText(DEMO_USER.username).first()).toBeVisible();
  await expect(page.getByText(DEMO_USER.email ?? '')).toBeVisible();
  await expect(page.getByText('Member since')).toBeVisible();

  await page.getByRole('button', { name: 'Edit profile' }).click();
  await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue(DEMO_USER.username);
  await page.getByRole('button', { name: 'Cancel' }).click();

  expect(calls.filter((call) => call.startsWith('PATCH /v1/user/profile'))).toEqual([]);
});
