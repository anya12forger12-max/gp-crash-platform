import { expect, test } from '@playwright/test';
import { signIn, stubApi } from './fixtures.js';

test('crash screen exposes the realtime connection state', async ({ page }) => {
  await stubApi(page);
  await signIn(page);
  await page.goto('/crash');

  // Fixture deliberately points the socket at an unreachable loopback port.
  // Betting must be disabled and the disconnected indicator must be visible
  // rather than inventing a result locally.
  await expect(page.getByTestId('offline')).toContainText(
    /Not connected — betting is unavailable until the live connection is restored/i
  );
  await expect(page.getByTestId('place-bet')).toBeDisabled();
});
