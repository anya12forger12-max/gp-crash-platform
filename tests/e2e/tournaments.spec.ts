import { expect, test } from '@playwright/test';
import { signIn, stubApi, watchRequests } from './fixtures.js';

test('tournament interface lists, filters and shows standings', async ({ page }) => {
  await stubApi(page);
  const calls = watchRequests(page);
  await signIn(page);
  await page.goto('/tournaments');

  await expect(page.getByRole('heading', { name: 'Tournaments' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tournament list' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Demo Open Cup/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Demo Open Cup' })).toBeVisible();
  await expect(page.getByText(/demo_player/)).toBeVisible();

  // Filtering asks the API for the `open` status; entering a tournament would
  // move an entry fee and must not happen in demo E2E.
  const openFilter = page.getByRole('button', { name: 'Open', exact: true });
  await openFilter.click();
  await expect(openFilter).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Demo Open Cup/ })).toBeVisible();
  expect(
    calls.filter((call) => call.includes('/v1/tournaments?') && call.includes('status=open'))
  ).not.toHaveLength(0);

  // Entering a tournament would move an entry fee. Demo E2E only inspects UI.
  expect(calls.filter((call) => call.includes('/enter'))).toEqual([]);
});
